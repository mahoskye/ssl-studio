// What was chosen before and after an edit that a view of a text made, so that undo and redo choose it again: the card
// in the blocks, the steps or the arrow on the chart. Such a view takes what is chosen from the line the text's cursor
// is on, and an undo leaves the cursor on its line, which is another card's by then: the next Delete took the neighbour
// of what had just been brought back.
//
// It is kept for the edit, not for the text as it stood: undoing a later edit, made elsewhere, comes back to that same
// text, and what was chosen for the earlier one is not what was worked on.

/** What Monaco's model has of it. The number for a state of the text comes back when undo or redo comes back to it. */
type Text = { getAlternativeVersionId(): number; isDisposed(): boolean };

export function chosenAt<T>() {
	const kept = new WeakMap<Text, Map<string, T>>();
	const begun = new WeakMap<Text, { at: number; chosen: T }>();
	return {
		/** The view is about to change the text, with this chosen. */
		before(model: Text | null | undefined, chosen: T) {
			if (model && !model.isDisposed()) begun.set(model, { at: model.getAlternativeVersionId(), chosen });
		},
		/** The change is made, and this is chosen now. */
		after(model: Text | null | undefined, chosen: T) {
			const from = model && !model.isDisposed() ? begun.get(model) : undefined;
			if (!model || !from) return;
			begun.delete(model);
			const now = model.getAlternativeVersionId();
			if (now === from.at) return;
			if (!kept.has(model)) kept.set(model, new Map());
			kept.get(model)!.set(`${from.at} ${now}`, chosen).set(`${now} ${from.at}`, from.chosen);
		},
		/** Undoes or redoes one step of the text, and says what was chosen on the other side of it where a view made it. */
		step(model: Text, go: () => void): T | undefined {
			const from = model.getAlternativeVersionId();
			go();
			return model.isDisposed() ? undefined : kept.get(model)?.get(`${from} ${model.getAlternativeVersionId()}`);
		},
	};
}
