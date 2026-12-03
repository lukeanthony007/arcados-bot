import { getServerSummaryPreface } from "../../ai/context/serverSummary";
import type { CommunicationMode } from "../../ai/personas/modes";
import { buildSystemPrompt } from "../../ai/personas/systemPrompt";
import {
	type AIResponse,
	type ChatMessage,
	OmpRuntime,
} from "../../ai/runtime/OmpRuntime";
import type {
	PostgreSQLManager,
	UserPersonaData,
} from "../../database/PostgreSQLManager";
import { buildPersonaContext } from "../../features/user-personas/personaContext";
import { buildPersonaPrompt } from "../../features/user-personas/personaPrompt";
import { cleanChatReply } from "./cleanReply";
import { buildTurnUnderstanding } from "./turnUnderstanding";
import { animusContextShadow } from "../../features/animus/context-shadow";

/** Max prior messages sent along with a reply */
const MAX_HISTORY_MESSAGES = 10;

export interface ChatResponseRequest {
	db: PostgreSQLManager;
	guildId: string;
	userId: string;
	/** Display name of the person who sent the message */
	speakerName: string;
	channelId: string;
	messageId: string;
	/** User text with <@id> mentions intact so tools can extract ids */
	content: string;
	/** Explicit yin/yang mode from the user's message */
	communicationMode?: CommunicationMode | null;
	/** Active member persona replacing the default "sophia" persona */
	persona?: UserPersonaData;
	/** Prior turns of the session; omit for a fresh mention */
	history?: ChatMessage[];
	/** Recent channel, oldest first, with the triggering line marked */
	thread?: string;
	/** Author of the message this turn replies to, when it is a reply */
	replyToAuthorId?: string;
}

/** How a chat turn is answered. Appended last, so it overrides the persona on conduct. */
const CHAT_FORMAT = `You are in this channel. The recent thread is already in the prompt. Answer from it.

Reply only with the message you would send. Never narrate a lookup, a plan, or a tool call. Never write "I'll pull", "Checking", "Looking up", or tool syntax. If you need a tool, call it, then answer. The reply is only the answer.

Answer the person who addressed you, about the thing their message is about. If they replied to someone, that person is the subject. If several people are talking, do not answer a different thread. A bare mention means they are pointing at the replied-to message or the attachment. If neither exists, ask what they want in one line. Never answer a bare mention with a greeting.

Session history, if present, is earlier turns with you. The channel thread is what everyone just said. If they disagree, the thread wins.

Speak like someone in the room. Banter, a jab, a yes or no: one or two lines. A question about a person or a dynamic is not banter. Answer it in a few sentences from the specific texture in the understanding block: who reaches, who holds back, what they actually do together, what is recent, what is one-sided. Do not recite the block. Do not flatten it to a closeness label. No headers, no "bottom line". Mention someone only to address them, written as <@id>. Never write a bare id, and never start the reply with a "Name (<@id>):" label.

Tools are for what the understanding block and the thread do not cover: someone who is not in this turn, an old message, the shape of the whole server. Call the tool, then answer the same way. Do not call a tool to re-read this channel. Do not invent a history that is not in the block, the thread, or a tool result.

Never quote percentages, scores, strengths, reply counts, or "X% of their traffic". The words are the answer: close, regular, occasional, one-sided, gone.

You are not a moderator. You cannot ban, mute, or kick. Say so in one line.
You do not have voice-channel hours. Say so in one line. Do not go looking.
Do not diagnose anyone (autism, illness, ethnicity, sexuality). If asked, say you cannot tell from chat.
Do not co-sign a pile-on about someone's job, family, body, sex, or grief. Be sharp about what they just did in the channel. If the room names grief, stop. One plain line, no eulogy.
Do not invent facts the thread and the tools do not support. If you do not know, say so.`;

/**
 * Generate a chat reply (bot mention or reply continuation) with the full tool catalog and
 * web search. The server summary frames the first turn only.
 */
export async function generateChatResponse(
	req: ChatResponseRequest,
): Promise<AIResponse> {
	// ARIYA_CONTEXT=shadow: ask the Animus Home for this turn's context beside the real read, off this path; the answer is only measured.
	animusContextShadow.observe({
		speakerId: req.userId,
		content: req.content,
		replyToAuthorId: req.replyToAuthorId,
	});
	const history = req.history?.slice(-MAX_HISTORY_MESSAGES);
	const hasHistory = !!history?.length;
	const blocks: string[] = [];
	if (!hasHistory) {
		const preface = await getServerSummaryPreface(req.db, req.guildId);
		if (preface) blocks.push(preface);
	}
	if (req.persona) {
		const context = await buildPersonaContext(req.db, req.guildId, req.persona, {
			speakerId: req.userId,
			content: req.content,
		});
		if (context) blocks.push(context);
	} else {
		const understanding = await buildTurnUnderstanding(req.db, req.guildId, {
			speakerId: req.userId,
			content: req.content,
			replyToAuthorId: req.replyToAuthorId,
		});
		if (understanding) blocks.push(understanding);
	}
	if (req.thread) blocks.push(req.thread);
	blocks.push(`${req.speakerName} (<@${req.userId}>): ${req.content}`);
	const prompt = blocks.join("\n\n");

	const response = await OmpRuntime.get().generate({
		systemPrompt: buildSystemPrompt({
			persona: "sophia",
			personaText: req.persona ? buildPersonaPrompt(req.persona) : undefined,
			communicationMode: req.communicationMode,
			methodPrompt: CHAT_FORMAT,
		}),
		prompt,
		history: hasHistory ? history : undefined,
		tools: {
			context: {
				guildId: req.guildId,
				userId: req.userId,
				db: req.db,
				channelId: req.channelId,
				messageId: req.messageId,
			},
			webSearch: true,
		},
		label: hasHistory ? "chat.reply" : "chat.mention",
	});
	if (!response.success) return response;
	// Models sometimes copy the turn label ("Lucas (<@123…>): …") onto the reply
	const label = new RegExp(
		`^${escapeRegExp(req.speakerName)}\\s*\\(<@!?${req.userId}>\\)\\s*:?\\s*`,
	);
	const content = cleanChatReply(
		response.content
			.replace(label, "")
			// …or write "@123…" instead of Discord's "<@123…>" mention syntax
			.replace(/(?<![<\w])@!?(\d{17,20})\b/g, "<@$1>"),
	);
	if (content.length !== response.content.trim().length) {
		console.log(
			`[chat] cleaned reply (${response.content.length} -> ${content.length})`,
		);
	}
	return { ...response, content };
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
