/**
 * The recent channel, as the model should see it: who said what, who they were
 * answering, and which line is the one being replied to. Pure; the handler fills it
 * from Discord.
 */

export interface ThreadLine {
	id: string;
	at: Date;
	authorId: string;
	authorName: string;
	content: string;
	/** Set when this message replies to another */
	replyToId?: string | null;
	attachments?: string[];
}

/** What a line says in place of the words of a member who opted out. */
export const WITHHELD_LINE_TEXT = "(withheld: the author opted out of the bot's memory)";

/**
 * Replaces the words, and the attachments, of every line written by a member who opted out, except the line being answered (its author is
 * talking to the bot, so it is the turn itself). The line stays so the order and the reply targets of the others still read.
 */
export function withholdOptedOutLines(lines: ThreadLine[], optedOut: ReadonlySet<string>, answeringId: string): ThreadLine[] {
	if (optedOut.size === 0) return lines;
	return lines.map((line) =>
		optedOut.has(line.authorId) && line.id !== answeringId ? { ...line, content: WITHHELD_LINE_TEXT, attachments: undefined } : line,
	);
}

const CLIP = 400;
const ZONE = "America/New_York";

/**
 * Oldest first. The line whose id is `answeringId` is marked `>>`.
 * Reply targets that are also in `lines` are named; nothing is invented for ones that aren't.
 */
export function formatChannelThread(lines: ThreadLine[], answeringId: string): string {
	const byId = new Map(lines.map((line) => [line.id, line]));
	const body = [...lines]
		.sort((a, b) => a.at.getTime() - b.at.getTime() || (a.id < b.id ? -1 : 1))
		.map((line) => {
			const parent = line.replyToId ? byId.get(line.replyToId) : undefined;
			const reply = parent ? ` replying to ${parent.authorName}` : "";
			const attached = line.attachments?.length
				? ` [attached: ${line.attachments.join(", ")}]`
				: "";
			const flat = line.content.replace(/\s+/g, " ").trim();
			const text = (flat.length <= CLIP ? flat : `${flat.slice(0, CLIP - 1)}…`) || "(no text)";
			const parts = new Intl.DateTimeFormat("en-US", {
				hour: "numeric",
				minute: "2-digit",
				hour12: true,
				timeZone: ZONE,
			}).formatToParts(line.at);
			const hour = parts.find((part) => part.type === "hour")?.value ?? "";
			const minute = parts.find((part) => part.type === "minute")?.value ?? "";
			const dayPeriod = parts.find((part) => part.type === "dayPeriod")?.value ?? "";
			const mark = line.id === answeringId ? ">>" : "  ";
			return `${mark} [${hour}:${minute} ${dayPeriod}] ${line.authorName} (<@${line.authorId}>)${reply}: ${text}${attached}`;
		});
	return [
		"Recent channel, oldest first. The line marked >> is the message you are answering. Reply targets name the person that line was answering.",
		...body,
	].join("\n");
}
