// Indentation as a script is typed, asked of the language server's formatter (shared/formatterIndent.ts,
// ADR 0036). After Enter the new line is put where the formatter would put a line there; after a ";" the
// statement it ends is put where the formatter puts it, which is what takes ":ENDIF;" back out.
//
// Only the line's leading spaces and tabs are changed, and only if the text asked about is still the text: an
// answer comes a moment after the key, and what was typed in that moment is not undone by it.
//
// That is for those who turn it on. Without it, and before it answers, Enter after a line that opens a block goes one
// level in at once, and the ";" of ":ENDIF;" or ":ELSE;" takes that line back out, by what the server said when it
// started (shared/blockIndent.ts, ADR 0068 and 0069): nothing is asked, and no other line is touched.
import { snapshot } from "solid-js";
import { asCode, blockAt, indentBelow, indentOf, indentWithin, isEnd, isEnter, levelsAfterEnter, levelWith, NO_BLOCK_WORDS, openedAt, roleOf, type BlockWords, type LineRole } from "../../shared/blockIndent";
import { columnAfterIndent, newLineIndent, newLineQuestion, ownLineIndent, ownLineQuestion, typedForIndent } from "../../shared/formatterIndent";
import { readClipboard } from "../clipboard";
import { session } from "../lsp/session";
import { folderForPath, isPathReadOnly, notify, resolveLiveSettingsForPath, state } from "../state";
import { monaco, sslCommentTokens } from "./monaco";
import { writtenElsewhere } from "./writeAnew";

function modelPathOf(model: monaco.editor.ITextModel): string | undefined {
	return model.uri?.scheme === "file" ? model.uri.fsPath || model.uri.path : model.uri?.path;
}

function isEditorOrModelReadOnly(editor: monaco.editor.IStandaloneCodeEditor, model: monaco.editor.ITextModel): boolean {
	const readOnlyOpt = monaco.editor?.EditorOption?.readOnly;
	if (readOnlyOpt !== undefined && typeof editor.getOption === "function" && editor.getOption(readOnlyOpt)) return true;
	const p = modelPathOf(model);
	return Boolean(p && isPathReadOnly(p, snapshot(state).workspace));
}

function selectionLike(selection: monaco.Selection, ...at: ConstructorParameters<typeof monaco.Selection>): monaco.Selection {
	const Ctor = monaco.Selection ?? (selection.constructor as typeof monaco.Selection);
	return new Ctor(...at);
}

let words: BlockWords = NO_BLOCK_WORDS;
/** Has the server say what its keywords do to a block: now if it is there, and again each time one has started. */
function learnWords(): () => void {
	const learn = () =>
		session.blockWords().then(
			(said) => {
				if (said.hold.size) words = said;
			},
			// Not there, or it stopped: what an earlier one said stands, and the next one is asked.
			() => {},
		);
	void learn();
	return session.onReady(() => void learn());
}

/** The part of Monaco's tokens read here. Its own Enter reads the same; it is not in the published types. */
type Tokenized = {
	tokenization?: {
		isCheapToTokenize(line: number): boolean;
		forceTokenization(line: number): void;
		getLineTokens(line: number): { getCount(): number; getEndOffset(i: number): number; getStandardTokenType(i: number): number };
		getTokenTypeIfInsertingCharacter(line: number, column: number, character: string): number;
	};
};
/** Whether a line begins inside a string that a line above has left open. Of an empty line its tokens do not tell. */
const beginsInString = (model: monaco.editor.ITextModel, line: number) => (model as Tokenized).tokenization?.getTokenTypeIfInsertingCharacter(line, 1, "x") === 2;

/**
 * How many lines the grammar may be made to read on the way to the one asked for. Each edit leaves the lines under it to
 * be read again in a quiet moment, which fast typing and a second cursor do not wait for.
 */
const LINES_BEHIND = 2000;

/**
 * A line as `openedAt` reads it, by the grammar's comments and strings. Null where the grammar is too far behind, as
 * at the end of a long file that has just been opened.
 */
