import { describe, expect, test } from "bun:test";
import { formatChannelThread, type ThreadLine, withholdOptedOutLines, WITHHELD_LINE_TEXT } from "./channelThread";

const at = (minute: number) => new Date(Date.UTC(2026, 10, 15, 6, minute));

function line(partial: Partial<ThreadLine> & Pick<ThreadLine, "id" | "authorName">): ThreadLine {
	return {
		at: at(0),
		authorId: "1",
		content: "",
		...partial,
	};
}

describe("formatChannelThread", () => {
	test("marks the message being answered and names the reply target", () => {
		const text = formatChannelThread(
			[
				line({
					id: "a",
					at: at(5),
					authorId: "354",
					authorName: "Lucas",
					content: "easy there, his dog just died",
				}),
				line({
					id: "b",
					at: at(6),
					authorId: "773",
					authorName: "Svetlana",
					content: "yeah, didn't you read his blog?",
					replyToId: "a",
				}),
			],
			"b",
		);
		expect(text).toContain(">> [1:06 AM] Svetlana (<@773>) replying to Lucas: yeah, didn't you read his blog?");
		expect(text).toContain("   [1:05 AM] Lucas (<@354>): easy there, his dog just died");
		expect(text.startsWith("Recent channel")).toBe(true);
	});

	test("keeps an attachment and an empty ping visible", () => {
		const text = formatChannelThread(
			[
				line({
					id: "img",
					at: at(0),
					authorId: "886",
					authorName: "Johnny Palmer",
					content: "",
					attachments: ["image clown.png"],
				}),
			],
			"img",
		);
		expect(text).toContain("(no text)");
		expect(text).toContain("[attached: image clown.png]");
	});
});

describe("withholdOptedOutLines", () => {
	const lines = [
		line({ id: "a", at: at(1), authorId: "354", authorName: "Lucas", content: "private words", attachments: ["pic.png"] }),
		line({ id: "b", at: at(2), authorId: "773", authorName: "Svetlana", content: "replying", replyToId: "a" }),
		line({ id: "c", at: at(3), authorId: "354", authorName: "Lucas", content: "the question to the bot" }),
	];

	test("takes the words and attachments of an opted-out author out of the thread but keeps the line and its place", () => {
		const out = withholdOptedOutLines(lines, new Set(["354"]), "b");
		expect(out.map((one) => one.id)).toEqual(["a", "b", "c"]);
		expect(out[0]!.content).toBe(WITHHELD_LINE_TEXT);
		expect(out[0]!.attachments).toBeUndefined();
		expect(out[1]!.content).toBe("replying");
		expect(formatChannelThread(out, "b")).not.toContain("private words");
		expect(formatChannelThread(out, "b")).toContain("Svetlana (<@773>) replying to Lucas");
	});

	test("keeps the line being answered even when its author opted out: they are talking to the bot", () => {
		const out = withholdOptedOutLines(lines, new Set(["354"]), "c");
		expect(out[2]!.content).toBe("the question to the bot");
	});

	test("changes nothing when nobody opted out", () => {
		expect(withholdOptedOutLines(lines, new Set(), "c")).toBe(lines);
	});
});
