// Which drawn tables and callouts of a document are being written in, and which was left only for a search.
import { getSearchQuery, searchPanelOpen, setSearchQuery } from "@codemirror/search";
import { Annotation, type Extension, StateEffect, StateField, type Transaction } from "@codemirror/state";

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

/** Whether the cursor was last put where it is in the text itself, and no drawn table or callout has been written in since. */
export const inTheTextField = StateField.define<boolean>({
	create: () => false,
	update: (was, tr) => (tr.effects.some((effect) => effect.is(keepDrawn)) ? false : was || Boolean(tr.selection && ["select", "input", "delete", "move"].some((event) => tr.isUserEvent(event)))),
});

/** Asks for the box at this place to be opened, with its caret there, when the text has the keyboard. */
export const openBox = StateEffect.define<number>();
/** Says that a cell or a box of the drawn table or callout that begins there is being written in. */
export const keepDrawn = StateEffect.define<number>();
/** Whether the cursor stands where a cell or a box that is written in has it. In the text it is beside the block there. */
export const inTheBoxField = StateField.define<boolean>({
	create: () => false,
	update: (was, tr) => tr.effects.some((effect) => effect.is(keepDrawn)) || (was && !tr.selection),
});
/** On what a drawn table or callout writes itself, from its cells and boxes. */
export const byTheBox = Annotation.define<boolean>();
/** On words beside a drawn table or callout that were given empty lines around them. */
export const roomMade = Annotation.define<boolean>();
/** Says that a drawn block was taken away here, with the keyboard in it. */
export const blockGone = StateEffect.define<number>();
/** The place where that was, until something is written or the cursor is moved. */
export const blockGoneField = StateField.define<number | null>({
	create: () => null,
	update(was, tr) {
		for (const effect of tr.effects) if (effect.is(blockGone)) return effect.value;
		return tr.docChanged || tr.selection ? null : was;
	},
});
/** Says what was chosen in a cell or a callout before the change that an undo takes back: it is chosen there again. */
export const chosenAgain = StateEffect.define<{ from: number; to: number }>();
/** On what an undo or a redo changes. */
export const byUndo = Annotation.define<boolean>();
/** On a change that was not made in this editor: by the agent, in another pane, on the disk. */
export const fromOutside = Annotation.define<boolean>();

/** True when the search does something: the bar opens, looks for something else, goes to a match or replaces one. */
const searchActs = (tr: Transaction): boolean =>
	tr.isUserEvent("select.search") ||
	tr.isUserEvent("input.replace") ||
	searchPanelOpen(tr.state) !== searchPanelOpen(tr.startState) ||
	tr.effects.some((effect) => effect.is(setSearchQuery) && !effect.value.eq(getSearchQuery(tr.startState)));

/**
 * Where the drawn tables and callouts begin that were written in since the search last did something. They stay drawn,
 * whatever is in them that is looked for. Turned into text under the keyboard, one took the rest of the word with it; and
 * turned into text as the keyboard left it, it moved the page under the mouse, and words were chosen that nobody chose.
 */
export const keptDrawnField = StateField.define<readonly number[]>({
	create: () => [],
	update(kept, tr) {
		if (kept.length && searchActs(tr)) kept = [];
		// What stands there now may be something else: a new one is text until it is written.
		if (kept.length && tr.docChanged) kept = kept.map((at) => tr.changes.mapPos(at, 1)).filter((at) => /[|>]/.test(tr.newDoc.lineAt(at).text));
		for (const effect of tr.effects) if (effect.is(keepDrawn) && !kept.includes(effect.value)) kept = [...kept, effect.value];
		return kept;
	},
});

/** All that an editor with drawn tables and callouts has to know of them. */
export const boxState: Extension = [searchBegunField, keptDrawnField, inTheTextField, inTheBoxField, blockGoneField];
