// The right button on what the editor shows in grey between the code: a parameter's name, who changed a line. It is no
// part of the text, and the editor's library leaves a click there to the menu of the browser, which the app does not
// show: no menu came, and the keyboard was nowhere. Nearly every line with a call has such words.
import { monaco } from "./monaco";

type WithMenu = monaco.editor.IEditorContribution & { showContextMenu(at: monaco.editor.IEditorMouseEvent["event"]): void };

/** Opens the editor's own menu there, for the place in the code that the words stand at. */
export function installMenuOnHints(editor: monaco.editor.IStandaloneCodeEditor): monaco.IDisposable {
	return editor.onContextMenu(({ event, target }) => {
		if (target.type !== monaco.editor.MouseTargetType.CONTENT_TEXT || !(target.detail as { injectedText?: unknown }).injectedText) return;
		editor.focus();
		const at = target.position;
		if (!editor.getSelections()?.some((chosen) => chosen.containsPosition(at))) editor.setPosition(at);
		editor.getContribution<WithMenu>("editor.contrib.contextmenu")?.showContextMenu(event);
	});
}
