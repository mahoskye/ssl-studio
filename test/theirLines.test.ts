// The person's corrections in a file the agent works in stay as they are for the rest of its turn (ADR 0094).
import { describe, expect, test } from "bun:test";
import { stretches, theirLines } from "../src/view/agent/theirLines";

const P = "/ws/src/CertText.ssl";
const WROTE = ["/* head;", "", "Author....... :", "Date......... : 2027-11-08", ":IF nOld > 0;", '\toText:Add("Replaces " + LimsString(nOld));', ":ENDIF;", ":IF bGone;", "\tx := 1;", ":ENDIF;"].join("\n");
const put = (text: string, from: string, to: string) => {
	expect(text.split(from).length).toBe(2);
	return text.replace(from, to);
};
const after = (theirs: string) => {
	const hand = theirLines();
	hand.left(P, WROTE);
	hand.found(P, theirs);
	return hand;
};

describe("what the person changes while the agent works", () => {
	const RIGHT = put(WROTE, "LimsString(nOld)", "LimsString(VersionOf(nOld))");

	test("a line they corrected is not put back, whatever the agent changes beside it", () => {
		const hand = after(RIGHT);
		expect(hand.refusal(P, RIGHT, WROTE)).toContain("VersionOf(nOld)");
		expect(hand.refusal(P, RIGHT, put(RIGHT, "VersionOf(nOld)", "NumberOf(nOld)"))).toContain("Not changed");
		// The rest of the file is the agent's to change, and what it only lays out anew is the same.
		expect(hand.refusal(P, RIGHT, put(RIGHT, "x := 1;", "x := 2;"))).toBeNull();
		expect(hand.refusal(P, RIGHT, put(RIGHT, '"Replaces " + LimsString', '"Replaces "\n\t          + LimsString'))).toBeNull();
		expect(hand.said(P, RIGHT)).toContain("Leave these as they are");
	});

	test("lines they took out do not come back, and others like them may come", () => {
		const less = put(WROTE, "\nAuthor....... :\nDate......... : 2027-11-08", "");
		const hand = after(less);
		expect(hand.refusal(P, less, WROTE)).toContain("Author.......");
		expect(hand.said(P, less)).toContain("Taken out by the user");
		// A block of theirs that went: another one has some of its lines too.
		const none = put(WROTE, "\n:IF bGone;\n\tx := 1;\n:ENDIF;", "");
		expect(after(none).refusal(P, none, `${none}\n:IF bOther;\n\ty := 1;\n:ENDIF;`)).toBeNull();
		expect(after(none).refusal(P, none, WROTE)).toContain("x := 1;");
	});

	test("their layout alone is no change of theirs, nor is anything before the agent saw the file", () => {
		const laid = put(WROTE, 'oText:Add("Replaces " + LimsString(nOld));', 'oText:Add("Replaces "\n\t          + LimsString(nOld));');
		expect(after(laid).refusal(P, laid, WROTE)).toBeNull();
		expect(after(laid).said(P, laid)).toBe("");
		const hand = theirLines();
		hand.found(P, WROTE);
		expect(hand.refusal(P, WROTE, "")).toBeNull();
	});

	test("what they took back themselves binds nobody, and their lines hold over several edits of the agent", () => {
		const hand = after(RIGHT);
		const more = put(RIGHT, "x := 1;", "x := 2;");
		hand.left(P, more);
		hand.found(P, more);
		expect(hand.refusal(P, more, put(more, "LimsString(VersionOf(nOld))", "LimsString(nOld)"))).toContain("Not changed");
		const taken = put(more, "LimsString(VersionOf(nOld))", "LimsString(nOld)");
		hand.found(P, taken);
		expect(hand.refusal(P, taken, put(taken, "x := 2;", "x := 3;"))).toBeNull();
	});

	test("line ends make no difference, and each stretch that differs is found", () => {
		const windows = WROTE.replaceAll("\n", "\r\n");
		expect(after(windows).said(P, windows)).toBe("");
		expect(stretches(["a", "b", "c", "d"], ["a", "x", "c", "d", "e"])).toEqual([{ gone: ["b"], came: ["x"] }, { gone: [], came: ["e"] }]);
		expect(stretches(["a"], ["a"])).toEqual([]);
	});
});
