import { describe, expect, test } from "bun:test";
import { cleanChatReply } from "./cleanReply";

describe("cleanChatReply", () => {
	test("drops a lookup sentence glued onto the answer", () => {
		expect(
			cleanChatReply(
				"Checking who that is and whether I even have ban powers before answering.No. I don't ban people, and I'm not starting.",
			),
		).toBe("No. I don't ban people, and I'm not starting.");
	});

	test("drops several process sentences, including a glued period", () => {
		expect(
			cleanChatReply(
				"I'll pull Svetlana's voice activity from the server data.Checking which tools actually track VC time.Don't have that. I track messages, not time in VC.",
			),
		).toBe("Don't have that. I track messages, not time in VC.");
	});

	test("drops the dog-check narration and keeps the stand-down", () => {
		expect(
			cleanChatReply(
				"Got it — checking the room context before I answer.Checking whether the dog thing is real or Lucas pulling a brake.Fair. Standing down.",
			),
		).toBe("Fair. Standing down.");
	});

	test("drops a raw tool-call dump", () => {
		const dump = `<|tool_call_begin|>[
  { "name": "CallDynamicTool", "arguments": { "toolName": "getLiveConversationContext" } }
]<|tool_call_end|>`;
		expect(cleanChatReply(dump)).toBe("");
	});

	test("leaves a real short reply alone", () => {
		expect(cleanChatReply("Noted.")).toBe("Noted.");
		expect(
			cleanChatReply(
				"Johnny — correct on two counts. AI, and not a person. Wrong on the third: the bullshit is optional.",
			),
		).toBe(
			"Johnny — correct on two counts. AI, and not a person. Wrong on the third: the bullshit is optional.",
		);
	});
});
