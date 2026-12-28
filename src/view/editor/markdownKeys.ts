// What the keys do in a Markdown document's text in Monaco Source mode (matching
// CodeMirror 6 Live Preview 1:1): smart list Enter/Tab/Backspace, and Obsidian's
// inline formatting commands, whose keys are Markdown's own list in Settings
// (ADR 0041). Every rule lives in shared/markdownEdit.ts and
// shared/markdownEnter.ts and mutates only the touched ranges (ADR 0002).
import { fenced } from "../../shared/catalog";
import {
	editEach,
	insertLinkEdit,
	nextFootnoteNumber,
	smartListBackspace,
	smartListIndent,
	lineChange,
	toggleCheckboxLines,
	type TextChange,
	type TextEditResult,
} from "../../shared/markdownEdit";
import { toggleMarks } from "../../shared/markdownMarks";
import { linesWithoutTasks } from "../../shared/markdownBlocks";
import { closingMarksBelow, markdownEnters } from "../../shared/markdownEnter";
import { cellsChosen, focusRangeInTableEdit, TABLE_STEPS, tableStepOn } from "../../shared/markdownTables";
import { canonical, isPathReadOnly, notify } from "../state";
import { sayNoStep } from "./liveBridge";
import { monaco, onTyped } from "./monaco";

/**
 * Enter, when it is typing a line's end: not while a list of suggestions, a snippet or a rename has the key. A list
 * whose chosen word is there already does not have it (see `acceptSuggestionOnEnter`), nor one with nothing chosen.
 */
const typingWhile = (list: string) =>
	`editorTextFocus && !editorReadonly && editorLangId == 'markdown' && ${list} && !inlineSuggestionVisible && !inSnippetMode && !renameInputVisible && !parameterHintsVisible`;
export const TYPING = typingWhile("(!suggestWidgetVisible || !suggestionMakesTextEdit || !suggestWidgetHasFocusedSuggestion)");
/** The other keys are the list's as long as it is there: Tab takes what is marked in it. */
export const NO_LIST = typingWhile("!suggestWidgetVisible");
const MD_EDITABLE = "editorLangId == 'markdown' && !editorReadonly";

/** Makes the edits that `shared/` has for a text and the places chosen in it, given in the order of the text. */
function applyEdits(editor: monaco.editor.IStandaloneCodeEditor, source: string, compute: (text: string, places: { from: number; to: number }[]) => ReturnType<typeof editEach>) {
	const model = editor.getModel();
	const selections = editor.getSelections();
	if (!model || !selections?.length) return;
	const text = model.getValue();
	// The first one is the one that was there first, wherever it stands.
	const places = selections.map((sel, i) => ({ from: model.getOffsetAt(sel.getStartPosition()), to: model.getOffsetAt(sel.getEndPosition()), first: i === 0 })).sort((a, b) => a.from - b.from);
	const { edits, chosen } = compute(text, places);
	const positions = edits.map((edit) => ({ from: model.getPositionAt(edit.from), to: model.getPositionAt(edit.to) }));
	editor.pushUndoStop();
	editor.executeEdits(source, edits.map(({ insert }, i) => ({ range: new monaco.Range(positions[i]!.from.lineNumber, positions[i]!.from.column, positions[i]!.to.lineNumber, positions[i]!.to.column), text: insert, forceMoveMarkers: true })));
	const now = chosen.map(({ from, to }) => {
		const [s1, s2] = [model.getPositionAt(from), model.getPositionAt(to)];
		return new monaco.Selection(s1.lineNumber, s1.column, s2.lineNumber, s2.column);
	});
	const main = places.findIndex((each) => each.first);
	editor.setSelections([now[main]!, ...now.filter((_, i) => i !== main)]);
	editor.pushUndoStop();
	editor.focus();
}

/** Makes an edit for each cursor and selection. */
const applyOffsetEdit = (editor: monaco.editor.IStandaloneCodeEditor, source: string, compute: (text: string, from: number, to: number) => TextEditResult, also?: readonly TextChange[]) =>
	applyEdits(editor, source, (text, places) => editEach(places, (from, to) => compute(text, from, to), also));

