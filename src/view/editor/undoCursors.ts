// The cursors that undo brings back in a drawn document. Its steps are those of the code editor's model, which knows the
// text and not where this editor had its cursors.
import type { EditorSelection, Transaction } from "@codemirror/state";

/** Of the versions of a text that had several cursors, which. Going back to one, the next letters go to all of them again. */
export function undoCursors(model: { getAlternativeVersionId(): number }) {
	const kept = new Map<number, EditorSelection>();
	const keep = (selection: EditorSelection) => void (selection.ranges.length > 1 && kept.set(model.getAlternativeVersionId(), selection));
	return {
		/** Runs `write`, which puts what the transaction changed into the model. */
		around(tr: Pick<Transaction, "startState" | "newSelection">, write: () => void) {
			keep(tr.startState.selection);
			write();
			keep(tr.newSelection);
		},
		/** The cursors of the version the text is at now, where it had several. */
		now: () => kept.get(model.getAlternativeVersionId()),
	};
}
