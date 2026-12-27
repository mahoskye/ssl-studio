// What was chosen at each state of a text that an edit in a view of it began or ended with, so that undo and redo
// choose it again: the card in the blocks, the steps or the arrow on the chart. Such a view takes what is chosen from
// the line the text's cursor is on, and an undo leaves the cursor on its line, which is another card's by then: the
// next Delete took the neighbour of what had just been brought back.

/** What Monaco's model has of it. The number for a state of the text comes back when undo or redo comes back to it. */
type Text = { getAlternativeVersionId(): number; isDisposed(): boolean };

export function chosenAt<T>() {
	const kept = new WeakMap<Text, Map<number, T>>();
	return {
		/** This is chosen, for the text as it is now. */
		note(model: Text | null | undefined, chosen: T) {
			if (!model || model.isDisposed()) return;
			if (!kept.has(model)) kept.set(model, new Map());
			kept.get(model)!.set(model.getAlternativeVersionId(), chosen);
		},
		/** What was chosen when the text was as it is now, where an edit made here began or ended there. */
		of: (model: Text | null | undefined): T | undefined => (model && !model.isDisposed() ? kept.get(model)?.get(model.getAlternativeVersionId()) : undefined),
	};
}
