/**
 * Last line of defense before a chat reply hits Discord.
 * The model sometimes narrates the lookup, then glues the answer on, or emits
 * tool-call markup as text. Neither belongs in the channel.
 */

const TOOL_BLOCK = /<\|tool_call_begin\|>[\s\S]*?<\|tool_call_end\|>/gi;
const TOOL_TOKEN = /<\|[a-z0-9_]+\|>/gi;

/** A sentence the model wrote to itself, not to the room. */
function isProcess(sentence: string): boolean {
	const s = sentence.trim();
	if (
		/^(Checking|Looking up|Pulling|Grabbing|Need the|Claim needs|Search is muddy|She's answering|Lucas wants)\b/i.test(
			s,
		)
	) {
		return true;
	}
	if (/^I(?:'ll| will) (?:pull|check|look|grab|see|get|find)\b/i.test(s)) return true;
	if (/^Let me (?:pull|check|look|grab|see|get|find)\b/i.test(s)) return true;
	if (/^Got it\b/i.test(s) && /\b(check|pull|look)/i.test(s)) return true;
	return false;
}

/** Up to the first sentence end, including a period glued to the next sentence ("answering.No"). */
function firstSentence(text: string): string | null {
	const match = text.match(/^[\s\S]*?[.!?…](?=\s|[A-Z"“]|$)/);
	return match ? match[0] : null;
}

function stripProcessPrefix(text: string): string {
	let rest = text;
	for (let i = 0; i < 4; i++) {
		const sentence = firstSentence(rest);
		if (!sentence || !isProcess(sentence)) break;
		rest = rest.slice(sentence.length).replace(/^\s+/, "");
	}
	return rest;
}

/** Drop tool-call leaks and a leading lookup narration. Returns "" when nothing addressable remains. */
export function cleanChatReply(raw: string): string {
	const stripped = raw.replace(TOOL_BLOCK, "").replace(TOOL_TOKEN, "").trim();
	if (!stripped) return "";
	if (/^\s*[\[{]/.test(stripped) && /"toolName"|"name"\s*:/.test(stripped)) return "";
	return stripProcessPrefix(stripped).trim();
}
