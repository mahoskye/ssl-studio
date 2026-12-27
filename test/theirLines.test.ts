// The person's corrections in a file the agent works in stay as they are for the rest of its turn (ADR 0094).
import { describe, expect, test } from "bun:test";
import { stretches, theirLines, withTheirs } from "../src/view/agent/theirLines";

const P = "/ws/src/CertText.ssl";
const WROTE = ["/* head;", "", "Author....... :", "Date......... : 2027-11-08", ":IF nOld > 0;", '\toText:Add("Replaces " + LimsString(nOld));', ":ENDIF;", ":IF bGone;", "\tx := 1;", ":ENDIF;"].join("\n");
const put = (text: string, from: string, to: string) => {
	expect(text.split(from).length).toBe(2);
	return text.replace(from, () => to);
};
const after = (theirs: string, wrote = WROTE) => {
	const hand = theirLines();
	hand.left(P, wrote);
	hand.found(P, theirs);
	return hand;
};

describe("what the person changes while the agent works", () => {
	const RIGHT = put(WROTE, "LimsString(nOld)", "LimsString(VersionOf(nOld))");

	test("a line they corrected is not put back, whatever the agent changes beside it", () => {
		const hand = after(RIGHT);
		expect(hand.refusal(P, WROTE)).toContain("VersionOf(nOld)");
		expect(hand.refusal(P, put(RIGHT, "VersionOf(nOld)", "NumberOf(nOld)"))).toContain("Not changed");
		// The rest of the file is the agent's to change, and what it only lays out anew is the same.
		expect(hand.refusal(P, put(RIGHT, "x := 1;", "x := 2;"))).toBeNull();
		expect(hand.refusal(P, put(RIGHT, '"Replaces " + LimsString', '"Replaces "\n\t          + LimsString'))).toBeNull();
		expect(hand.said(P)).toContain("Leave these as they are");
	});

	test("a line they made shorter is not made long again, nor one of theirs a comment", () => {
		const long = put(WROTE, "x := 1;", "x := 1; y := 2;");
		const hand = after(WROTE, long);
		expect(hand.refusal(P, long)).toContain("Your edit takes away what the user wrote:\n  x := 1;");
		expect(hand.refusal(P, put(WROTE, "\tx := 1;", "\t/* x := 1;"))).toContain("Not changed");
	});

	test("lines they took out do not come back, not one of them, and others like them may come", () => {
		const less = put(WROTE, "\nAuthor....... :\nDate......... : 2027-11-08", "");
		const hand = after(less);
		expect(hand.refusal(P, WROTE)).toContain("Author.......");
		expect(hand.refusal(P, put(less, ":IF nOld > 0;", "Date......... : 2027-11-08\n:IF nOld > 0;"))).toContain("Date.........");
		expect(hand.said(P)).toContain("Taken out by the user");
		// A block of theirs that went: another one in its place has some of its lines too.
		const none = put(WROTE, "\n:IF bGone;\n\tx := 1;\n:ENDIF;", "");
		expect(after(none).refusal(P, `${none}\n:IF bOther;\n\ty := 1;\n:ENDIF;`)).toBeNull();
		expect(after(none).refusal(P, WROTE)).toContain("x := 1;");
	});

	test("a line that reads like one they took out may come in another place", () => {
		const wrote = ":PROCEDURE One;\n\tx := 1;\n:RETURN x;\n:ENDPROC;\n\n:PROCEDURE Two;\n\ty := 2;\n:ENDPROC;";
		const less = put(wrote, "\n:RETURN x;", "");
		expect(after(less, wrote).refusal(P, put(less, "\ty := 2;", "\ty := 2;\n:RETURN x;"))).toBeNull();
		expect(after(less, wrote).refusal(P, wrote)).toContain(":RETURN x;");
	});

	test("the agent's own lines stay its own when they only move them in or to another place", () => {
		const inside = put(WROTE, "\tx := 1;", "\t:IF bMore;\n\t\tx := 1;\n\t:ENDIF;");
		const hand = after(inside);
		expect(hand.refusal(P, put(inside, "x := 1;", "x := 3;"))).toBeNull();
		expect(hand.refusal(P, put(inside, "\t:IF bMore;", "\t:IF bLess;"))).toContain(":IF bMore;");
		const moved = `${put(WROTE, '\toText:Add("Replaces " + LimsString(nOld));\n', "")}\noText:Add("Replaces " + LimsString(nOld));`;
		expect(after(moved).refusal(P, put(moved, "LimsString(nOld)", "LimsString(nNew)"))).toBeNull();
	});

	test("their layout alone is no change of theirs, nor is anything before the agent saw the file", () => {
		const laid = put(WROTE, 'oText:Add("Replaces " + LimsString(nOld));', 'oText:Add("Replaces "\n\t          + LimsString(nOld));');
		expect(after(laid).refusal(P, WROTE)).toBeNull();
		expect(after(laid).said(P)).toBe("");
		const hand = theirLines();
		hand.found(P, WROTE);
		expect(hand.refusal(P, "")).toBeNull();
	});

	test("what they took back themselves binds nobody, and their lines hold over several edits of the agent", () => {
		const hand = after(RIGHT);
		// The agent writes above and below, and the save puts their line in another layout.
		const more = put(put(RIGHT, "x := 1;", "x := 2;"), "/* head;", "/* head;\n/* more;").replace("LimsString(VersionOf(nOld))", "LimsString( VersionOf( nOld ) )");
		hand.left(P, more);
		hand.found(P, more);
		expect(hand.refusal(P, put(more, "LimsString( VersionOf( nOld ) )", "LimsString(nOld)"))).toContain("Not changed");
		const taken = put(more, "LimsString( VersionOf( nOld ) )", "LimsString(nOld)");
		hand.found(P, taken);
		expect(hand.said(P)).toBe("");
		expect(hand.refusal(P, put(taken, "x := 2;", "x := 3;"))).toBeNull();
	});

	test("lines they took out stay out while the agent writes around that place", () => {
		const less = put(WROTE, "\nDate......... : 2027-11-08", "");
		const hand = after(less);
		const more = put(less, "Author....... :", "Author....... :\nVersion...... : 2");
		expect(hand.refusal(P, more)).toBeNull();
		hand.left(P, more);
		expect(hand.refusal(P, put(more, "Author....... :", "Author....... :\nDate......... : 2027-11-08"))).toContain("Date.........");
		// Brought back by themselves, it is the agent's as before.
		const again = put(more, "Version...... : 2", "Version...... : 2\nDate......... : 2027-11-08");
		hand.found(P, again);
		expect(hand.said(P)).toBe("");
		expect(hand.refusal(P, put(again, "2027-11-08", "2027-11-09"))).toBeNull();
	});

	test("a long file that they changed at both ends is not theirs from end to end", () => {
		const lines = Array.from({ length: 2600 }, (_, i) => `n${i} := ${i};`);
		const theirs = ["first := 1;", ...lines.slice(1, -1), "last := 1;"];
		const hand = after(theirs.join("\n"), lines.join("\n"));
		expect(hand.refusal(P, theirs.with(1300, "n := 0;").join("\n"))).toBeNull();
		// What they took out at the top is out there, and not in the whole of the file.
		expect(hand.refusal(P, theirs.with(1300, "n0 := 0;").join("\n"))).toBeNull();
		expect(hand.refusal(P, theirs.with(0, "n0 := 0;").join("\n"))).toContain("first := 1;");
		expect(hand.said(P)).not.toContain("n1300");
	});

	test("the file goes by its new name when they rename it, and one that is gone is known", () => {
		const hand = after(RIGHT);
		const [to, then] = ["/ws/src/Text.ssl", "/ws/src/Words.ssl"];
		hand.moved((path) => (path === P ? to : path));
		hand.moved((path) => (path === to ? then : path));
		expect(hand.refusal(then, WROTE)).toContain("VersionOf(nOld)");
		expect(hand.nameNow(P)).toBe(then);
		expect([hand.knows(P), hand.knows(then)]).toEqual([false, true]);
	});

	test("line ends make no difference, and each stretch that differs is found", () => {
		const windows = WROTE.replaceAll("\n", "\r\n");
		expect(after(windows).said(P)).toBe("");
		expect(stretches(["a", "b", "c", "d"], ["a", "x", "c", "d", "e"])).toEqual([{ at: 1, gone: 1, to: 1, came: 1 }, { at: 4, gone: 0, to: 4, came: 1 }]);
		expect(stretches(["a"], ["a"])).toEqual([]);
		// Too long to compare line by line: what stands once in both divides it.
		expect(stretches(["a", "b", "c", "d", "e"], ["x", "b", "y", "d", "z"], 4)).toEqual([0, 2, 4].map((at) => ({ at, gone: 1, to: at, came: 1 })));
	});
});