function codeAt(model: monaco.editor.ITextModel, line: number): string | null {
	const read = (model as Tokenized).tokenization;
	if (!read) return null;
	let near = line;
	while (near > 1 && line - near < LINES_BEHIND && !read.isCheapToTokenize(near)) near--;
	if (!read.isCheapToTokenize(near)) return null;
	read.forceTokenization(line);
	const tokens = read.getLineTokens(line);
	const all = [...Array(tokens.getCount()).keys()];
	return asCode(
		model.getLineContent(line),
		all.map((i) => tokens.getEndOffset(i)),
		all.map((i) => tokens.getStandardTokenType(i)),
	);
}

/** Whether a line is one comment and nothing else, by what the language configuration says one opens and closes with. */
function isComment(text: string): boolean {
	const own = text.trim();
	const { open, close } = sslCommentTokens?.() ?? {};
	return Boolean(open && close && own.startsWith(open) && own.indexOf(close) === own.length - close.length);
}

/** Puts each cursor that Enter has just left under an opened block one level in from it, and the code it took down with it. */
function indentAfterOpener(editor: monaco.editor.IStandaloneCodeEditor, model: monaco.editor.ITextModel) {
	const selections = editor.getSelections();
	if (!words.hold.size || !selections || editor.getModel() !== model || isEditorOrModelReadOnly(editor, model)) return;
	const { insertSpaces, indentSize, tabSize } = model.getOptions();
	const level = insertSpaces ? " ".repeat(indentSize ?? tabSize) : "\t";
	const edits: (monaco.editor.IIdentifiedSingleEditOperation & { isAutoWhitespaceEdit: boolean })[] = [];
	const after = selections.map((selection) => {
		const line = selection.positionLineNumber;
		const was = model.getLineContent(line);
		if (line < 2 || !selection.isEmpty()) return selection;
		if (was.trim()) {
			const now = levelsAfterEnter(line, (n) => model.getLineContent(n), (n) => codeAt(model, n), words, level, (n) => isComment(model.getLineContent(n)));
			for (const [at, indent] of [[line - 1, now.above], [line, now.code]] as const)
				if (indent !== null) edits.push({ range: new monaco.Range(at, 1, at, indentOf(model.getLineContent(at)).length + 1), text: indent, isAutoWhitespaceEdit: false });
			if (now.code === null) return selection;
			return selectionLike(selection, line, now.code.length + 1, line, now.code.length + 1);
		}
		const from = openedAt(line - 1, (n) => codeAt(model, n), words.hold);
		if (from === null) return selection;
		const now = indentOf(model.getLineContent(from)) + level;
		if (now === was) return selection;
		// Only added to where it can be: the editor then takes these spaces away again if the line is left empty, as it
		// does with those it put there itself.
		const added = now.startsWith(was);
		edits.push({ range: new monaco.Range(line, added ? was.length + 1 : 1, line, was.length + 1), text: added ? now.slice(was.length) : now, isAutoWhitespaceEdit: true });
		return selectionLike(selection, line, now.length + 1, line, now.length + 1);
	});
	if (edits.length) editor.executeEdits("indent", edits, () => after);
}

/** Takes each line that a ";" has just ended back out to its block, where it ends one or goes on with one. */
function outdentCloser(editor: monaco.editor.IStandaloneCodeEditor, model: monaco.editor.ITextModel) {
	const selections = editor.getSelections();
	if (!words.end.size || !selections || editor.getModel() !== model || isEditorOrModelReadOnly(editor, model)) return;
	// Most lines hold no keyword, and need not be read by the grammar to know that.
	const read = (line: number) => (/:[a-z]/i.test(model.getLineContent(line)) ? codeAt(model, line) : "");
	const edits: monaco.editor.IIdentifiedSingleEditOperation[] = [];
	const after = selections.map((selection) => {
		const { positionLineNumber: line, positionColumn: column } = selection;
		const text = model.getLineContent(line);
		// The ";" of a comment, or one with more of the line after it, has not ended the statement.
		if (!selection.isEmpty() || text.slice(column - 1).trim() || read(line)?.[column - 2] !== ";") return selection;
		const level = levelWith(line, read, words);
		if (level === null) return selection;
		const was = indentOf(text);
		const now = indentOf(model.getLineContent(level));
		// Out and never in: a line that stands where it is wanted, or was put further out by hand, stays.
		if (now.length >= was.length || !was.startsWith(now)) return selection;
		edits.push({ range: new monaco.Range(line, now.length + 1, line, was.length + 1), text: "" });
		const moved = column - (was.length - now.length);
		return selectionLike(selection, line, moved, line, moved);
	});
	if (!edits.length) return;
	// A step of its own to undo: the line goes back in, and what was typed stays.
	editor.pushUndoStop();
	editor.executeEdits("indent", edits, () => after);
}

