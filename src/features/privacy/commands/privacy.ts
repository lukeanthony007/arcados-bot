import { MessageFlags, SlashCommandBuilder } from "discord.js";
import type { ChatInputCommandInteraction } from "discord.js";
import type { Command } from "../../../types";
import { type MemberPrivacy, type PrivacyChoice, privacyReply } from "../memberPrivacy";

interface BotClient {
	memberPrivacy?: MemberPrivacy;
}

/** `/privacy optout|optin`: a member's switch for their own words, ephemeral. */
export const privacyCommand: Command = {
	data: new SlashCommandBuilder()
		.setName("privacy")
		.setDescription("Choose whether the bot may remember and use your messages")
		.addSubcommand((sub) =>
			sub.setName("optout").setDescription("Stop the bot using your messages for memory, profiles and personas"),
		)
		.addSubcommand((sub) =>
			sub.setName("optin").setDescription("Let the bot use your messages again"),
		),

	async execute(interaction: ChatInputCommandInteraction) {
		const privacy = (interaction.client as BotClient).memberPrivacy;
		if (!privacy) {
			await interaction.reply({
				content: "Privacy choices need the database, which isn't connected right now.",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}
		const choice = interaction.options.getSubcommand() as PrivacyChoice;
		const member = interaction.guildId
			? {
					guildId: interaction.guildId,
					username: interaction.user.username,
					displayName: interaction.user.displayName ?? interaction.user.username,
				}
			: undefined;
		const outcome = await privacy.apply(interaction.user.id, choice, member);
		await interaction.reply({ content: privacyReply(choice, outcome), flags: MessageFlags.Ephemeral });
	},
};
