/**
 * Sync the guild's roles and open the plain ones for self-assignment.
 *
 * Opens every role that grants no permissions, isn't managed and sits below the bot,
 * except the names passed with --closed. Roles that are already open stay open.
 * Every role without an owner goes to BOT_OWNER_ID.
 *
 *   bun run src/features/roles/scripts/open-roles.ts --closed "blacklist, alt" [--dry-run]
 */

import { Client, Events, GatewayIntentBits } from "discord.js";
import { config } from "../../../config";
import { PostgreSQLManager } from "../../../database/PostgreSQLManager";
import { RoleService } from "../RoleService";
import { openBlock } from "../rolePolicy";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const closedArg = args[args.indexOf("--closed") + 1];
const closed = new Set(
	(args.includes("--closed") && closedArg ? closedArg : "")
		.split(",")
		.map((name) => name.trim().toLowerCase())
		.filter(Boolean),
);

if (!config.guildId) {
	console.error("❌ GUILD_ID is not set");
	process.exit(1);
}

const db = new PostgreSQLManager();
if (!(await db.connect())) {
	console.error("❌ Database not connected");
	process.exit(1);
}

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const { promise: ready, resolve } = Promise.withResolvers<unknown>();
client.once(Events.ClientReady, resolve);
await client.login(config.botToken);
await ready;

try {
	const guild = await client.guilds.fetch(config.guildId);
	const service = new RoleService(client, db, config.botOwnerId);
	await service.syncGuild(guild);
	console.log(
		`🔹 Synced ${guild.roles.cache.size} roles; ownerless roles now belong to ${config.botOwnerId}`,
	);

	const toOpen = [...guild.roles.cache.values()]
		.filter(
			(role) =>
				role.permissions.bitfield === 0n &&
				openBlock(role) === null &&
				!closed.has(role.name.toLowerCase()),
		)
		.sort((a, b) => b.position - a.position);

	for (const role of toOpen) {
		if (!dryRun) await service.updateRecord(role.id, { open: true });
		console.log(`${dryRun ? "would open" : "opened"}: ${role.name}`);
	}
	console.log(`🔹 ${toOpen.length} roles ${dryRun ? "would be open" : "open"}`);
} finally {
	await client.destroy();
	await db.disconnect();
}
