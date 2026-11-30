import { MessageFlags, SlashCommandBuilder } from "discord.js";
import type {
	ChatInputCommandInteraction,
	Guild,
	GuildMember,
	Role,
	RoleEditOptions,
} from "discord.js";
import type { Command } from "../../../types";
import type { RoleService } from "../RoleService";
import { buildRoleCard } from "../roleCard";
import { manageBlock, openBlock, parseColor } from "../rolePolicy";

interface BotClient {
	roleService?: RoleService;
}

const COLOR_HELP = "Hex like #ff8800, a name like 'dark purple', or 'none'";

export const roleCommand: Command = {
	data: new SlashCommandBuilder()
		.setName("role")
		.setDescription("Create, join and manage server roles")
		.addSubcommand((sub) =>
			sub
				.setName("status")
				.setDescription("Show a role's summary, owner and members")
				.addRoleOption((opt) =>
					opt.setName("role").setDescription("Role").setRequired(true),
				),
		)
		.addSubcommand((sub) =>
			sub
				.setName("join")
				.setDescription("Give yourself an open role")
				.addRoleOption((opt) =>
					opt.setName("role").setDescription("Role").setRequired(true),
				),
		)
		.addSubcommand((sub) =>
			sub
				.setName("leave")
				.setDescription("Remove an open role from yourself")
				.addRoleOption((opt) =>
					opt.setName("role").setDescription("Role").setRequired(true),
				),
		)
		.addSubcommand((sub) =>
			sub
				.setName("create")
				.setDescription("Create a role you own")
				.addStringOption((opt) =>
					opt
						.setName("name")
						.setDescription("Role name")
						.setRequired(true)
						.setMaxLength(100),
				)
				.addStringOption((opt) =>
					opt.setName("color").setDescription(COLOR_HELP),
				)
				.addStringOption((opt) =>
					opt
						.setName("summary")
						.setDescription("What the role is for")
						.setMaxLength(1000),
				)
				.addBooleanOption((opt) =>
					opt
						.setName("open")
						.setDescription("Let anyone join and leave it (default: yes)"),
				)
				.addBooleanOption((opt) =>
					opt
						.setName("hoist")
						.setDescription("Show members separately in the member list"),
				)
				.addBooleanOption((opt) =>
					opt
						.setName("mentionable")
						.setDescription("Let anyone @mention the role"),
				),
		)
		.addSubcommand((sub) =>
			sub
				.setName("edit")
				.setDescription("Change a role you own (mods and admins: any role)")
				.addRoleOption((opt) =>
					opt.setName("role").setDescription("Role").setRequired(true),
				)
				.addStringOption((opt) =>
					opt.setName("name").setDescription("New name").setMaxLength(100),
				)
				.addStringOption((opt) =>
					opt.setName("color").setDescription(COLOR_HELP),
				)
				.addStringOption((opt) =>
					opt
						.setName("summary")
						.setDescription("What the role is for ('none' clears it)")
						.setMaxLength(1000),
				)
				.addBooleanOption((opt) =>
					opt.setName("open").setDescription("Let anyone join and leave it"),
				)
				.addBooleanOption((opt) =>
					opt
						.setName("hoist")
						.setDescription("Show members separately in the member list"),
				)
				.addBooleanOption((opt) =>
					opt
						.setName("mentionable")
						.setDescription("Let anyone @mention the role"),
				)
				.addUserOption((opt) =>
					opt.setName("owner").setDescription("Hand the role to someone else"),
				),
		)
		.addSubcommand((sub) =>
			sub
				.setName("delete")
				.setDescription("Delete a role you own (mods and admins: any role)")
				.addRoleOption((opt) =>
					opt.setName("role").setDescription("Role").setRequired(true),
				),
		),

	async execute(interaction: ChatInputCommandInteraction) {
		const guild = interaction.guild;
		if (!guild) {
			await interaction.reply({
				content: "Roles only work in servers.",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		const service = (interaction.client as BotClient).roleService;
		if (!service?.isAvailable()) {
			await interaction.reply({
				content: "Roles need the database, which isn't connected right now.",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		const member = await guild.members.fetch(interaction.user.id);
		const subcommand = interaction.options.getSubcommand();
		if (subcommand === "create") {
			await createRole(interaction, service, guild, member);
			return;
		}

		const role = await guild.roles.fetch(
			interaction.options.getRole("role", true).id,
		);
		if (!role) {
			await reject(interaction, "That role no longer exists.");
			return;
		}

		if (subcommand === "status") {
			await interaction.reply(
				buildRoleCard(role, await service.getRecord(role.id)),
			);
		} else if (subcommand === "join" || subcommand === "leave") {
			const outcome = await service.selfAssign(member, role, subcommand);
			await interaction.reply({
				content: outcome.message,
				flags: MessageFlags.Ephemeral,
			});
		} else if (subcommand === "edit") {
			await editRole(interaction, service, member, role);
		} else {
			await deleteRole(interaction, service, member, role);
		}
	},
};

async function reject(
	interaction: ChatInputCommandInteraction,
	content: string,
): Promise<void> {
	await interaction.reply({ content, flags: MessageFlags.Ephemeral });
}

async function createRole(
	interaction: ChatInputCommandInteraction,
	service: RoleService,
	guild: Guild,
	member: GuildMember,
): Promise<void> {
	const name = interaction.options.getString("name", true).trim();
	const colorText = interaction.options.getString("color");
	const color = colorText === null ? 0 : parseColor(colorText);
	if (color === null) {
		await reject(
			interaction,
			`I can't read the color "${colorText}". ${COLOR_HELP}.`,
		);
		return;
	}
	const taken = guild.roles.cache.find(
		(r) => r.name.toLowerCase() === name.toLowerCase(),
	);
	if (taken) {
		await reject(
			interaction,
			`**${taken.name}** already exists; try \`/role status\` or \`/role join\`.`,
		);
		return;
	}

	await interaction.deferReply();
	const role = await guild.roles.create({
		name,
		colors: { primaryColor: color },
		hoist: interaction.options.getBoolean("hoist") ?? false,
		mentionable: interaction.options.getBoolean("mentionable") ?? false,
		permissions: [],
		reason: `Created by ${member.user.username} with /role create`,
	});
	await service.syncRole(role);
	await service.updateRecord(role.id, {
		owner_id: member.id,
		summary: interaction.options.getString("summary")?.trim() || null,
		open: interaction.options.getBoolean("open") ?? true,
	});
	await interaction.editReply(
		buildRoleCard(role, await service.getRecord(role.id)),
	);
}

async function editRole(
	interaction: ChatInputCommandInteraction,
	service: RoleService,
	member: GuildMember,
	role: Role,
): Promise<void> {
	const record = await service.getRecord(role.id);
	const blocked = manageBlock(member, role, record);
	if (blocked) {
		await reject(interaction, blocked);
		return;
	}

	const discordChanges: RoleEditOptions = {};
	const name = interaction.options.getString("name")?.trim();
	if (name) discordChanges.name = name;
	const colorText = interaction.options.getString("color");
	if (colorText !== null) {
		const color = parseColor(colorText);
		if (color === null) {
			await reject(
				interaction,
				`I can't read the color "${colorText}". ${COLOR_HELP}.`,
			);
			return;
		}
		discordChanges.colors = { primaryColor: color };
	}
	const hoist = interaction.options.getBoolean("hoist");
	if (hoist !== null) discordChanges.hoist = hoist;
	const mentionable = interaction.options.getBoolean("mentionable");
	if (mentionable !== null) discordChanges.mentionable = mentionable;

	const open = interaction.options.getBoolean("open") ?? undefined;
	if (open) {
		const notOpenable = openBlock(role);
		if (notOpenable) {
			await reject(
				interaction,
				`${notOpenable} It can't be opened for self-assignment.`,
			);
			return;
		}
	}
	const summaryText = interaction.options.getString("summary")?.trim();
	const summary =
		summaryText === undefined
			? undefined
			: summaryText.toLowerCase() === "none"
				? null
				: summaryText;
	const owner = interaction.options.getUser("owner");
	if (owner?.bot) {
		await reject(interaction, "Bots can't own roles.");
		return;
	}

	if (
		Object.keys(discordChanges).length === 0 &&
		open === undefined &&
		summary === undefined &&
		!owner
	) {
		await reject(interaction, "Nothing to change; pick at least one option.");
		return;
	}

	await interaction.deferReply();
	const updated =
		Object.keys(discordChanges).length > 0
			? await role.edit({
					...discordChanges,
					reason: `Edited by ${member.user.username} with /role edit`,
				})
			: role;
	await service.syncRole(updated);
	await service.updateRecord(role.id, { owner_id: owner?.id, summary, open });
	await interaction.editReply(
		buildRoleCard(updated, await service.getRecord(role.id)),
	);
}

async function deleteRole(
	interaction: ChatInputCommandInteraction,
	service: RoleService,
	member: GuildMember,
	role: Role,
): Promise<void> {
	const blocked = manageBlock(member, role, await service.getRecord(role.id));
	if (blocked) {
		await reject(interaction, blocked);
		return;
	}
	await role.delete(`Deleted by ${member.user.username} with /role delete`);
	await service.markDeleted(role.id);
	await interaction.reply({
		content: `Deleted **${role.name}**.`,
		allowedMentions: { parse: [] },
	});
}