/** The lines of a text that is in no editor, as code (`codeAt`), and which of them begin inside a string. */
function linesAsCode(text: string, language: string): { code: (string | null)[]; within: boolean[] } {
	const model = monaco.editor.createModel(text, language);
	try {
		const lines = model.getLinesContent();
		return { code: lines.map((_, i) => codeAt(model, i + 1)), within: lines.map((_, i) => beginsInString(model, i + 1)) };
	} finally {
		model.dispose();
	}
}

/** The line that was copied last with nothing chosen, if that was what was copied last. */
let lineCopied: string | null = null;
const unbroken = (text: string) => text.replace(/\r\n?/g, "\n");
/** Has `lineCopied` know of what is copied or cut in an editor, before that is done. */
function noteCopiedLine(editor: monaco.editor.IStandaloneCodeEditor): () => void {
	const page = editor.getContainerDomNode?.()?.ownerDocument;
	const note = () => {
		const [model, selections] = [editor.getModel(), editor.getSelections()];
		const line = editor.hasTextFocus() && model && selections?.length === 1 && selections[0]!.isEmpty() ? selections[0]!.positionLineNumber : null;
		if (line !== null) lineCopied = `${model!.getLineContent(line)}\n`;
		else if (editor.hasTextFocus()) lineCopied = null;
	};
	for (const each of ["copy", "cut"] as const) page?.addEventListener(each, note, true);
	return () => {
		for (const each of ["copy", "cut"] as const) page?.removeEventListener(each, note, true);
	};
}

/**
 * Pastes a block at the level of the place it is pasted at, as Sublime Text's "Paste and Indent": the block is moved as a
 * whole, and stands as it was within itself. Pasted behind text, or at several cursors, it goes in as it is. A line that
 * was copied whole, with nothing chosen, goes above the one with the cursor, as with the plain key.
 */
