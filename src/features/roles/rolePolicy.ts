/**
 * Who may change a role and who may give it to themselves.
 *
 * Owners, mods (Manage Roles above the role) and admins can change a role, the way
 * channel owners and mods can change a channel. Self-assignment is limited to roles
 * marked open that grant no moderation power, so nobody can join MOD or leave a
 * punishment role.
 */

import { Colors, PermissionFlagsBits } from "discord.js";
import type { GuildMember, Role } from "discord.js";

/** A role holding any of these is a staff role: only mods may change it, nobody self-assigns it */
const ELEVATED_PERMISSIONS = [
	PermissionFlagsBits.Administrator,
	PermissionFlagsBits.ManageGuild,
	PermissionFlagsBits.ManageRoles,
	PermissionFlagsBits.ManageChannels,
	PermissionFlagsBits.ManageWebhooks,
	PermissionFlagsBits.ManageGuildExpressions,
	PermissionFlagsBits.ManageEvents,
	PermissionFlagsBits.ManageMessages,
	PermissionFlagsBits.ManageThreads,
	PermissionFlagsBits.ManageNicknames,
	PermissionFlagsBits.KickMembers,
	PermissionFlagsBits.BanMembers,
	PermissionFlagsBits.ModerateMembers,
	PermissionFlagsBits.MuteMembers,
	PermissionFlagsBits.DeafenMembers,
	PermissionFlagsBits.MoveMembers,
	PermissionFlagsBits.MentionEveryone,
	PermissionFlagsBits.ViewAuditLog,
];

export interface RoleRecord {
	id: string;
	guild_id: string;
	owner_id: string | null;
	summary: string | null;
	open: boolean;
}

export function isElevated(role: Role): boolean {
	return role.permissions.any(ELEVATED_PERMISSIONS);
}

/** Roles that only Discord or an integration controls */
function isSystemRole(role: Role): boolean {
	return role.managed || role.id === role.guild.id;
}

export function isMod(member: GuildMember, role: Role): boolean {
	if (member.id === member.guild.ownerId) return true;
	return (
		member.permissions.has(PermissionFlagsBits.ManageRoles) &&
		member.roles.highest.comparePositionTo(role) > 0
	);
}

/** Why `member` can't change or delete `role`, or null when they can */
export function manageBlock(
	member: GuildMember,
	role: Role,
	record: RoleRecord | null,
): string | null {
	if (isSystemRole(role))
		return `**${role.name}** is managed by Discord or an integration.`;
	if (!role.editable)
		return `**${role.name}** is above my highest role, so I can't change it.`;
	if (isMod(member, role)) return null;
	if (record?.owner_id === member.id) {
		return isElevated(role)
			? `**${role.name}** carries moderation permissions; only mods can change it.`
			: null;
	}
	const owner = record?.owner_id ? `<@${record.owner_id}>` : "its owner";
	return `Only ${owner}, mods and admins can change **${role.name}**.`;
}

/** Why `role` can't be opened for self-assignment, or null when it can */
export function openBlock(role: Role): string | null {
	if (isSystemRole(role))
		return `**${role.name}** is managed by Discord or an integration.`;
	if (!role.editable) return `**${role.name}** is above my highest role.`;
	if (isElevated(role))
		return `**${role.name}** carries moderation permissions.`;
	return null;
}

/** Why a member can't join or leave `role` themselves, or null when they can */
export function selfAssignBlock(
	role: Role,
	record: RoleRecord | null,
): string | null {
	if (!record?.open)
		return `**${role.name}** is closed; ask its owner or a mod.`;
	return openBlock(role);
}

const COLOR_NAMES = new Map(
	Object.entries(Colors).map(([name, value]) => [name.toLowerCase(), value]),
);

/** "#ff8800", "ff8800", a Discord color name ("dark purple") or "none"; null when unreadable */
export function parseColor(input: string): number | null {
	const text = input.trim().toLowerCase();
	if (text === "none" || text === "default") return 0;
	const hex = text.match(/^#?([0-9a-f]{6}|[0-9a-f]{3})$/)?.[1];
	if (hex) {
		const digits = hex.length === 3 ? [...hex].map((d) => d + d).join("") : hex;
		return Number.parseInt(digits, 16);
	}
	return COLOR_NAMES.get(text.replace(/[\s_-]/g, "")) ?? null;
}
