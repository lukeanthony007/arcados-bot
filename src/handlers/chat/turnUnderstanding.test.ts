import { describe, expect, test } from "bun:test";
import {
	peopleInTurn,
	renderTurnUnderstanding,
	type PairRead,
	type PersonRead,
} from "./turnUnderstanding";

const members = [
	{ user_id: "773561252907581481", name: "Svetlana", aliases: ["Svetlana", "Lana"] },
	{ user_id: "354823920010002432", name: "Kelsszz", aliases: ["Kelsszz", "kelsss"] },
	{ user_id: "886340655671046176", name: "Johnny Palmer", aliases: ["Johnny Palmer", "Johnny"] },
];

describe("peopleInTurn", () => {
	test("keeps the speaker, a mention, and a named person, in that order", () => {
		expect(
			peopleInTurn(members, {
				speakerId: "773561252907581481",
				content: "what's my dynamic with <@354823920010002432> and johnny",
			}),
		).toEqual([
			"773561252907581481",
			"354823920010002432",
			"886340655671046176",
		]);
	});

	test("includes the reply target and skips a bot mention that is not a member", () => {
		expect(
			peopleInTurn(members, {
				speakerId: "773561252907581481",
				content: "<@1290873223944343714> what about him",
				replyToAuthorId: "886340655671046176",
			}),
		).toEqual(["773561252907581481", "886340655671046176"]);
	});
});

describe("renderTurnUnderstanding", () => {
	test("keeps the dynamic and the notes, and does not invent a score", () => {
		const speaker: PersonRead = {
			id: "s",
			name: "Svetlana",
			identity: "Core of the late room.",
			connections: ["Johnny Palmer (<@j>): very close"],
		};
		const other: PersonRead = {
			id: "k",
			name: "Kelsszz",
			identity: "Shows up in the pile, not as a duo.",
		};
		const pair: PairRead = {
			left: "Svetlana",
			right: "Kelsszz",
			closeness: "occasional",
			dynamic: "Group-shaped. Kelz reaches more than Svetlana answers.",
			notes: ["Nov 2 Kelsszz → Svetlana [teasing] missed you in vc"],
		};
		const text = renderTurnUnderstanding(speaker, [other], [pair]);
		expect(text).toContain("Group-shaped. Kelz reaches more than Svetlana answers.");
		expect(text).toContain("missed you in vc");
		expect(text).toContain("very close");
		expect(text).not.toContain("%");
		expect(text).not.toContain("strength");
	});
});