export function pasteIndented(editor: monaco.editor.IStandaloneCodeEditor, copied: string) {
	const model = editor.getModel();
	const [selection, ...others] = editor.getSelections() ?? [];
	if (!model || !selection || isEditorOrModelReadOnly(editor, model)) return;
	const wholeLine = lineCopied !== null && unbroken(copied) === lineCopied;
	const above = selection.isEmpty() && wholeLine;
	const { startLineNumber: line, endLineNumber } = selection;
	const [startColumn, endColumn] = above ? [1, 1] : [selection.startColumn, selection.endColumn];
	const before = model.getLineContent(line).slice(0, startColumn - 1);
	const asItIs = () => editor.trigger("keyboard", "paste", { text: copied, pasteOnNewLine: wholeLine });
	if (others.length || before.trim()) return asItIs();
	const { insertSpaces, indentSize, tabSize } = model.getOptions();
	const level = insertSpaces ? " ".repeat(indentSize ?? tabSize) : "\t";
	const rest = model.getLineContent(endLineNumber).slice(endColumn - 1);
	const textAt = (n: number) => model.getLineContent(n);
	// What stands in a string is another language's: SQL has no ";" at the end of its lines.
	const inString = model.getLanguageId() === "ssl" && codeAt(model, line) !== null && beginsInString(model, line);
	const isSsl = model.getLanguageId() === "ssl" && !inString;
	const { code, within } = isSsl ? linesAsCode(copied, "ssl") : { code: [], within: [] };
	const roles = code.map((_, i): LineRole => roleOf(i + 1, (n) => code[n - 1] ?? null, words));
	// Blanks in front of the cursor were put there for what comes: by Enter, or by hand.
	const first = copied.split(/\r\n?|\n/).findIndex((each) => each.trim());
	// What ends a block stands level with its beginning, wherever that is.
	const block = roles[first]?.out ? levelWith(line, (n) => (n === line ? code[first]! : codeAt(model, n)), words) : null;
	const comment = (n: number) => isSsl && Boolean(textAt(n).trim()) && codeAt(model, n)?.trim() === "";
	const placed =
		block !== null ? indentOf(textAt(block))
		: before && !rest.trim() ? before
		: inString ? indentBelow(line, textAt, textAt, NO_BLOCK_WORDS, level)! + (beginsInString(model, line - 1) ? "" : level)
		: indentBelow(line, textAt, (n) => codeAt(model, n), isSsl ? words : NO_BLOCK_WORDS, level, comment);
	// What goes into the middle of a statement is a part of one: its lines are level, but for what a bracket holds.
	if (placed === null && isSsl) {
		let open = 0;
		const statement = roles.findIndex((role) => role.code && !role.goesOn);
		code.slice(0, statement < 0 ? undefined : statement).forEach((line, i) => {
			for (const each of line?.match(/[([{)\]}]/g) ?? []) open += "([{".includes(each) ? 1 : -1;
			roles[i] = { ...roles[i]!, goesOn: open > 0 };
		});
	}
	// A line that is written over tells where, or the one above.
	const there = placed ?? (textAt(line).trim() ? indentOf(textAt(line)) : indentWithin(line, textAt, (n) => codeAt(model, n), level));
	const moved = blockAt(copied, there, { insertSpaces, tabSize: indentSize ?? tabSize }, isSsl ? (i) => roles[i]! : undefined, (i) => within[i] ?? false);
	if (moved === null) return asItIs();
	// Whole lines pasted in front of code: that code keeps the place it has. On a line further down it has its own.
	const left = endLineNumber > line ? textAt(endLineNumber).slice(0, endColumn - 1) : before;
	const text = moved + (moved.endsWith("\n") && rest.trim() ? (left.trim() ? before : left) : "");
	editor.pushUndoStop();
	// Blanks alone behind the cursor were the indentation of the line, which it has now.
	const upTo = rest.trim() ? endColumn : model.getLineMaxColumn(endLineNumber);
	editor.executeEdits("paste", [{ range: new monaco.Range(line, 1, endLineNumber, upTo), text, forceMoveMarkers: true }]);
	editor.pushUndoStop();
	editor.revealPositionInCenterIfOutsideViewport(editor.getPosition()!);
}

/** "Paste and Indent" with its key, in the right button's menu and the palette. A document's key pastes plain text instead. */
export function installPasteAndIndent(editor: monaco.editor.IStandaloneCodeEditor): monaco.IDisposable {
	const stopNoting = noteCopiedLine(editor);
	const action = editor.addAction({
		id: "app.paste-and-indent",
		label: "Paste and Indent",
		precondition: "!editorReadonly && editorLangId != 'markdown'",
		keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyV],
		contextMenuGroupId: "9_cutcopypaste",
		contextMenuOrder: 4.5,
		run: async () => {
			const model = editor.getModel();
			const held = await readClipboard(true);
			if (editor.getModel() !== model) return;
			if (!held) return notify("This window was not allowed to read the clipboard. Paste with the keyboard.");
			pasteIndented(editor, held.plain);
		},
	});
	return {
		dispose() {
			stopNoting();
			action.dispose();
		},
	};
}

