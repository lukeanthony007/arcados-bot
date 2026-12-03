import { describe, expect, test } from "bun:test";
import {
	appendAssistantTurnAndTrackMessage, appendUserTurn, dropUserFromSessions, getSessionHistory, startSession,
} from "./ChatSessionManager";

const bot = (id: string) => ({ id, channelId: "c1" }) as never;

function session(first: string) {
	const id = startSession({ initialBotMessage: bot(first), userId: "starter", initialUserMessage: "starter: first words", initialAssistantMessage: "reply to starter" });
	appendUserTurn(id, "other: second words", "other");
	appendAssistantTurnAndTrackMessage(id, bot(`${first}-2`), "reply to other");
	return id;
}

describe("chat session history", () => {
	test("a member who opted out has their turns, and the replies to them, left out of the model's history", () => {
		const id = session("s-filter");
		const history = getSessionHistory(id, new Set(["other"]));
		expect(history.map(turn => turn.content)).toEqual(["starter: first words", "reply to starter"]);
		expect(getSessionHistory(id).length).toBe(4);
	});

	test("opting out drops the user's turns from live sessions for good", () => {
		const id = session("s-drop");
		dropUserFromSessions("other");
		expect(getSessionHistory(id).map(turn => turn.content)).toEqual(["starter: first words", "reply to starter"]);
	});
});
