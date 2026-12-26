// The steps that Ctrl+Z takes back (ADR 0090), asked of the editor's own model rather than of a stand-in: a step that was
// ended in the middle of a change held nothing, and what was overwritten in a document could not be had back.
import { describe, expect, test } from "bun:test";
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