export function installFormatterIndent(editor: monaco.editor.IStandaloneCodeEditor): monaco.IDisposable {
	const stopLearning = learnWords();
	let asked = 0;
	let applying = false;

	function atOnce(does: typeof indentAfterOpener, model: monaco.editor.ITextModel) {
		applying = true;
		try {
			does(editor, model);
		} finally {
			applying = false;
		}
	}

	async function indent(model: monaco.editor.ITextModel, typed: "line" | "end", mine: number) {
		if (isEditorOrModelReadOnly(editor, model)) return;
		const selections = editor.getSelections();
		// One cursor, in the editor the key was pressed in: several cursors are several lines, each asked for apart.
		if (!selections || selections.length !== 1 || !selections[0]!.isEmpty() || editor.getModel() !== model) return;
		const at = selections[0]!.getPosition();
		const line = at.lineNumber;
		const lineEnd = () => new monaco.Range(1, 1, line, model.getLineMaxColumn(line));
		const lineStart = new monaco.Range(1, 1, line, 1);
		// A ";" with more of the line after it has not ended the line: the statement is still being written.
		if (typed === "end" && model.getLineContent(line).slice(at.column - 1).trim()) return;
		const about = model.getValueInRange(typed === "line" ? lineStart : lineEnd());
		const options = model.getOptions();
		const modelPath = modelPathOf(model);
		const folderRoot = model.uri?.scheme === "file" && modelPath ? folderForPath(modelPath, snapshot(state).workspace)?.path : undefined;
		let formatted: string;
		try {
			formatted = await session.formatText(
				typed === "line" ? newLineQuestion(about) : ownLineQuestion(about),
				{ tabSize: options.tabSize, insertSpaces: options.insertSpaces },
				model.uri.path,
				folderRoot,
			);
		} catch {
			// No server to ask, or it would not format this: the line stays as the editor left it.
			return;
		}
		if (mine !== asked || model.isDisposed() || editor.getModel() !== model || line > model.getLineCount()) return;
		if (isEditorOrModelReadOnly(editor, model)) return;
		if (model.getValueInRange(typed === "line" ? lineStart : lineEnd()) !== about) return;
		const text = model.getLineContent(line);
		const now = typed === "line" ? newLineIndent(formatted) : ownLineIndent(formatted, text);
		const was = /^[ \t]*/.exec(text)![0];
		if (now === null || now === was) return;
		const cursors = editor.getSelections() ?? [];
		const shift = (lineNumber: number, column: number) => (lineNumber === line ? columnAfterIndent(column, was, now) : column);
		const moved = cursors.map((s) => {
			return selectionLike(s, s.selectionStartLineNumber, shift(s.selectionStartLineNumber, s.selectionStartColumn), s.positionLineNumber, shift(s.positionLineNumber, s.positionColumn));
		});
		applying = true;
		try {
			editor.executeEdits("indent", [{ range: new monaco.Range(line, 1, line, was.length + 1), text: now }], () => moved);
		} finally {
			applying = false;
		}
	}

	const typing = editor.onDidChangeModelContent((event) => {
		if (applying || event.isUndoing || event.isRedoing || event.isFlush) return;
		const model = editor.getModel();
		if (!model || model.getLanguageId() !== "ssl" || !editor.hasTextFocus() || writtenElsewhere(model)) return;
		// The cursors are put after what was typed once the change is made: they are read then, and nothing is drawn between.
		if (event.changes.some((change) => change.text === ";" || change.text.includes("\n")))
			queueMicrotask(() => {
				if (model.isDisposed()) return;
				const cursors = editor.getSelections()?.length ?? 0;
				if (isEnter(event.changes, cursors)) atOnce(indentAfterOpener, model);
				else if (isEnd(event.changes, cursors)) atOnce(outdentCloser, model);
			});
		const cur = snapshot(state);
		const effective = resolveLiveSettingsForPath(modelPathOf(model), cur.workspace);
		if (!effective.indentOnType || cur.lsp.state !== "running" || !session.answering) return;
		if (isEditorOrModelReadOnly(editor, model)) return;
		const typed = typedForIndent(event.changes);
		if (!typed) return;
		const mine = ++asked;
		// The cursor is put after what was typed once the change is made: it is read then.
		queueMicrotask(() => void indent(model, typed, mine));
	});
	return {
		dispose() {
			stopLearning();
			typing.dispose();
		},
	};
}
