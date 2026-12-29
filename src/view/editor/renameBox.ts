import { keysWaitFor } from "../typedAhead";
import type { monaco } from "./monaco";

/** What this needs of the editor's own box for a new name. */
interface RenameBox {
	_show(): void;
	afterRender(position: unknown, at?: unknown): void;
	_position?: monaco.Position;
	_visible?: boolean;
	_visibleContextKey: { set(value: boolean): void };
	_inputWithButton: { input: HTMLInputElement };
}

/**
 * The box for a new name has the keyboard as soon as it is drawn. The editor itself gives it the keyboard once, 0.1 s
 * after it was asked for. Where the window was not drawn by then, the box stood open, and the new name was typed into the
 * script.
 */
export function focusRenameBoxWhenDrawn(editor: monaco.editor.ICodeEditor) {
	const rename = editor.getContribution<monaco.editor.IEditorContribution & { _renameWidget?: RenameBox; run?: () => Promise<unknown> }>("editor.contrib.renameController");
	const box = rename?._renameWidget;
	if (!box) return;
	// The language server is asked first. What is typed meanwhile is the new name, or nothing where there is to be none.
	const run = rename.run?.bind(rename);
	if (run) rename.run = () => keysWaitFor(run, ".rename-box input");
	let waits = false;
	// The editor's own, but for the clock.
	box._show = () => {
		waits = true;
		editor.revealLineInCenterIfOutsideViewport(box._position!.lineNumber, 0);
		box._visible = true;
		box._visibleContextKey.set(true);
		editor.layoutContentWidget(box as unknown as monaco.editor.IContentWidget);
	};
	const drawn = box.afterRender.bind(box);
	box.afterRender = (position, at) => {
		drawn(position, at);
		if (!waits || position === null) return;
		waits = false;
		// Once the editor is done with drawing.
		queueMicrotask(() => {
			if (!box._visible) return;
			const { input } = box._inputWithButton;
			input.focus();
			input.setSelectionRange(Number(input.getAttribute("selectionStart")), Number(input.getAttribute("selectionEnd")));
		});
	};
}