describe("what the person typed since is theirs when the agent's change is taken out (ADR 0106)", () => {
	const text = (...lines: string[]) => lines.join("\n");

	test("lines the person wrote elsewhere stay, before, behind and between the agent's", () => {
		const before = text("one", "two", "three", "four", "five");
		const left = text("one", "TWO", "and a half", "three", "four", "five");
		expect(withTheirs(before, left, left)).toBe(before);
		expect(withTheirs(before, left, text("mine", "one", "TWO", "and a half", "three", "four", "FIVE", "six"))).toBe(text("mine", "one", "two", "three", "four", "FIVE", "six"));
		expect(withTheirs(before, left, text("one", "TWO", "and a half", "three", "mine", "five"))).toBe(text("one", "two", "three", "mine", "five"));
		// Right behind the agent's lines is still beside them.
		expect(withTheirs(before, left, text("one", "TWO", "and a half", "mine", "three", "four", "five"))).toBe(text("one", "two", "mine", "three", "four", "five"));
	});

	test("where the person has been at the agent's own lines nothing is guessed", () => {
		const before = text("one", "two", "three", "four");
		expect(withTheirs(before, text("one", "TWO", "three", "four"), text("one", "Two", "three", "four"))).toBeNull();
		expect(withTheirs(before, text("one", "TWO", "three", "four"), text("one", "four"))).toBeNull();
		// The agent took "two" out, and the person wrote just there.
		expect(withTheirs(before, text("one", "three", "four"), text("one", "mine", "three", "four"))).toBeNull();
	});

	test("the ends of the lines stay the file's", () => {
		expect(withTheirs("one\r\ntwo\r\n", "one\r\nTWO\r\n", "one\r\nTWO\r\nmine\r\n")).toBe("one\r\ntwo\r\nmine\r\n");
	});

	test("in 4,000 files changed by both in different places, what is left is the person's change alone", () => {
		let seed = 7;
		const some = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
		let merged = 0;
		for (let n = 0; n < 4000; n++) {
			// Ten blocks, each of its own lines, and one that neither touches between any two of them.
			const blocks = Array.from({ length: 10 }, (_, i) => Array.from({ length: 1 + some(3) }, (_, k) => `${i}.${k}`));
			const who = blocks.map(() => some(3));
			const other = (lines: string[], by: string, i: number) => (some(3) ? lines.flatMap((line, k) => (some(2) ? [line] : [`${by} ${i}.${k}`, ...(some(2) ? [`${by} more ${i}.${k}`] : [])])) : []);
			const agents = blocks.map((lines, i) => (who[i] === 1 ? other(lines, "agent", i) : lines));
			const theirs = blocks.map((lines, i) => (who[i] === 2 ? other(lines, "person", i) : lines));
			const whole = (parts: string[][]) => parts.flatMap((lines, i) => [...lines, `-- ${i} --`]).join("\n");
			const now = blocks.map((_, i) => (who[i] === 1 ? agents[i]! : theirs[i]!));
			const got = withTheirs(whole(blocks), whole(agents), whole(now));
			if (got !== whole(theirs)) throw new Error(`Case ${n}: ${JSON.stringify(got)?.slice(0, 300)} instead of ${JSON.stringify(whole(theirs)).slice(0, 300)}`);
			merged++;
		}
		expect(merged).toBe(4000);
	});
});
