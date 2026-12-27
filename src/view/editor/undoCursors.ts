// The cursors that undo brings back in a drawn document. Its steps are those of the code editor's model, which knows the
// text and not where this editor had its cursors.
import type { EditorSelection, Text, Transaction } from "@codemirror/state";
import { byTheBox, inTheBoxField } from "./cmBoxState";

/** What is chosen in the box of a table's cell or of a callout, as places in the text. */
export type ChosenInBox = { from: number; to: number };
/** For a text, what was chosen in the box in use as the key went down that changed it. */
const chosenBefore = new WeakMap<Text, ChosenInBox>();
/** Tells what is chosen in that box before a key, or the browser, does something to it: afterwards nothing says it any more. */
export const aboutToWrite = (doc: Text, chosen: ChosenInBox): void => void chosenBefore.set(doc, chosen);

/**
 * For each version of a text the cursors that were there as it was left by a change, and as a change led to it. Read off
 * the text, the place was a guess: of the empty lines above a callout the last one was gone, and the keyboard in the
 * callout. A change that was made elsewhere than in the cursor's lines, a click on a box to tick, say, is not kept: undo
 * goes to what it changes.
 */
export function undoCursors(model: { getAlternativeVersionId(): number }) {
	const [left, reached] = [new Map<number, EditorSelection>(), new Map<number, EditorSelection>()];
	/** What was chosen in a box in the versions that `left` has a cursor for. */
	const chosen = new Map<number, ChosenInBox | undefined>();
	const keep = (kept: typeof left, selection: EditorSelection, changedThere: boolean | undefined) => {
		const version = model.getAlternativeVersionId();
		if (changedThere) kept.set(version, selection);
		else kept.delete(version);
	};
	/** The version that a box has written without saying where its cursor is then, until it does. */
	let waits: number | null = null;
	return {
		/** Runs `write`, which puts what the transaction changed into the model. */
		around(tr: Transaction, write: () => void) {
			const { startState, newSelection, changes } = tr;
			const [before, boxed] = [startState.selection, Boolean(tr.annotation(byTheBox))];
			// A line that is moved, or made a task, is not changed where the cursor stands in it: its lines are what counts.
			let [first, last, start, end] = [Infinity, -1, Infinity, -1];
			changes.iterChangedRanges((fromA, toA, fromB, toB) => void ([first, last, start, end] = [Math.min(first, fromA), Math.max(last, toA), Math.min(start, fromB), Math.max(end, toB)]));
			const within = ({ ranges }: EditorSelection, doc: Text, from: number, to: number) => ranges.some((each) => each.to >= doc.lineAt(from).from && each.from <= doc.lineAt(to).to);
			// A cell or a callout writes the least that is another now, which may stand further on: of two new lines the second.
			const inBox = boxed && startState.field(inTheBoxField, false);
			keep(left, before, inBox || within(before, startState.doc, first, last));
			chosen.set(model.getAlternativeVersionId(), inBox ? chosenBefore.get(startState.doc) : undefined);
			write();
			// Where a box says it, that is the place. Taken from what the cursor did next, it was that of another cell.
			const said = boxed && Boolean(tr.selection);
			keep(reached, newSelection, said || (!boxed && within(newSelection, tr.newDoc, start, end)));
			waits = boxed && !said ? model.getAlternativeVersionId() : null;
		},
		/** The text's cursor went along with the box: after what was written in that, this is where it left it. */
		along(selection: EditorSelection) {
			if (waits === model.getAlternativeVersionId()) keep(reached, selection, true);
			waits = null;
		},
		/** The cursors of the version that undo, or redo, has just gone to; undefined where they were elsewhere. */
		now: (gone: "undo" | "redo") => (gone === "undo" ? left : reached).get(model.getAlternativeVersionId()),
		/** What was chosen in a box then, before the change that undo has just taken back. */
		chosen: (gone: "undo" | "redo") => (gone === "undo" ? chosen.get(model.getAlternativeVersionId()) : undefined),
	};
}
