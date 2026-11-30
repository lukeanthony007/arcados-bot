/**
 * Role Service
 *
 * Keeps the `roles` table in step with Discord and owns the bot-side role facts that
 * Discord has no place for: who owns a role, its summary, and whether members may
 * join and leave it themselves.
 *
 * - Startup: every role is upserted, deleted roles are marked inactive, and roles
 *   without an owner go to the bot owner
 * - roleCreate/roleUpdate/roleDelete keep the table current when roles change in
 *   server settings; a role created there belongs to whoever created it (audit log)
 * - Join/Leave buttons on role cards (`role:join:<id>`, `role:leave:<id>`)
 */

import { AuditLogEvent, MessageFlags } from "discord.js";
import type {
	ButtonInteraction,
	Client,
	Guild,
	GuildMember,
	Role,
} from "discord.js";
import type { PostgreSQLManager } from "../../database/PostgreSQLManager";
import { buildRoleCard } from "./roleCard";
import { selfAssignBlock } from "./rolePolicy";
import type { RoleRecord } from "./rolePolicy";

export class RoleService {
	constructor(
		private client: Client,
		private db: PostgreSQLManager,
		private fallbackOwnerId?: string,
	) {}

	isAvailable(): boolean {
		return this.db.isConnected();
	}

	async start(): Promise<void> {
		if (!this.isAvailable()) return;

		this.client.on("roleCreate", (role) => {
			this.handleRoleCreate(role).catch((err) =>
				console.error("🔸 RoleService: roleCreate failed:", err),
			);
		});
		this.client.on("roleUpdate", (_old, role) => {
			this.syncRole(role).catch((err) =>
				console.error("🔸 RoleService: roleUpdate failed:", err),
			);
		});
		this.client.on("roleDelete", (role) => {
			this.markDeleted(role.id).catch((err) =>
				console.error("🔸 RoleService: roleDelete failed:", err),
			);
		});

		for (const guild of this.client.guilds.cache.values()) {
			try {
				await this.syncGuild(guild);
			} catch (error) {
				console.error(
					`🔸 RoleService: initial sync of ${guild.name} failed:`,
					error,
				);
			}
		}
	}

	/** Upsert every role in the guild, retire deleted ones, give ownerless roles to the bot owner */
	async syncGuild(guild: Guild): Promise<void> {
		const roles = await guild.roles.fetch();
		for (const role of roles.values()) {
			await this.syncRole(role);
		}
		await this.db.query(
			`UPDATE roles SET active = false, updated_at = NOW()
			 WHERE guild_id = $1 AND active = true AND NOT (id = ANY($2))`,
			[guild.id, [...roles.keys()]],
		);
		if (this.fallbackOwnerId) {
			await this.db.query(
				"UPDATE roles SET owner_id = $2 WHERE guild_id = $1 AND owner_id IS NULL",
				[guild.id, this.fallbackOwnerId],
			);
		}
	}

	/** Mirror Discord's view of a role; an existing owner, summary and open flag are kept */
	async syncRole(role: Role, ownerId: string | null = null): Promise<void> {
		const result = await this.db.upsertRole({
			id: role.id,
			guild_id: role.guild.id,
			name: role.name,
			color: role.colors.primaryColor,
			position: role.position,
			permissions: role.permissions.bitfield.toString(),
			mentionable: role.mentionable,
			hoist: role.hoist,
			managed: role.managed,
			owner_id: ownerId,
			active: true,
		});
		if (!result.success) throw new Error(result.error);
	}

	async markDeleted(roleId: string): Promise<void> {
		await this.db.query(
			"UPDATE roles SET active = false, updated_at = NOW() WHERE id = $1",
			[roleId],
		);
	}

	async getRecord(roleId: string): Promise<RoleRecord | null> {
		const result = await this.db.query(
			"SELECT id, guild_id, owner_id, summary, open FROM roles WHERE id = $1",
			[roleId],
		);
		return result.success && result.data?.length
			? (result.data[0] as RoleRecord)
			: null;
	}

	/** Set any of owner, summary and open; the role row must already exist (syncRole) */
	async updateRecord(
		roleId: string,
		changes: Partial<Pick<RoleRecord, "owner_id" | "summary" | "open">>,
	): Promise<void> {
		const entries = Object.entries(changes).filter(
			([, value]) => value !== undefined,
		);
		if (entries.length === 0) return;
		const sets = entries.map(([column], i) => `${column} = $${i + 2}`);
		const result = await this.db.query(
			`UPDATE roles SET ${sets.join(", ")}, updated_at = NOW() WHERE id = $1`,
			[roleId, ...entries.map(([, value]) => value)],
		);
		if (!result.success) throw new Error(result.error);
	}

	/**
	 * A role made in server settings belongs to whoever made it. Roles the bot creates
	 * get their owner from the command, so they are synced without one here.
	 */
	private async handleRoleCreate(role: Role): Promise<void> {
		let ownerId: string | null = this.fallbackOwnerId ?? null;
		try {
			const logs = await role.guild.fetchAuditLogs({
				type: AuditLogEvent.RoleCreate,
				limit: 10,
			});
			const executorId = logs.entries.find(
				(entry) => entry.targetId === role.id,
			)?.executorId;
			if (executorId === this.client.user?.id) ownerId = null;
			else if (executorId) ownerId = executorId;
		} catch (error) {
			console.error(
				"🔸 RoleService: could not read the audit log for a new role:",
				error,
			);
		}
		await this.syncRole(role, ownerId);
	}

	/** Add or remove the member, after the same checks as /role join and /role leave */
	async selfAssign(
		member: GuildMember,
		role: Role,
		action: "join" | "leave",
	): Promise<{ ok: boolean; message: string }> {
		const record = await this.getRecord(role.id);
		const blocked = selfAssignBlock(role, record);
		if (blocked) return { ok: false, message: blocked };

		const has = member.roles.cache.has(role.id);
		if (action === "join") {
			if (has)
				return { ok: false, message: `You already have **${role.name}**.` };
			await member.roles.add(role, "Joined with /role");
			return { ok: true, message: `You joined **${role.name}**.` };
		}
		if (!has) return { ok: false, message: `You don't have **${role.name}**.` };
		await member.roles.remove(role, "Left with /role");
		return { ok: true, message: `You left **${role.name}**.` };
	}

	/** Join/Leave buttons on a role card: apply, then redraw the card for everyone */
	async handleButton(interaction: ButtonInteraction): Promise<void> {
		const [, action, roleId] = interaction.customId.split(":");
		const guild = interaction.guild;
		if (!guild || !roleId || (action !== "join" && action !== "leave")) return;

		const role = await guild.roles.fetch(roleId).catch(() => null);
		if (!role) {
			await interaction.reply({
				content: "That role no longer exists.",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		const member = await guild.members.fetch(interaction.user.id);
		const outcome = await this.selfAssign(member, role, action);
		if (!outcome.ok) {
			await interaction.reply({
				content: outcome.message,
				flags: MessageFlags.Ephemeral,
			});
			return;
		}
		await interaction.update(
			buildRoleCard(role, await this.getRecord(role.id)),
		);
		await interaction.followUp({
			content: outcome.message,
			flags: MessageFlags.Ephemeral,
		});
	}
}
