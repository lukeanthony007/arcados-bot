import { describe, expect, test } from "bun:test";
import { formatChannelThread, type ThreadLine } from "./channelThread";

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
