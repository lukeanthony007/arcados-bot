/**
 * The role card: summary, owner, members and Join/Leave buttons.
 * Discord facts (name, color, members) are read live from the role; owner, summary
 * and the open flag come from the bot's `roles` row.
 */

import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	EmbedBuilder,
} from "discord.js";
import type { Role } from "discord.js";
import { openBlock } from "./rolePolicy";
import type { RoleRecord } from "./rolePolicy";

const MEMBERS_SHOWN = 40;

export function buildRoleCard(role: Role, record: RoleRecord | null) {
	const members = [...role.members.values()].sort((a, b) =>
		a.displayName.localeCompare(b.displayName),
	);
	const shown = members
		.slice(0, MEMBERS_SHOWN)
		.map((member) => `<@${member.id}>`)
		.join(", ");
	const more =
		members.length > MEMBERS_SHOWN
			? ` and ${members.length - MEMBERS_SHOWN} more`
			: "";

	const open = Boolean(record?.open) && openBlock(role) === null;
	const traits = [
		open ? "Anyone can join" : "Closed",
		role.hoist ? "Shown separately" : null,
		role.mentionable ? "Mentionable" : null,
	].filter(Boolean);

	const embed = new EmbedBuilder()
		.setTitle(role.name)
		.setDescription(record?.summary || "*No summary yet.*")
		.addFields(
			{
				name: "Owner",
				value: record?.owner_id ? `<@${record.owner_id}>` : "Nobody",
				inline: true,
			},
			{ name: "Members", value: String(members.length), inline: true },
			{ name: "Access", value: traits.join(" · "), inline: true },
			{
				name: "Who's in it",
				value: members.length ? `${shown}${more}` : "Nobody yet.",
			},
		)
		.setFooter({
			text: `Created ${role.createdAt.toLocaleDateString("en-US", { dateStyle: "medium" })}`,
		});
	if (role.colors.primaryColor) embed.setColor(role.colors.primaryColor);

	const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
		new ButtonBuilder()
			.setCustomId(`role:join:${role.id}`)
			.setLabel("Join")
			.setStyle(ButtonStyle.Success)
			.setDisabled(!open),
		new ButtonBuilder()
			.setCustomId(`role:leave:${role.id}`)
			.setLabel("Leave")
			.setStyle(ButtonStyle.Secondary)
			.setDisabled(!open),
	);

	return { embeds: [embed], components: [buttons] };
}