/** Runs an Obsidian Markdown formatting action (`md-bold`, `md-italic`, etc.) on a Monaco editor. */
export function runMonacoMarkdownAction(editor: monaco.editor.IStandaloneCodeEditor, id: string): boolean {
	const model = editor.getModel();
	if (!model || model.getLanguageId() !== "markdown") return false;
	if (model.uri.scheme === "file" && isPathReadOnly(canonical(model.uri.fsPath))) {
		notify("Cannot edit a file inside a read-only workspace folder.", "error");
		return false;
	}
	switch (id) {
		case "md-bold":
			applyEdits(editor, "md-bold", (text, places) => toggleMarks(text, places, "**"));
			return true;
		case "md-italic":
			applyEdits(editor, "md-italic", (text, places) => toggleMarks(text, places, "*"));
			return true;
		case "md-strike":
			applyEdits(editor, "md-strike", (text, places) => toggleMarks(text, places, "~~"));
			return true;
		case "md-code":
			applyEdits(editor, "md-code", (text, places) => toggleMarks(text, places, "`"));
			return true;
		case "md-highlight":
			applyEdits(editor, "md-highlight", (text, places) => toggleMarks(text, places, "=="));
			return true;
		case "md-link":
			applyOffsetEdit(editor, "md-link", insertLinkEdit);
			return true;
		case "md-checkbox": {
			const lines = new Set<number>();
			for (const sel of editor.getSelections() ?? []) {
				const endLine = sel.endColumn === 1 && sel.endLineNumber > sel.startLineNumber ? sel.endLineNumber - 1 : sel.endLineNumber;
				for (let n = sel.startLineNumber; n <= endLine; n++) lines.add(n);
			}
			const numbers = [...lines].sort((a, b) => a - b);
			const edits: monaco.editor.IIdentifiedSingleEditOperation[] = [];
			const without = linesWithoutTasks(model.getValue(monaco.editor.EndOfLinePreference.LF));
			const toggled = toggleCheckboxLines(numbers.map((n) => model.getLineContent(n)), (at) => without(numbers[at]!));
			for (const [i, n] of numbers.entries()) {
				const line = model.getLineContent(n);
				const next = toggled[i]!;
				if (next !== line) {
					const { from, to, insert } = lineChange(line, next);
					edits.push({ range: new monaco.Range(n, from + 1, n, to + 1), text: insert, forceMoveMarkers: true });
				}
			}
			if (edits.length) {
				editor.pushUndoStop();
				editor.executeEdits("md-checkbox", edits);
				editor.pushUndoStop();
			}
			editor.focus();
			return true;
		}
		case "md-insert-footnote": {
			const sel = editor.getSelection();
			if (!sel) return false;
			const full = model.getValue();
			const ref = `[^${nextFootnoteNumber(full)}]`;
			const eol = model.getEOL();
			const lastLine = model.getLineCount();
			const lastCol = model.getLineMaxColumn(lastLine);
			const sep = full.endsWith(`${eol}${eol}`) ? "" : full.endsWith(eol) ? eol : `${eol}${eol}`;
			const def = `${sep}${ref}: `;
			editor.pushUndoStop();
			editor.executeEdits("md-insert-footnote", [
				{ range: sel, text: ref, forceMoveMarkers: true },
				{ range: new monaco.Range(lastLine, lastCol, lastLine, lastCol), text: def, forceMoveMarkers: true },
			]);
			const newLast = model.getLineCount();
			const newEndCol = model.getLineMaxColumn(newLast);
			const endPos = { lineNumber: newLast, column: newEndCol };
			editor.setPosition(endPos);
			editor.revealPositionInCenterIfOutsideViewport(endPos);
			editor.pushUndoStop();
			editor.focus();
			return true;
		}
		default:
			return tableStep(editor, model, id);
	}
}

