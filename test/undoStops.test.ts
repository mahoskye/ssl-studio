// The steps that Ctrl+Z takes back (ADR 0090), asked of the editor's own model rather than of a stand-in: a step that was
// ended in the middle of a change held nothing, and what was overwritten in a document could not be had back.
import { describe, expect, test } from "bun:test";
import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import { byTheBox, inTheBoxField, keepDrawn } from "../src/view/editor/cmBoxState";
import { aboutToWrite, undoCursors } from "../src/view/editor/undoCursors";
import { installUndoStops } from "../src/view/editor/undoStops";
import { writeAnew, writtenElsewhere } from "../src/view/editor/writeAnew";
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

	test("A word that is given up while it is composed is no step: what was written before it is taken back next", async () => {
		const { undoneTo } = await import("../src/shared/markdownEdit");
		const model = await realModel("one\n");
		change(model, range(1, 4, 1, 4), " two");
		const before = model.getAlternativeVersionId();
		// The empty lines that are for it, its letters, and none of them any more.
		change(model, range(1, 8, 1, 8), "\n\n");
		change(model, range(3, 1, 3, 1), "k");
		change(model, range(3, 1, 3, 2), "");
		expect(undoneTo(model, before)).toBe(true);
		expect([model.getValue(), model.getAlternativeVersionId()]).toEqual(["one two\n", before]);
		model.undo();
		expect(model.getValue()).toBe("one\n");
		// Nor is it one for redo, until something else is written: then what comes back is that.
		const { roomFor } = await import("../src/shared/markdownEdit");
		const [other, room] = await realModel("one\n").then((model) => [model, roomFor(model)] as const);
		expect([room.giveUp(), room.isNext()]).toEqual([false, false]);
		room.isMade();
		change(other, range(1, 4, 1, 4), "\n\n");
		expect([room.giveUp(), other.getValue(), room.isNext()]).toEqual([true, "one\n", true]);
		other.redo();
		expect([other.getValue(), room.isNext()]).toEqual(["one\n\n\n", false]);
		other.undo();
		expect(room.isNext()).toBe(true);
		room.written();
		change(other, range(1, 4, 1, 4), "!");
		other.undo();
		expect(room.isNext()).toBe(false);
		// A version that no step leads to: the text stays as it is.
		change(model, range(1, 1, 1, 1), "x");
		expect(undoneTo(model, before)).toBe(false);
		expect(model.getValue()).toBe("xone\n");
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

	/** An editor on that text, and its document: `write` changes both as the editor does, and gives the state it has then. */
	const both = async (text: string) => {
		const model = await realModel(text);
		const cursors = undoCursors(model);
		return {
			model,
			cursors,
			write: (state: EditorState, spec: TransactionSpec) => {
				const tr = state.update(spec);
				cursors.around(tr, () => {
					model.pushStackElement();
					const edits: any[] = [];
					tr.changes.iterChanges((from, to, _start, _end, words) => {
						const [at, end] = [model.getPositionAt(from), model.getPositionAt(to)];
						edits.push({ range: range(at.lineNumber, at.column, end.lineNumber, end.column), text: words.toString() });
					});
					model.pushEditOperations([], edits, () => null);
					model.pushStackElement();
				});
				return tr.state;
			},
		};
	};

	test("Undo of a command on a line, one that moves it or makes a task of it, leaves the cursor in the words it was in", async () => {
		const text = "1. open\n2. save\n3. close\n\nend\n";
		const at = text.indexOf("ve");
		const line = text.indexOf("2.");
		for (const changes of [
			// Moved down: the line below it is taken away and stands above it.
			[{ from: line, insert: "3. close\n" }, { from: line + "2. save".length, to: line + "2. save\n3. close".length }],
			[{ from: line, insert: "\t" }],
			[{ from: line + 3, insert: "[ ] " }],
			[{ from: line + "2. save".length, insert: "\n3. " }],
		]) {
			const { model, cursors, write } = await both(text);
			const now = write(EditorState.create({ doc: text, selection: { anchor: at } }), { changes });
			model.undo();
			expect([model.getValue(), cursors.now("undo")?.main.head]).toEqual([text, at]);
			model.redo();
			expect([model.getValue(), cursors.now("redo")?.main.head]).toEqual([now.doc.toString(), now.selection.main.head]);
		}
		// A box that is ticked in another line has nothing to do with the cursor: undo goes to the box.
		const { model, cursors, write } = await both(text);
		write(EditorState.create({ doc: text, selection: { anchor: text.length - 1 } }), { changes: { from: line + 3, insert: "[ ] " } });
		model.undo();
		expect(cursors.now("undo")).toBeUndefined();
	});

	test("Redo goes to what it does again, and not to a cell that was written in later", async () => {
		const text = "| A | B |\n| - | - |\n| x | y |\n\nend\n";
		const { model, cursors, write } = await both(text);
		const boxed = (state: EditorState, at: number) => state.update({ selection: { anchor: at }, effects: keepDrawn.of(0) }).state;
		const start = EditorState.create({ doc: text, extensions: inTheBoxField });
		const [end, y] = [text.indexOf("end") + 2, text.indexOf("y") + 1];
		const first = write(start, { selection: { anchor: end + 1 }, changes: { from: end, insert: "X" } });
		// The box says with its letter where its cursor is.
		const letter = { changes: { from: y, insert: "K" }, selection: { anchor: y + 1 }, effects: keepDrawn.of(0), annotations: byTheBox.of(true) };
		write(boxed(first, y), letter);
		model.undo();
		model.undo();
		// The keyboard goes elsewhere meanwhile, with a cursor in the cell or in the text.
		cursors.along(EditorSelection.single(y));
		model.redo();
		expect([model.getValue().includes("enXd"), cursors.now("redo")?.main.head]).toEqual([true, end + 1]);
		model.redo();
		expect(cursors.now("redo")?.main.head).toBe(y + 1);

		// A row that a key makes does not say it: the place is where the keyboard goes next, as long as that is the text.
		const other = await both(text);
		const row = { changes: { from: text.indexOf("\n\nend"), insert: "\n|  |  |" }, annotations: byTheBox.of(true) };
		other.write(boxed(start, y), row);
		const cell = text.indexOf("\n\nend") + 3;
		other.cursors.along(EditorSelection.single(cell));
		other.model.undo();
		other.cursors.along(EditorSelection.single(y));
		other.model.redo();
		expect(other.cursors.now("redo")?.main.head).toBe(cell);
		const late = await both(text);
		late.write(boxed(start, y), row);
		late.model.undo();
		late.cursors.along(EditorSelection.single(y));
		expect(late.cursors.now("redo")).toBeUndefined();
	});

	test("What was chosen in a cell is told by undo, and by nothing else", async () => {
		const text = "| A | B |\n| - | - |\n| x | red |\n";
		const { model, cursors, write } = await both(text);
		const at = text.indexOf("red");
		const state = EditorState.create({ doc: text, extensions: inTheBoxField }).update({ selection: { anchor: at + 3 }, effects: keepDrawn.of(0) }).state;
		aboutToWrite(state.doc, { from: at, to: at + 3 });
		const letter = { changes: { from: at, to: at + 3, insert: "n" }, selection: { anchor: at + 1 }, effects: keepDrawn.of(0), annotations: byTheBox.of(true) };
		const now = write(state, letter);
		expect(cursors.chosen("undo")).toBeUndefined();
		model.undo();
		expect([cursors.chosen("undo"), cursors.chosen("redo")]).toEqual([{ from: at, to: at + 3 }, undefined]);
		model.redo();
		// Written in the text, it is the text that has it chosen.
		write(EditorState.create({ doc: now.doc, selection: { anchor: 2, head: 3 } }), { changes: { from: 2, to: 3, insert: "Z" } });
		model.undo();
		expect([cursors.chosen("undo"), cursors.now("undo")?.main.from]).toEqual([undefined, 2]);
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

describe("A file that another program writes while it is open in the code editor", () => {
	/** The text after `now` was written for it, with the cursor of an editor that shows it, which stood at the `|` in `was`. */
	const written = async (was: string, now: string, eol = "\n") => {
		const [text, at] = [was.replace("|", "").replaceAll("\n", eol), was.indexOf("|")];
		const model = await realModel(text);
		const editor = await realOnlooker(model);
		const lines = was.slice(0, at).split("\n");
		editor.setSelection(lines.length, lines.at(-1)!.length + 1);
		model.pushStackElement();
		writeAnew(model, now, [editor, await realOnlooker(await realModel("another file"))]);
		model.pushStackElement();
		const { positionLineNumber: line, positionColumn: column } = editor.getSelection();
		const place = model.getOffsetAt({ lineNumber: line, column });
		const after = `${model.getValue().slice(0, place)}|${model.getValue().slice(place)}`;
		model.undo();
		expect(model.getValue()).toBe(text);
		return after;
	};

	test("the cursor stays in its line whatever comes in above it, for each kind of line end, and one undo takes all of it back", async () => {
		const [was, now] = ["a := 1;\nresult := a|;\nb := 2;\n", "/* new;\na := 1;\nresult := a;\nb := 3;\n"];
		for (const eol of ["\n", "\r\n"]) expect(await written(was, now, eol)).toBe("/* new;\na := 1;\nresult := a|;\nb := 3;\n".replaceAll("\n", eol));
		// What comes in has the line ends of the other kind.
		expect(await written(was, now.replaceAll("\n", "\r\n"))).toBe("/* new;\na := 1;\nresult := a|;\nb := 3;\n");
		expect([await written("a\n|b\n", "x\na\ny\nb\n"), await written("one|", ""), await written("|", "one\ntwo"), await written("one\ntwo|", "one\ntwo")]).toEqual(["x\na\ny\n|b\n", "|", "|one\ntwo", "one\ntwo|"]);
	});

	test("it is a step of undo of its own, whoever wrote it: what was typed before it is taken back next", async () => {
		const model = await realModel("one\n");
		model.pushEditOperations([], [{ range: range(1, 4, 1, 4), text: " two" }], () => null);
		writeAnew(model, "zero\none two\n", []);
		model.pushEditOperations([], [{ range: range(2, 8, 2, 8), text: "!" }], () => null);
		const texts = [0, 1, 2].map(() => (model.undo(), model.getValue()));
		expect(texts).toEqual(["zero\none two\n", "one two\n", "one\n"]);
	});

	test("while it is written, and only then, it can be told from what is typed, and where each line goes", async () => {
		const model = await realModel("a;\nb;\nc;\n");
		const told: unknown[] = [];
		model.onDidChangeContent(() => told.push([1, 2, 3].map((line) => writtenElsewhere(model)?.(line))));
		writeAnew(model, "c;\n:IF x;\n\ta;\n:ENDIF;\nb;\n", []);
		change(model, range(1, 1, 1, 1), "x");
		expect([told, writtenElsewhere(model)]).toEqual([[[3, 5, 1], [undefined, undefined, undefined]], null]);
	});

	test("each of several cursors stays with its words, and what is chosen stays that, from its front or its back", async () => {
		const model = await realModel("one\ntwo\nthree\n");
		const editor = await realOnlooker(model);
		const place = (line: number, from: number, to = from) => ({ selectionStartLineNumber: line, selectionStartColumn: from, positionLineNumber: line, positionColumn: to });
		editor.setSelections([place(3, 6, 1), place(1, 2), place(2, 1, 4)]);
		writeAnew(model, "zero\none\nand two\nthree\n", [editor]);
		expect(editor.getSelections()).toMatchObject([place(4, 6, 1), place(2, 2), place(3, 5, 8)]);
	});
});
