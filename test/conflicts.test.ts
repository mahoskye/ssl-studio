import { hasConflictMarks } from "../src/shared/gitStatus";
import { describe, expect, test } from "bun:test";
import { conflictFrom, conflictsIn, linesTaken } from "../src/shared/conflicts";

const merged = `:PROCEDURE Due;
<<<<<<< HEAD
nMonths := 6;
=======
nMonths := 12;
sUnit := "uL";
>>>>>>> pipettes
:RETURN nMonths;
<<<<<<< HEAD
||||||| 1a2b3c4
/* old;
=======
>>>>>>> pipettes
:ENDPROC;`.split("\n");

describe("what a merge left to settle", () => {
	test("[REQ-26] each conflict is found with its sides, and with what was there before when git shows it", () => {
		expect(conflictsIn(merged)).toEqual([
			{ start: 2, middle: 4, end: 7, current: "HEAD", incoming: "pipettes" },
			{ start: 9, base: 10, middle: 12, end: 13, current: "HEAD", incoming: "pipettes" },
		]);
	});

	test("[REQ-26] a side that is taken is that side's lines and no mark, and nothing where it has none", () => {
		const [first, second] = conflictsIn(merged);
		expect(linesTaken(merged, first!, "current")).toEqual(["nMonths := 6;"]);
		expect(linesTaken(merged, first!, "incoming")).toEqual(["nMonths := 12;", 'sUnit := "uL";']);
		expect(linesTaken(merged, first!, "both")).toEqual(["nMonths := 6;", "nMonths := 12;", 'sUnit := "uL";']);
		// What was there before belongs to neither.
		for (const side of ["current", "incoming", "both"] as const) expect(linesTaken(merged, second!, side)).toEqual([]);
	});

	test("[REQ-26] marks that are not whole, and rules in a text, are no conflict", () => {
		expect(conflictsIn(["<<<<<<< HEAD", "a", ">>>>>>> b"])).toEqual([]);
		expect(conflictsIn(["Heading", "=======", "text", ">>>>>>> quoted"])).toEqual([]);
	});

	test("[REQ-26] a heading underlined as git parts the sides leaves it unclear where one ends", () => {
		const [found] = conflictsIn(["<<<<<<< HEAD", "Summary", "=======", "ours", "=======", "theirs", ">>>>>>> pipettes"]);
		expect(found).toMatchObject({ start: 1, end: 7, unclear: true });
	});

	test("[REQ-26] one mark that is left is a mark, and a file with it is not settled", () => {
		expect(hasConflictMarks("a\r\n=======\r\nb\r\n>>>>>>> pipettes\r\n")).toBe(true);
		expect(hasConflictMarks("<<<<<<< HEAD\na\n")).toBe(true);
		expect(hasConflictMarks("Heading\n=======\n\n> quoted\n")).toBe(false);
	});

	test("[REQ-26] the next conflict and the one before go round the ends", () => {
		const all = conflictsIn(merged);
		expect(conflictFrom(all, 1)!.start).toBe(2);
		expect(conflictFrom(all, 2)!.start).toBe(9);
		expect(conflictFrom(all, 9)!.start).toBe(2);
		expect(conflictFrom(all, 9, true)!.start).toBe(2);
		expect(conflictFrom(all, 1, true)!.start).toBe(9);
		expect(conflictFrom([], 1)).toBeUndefined();
	});
});