/** Runs one of the commands for tables on the table at the cursor of the plain source, or on its rows that are chosen. */
function tableStep(editor: monaco.editor.IStandaloneCodeEditor, model: monaco.editor.ITextModel, id: string): boolean {
	const selection = editor.getSelection();
	if (!(id in TABLE_STEPS) || !selection) return false;
	const place = ({ lineNumber, column }: monaco.IPosition) => ({ line: lineNumber - 1, before: column - 1 });
	const at = cellsChosen(model.getValue(monaco.editor.EndOfLinePreference.LF), place(selection.getStartPosition()), place(selection.getEndPosition()));
	const edit = at && tableStepOn(id, at.table, at.cells);
	if (!edit) return sayNoStep(id, at && { row: at.cells.minRow }), false;
	const [first, last] = [edit.startLine + 1, edit.endLine + 1];
	const over = new monaco.Range(first, 1, last, model.getLineMaxColumn(last));
	const text = edit.lines.join(model.getEOL());
	// Lined up already: a change that nobody sees would be one that Undo takes back in vain.
	if (model.getValueInRange(over) === text) return editor.focus(), true;
	const chosen = focusRangeInTableEdit(edit, at.table.prefix);
	const placeOf = (offset: number) => {
		const above = edit.text.slice(0, offset).split("\n");
		return [first + above.length - 1, above.at(-1)!.length + 1] as const;
	};
	editor.pushUndoStop();
	editor.executeEdits(id, [{ range: over, text }]);
	editor.setSelection(new monaco.Selection(...placeOf(chosen.from), ...placeOf(chosen.to)));
	editor.pushUndoStop();
	editor.focus();
	return true;
}

/**
 * Binds Obsidian-style Markdown editing keys (Enter, Tab/Shift-Tab on lists, Backspace
 * on block markers) for this Monaco editor, and gives it Markdown's formatting commands,
 * so Source and Live Preview share identical text-editing ergonomics.
 */
