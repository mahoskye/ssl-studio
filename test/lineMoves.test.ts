import { describe, expect, test } from "bun:test";
import { linesAfter, type LineEdit } from "../src/shared/lineMoves";

const edit = (startLineNumber: number, startColumn: number, endLineNumber: number, endColumn: number, text: string): LineEdit => ({ range: { startLineNumber, startColumn, endLineNumber, endColumn }, text });

/** The text after the edits, and for each of its lines before where it is now: `0` for one that was taken out, `~n` for a place at which another line stands. */
function after(text: string, ...edits: LineEdit[]) {
	const was = text.split("\n");
	const begins = was.map((_, i) => was.slice(0, i).join("\n").length + (i ? 1 : 0));
	let now = text;
	for (const { range, text: put } of [...edits].sort((a, b) => b.range.startLineNumber - a.range.startLineNumber || b.range.startColumn - a.range.startColumn))
		now = now.slice(0, begins[range.startLineNumber - 1]! + range.startColumn - 1) + put + now.slice(begins[range.endLineNumber - 1]! + range.endColumn - 1);
	const at = linesAfter(was, now.split("\n"), edits);
	return [now.replaceAll("\n", "|"), was.map((_, i) => at(i + 1)).map((to) => (!to ? 0 : to.itself ? to.line : `~${to.line}`))];
}

describe("where a line is after a change", () => {
	test("a line stays the line of its words when others come in, are taken out or are joined to it", () => {
		expect(after("a\nb\nc", edit(2, 1, 2, 1, "x\ny\n"))).toEqual(["a|x|y|b|c", [1, 4, 5]]);
		expect(after("a\nb\nc", edit(1, 2, 1, 2, "\nx"))).toEqual(["a|x|b|c", [1, 3, 4]]);
		expect(after("a\nb\nc", edit(2, 1, 3, 1, ""))).toEqual(["a|c", [1, 0, 2]]);
		expect(after("a\nb\nc", edit(2, 2, 3, 2, ""))).toEqual(["a|b", [1, 2, 0]]);
		expect(after("a\n\tb\nc", edit(1, 2, 2, 2, " "))).toEqual(["a b|c", [1, 1, 2]]);
		// Cut in two it is where it begins, and with its beginning taken out where the rest of it is.
		expect(after("a\nb1 b2\nc", edit(2, 3, 2, 4, "\n"))).toEqual(["a|b1|b2|c", [1, 2, 4]]);
		expect(after("a\nb1 b2\nc", edit(1, 1, 2, 4, ""))).toEqual(["b2|c", [0, 1, 2]]);
		expect(after("a\nb\nc", edit(1, 1, 1, 2, "x"))).toEqual(["x|b|c", [1, 2, 3]]);
	});

	test("taken out here and put in there in one step, it is the line that says the same", () => {
		// The line above goes below, as the editor moves a line up.
		expect(after("a\nb\nc\nd", edit(1, 1, 2, 1, ""), edit(3, 1, 3, 1, "a\n"))).toEqual(["b|a|c|d", [2, 1, 3, 4]]);
		expect(after("c\nb\na", edit(1, 1, 3, 2, "a\nb\nc"))).toEqual(["a|b|c", [3, 2, 1]]);
		// Laid out anew and in capitals, and the first of two that are alike stays the first.
		expect(after("if x\ny:=1\ny:=1\nend", edit(1, 1, 4, 4, "IF x\n\ty := 1\n\ty := 1\nEND"))).toEqual(["IF x|\ty := 1|\ty := 1|END", [1, 2, 3, 4]]);
	});

	test("written over by something else, there is only the place where it was, and none where nothing stands", () => {
		expect(after("a\nb\nc\nd", edit(2, 1, 3, 2, "x\ny"))).toEqual(["a|x|y|d", [1, "~2", "~3", 4]]);
		expect(after("a\nb\nc\nd", edit(2, 1, 3, 2, "x"))).toEqual(["a|x|d", [1, "~2", "~2", 3]]);
		expect(after("a\nb\nc\nd", edit(2, 1, 3, 2, ""))).toEqual(["a||d", [1, 0, 0, 3]]);
	});

	test("an empty line is there as long as its line ends are", () => {
		expect(after("a\n\nb", edit(1, 1, 1, 1, "x\n"))).toEqual(["x|a||b", [2, 3, 4]]);
		expect(after("a\n\nb", edit(2, 1, 3, 1, ""))).toEqual(["a|b", [1, 0, 2]]);
		expect(after("a\n\nb", edit(1, 2, 2, 1, ""))).toEqual(["a|b", [1, 0, 2]]);
	});
});
