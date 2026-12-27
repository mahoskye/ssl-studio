// A double-click in a drawn document. Its first press puts the cursor into the words, and the marks of these come in with
// that: another place is under the pointer by the second one.
import type { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

/** The word at a place, or the one behind the marks that begin there. */
export function wordPressed(state: EditorState, at: number): { from: number; to: number } | null {
	const line = state.doc.lineAt(at);
	const marks = /^(?:[*_~=`]+|!?\[+)+/.exec(line.text.slice(at - line.from))?.[0].length ?? 0;
	return state.wordAt(at) ?? (marks ? state.wordAt(at + marks) : null);
}

/**
 * Chooses the word that was pressed, where the second press stands on another place. The stars before it were chosen, and
 * Ctrl+I then put its own marks around those. Anywhere else the editor does it, and words are chosen along with the mouse.
 */
export const doubleClickKeepsItsWord = () => {
	let first: { at: number; doc: EditorState["doc"] } | null = null;
	return EditorView.domEventHandlers({
		mousedown: (e, view) => {
			const at = e.button === 0 && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey ? view.posAtCoords({ x: e.clientX, y: e.clientY }, false) : null;
			if (at === null || e.detail !== 2) return void (first = at === null || e.detail > 1 ? null : { at, doc: view.state.doc });
			const word = first?.doc === view.state.doc ? wordPressed(view.state, first.at) : null;
			if (!word || (at > word.from && at < word.to)) return;
			e.preventDefault();
			view.focus();
			view.dispatch({ selection: { anchor: word.from, head: word.to }, userEvent: "select.pointer" });
			return true;
		},
	});
};
