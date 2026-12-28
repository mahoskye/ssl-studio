// A double-click in a drawn document. Its first press puts the cursor into the words, and the marks of these come in with
// that: another place is under the pointer by the second one.
import { syntaxTree } from "@codemirror/language";
import { EditorSelection, type EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

type Word = { from: number; to: number };
type Press = { clientX: number; clientY: number };

/** True for a hand that only presses: it is never quite still. */
export const isStill = (now: Press, press: Press, most = 5): boolean => Math.hypot(now.clientX - press.clientX, now.clientY - press.clientY) < most;

/** The word at a place, without the marks that make it slanted or bold: the editor counts `_` as a letter. */
function wordOf(state: EditorState, at: number): Word | null {
	let word: Word | null = state.wordAt(at);
	if (!word || !state.sliceDoc(word.from, word.to).includes("_")) return word;
	const marks: Word[] = [];
	syntaxTree(state).iterate({ ...word, enter: ({ name, from, to }) => void (name === "EmphasisMark" && marks.push({ from, to })) });
	for (const { from, to } of marks) if (from <= word.from) word = { from: Math.max(word.from, to), to: word.to };
	for (const { from, to } of marks.reverse()) if (to >= word.to) word = { from: word.from, to: Math.min(word.to, from) };
	return word.from < word.to ? word : null;
}

/** The word at a place, or the one behind the marks that begin there. */
export function wordPressed(state: EditorState, at: number): Word | null {
	const line = state.doc.lineAt(at);
	const marks = /^(?:[*_~=`]+|!?\[+)+/.exec(line.text.slice(at - line.from))?.[0].length ?? 0;
	return wordOf(state, at) ?? (marks ? wordOf(state, at + marks) : null);
}

/**
 * Chooses the word that was pressed, where the second press stands on another place, and with the button held down the
 * words up to the pointer. The stars before the word were chosen, and Ctrl+I then put its own marks around those.
 */
export const doubleClickKeepsItsWord = () => {
	let first: { at: number; doc: EditorState["doc"]; press: Press } | null = null;
	return EditorView.mouseSelectionStyle.of((view, press) => {
		const plain = press.button === 0 && !press.shiftKey && !press.altKey && !press.ctrlKey && !press.metaKey;
		const before = first;
		first = null;
		if (plain && press.detail === 1) first = { at: view.posAtCoords({ x: press.clientX, y: press.clientY }, false), doc: view.state.doc, press };
		// The press before this one may have been on a table's cell or a button, and not have come here.
		const same = plain && press.detail === 2 && before?.doc === view.state.doc && isStill(press, before.press, 16);
		let word = same ? wordPressed(view.state, before.at) : null;
		if (!word) return null;
		return {
			get(now) {
				const { from, to } = word!;
				// Another word may be under it since the marks came in.
				if (isStill(now, press)) return EditorSelection.single(from, to);
				const at = view.posAtCoords({ x: now.clientX, y: now.clientY }, false);
				const there = wordPressed(view.state, at) ?? { from: at, to: at };
				return there.from < from ? EditorSelection.single(to, there.from) : EditorSelection.single(from, Math.max(to, there.to));
			},
			update: ({ changes, docChanged }) => void (docChanged && (word = { from: changes.mapPos(word!.from, 1), to: changes.mapPos(word!.to, -1) })),
		};
	});
};