export function continueLists(editor: monaco.editor.IStandaloneCodeEditor): monaco.IDisposable {
	const disposables: monaco.IDisposable[] = [];
	const plainEnter = () => editor.trigger("keyboard", "type", { text: "\n" });

	disposables.push(
		editor.addAction({
			id: "app.markdown-enter",
			label: "Markdown: start the next item of a list",
			precondition: MD_EDITABLE,
			keybindings: [monaco.KeyCode.Enter],
			keybindingContext: TYPING,
			run: () => {
				const model = editor.getModel();
				const selections = editor.getSelections();
				if (!model || !selections?.every((each) => each.isEmpty())) return plainEnter();
				const enters = markdownEnters(model.getValue(), selections.map((each) => model.getOffsetAt(each.getPosition())), model.getEOL());
				if (!enters) return plainEnter();
				applyOffsetEdit(editor, "markdown-list", (_text, at) => enters.edit(at), enters.also);
				editor.revealPosition(editor.getPosition()!);
			},
		}),
	);

	// Tab takes the first word of a list that has none marked: of a code block's languages.
	disposables.push(
		editor.addAction({
			id: "app.markdown-first-word",
			label: "Markdown: take the first word of the list",
			precondition: MD_EDITABLE,
			keybindings: [monaco.KeyCode.Tab],
			keybindingContext: typingWhile("suggestWidgetVisible && !suggestWidgetHasFocusedSuggestion"),
			run: () => editor.trigger("keyboard", "focusAndAcceptSuggestion", {}),
		}),
	);

	// Smart Tab / Shift+Tab on Markdown lists in Source mode.
	const bindListIndent = (direction: "indent" | "outdent", key: number) =>
		editor.addAction({
			id: `app.markdown-${direction}`,
			label: `Markdown: ${direction} list item`,
			precondition: MD_EDITABLE,
			keybindings: [key],
			keybindingContext: NO_LIST,
			run: () => {
				const model = editor.getModel();
				const sel = editor.getSelection();
				if (!model || !sel) return;
				const startLine = sel.startLineNumber;
				const endLine = sel.endColumn === 1 && sel.endLineNumber > startLine ? sel.endLineNumber - 1 : sel.endLineNumber;
				const fences = fenced(model.getValue());
				let anyList = false;
				const edits: monaco.editor.IIdentifiedSingleEditOperation[] = [];
				let colDelta = 0;
				for (let n = startLine; n <= endLine; n++) {
					const offset = model.getOffsetAt({ lineNumber: n, column: 1 });
					if (fences.some(([a, b]) => offset >= a && offset < b)) continue;
					const line = model.getLineContent(n);
					const res = smartListIndent(line, direction);
					if (res) {
						anyList = true;
						if (res.text !== line) {
							edits.push({ range: new monaco.Range(n, 1, n, model.getLineMaxColumn(n)), text: res.text, forceMoveMarkers: true });
							if (n === sel.positionLineNumber) colDelta = res.delta;
						}
					}
				}
				if (!anyList) {
					editor.trigger("keyboard", direction === "indent" ? "tab" : "outdent", null);
					return;
				}
				if (edits.length) {
					editor.pushUndoStop();
					editor.executeEdits(`markdown-${direction}`, edits);
					if (sel.isEmpty()) {
						const pos = sel.getPosition();
						editor.setPosition({ lineNumber: pos.lineNumber, column: Math.max(1, pos.column + colDelta) });
					}
					editor.pushUndoStop();
				}
			},
		});

	disposables.push(bindListIndent("indent", monaco.KeyCode.Tab));
	disposables.push(bindListIndent("outdent", monaco.KeyMod.Shift | monaco.KeyCode.Tab));

	// Smart Backspace right after a list/heading/quote marker in Source mode.
	disposables.push(
		editor.addAction({
			id: "app.markdown-backspace",
			label: "Markdown: strip list or heading marker",
			precondition: MD_EDITABLE,
			keybindings: [monaco.KeyCode.Backspace],
			keybindingContext: NO_LIST,
			run: () => {
				const model = editor.getModel();
				const selections = editor.getSelections();
				if (!model || selections?.length !== 1 || !selections[0]!.isEmpty()) {
					editor.trigger("keyboard", "deleteLeft", null);
					return;
				}
				const at = selections[0]!.getPosition();
				const line = model.getLineContent(at.lineNumber);
				const cut = smartListBackspace(line, at.column - 1);
				const offset = model.getOffsetAt(at);
				if (!cut || fenced(model.getValue()).some(([a, b]) => offset >= a && offset <= b)) {
					editor.trigger("keyboard", "deleteLeft", null);
					return;
				}
				editor.pushUndoStop();
				editor.executeEdits(
					"markdown-backspace",
					[{ range: new monaco.Range(at.lineNumber, cut.from + 1, at.lineNumber, cut.to + 1), text: "" }],
					[new monaco.Selection(at.lineNumber, cut.from + 1, at.lineNumber, cut.from + 1)],
				);
				editor.pushUndoStop();
			},
		}),
	);

	// Markdown's formatting commands, for the editor's own list of commands (F1). They have no keys here: Markdown's
	// keys are read by the shell before the editor sees a press (commands.ts), from the list Settings holds
	// (ADR 0041). A key written here as well went on working after it was changed there.
	const formatActions: [id: string, label: string][] = [
		["md-bold", "Markdown: Bold"],
		["md-italic", "Markdown: Italic"],
		["md-strike", "Markdown: Strikethrough"],
		["md-code", "Markdown: Inline code"],
		["md-highlight", "Markdown: Highlight"],
		["md-link", "Markdown: Insert link"],
		["md-checkbox", "Markdown: Toggle checkbox"],
	];
	for (const [id, label] of formatActions) {
		disposables.push(
			editor.addAction({
				id: `app.${id}`,
				label,
				precondition: MD_EDITABLE,
				run: () => void runMonacoMarkdownAction(editor, id),
			}),
		);
	}

	// The marks that end a block of code, typed over those that Enter had put there.
	disposables.push(
		onTyped(editor, (typed) => {
			const [model, at] = [editor.getModel(), editor.getPosition()];
			if (!/^[`~]$/.test(typed) || !model || !at || model.getLanguageId() !== "markdown" || editor.getSelections()?.length !== 1) return;
			const gone = closingMarksBelow(model.getValue(), model.getOffsetAt(at));
			if (!gone) return;
			const [from, to] = [model.getPositionAt(gone.from), model.getPositionAt(gone.to)];
			editor.executeEdits("markdown-marks", [{ range: new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column), text: "" }]);
		}),
	);

	return { dispose: () => disposables.forEach((d) => d.dispose()) };
}
