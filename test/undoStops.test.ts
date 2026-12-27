// The steps that Ctrl+Z takes back (ADR 0090), asked of the editor's own model rather than of a stand-in: a step that was
// ended in the middle of a change held nothing, and what was overwritten in a document could not be had back.
import { describe, expect, test } from "bun:test";
import { EditorSelection, EditorState } from "@codemirror/state";
import { byTheBox, inTheBoxField, keepDrawn } from "../src/view/editor/cmBoxState";
import { undoCursors } from "../src/view/editor/undoCursors";
import { installUndoStops } from "../src/view/editor/undoStops";
import { realModel, realOnlooker } from "./realEditor";

const range = (startLineNumber: number, startColumn: number, endLineNumber: number, endColumn: number) => ({ startLineNumber, startColumn, endLineNumber, endColumn });
/** As the document view gives a change to the text: a step of its own. */
const change = (model: any, at: ReturnType<typeof range>, text: string) => {
	model.pushStackElement();
	model.pushEditOperations([], [{ range: at, text, forceMoveMarkers: true }], () => null);
	model.pushStackElement();
};

describe("Undo with a second editor on the same text", () => {
	const plan = "# Plan\n\nFirst look, then write.\n\n- one\n- two\n";

	test("What is overwritten in the document comes back, step by step, though the code editor under it has its cursor pushed along", async () => {
		const model = await realModel(plan);
		const under = await realOnlooker(model);
		installUndoStops(under, () => true);
		under.setSelection(3, 12);
		change(model, range(3, 1, 3, 11), "Look");
		// All of it overwritten: the other cursor has nowhere to stay.
		change(model, model.getFullModelRange(), "gone");
		expect(under.getSelection().positionLineNumber).toBe(1);
		change(model, range(1, 5, 1, 5), " for good");
		expect(model.getValue()).toBe("gone for good");
		model.undo();
		expect(model.getValue()).toBe("gone");
		model.undo();
		expect(model.getValue()).toBe(plan.replace("First look", "Look"));
		model.undo();
		expect(model.getValue()).toBe(plan);
		model.redo();
		model.redo();
		model.redo();
		expect(model.getValue()).toBe("gone for good");
	});

	test("Letters typed in one half of a split are one step, whatever they do to the cursor in the other half", async () => {
		const model = await realModel("x := 1;\ny := 2;\n");
		const other = await realOnlooker(model);
		installUndoStops(other, () => true);
		other.setSelection(1, 5);
		model.pushStackElement();
		for (const [i, letter] of [..."abc"].entries()) model.pushEditOperations([], [{ range: range(1, 1 + i, 1, 1 + i), text: letter, forceMoveMarkers: true }], () => null);
		expect(model.getValue()).toBe("abcx := 1;\ny := 2;\n");
		expect(other.getSelection().positionColumn).toBe(8);
		model.undo();
		expect(model.getValue()).toBe("x := 1;\ny := 2;\n");
	});

	test("What was typed with several cursors in a document is taken back with all of them", async () => {
		const model = await realModel("due one\ndue two\n");
		const cursors = undoCursors(model);
		let state = EditorState.create({ doc: "due one\ndue two\n", extensions: EditorState.allowMultipleSelections.of(true), selection: EditorSelection.create([EditorSelection.range(0, 3), EditorSelection.range(8, 11)], 1) });
		const chosen = (gone: "undo" | "redo") => cursors.now(gone)?.ranges.map((each) => [each.from, each.to]);
		const type = (letters: string) => {
			const tr = state.update(state.replaceSelection(letters));
			cursors.around(tr, () => {
				model.pushStackElement();
				model.pushEditOperations([], state.selection.ranges.map((each, i) => ({ range: range(i + 1, 1 + each.from - 8 * i, i + 1, 1 + each.to - 8 * i), text: letters })), () => null);
				model.pushStackElement();
			});
			state = tr.state;
		};
		type("X");
		expect(model.getValue()).toBe("X one\nX two\n");
		model.undo();
		expect([model.getValue(), chosen("undo")]).toEqual(["due one\ndue two\n", [[0, 3], [8, 11]]]);
		model.redo();
		expect(chosen("redo")).toEqual([[1, 1], [7, 7]]);
		// Another text, one that was changed elsewhere: nothing is said of it.
		change(model, range(1, 1, 1, 1), "a ");
		expect([chosen("undo"), chosen("redo")]).toEqual([undefined, undefined]);
	});

	test("One cursor goes back to where it was before a change, also where the text does not say which line end came in", async () => {
		const text = "one\n\n> [!note] When\n> - a\n> - b\n";
		const model = await realModel(text);
		const cursors = undoCursors(model);
		let state = EditorState.create({ doc: text });
		const write = (at: number, letters: string, cursor = at, to = at) => {
			const tr = state.update({ selection: { anchor: cursor } }).state.update({ changes: { from: at, to, insert: letters }, selection: { anchor: cursor === at ? at + letters.length : cursor } });
			const [from, end] = [model.getPositionAt(at), model.getPositionAt(to)];
			cursors.around(tr, () => {
				model.pushStackElement();
				model.pushEditOperations([], [{ range: range(from.lineNumber, from.column, end.lineNumber, end.column), text: letters }], () => null);
				model.pushStackElement();
			});
			state = tr.state;
		};
		const head = (gone: "undo" | "redo") => cursors.now(gone)?.main.head;
		write(3, "\n");
		write(5, "more");
		model.undo();
		expect([model.getValue(), head("undo")]).toEqual([`one\n${text.slice(3)}`, 5]);
		model.undo();
		expect([model.getValue(), head("undo")]).toEqual([text, 3]);
		// Done again it is where that change left it, and not where the next one began.
		model.redo();
		expect(head("redo")).toBe(4);
		// Written where the cursor is not, as a click does: undo goes to the change.
		write(0, "x", 9);
		expect(head("redo")).toBeUndefined();
		model.undo();
		expect(head("undo")).toBeUndefined();
	});

	test("In a callout undo goes back to the line that was written in, and redo to the one that Enter began", async () => {
		const [text, written] = ["> [!note] When\n> - a\n> - b\n", "> [!note] When\n> - a\n> - \n> - b\n"];
		const model = await realModel(text);
		const cursors = undoCursors(model);
		const end = text.indexOf("a") + 1;
		const inBox = EditorState.create({ doc: text, extensions: inTheBoxField, selection: { anchor: end } }).update({ effects: keepDrawn.of(0) }).state;
		// What the box writes: the least that differs, which is the line below the cursor's.
		const change = { from: end + 5, insert: "\n> - " };
		const tr = inBox.update({ changes: change, annotations: byTheBox.of(true) });
		expect(tr.state.doc.toString()).toBe(written);
		cursors.around(tr, () => {
			const { lineNumber, column } = model.getPositionAt(change.from);
			model.pushStackElement();
			model.pushEditOperations([], [{ range: range(lineNumber, column, lineNumber, column), text: change.insert }], () => null);
			model.pushStackElement();
		});
		// The text's cursor goes along with the box then, and once more as an arrow is pressed there.
		for (const at of [end + 5, end + 4]) cursors.along(EditorSelection.single(at));
		model.undo();
		expect([model.getValue(), cursors.now("undo")?.main.head]).toEqual([text, end]);
		model.redo();
		expect([model.getValue(), cursors.now("redo")?.main.head]).toEqual([written, end + 5]);
	});

	test("A cursor that is put somewhere still ends the step", async () => {
		const model = await realModel("one\ntwo\n");
		const editor = await realOnlooker(model);
		installUndoStops(editor, () => true);
		model.pushEditOperations([], [{ range: range(1, 4, 1, 4), text: "!" }], () => null);
		editor.setSelection(2, 1);
		model.pushEditOperations([], [{ range: range(2, 4, 2, 4), text: "!" }], () => null);
		model.undo();
		expect(model.getValue()).toBe("one!\ntwo\n");
	});
});
