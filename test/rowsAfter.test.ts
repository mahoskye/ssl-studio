import { expect, test } from "bun:test";
import { rowsAfter } from "../src/shared/rowsAfter";

const rows = (...of: string[]) => of.map((row) => row.split(",").map((text) => ({ text })));
const WELLS = rows("W-01,Mill,1", "W-02,Quarry,2", "W-03,Ferry,3");
const all = (of: readonly unknown[]) => of.map((_, i) => i);
/** The row that is chosen after, for each that was chosen before. */
const chosen = (before: ReturnType<typeof rows>, after: ReturnType<typeof rows>, names: number, shown = all(before)) => {
	const { nowAt, insteadOf } = rowsAfter(before, after, names);
	return before.map((_, row) => nowAt(row) ?? insteadOf(row, shown));
};

test("a row is found again by its name, wherever it is now and whatever else is written in it", () => {
	const after = rows("W-00,Weir,0", "W-03,Ferry,3", "W-01,Mill Lane,1", "W-02,Quarry,2");
	expect(all(WELLS).map(rowsAfter(WELLS, after, 1).nowAt)).toEqual([2, 3, 1]);
	const days = rows("G-1,Mon,1", "G-1,Tue,2", "G-2,Mon,3");
	expect(all(days).map(rowsAfter(days, rows("G-1,Sun,2", ...["G-1,Mon,1", "G-1,Tue,5", "G-2,Mon,3"]), 2).nowAt)).toEqual([1, 2, 3]);
});

test("without a name a row is told by all that it says, and of several that say the same it is the one it was", () => {
	const rain = rows("2,dry", "2,dry", "5,wet");
	expect(all(rain).map(rowsAfter(rain, rows("9,wet", "2,dry", "2,dry", "5,wet"), 0).nowAt)).toEqual([1, 2, 3]);
	// Of two with one name the one that is left is known by the rest of what it says.
	const twice = rows("W-01,Mill", "W-01,Weir", "W-02,Quarry");
	expect(all(twice).map(rowsAfter(twice, rows("W-01,Weir", "W-02,Quarry"), 1).nowAt)).toEqual([null, 0, 1]);
	expect(all(twice).map(rowsAfter(twice, rows("W-01,Lock", "W-02,Quarry"), 1).nowAt)).toEqual([null, null, 1]);
});

test("for a row that is gone its neighbour is chosen, as the rows are shown, and one that was given another name is itself", () => {
	expect(chosen(WELLS, rows("W-01,Mill,1", "W-03,Ferry,3"), 1)).toEqual([0, 1, 1]);
	expect(chosen(WELLS, rows("W-01,Mill,1", "W-02,Quarry,2"), 1)).toEqual([0, 1, 1]);
	// Sorted the other way round, W-01 is the one behind W-02.
	expect(chosen(WELLS, rows("W-01,Mill,1", "W-03,Ferry,3"), 1, [2, 1, 0])[1]).toBe(0);
	expect(chosen(WELLS, rows("W-00,Weir,0", "W-01,Mill,1", "W-2b,Quarry,2", "W-03,Ferry,3"), 1)).toEqual([1, 2, 3]);
	expect(chosen(WELLS, rows("W-01,Mill,1", "W-02,Quarry,7", "W-03,Ferry,3"), 0)).toEqual([0, 1, 2]);
	expect(chosen(WELLS, [], 1)).toEqual([null, null, null]);
});
