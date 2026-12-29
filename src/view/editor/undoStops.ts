// What a move of the cursor does to what was typed before it (ADR 0090).
//
// The editor ends a step of its undo when a key or a click moves the cursor, and not when the cursor is put somewhere: by
// "Go to Line", the outline, a found word, a file opened at a line. Text typed before such a jump and after it was then
// one step, and one Ctrl+Z took both back, one of them out of sight.
//
// Leaving a line is also when the indentation goes that the editor put on it and nobody wrote after. The editor takes it
// away with the next key typed; one who goes up and saves instead saved a line of nothing but a tab.
import type { monaco } from "./monaco";

/**
 * What the editor keeps to itself: the lines it indented in the last edit and that hold nothing else. It empties them with
 * the next one. Not in the published types; without it the lines stay as they are, as before.
 */
type OwnIndents = { _trimAutoWhitespaceLines?: number[] | null };

/** Empties the lines that hold only the editor's own indentation, now that no cursor is on them, as part of the step that put it there. */
export function emptyOwnIndents(model: monaco.editor.ITextModel, cursorLines: readonly number[]) {
	const own = (model as OwnIndents)._trimAutoWhitespaceLines;
	const left = (own ?? []).filter((line) => line <= model.getLineCount() && !cursorLines.includes(line) && /^[ \t]+$/.test(model.getLineContent(line)));
	if (!left.length) return;
	(model as OwnIndents)._trimAutoWhitespaceLines = null;
	// The key that moved the cursor has ended the step already. A step of its own would be a Ctrl+Z that does nothing one sees.
	model.popStackElement();
	model.pushEditOperations(null, left.map((line) => ({ range: { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: model.getLineMaxColumn(line) }, text: "" })), () => null);
}

/** What stands at the start of a line, by the grammar: 1 is a comment and 2 a string, going on from the line above. */
type Tokenized = { tokenization?: { getTokenTypeIfInsertingCharacter(line: number, column: number, character: string): number } };

/**
 * The text of a model as a save writes it: without the indentation that the editor has just put on a line and nobody has
 * written after. The model keeps it, so the cursor stays where it is and the next letter comes where it belongs. No other
 * line is touched, nor one within a comment or a string.
 */
export function textToSave(model: monaco.editor.ITextModel): string {
	const text = model.getValue();
	const own = ((model as OwnIndents)._trimAutoWhitespaceLines ?? []).filter(
		(line) => line <= model.getLineCount() && /^[ \t]+$/.test(model.getLineContent(line)) && ![1, 2].includes((model as Tokenized).tokenization?.getTokenTypeIfInsertingCharacter(line, 1, "x") ?? 0),
	);
	if (!own.length) return text;
	const lines = text.split("\n");
	for (const line of own) lines[line - 1] = lines[line - 1]!.replace(/^[ \t]+/, "");
	return lines.join("\n");
}

export function installUndoStops(editor: monaco.editor.IStandaloneCodeEditor, unsaved: () => boolean): monaco.IDisposable {
	return editor.onDidChangeCursorSelection((e) => {
		const model = editor.getModel();
		// The cursor that goes along with typing, or with an undo, is no move.
		if (!model || e.modelVersionId !== e.oldModelVersionId) return;
		// Nor is one that another editor's change of the same text has pushed along: the document view over this one, or
		// the other half of a split. The change is still being made then, and a step ended in the middle of it takes nothing
		// in: the change could not be undone, and the undo before it went into a text that had changed since.
		if (e.source === "modelChange" || e.source === "model") return;
		// Not in a file that was just saved: a look at another line would make it unsaved again. The next key does it there.
		if (unsaved()) emptyOwnIndents(model, [e.selection, ...e.secondarySelections].flatMap((s) => [s.startLineNumber, s.endLineNumber]));
		model.pushStackElement();
	});
}
