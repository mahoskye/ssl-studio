// The box a line, a property or the words of a step are edited in, while it is open: one at a time in a view.
//
// What is typed in it is in no document until the box is left. Ctrl+S wrote the file without it, and Ctrl+W closed the
// tab with it, both without a word. So the view says that it holds text, and hands it over when a save, a close or the
// agent asks for what is still being typed (`holdsPendingEdit`, given in `hold`: state.ts).

type Field = { value: string; readonly isConnected: boolean };

export function typedBox(hold: (commit: () => void, typed?: () => boolean) => () => void) {
	let open: { el: Field; text: string; take: (typed: string) => void } | null = null;
	const typing = () => Boolean(open?.el.isConnected && open.el.value !== open.text);
	return {
		/** A box is drawn: it shows `text`, and `take` puts what is typed in it in the document. */
		show(el: Field, text: string, take: (typed: string) => void) {
			el.value = text;
			// As the box has it: a text area makes one kind of line end of all.
			open = { el, text: el.value, take };
		},
		/** Takes the view out of those that are asked. */
		release: hold(() => {
			if (typing()) open!.take(open!.el.value);
		}, typing),
	};
}
