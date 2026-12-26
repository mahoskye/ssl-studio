/** What of the code editor the find bar's place depends on. */
interface LaidOut {
	getDomNode(): { querySelector(selector: string): unknown } | null;
	getLayoutInfo(): { width: number; height: number };
	layout(size?: { width: number; height: number }): void;
}

/**
 * Brings back a find bar the editor has hidden for want of room. It does so when a document or a table is in front of
 * the code, and looks again only when its size changes while it has a text. Shown again, the editor is measured before
 * it gets its text, so the bar stayed hidden and yet open: Ctrl+F did nothing, and what was typed to be found was typed
 * into the script.
 */
export function bringFindBarBack(editor: LaidOut): boolean {
	if (!editor.getDomNode()?.querySelector(".find-widget.hiddenEditor")) return false;
	const { width, height } = editor.getLayoutInfo();
	if (width <= 1) return false;
	editor.layout({ width: width - 1, height });
	editor.layout({ width, height });
	return true;
}
