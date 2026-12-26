// Which drawn table or callout of a document is being written in, or was left only for a search.
import { StateEffect, StateField } from "@codemirror/state";

/** Says that a selection was put into a drawn callout or table only to begin a search from it. */
export const searchBegunHere = StateEffect.define<null>();
/**
 * Whether the selection stands where a search was begun from a box. A callout of one line is shown as text while the
 * selection is in it; the box to go back to when the search is given up would be gone.
 */
export const searchBegunField = StateField.define<boolean>({
	create: () => false,
	update: (was, tr) => (tr.effects.some((effect) => effect.is(searchBegunHere)) ? true : tr.selection ? false : was),
});

/** Says which drawn table or callout has the keyboard, by where it begins in the document; null for none. */
export const boxInUseEffect = StateEffect.define<number | null>();
/**
 * Where the drawn table or callout begins that has the keyboard. It stays drawn whatever is written in it, looked for or
 * undone: turned into text under the keyboard, it took the rest of the word with it.
 */
export const boxInUseField = StateField.define<number | null>({
	create: () => null,
	update(at, tr) {
		for (const effect of tr.effects) if (effect.is(boxInUseEffect)) return effect.value;
		return at === null ? null : tr.changes.mapPos(at, 1);
	},
});
