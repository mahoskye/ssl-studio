// The box a line, a property or the words of a step are edited in, while it is open: one at a time in a view.
//
// What is typed in it is in no document until the box is left. Ctrl+S wrote the file without it, and Ctrl+W closed the
// tab with it, both without a word. So the view says that it holds text, and hands it over when a save or a close asks
// for what is still being typed (`holdsPendingEdit`, given in `hold`: state.ts). Text that can go nowhere any more, as
// the file has changed or the step is gone, is not dropped either: `lost` is given it.
import type { TypedFor } from "./state";

type Field = { value: string; readonly isConnected: boolean };

export function typedBox(hold: (commit: () => void, typed?: () => boolean, what?: TypedFor) => () => void, what: TypedFor & { lost?: (typed: string) => void } = {}) {
	let open: { el: Field; text: string; take: (typed: string) => void } | null = null;
	const typing = () => Boolean(open?.el.isConnected && open.el.value !== open.text);
	const release = hold(
		() => {
			if (typing()) open!.take(open!.el.value);
		},
		typing,
		{ ...what, open: () => Boolean(open?.el.isConnected) },
	);
	const gone = () => {
		if (!open) return;
		const { value, text } = { value: open.el.value, text: open.text };
		open = null;
		if (value !== text) what.lost?.(value);
	};
	return {
		/** A box is drawn: it shows `text`, and `take` puts what is typed in it in the document. */
		show(el: Field, text: string, take: (typed: string) => void) {
			gone();
			el.value = text;
			// As the box has it: a text area makes one kind of line end of all.
			open = { el, text: el.value, take };
		},
		/** What stood in the box is in the document now, or was given up. */
		done: () => void (open = null),
		/** After the view was drawn again: whether the box is still in it. */
		look: () => void (open && !open.el.isConnected && gone()),
		/** Takes the view out of those that are asked: it goes, with the box in it. */
		release: () => (release(), gone()),
	};
}
