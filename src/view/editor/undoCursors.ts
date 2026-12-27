// The cursors that undo brings back in a drawn document. Its steps are those of the code editor's model, which knows the
// text and not where this editor had its cursors.
import type { EditorSelection, Transaction } from "@codemirror/state";
import { byTheBox, inTheBoxField } from "./cmBoxState";

/**
 * For each version of a text the cursors that were there as it was left by a change, and as a change led to it. Read off
 * the text, the place was a guess: of the empty lines above a callout the last one was gone, and the keyboard in the
 * callout. A change that was made elsewhere than at the cursor, a click on a box to tick, say, is not kept: undo goes to
 * what it changes.
 */
export function undoCursors(model: { getAlternativeVersionId(): number }) {
	const [left, reached] = [new Map<number, EditorSelection>(), new Map<number, EditorSelection>()];
	const keep = (kept: typeof left, selection: EditorSelection, changedThere: boolean | undefined) => {
		const version = model.getAlternativeVersionId();
		if (changedThere) kept.set(version, selection);
		else kept.delete(version);
	};
	/** Whether a box has written, and the text's cursor has not yet gone along with it. */
	let written = false;
	return {
		/** Runs `write`, which puts what the transaction changed into the model. */
		around(tr: Transaction, write: () => void) {
			const { startState, newSelection, changes } = tr;
			const [before, boxed] = [startState.selection, Boolean(tr.annotation(byTheBox))];
			// A cell or a callout writes the least that is another now, which may stand further on: of two new lines the second.
			keep(left, before, (boxed && startState.field(inTheBoxField, false)) || before.ranges.some(({ from, to }) => changes.touchesRange(from, to)));
			write();
			let there = false;
			changes.iterChangedRanges((_fromA, _toA, from, to) => void (there ||= newSelection.ranges.some((each) => each.from <= to && each.to >= from)));
			keep(reached, newSelection, there && !boxed);
			written = boxed;
		},
		/** The text's cursor went along with the box: after what was written in that, this is where it left it. */
		along(selection: EditorSelection) {
			if (written) keep(reached, selection, true);
			written = false;
		},
		/** The cursors of the version that undo, or redo, has just gone to; undefined where they were elsewhere. */
		now: (gone: "undo" | "redo") => (gone === "undo" ? left : reached).get(model.getAlternativeVersionId()),
	};
}
