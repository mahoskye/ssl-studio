// How a paragraph is drawn in the reading view (ADR 0124): its lines flow together, and one that is ended on purpose
// stays ended. Asked of the function that says where, over the tree that the editor has.
import { describe, expect, test } from "bun:test";
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { FOOTNOTES } from "../src/shared/markdownBlocks";
import { flowed, flowFacet, goesOnAbove, linesDrawnAsOne, softBreaks } from "../src/view/editor/cmFlow";

const stateOf = (doc: string) => {
	const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage, extensions: [FOOTNOTES] })] });
	ensureSyntaxTree(state, doc.length, 5000);
	// A state has the tree that was there when it was made, however far that went on a slow machine.
	return state.update({}).state;
};
/** The text as it is read: with a blank, or nothing, where a line's end is not seen. */
const read = (doc: string, apart: Parameters<typeof softBreaks>[1] = () => false, after?: number) => {
	const state = stateOf(doc);
	let text = state.doc.toString();
	for (const { from, to, blank } of softBreaks(state, apart, after).toReversed()) text = `${text.slice(0, from)}${blank ? " " : ""}${text.slice(to)}`;
	return text;
};

describe("a paragraph that is wrapped in the file", () => {
	test("is one text where it is read, in a list, a task and a quote too", () => {
		expect(read("The gauge at the\nbridge is read\nat noon.\n\nThe next one.")).toBe("The gauge at the bridge is read at noon.\n\nThe next one.");
		expect(read("- The gauge\n  at the bridge\n- [ ] The well\n      by the road\n1. Rain\nand snow")).toBe("- The gauge at the bridge\n- [ ] The well by the road\n1. Rain and snow");
		expect(read("> The gauge\n> at the bridge\nand the weir\n\n> > Deep\n> > > deeper\n> > still")).toBe("> The gauge at the bridge and the weir\n\n> > Deep\n> > > deeper still");
		expect(read("14 wells on the\n14. of May")).toBe("14 wells on the 14. of May");
	});

	test("does not go on in a line that begins a list of its own: a number that is not set in below a point", () => {
		for (const doc of ["- Take the staff\n2. Read it", "- Take\n  - the staff\n  2. Read it", "- [ ] Take the staff\n7) Read it", "> - Take the staff\n> 2. Read it", "1. Take\n\n   the staff\n 14. of May"]) expect(read(doc)).toBe(doc);
		// Set in as far as the words of the point it is one of them, and so it is in a paragraph that is no point.
		expect(read("- Take the staff\n  2. of them")).toBe("- Take the staff 2. of them");
		expect(read("-\tTake the staff\n\t2. of them")).toBe("-\tTake the staff 2. of them");
		expect(read("Taken on the\n2. of May")).toBe("Taken on the 2. of May");
	});

	test("keeps a line's end that was put there on purpose", () => {
		expect(read("North  \nEast\\\nSouth\nWest")).toBe("North  \nEast\\\nSouth West");
		expect(read("North<br>\nEast<br/>\nSouth")).toBe("North<br>\nEast<br/>\nSouth");
	});

	test("has nothing drawn into it that stands on a line of its own", () => {
		const doc = "Before\n![The staff](staff.svg)\nafter\nit";
		expect(read(doc, (above, below) => [above, below].some((line) => line.text.startsWith("![")))).toBe("Before\n![The staff](staff.svg)\nafter it");
		expect(read("The flow is\n$$\nQ = v A\n$$\nin all")).toBe("The flow is\n$$\nQ = v A\n$$\nin all");
		expect(read("[^1]: One\n  gauge.\n[^2]: Two.")).toBe("[^1]: One gauge.\n[^2]: Two.");
		expect(read("> [!note] Ice\n> under it")).toBe("> [!note] Ice\n> under it");
	});

	test("is not looked for in code, tables, headings or the document's properties", () => {
		for (const doc of ["```\na\nb\n```", "    a\n    b", "| a |\n| - |\n| b |", "# A\n# B", "<div>\na\n</div>"]) expect(read(doc)).toBe(doc);
		const text = "---\nstatus: draft\nticket: WL-7\n---\nOne\ntwo";
		expect(read(text, undefined, text.indexOf("\nOne"))).toBe("---\nstatus: draft\nticket: WL-7\n---\nOne two");
	});

	test("shows no blank inside of what is not seen, such as an address that goes on in the next line", () => {
		expect(read('See [the\nlist](list.md\n"The list") now')).toBe('See [the list](list.md"The list") now');
		expect(read("One <!-- not\nseen --> two")).toBe("One <!-- notseen --> two");
	});

	test("says how many of its lines are drawn as one, and none of them where nothing flows", () => {
		const doc = "One\ntwo\nthree\n\n- Four\n  five";
		const state = stateOf(doc);
		expect(goesOnAbove(state, state.doc.line(2))).toBe(false);
		const flows = EditorState.create({ doc, extensions: [flowFacet.of(flowed(softBreaks(state, () => false)))] });
		expect([1, 2, 3, 4, 5, 6].map((line) => goesOnAbove(flows, flows.doc.line(line)))).toEqual([false, true, true, false, false, true]);
		expect([1, 4, 5].map((line) => linesDrawnAsOne(flows, line))).toEqual([3, 1, 2]);
		expect(linesDrawnAsOne(state, 1)).toBe(1);
	});
});
