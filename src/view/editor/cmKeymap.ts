// Obsidian-grade Markdown keymap + full VS Code / Monaco command & menu parity
// for CodeMirror 6 Live Preview (ADR 0028).
// Every edit mutates the underlying plain Markdown text directly (ADR 0002).
import { completionStatus } from "@codemirror/autocomplete";
import {
	copyLineDown,
	copyLineUp,
	cursorMatchingBracket,
	defaultKeymap,
	deleteLine,
	deleteToLineEnd,
	deleteToLineStart,
	historyKeymap,
	indentLess,
	indentMore,
	insertBlankLine,
	insertNewline,
	moveLineDown,
	moveLineUp,
	redo,
	redoDepth,
	redoSelection,
	selectAll,
	selectLine,
	selectMatchingBracket,
	selectParentSyntax,
	toggleBlockComment,
	toggleComment,
	toggleLineComment,
	toggleTabFocusMode,
	undo,
	undoDepth,
	undoSelection,
} from "@codemirror/commands";
import { foldAll, foldCode, foldKeymap, unfoldAll, unfoldCode } from "@codemirror/language";
import { closeSearchPanel, findNext, findPrevious, getSearchQuery, gotoLine, openSearchPanel, search, searchKeymap, SearchCursor, searchPanelOpen, selectNextOccurrence, selectSelectionMatches } from "@codemirror/search";
import { alongWithTheBox, apartFromTheBox, besideTheCursor, boxesFollowed, boxesWhole, boxNotNibbled, boxOver, staysAsText, writesBeside } from "./cmFollowBoxes";
import { fromOutside, inTheBoxField, inTheTextField, keepDrawn, keptDrawnField, searchBegunHere } from "./cmBoxState";
import { cmFindPanel, isForTheBar, openFind } from "./cmFindPanel";
import { Compartment, EditorSelection, Prec, type ChangeSpec, type Extension, type SelectionRange, type Text } from "@codemirror/state";
import { EditorView, keymap, runScopeHandlers, ViewPlugin, type Command, type KeyBinding } from "@codemirror/view";
import { fenced } from "../../shared/catalog";
import { linkWritten } from "../../shared/docLinks";
import { liveKeyName } from "../../shared/editorKeymap";
import { DRAG_TYPE, dropEffectFor } from "../../shared/editorDocHelpers";
import { htmlToMarkdown, looksLikeRichHtml, tsvToMarkdownTable } from "../../shared/htmlToMarkdown";
import { nameFor } from "../../shared/namedLinks";
import { baseName, dirName, isInside, relativePath } from "../../shared/paths";
import type { DocFile } from "../../shared/protocol";
import {
	editEach,
	insertLinkEdit,
	nextFootnoteNumber,
	parseCalloutHeader,
	pasteUrlOverSelection,
	smartListBackspace,
	smartListIndent,
	lineChange,
	toggleCheckboxLines,
	type TextChange,
	type TextEditResult,
	WRAP_PAIRS,
} from "../../shared/markdownEdit";
import { toggleMarks } from "../../shared/markdownMarks";
import { linesWithoutTasks } from "../../shared/markdownBlocks";
import {
	createEmptyTable,
	deleteTableColumn,
	deleteTableRow,
	docLineToTableRow,
	enterTableRow,
	focusRangeInTableEdit,
	formatTable,
	insertTableColumn,
	insertTableRow,
	locateTableCell,
	moveTableColumn,
	moveTableRow,
	parseMarkdownTable,
	setTableAlignment,
	sortTableByColumn,
	stepTableCell,
	type MarkdownTable,
	type TableEdit,
} from "../../shared/markdownTables";
import { closingMarksBelow, markdownEnters } from "../../shared/markdownEnter";
import { backend } from "../backend";
import { readClipboard } from "../clipboard";
import { displayKeyForPlatform, isMacPlatform } from "../keys";
import { docs } from "../project";
import { showPanel } from "../panels/registry";
import { canonical, folderForPath, notify, openLinePicker, state as appState, workspaceResetEpoch } from "../state";
import { CARDS, NOT_FROM_A_BOX, PAGE_BOXES, worksFromAPageBox } from "./liveBridge";
import { aboutToWrite } from "./undoCursors";
import { focusLiveWidgetAt, historyFallbackFacet, rawEditBlockField, type BoxHeld, type CalloutWidgetHost, type HistoryFallback, type TableWidgetHost } from "./cmLiveShared";
import { IMAGE_FILE_RE, saveImageAttachment } from "./imageResolve";
import {
	computeDuplicateLineOrSelection,
	computeInsertLineAbove,
	computeInsertLineBelow,
	computeJoinLines,
	computeSelectLine,
	type PureLineEdit,
} from "./markdownHtml";

export {
	computeDuplicateLineOrSelection,
	computeInsertLineAbove,
	computeInsertLineBelow,
	computeJoinLines,
	computeSelectLine,
	historyFallbackFacet,
	type HistoryFallback,
	type PureLineEdit,
};

export const cmUndo: Command = (view) => {
	if (view.state.readOnly) return false;
	const fallback = view.state.facet(historyFallbackFacet);
	if (fallback) return fallback.undo();
	return undoDepth(view.state) > 0 ? undo(view) : false;
};

export const cmRedo: Command = (view) => {
	if (view.state.readOnly) return false;
	const fallback = view.state.facet(historyFallbackFacet);
	if (fallback) return fallback.redo();
	return redoDepth(view.state) > 0 ? redo(view) : false;
};

/**
 * Where the search ends is where typing goes on. While it is open a table stands as text and the match in it is
 * chosen; drawn again, the table has its cells, and the text around it took what was typed: it landed under the table,
 * and the next paragraph became one of its rows. So the cell is opened, with the match in it chosen. Where the search
 * went nowhere, the box it was begun in is opened again just as it was.
 */
const findEndsInTheCell = EditorView.updateListener.of((update) => {
	if (!searchPanelOpen(update.startState) || searchPanelOpen(update.state)) return;
	const { view } = update;
	const begun = begunIn.get(view);
	begunIn.delete(view);
	if (cardInUse()) return;
	intoTheBox(view, begun?.doc.eq(view.state.doc) && begun.main.eq(view.state.selection.main) ? begun.held : null);
});

/** The box a search was begun in as it was then, and the document and what was selected in it as the box was left. */
const begunIn = new WeakMap<EditorView, { held: BoxHeld | null; doc: Text; main: SelectionRange }>();
/** The box a search ended in, what it held and what was selected in the text then. */
const endedIn = new WeakMap<EditorView, { box: Element; value: string; from: number | null; to: number | null; match: SelectionRange }>();
/** The box that has the keyboard: a cell of a drawn table, or the title or the text of a callout. */
const boxInUse = () => {
	const box = document.activeElement;
	return (box instanceof HTMLTextAreaElement || box instanceof HTMLInputElement) && box.matches(PAGE_BOXES) ? box : null;
};

/** Opens the box of a drawn table or callout that the selection is in, with what is selected chosen in it, or as it was (`held`). */
function intoTheBox(view: EditorView, held: BoxHeld | null = null) {
	queueMicrotask(() => {
		const { main } = view.state.selection;
		if (!view.dom.isConnected || !view.dom.contains(document.activeElement) || searchPanelOpen(view.state) || !focusLiveWidgetAt(view, main.from, { to: main.to, held })) return;
		const box = held ? null : boxInUse();
		if (box) endedIn.set(view, { box, value: box.value, from: box.selectionStart, to: box.selectionEnd, match: main });
	});
}

/**
 * The next match, or the one before, with the find bar closed: in a table that is drawn it is chosen in its cell. In
 * the text under the table it was not to be seen, and what was typed next replaced it.
 */
const stepTo = (step: Command): Command => (view) => {
	const done = step(view);
	if (done && !searchPanelOpen(view.state)) intoTheBox(view);
	return done;
};

/** What holds such boxes. It has the keyboard itself with several cells marked, or after a click beside them. */
const cardInUse = () => (document.activeElement instanceof HTMLElement ? document.activeElement.closest<TableWidgetHost & CalloutWidgetHost>(CARDS) : null);
/** The one of this page that has the keyboard. */
const cardOf = (view: EditorView) => {
	const card = cardInUse();
	return card && view.dom.contains(card) ? card : null;
};
/** Says that what was asked for is for the text of the document, when the keyboard is in such a box. */
export function keptInABox(view: EditorView): boolean {
	if (!cardOf(view)) return false;
	notify(NOT_FROM_A_BOX);
	return true;
}
/** The name of the keys that work in such a box. */
const IN_A_BOX = "box";

/**
 * The keys of finding, taken from a drawn table or callout and its boxes before they have them. It also tells the state
 * which of these is written in, and puts the text's cursor where that box has its own: scrolled out of sight, the box went
 * with all that was typed next, and the Source view opened at another place. It does so once the page has settled: a box
 * may gain the keyboard while the document is being drawn.
 */
export const boxKeys = ViewPlugin.define((view) => {
	let asked = false;
	const tell = () => {
		if (asked) return;
		asked = true;
		queueMicrotask(() => {
			asked = false;
			const card = view.dom.isConnected ? cardOf(view) : null;
			const at = card?.__liveFrom?.();
			if (!card || at === undefined) return;
			const { anchor, head } = chosenInTheBox(view, card);
			const { main, ranges } = view.state.selection;
			// A match that was found stays chosen in the text, also where the table has no cell for it: the next one is behind it.
			const there = ranges.length === 1 && main.head === head && (main.empty || main.anchor === anchor);
			if (there && view.state.field(inTheBoxField, false) && !view.state.field(inTheTextField, false) && view.state.field(keptDrawnField, false)?.includes(at)) return;
			view.dispatch({ ...(there ? {} : { selection: EditorSelection.cursor(head), userEvent: "select.box" }), effects: keepDrawn.of(at), annotations: alongWithTheBox.of(true) });
		});
	};
	const moved = () => void (cardOf(view) && tell());
	/** What is chosen there is told before a key, a command or the browser does something to it: undo chooses it again. */
	const before = () => {
		const card = boxInUse() && cardOf(view);
		if (!card) return;
		const { anchor, head } = chosenInTheBox(view, card);
		aboutToWrite(view.state.doc, { from: Math.min(anchor, head), to: Math.max(anchor, head) });
	};
	const chosenNow = () => (before(), moved());
	/** A letter brings the page back to a box that was scrolled away from. So does what a command writes in it. */
	const bringBack = () =>
		queueMicrotask(() => {
			const [box, card] = [boxInUse(), cardOf(view)];
			// The editor is as long as its text: what scrolls is around it.
			const page = view.dom.closest(".cm-md-host")?.getBoundingClientRect();
			if (!box || !card || !page) return;
			const all = box.getBoundingClientRect();
			if (all.top >= page.top && all.bottom <= page.bottom) return;
			const { head } = chosenInTheBox(view, card);
			// Of a long one it is the caret's line that has to be seen.
			const at = all.bottom <= page.top || all.top >= page.bottom ? null : card.__livePlace?.(head - card.__liveFrom!());
			if (!at || at.bottom <= page.top || at.top >= page.bottom) view.dispatch({ effects: EditorView.scrollIntoView(head, { y: "center" }), annotations: alongWithTheBox.of(true) });
		});
	view.dom.addEventListener("focusin", tell);
	document.addEventListener("selectionchange", chosenNow);
	// A click into the find bar begins a search there as Ctrl+F does. The cross ends one, and takes no keyboard, nor does a
	// press on what does nothing.
	const toTheBar = (e: MouseEvent) => {
		if (e.button === 0 && e.target instanceof Element && e.target.closest(".cm-search") && isForTheBar(e.target) && !e.target.closest(".table-find-close")) fromTheBox(view, () => true, true);
	};
	view.dom.addEventListener("mousedown", toTheBar, true);
	view.dom.addEventListener("keydown", before, true);
	view.dom.addEventListener("beforeinput", before, true);
	const press = (e: KeyboardEvent) => {
		if (e.isComposing || !(e.target instanceof HTMLElement) || !e.target.closest(CARDS) || !runScopeHandlers(view, e, IN_A_BOX)) return;
		e.preventDefault();
		e.stopPropagation();
	};
	view.dom.addEventListener("keydown", press, true);
	return {
		update(update) {
			moved();
			// A step of undo brings the page to what it changed itself.
			if (update.docChanged && !update.transactions.some((tr) => tr.scrollIntoView || tr.annotation(fromOutside))) bringBack();
		},
		destroy() {
			document.removeEventListener("selectionchange", chosenNow);
			view.dom.removeEventListener("keydown", before, true);
			view.dom.removeEventListener("beforeinput", before, true);
			view.dom.removeEventListener("keydown", press, true);
			view.dom.removeEventListener("focusin", tell);
			view.dom.removeEventListener("mousedown", toTheBar, true);
		},
	};
});

/** Opens CodeMirror's search panel docked cleanly at the top of the Markdown page (matching VS Code & Obsidian). */
export const cmSearchTop: Extension = [
	// What is chosen is looked for as it stands. Else a line's end was written `\n` in the box and `\t` in a path was a
	// tab, until a switch was pressed: then nothing was found.
	search({ top: true, literal: true, createPanel: cmFindPanel }),
	findEndsInTheCell,
	boxesFollowed,
	// The filters run from the last one up: what is left of a change once its words have their room is what is judged.
	boxNotNibbled,
	apartFromTheBox,
	writesBeside,
	boxesWhole,
	staysAsText,
	// The box of a table's cell, or of a callout, keeps every key to itself. A find ends in a cell, and the next one
	// could not be begun there: what was typed to be looked for replaced what the cell said.
	boxKeys,
	keymap.of([
		{ key: "Escape", run: (view) => closeTheBar(view), scope: IN_A_BOX },
		{ key: "Mod-a", run: (view) => chooseAroundTheTable(view), scope: IN_A_BOX },
	]),
];

/** What is chosen in the box in use, or its caret, as it stands in the text. With cells marked, the table's beginning. */
export function chosenInTheBox(view: EditorView, card: TableWidgetHost | CalloutWidgetHost): { anchor: number; head: number } {
	const box = boxInUse();
	if (!box) return { anchor: view.posAtDOM(card), head: view.posAtDOM(card) };
	const was = endedIn.get(view);
	const { main } = view.state.selection;
	// Nothing was done in it since a search ended there: the match itself is gone on from. The box may not hold it (a
	// `[!note]`, the line under a table's header), and the same match was found for ever.
	const untouched = was?.box === box && was.value === box.value && was.from === box.selectionStart && was.to === box.selectionEnd && was.match.eq(main);
	const chosen = untouched ? main : (card.__liveChosen?.() ?? main);
	const { length } = view.state.doc;
	return { anchor: Math.min(chosen.from, length), head: Math.min(chosen.to, length) };
}

/**
 * Runs a command that finds, begun in a drawn table or callout. The search goes on from what is chosen there, and the
 * keyboard leaves only for a match: where there is none nothing was touched, neither what is typed nor the cells marked.
 * It was left first and gone back to afterwards, and each thing that the document does not keep was lost on the way.
 * With `opens`, the keyboard goes to the find bar, and what it left is kept for when the bar is closed.
 */
function fromTheBox(view: EditorView, run: Command, opens: boolean): boolean {
	const card = cardOf(view);
	if (!card) return run(view);
	const query = getSearchQuery(view.state);
	const toTheBar = opens || !query.valid;
	if (!toTheBar && query.getCursor(view.state).next().done) return true;
	const held = card.__liveHeld?.() ?? null;
	view.dispatch({ selection: chosenInTheBox(view, card), effects: searchBegunHere.of(null) });
	view.focus();
	if (toTheBar) begunIn.set(view, { held, doc: view.state.doc, main: view.state.selection.main });
	return run(view);
}

/**
 * Choosing the word at the caret, and more like it, begun in a drawn table or callout. The first word is chosen there;
 * with another one the text's own cursors have them all, and the tables and callouts they are in are shown as text.
 */
function moreFromTheBox(view: EditorView, run: Command): boolean {
	const card = cardOf(view);
	if (!card) return run(view);
	if (!boxInUse()) return keptInABox(view);
	const chosen = chosenInTheBox(view, card);
	view.dispatch({ selection: chosen, effects: searchBegunHere.of(null) });
	run(view);
	const { main, ranges } = view.state.selection;
	if (ranges.length > 1) view.focus();
	else focusLiveWidgetAt(view, main.from, { to: main.to });
	return true;
}

/** Escape in such a box closes the find bar while it is open, as in the code editor, and the keyboard stays in the box. A list of proposals goes first. */
const closeTheBar: Command = (view) => searchPanelOpen(view.state) && !document.querySelector(".cm-widget-ac") && closeSearchPanel(view);

/**
 * Ctrl+A with the keyboard on a drawn table and in none of its cells, as after a click beside it: all its cells, as in a
 * sheet, and once more the whole document. Every word of the window was marked, its menus and side bars with it.
 */
const chooseAroundTheTable: Command = (view) => {
	if (document.activeElement?.matches("input, textarea")) return false;
	const card = cardInUse();
	if (!card || card.__liveMarkAll?.()) return Boolean(card);
	view.focus();
	return selectAll(view);
};

/** Makes an edit for each cursor and selection. */
const changeEach = (view: EditorView, compute: (from: number, to: number) => TextEditResult, userEvent: string, also?: readonly TextChange[]): boolean =>
	makeEdits(view, editEach(view.state.selection.ranges, compute, also), userEvent);

/** Makes these edits, after which the cursors and selections are where `chosen` says. */
function makeEdits(view: EditorView, { edits: changes, chosen }: ReturnType<typeof editEach>, userEvent: string): boolean {
	view.dispatch({
		changes,
		selection: EditorSelection.create(chosen.map(({ from, to }) => EditorSelection.range(from, to)), view.state.selection.mainIndex),
		scrollIntoView: true,
		userEvent: changes.length ? userEvent : "select",
	});
	return true;
}

/** Applies an Obsidian inline marker toggle (`**`, `*`, `~~`, `` ` ``, `==`) to every selection range. */
function toggleWrapCommand(marker: string): Command {
	return (view) => {
		if (view.state.readOnly) return false;
		return makeEdits(view, toggleMarks(view.state.doc.toString(), view.state.selection.ranges, marker), "input.format");
	};
}

export const cmToggleBold: Command = toggleWrapCommand("**");
export const cmToggleItalic: Command = toggleWrapCommand("*");
export const cmToggleStrike: Command = toggleWrapCommand("~~");
export const cmToggleCode: Command = toggleWrapCommand("`");
export const cmToggleHighlight: Command = toggleWrapCommand("==");

/** Obsidian `Ctrl+K` insert Markdown link (`[text]()`, `[](url)`, or `[]()`). */
export const cmInsertLink: Command = (view) => {
	if (view.state.readOnly) return false;
	const doc = view.state.doc.toString();
	return changeEach(view, (from, to) => insertLinkEdit(doc, from, to), "input.format");
};

/** Cycles/toggles task checkboxes across every selected line (`Alt+C` / `Ctrl+Alt+Enter`). */
export const cmToggleCheckbox: Command = (view) => {
	if (view.state.readOnly) return false;
	const lineNums = new Set<number>();
	for (const range of view.state.selection.ranges) {
		const startLine = view.state.doc.lineAt(range.from).number;
		const endPos = range.to > range.from && view.state.doc.lineAt(range.to).from === range.to ? range.to - 1 : range.to;
		const endLine = view.state.doc.lineAt(endPos).number;
		for (let n = startLine; n <= endLine; n++) lineNums.add(n);
	}
	const sorted = [...lineNums].sort((a, b) => a - b);
	const changes: ChangeSpec[] = [];
	const main = view.state.selection.main;
	let mainDelta = 0;
	const without = linesWithoutTasks(view.state.doc.toString());
	const toggled = toggleCheckboxLines(sorted.map((n) => view.state.doc.line(n).text), (at) => without(sorted[at]!));
	for (const [i, n] of sorted.entries()) {
		const line = view.state.doc.line(n);
		const next = toggled[i]!;
		if (next !== line.text) {
			const { from, to, insert } = lineChange(line.text, next);
			changes.push({ from: line.from + from, to: line.from + to, insert });
			if (line.from <= main.head) mainDelta += next.length - line.text.length;
		}
	}
	if (!changes.length) return true;
	const single = view.state.selection.ranges.length === 1 && main.empty;
	view.dispatch({
		changes,
		...(single ? { selection: EditorSelection.cursor(Math.max(0, main.head + mainDelta)) } : {}),
		scrollIntoView: true,
		userEvent: "input.format",
	});
	return true;
};

/** Active Markdown pipe table at the main cursor, or null if outside a table or inside a fenced code block. */
export function activeTableAtCursor(view: EditorView): { table: MarkdownTable; row: number; col: number } | null {
	const main = view.state.selection.main;
	const docText = view.state.doc.toString();
	if (besideTheCursor(view.state) || fenced(docText).some(([from, to]) => main.head >= from && main.head <= to)) return null;
	const lines = docText.split("\n");
	const line = view.state.doc.lineAt(main.head);
	const lineIdx = line.number - 1;
	const table = parseMarkdownTable(lines, lineIdx);
	if (!table) return null;
	const row = docLineToTableRow(table, lineIdx);
	const col = locateTableCell(line.text, main.head - line.from, table.alignments.length, table.prefix);
	return { table, row, col };
}

function dispatchTableEdit(view: EditorView, edit: TableEdit | null, prefix: string): boolean {
	if (!edit) return false;
	const from = view.state.doc.line(edit.startLine + 1).from;
	const to = view.state.doc.line(edit.endLine + 1).to;
	const rel = focusRangeInTableEdit(edit, prefix);
	view.dispatch({
		changes: { from, to, insert: edit.text },
		selection: EditorSelection.range(from + rel.from, from + rel.to),
		scrollIntoView: true,
		userEvent: "input.table",
	});
	return true;
}

/** Inserts the next sequential `[^N]` footnote reference at cursor and appends its `[^N]: ` definition at the bottom. */
export const cmInsertFootnote: Command = (view) => {
	if (view.state.readOnly) return false;
	const docText = view.state.doc.toString();
	const nextNum = nextFootnoteNumber(docText);
	const ref = `[^${nextNum}]`;
	const main = view.state.selection.main;
	const docLen = view.state.doc.length;
	const sep = docText.endsWith("\n\n") ? "" : docText.endsWith("\n") ? "\n" : "\n\n";
	const def = `${sep}${ref}: `;
	const defCursor = docLen + ref.length - (main.to - main.from) + def.length;
	view.dispatch({
		changes: [
			{ from: main.from, to: main.to, insert: ref },
			{ from: docLen, to: docLen, insert: def },
		],
		selection: EditorSelection.cursor(defCursor),
		scrollIntoView: true,
		userEvent: "input.footnote",
	});
	return true;
};

/** Inserts a new 3×2 formatted GFM table at the cursor and focuses the first header cell in place. */
export const cmInsertTable: Command = (view) => {
	if (view.state.readOnly) return false;
	const main = view.state.selection.main;
	const line = view.state.doc.lineAt(main.head);
	const lead = line.text.trim() ? "\n\n" : "";
	const { text, cursorOffset } = createEmptyTable(3, 2);
	const insert = `${lead}${text}\n`;
	const start = lead ? line.to : main.from;
	const end = lead ? line.to : main.to;
	const inIt = start + lead.length + cursorOffset;
	view.dispatch({
		changes: { from: start, to: end, insert },
		selection: EditorSelection.range(inIt, inIt + "Column 1".length),
		scrollIntoView: true,
		userEvent: "input.table",
	});
	// Right under another block it was put a line further down.
	const selFrom = view.state.selection.main.from;
	if (!focusLiveWidgetAt(view, selFrom, { select: true })) {
		requestAnimationFrame(() => focusLiveWidgetAt(view, selFrom, { select: true }));
	}
	return true;
};

/** Runs an Advanced Tables operation by action id on the table at the cursor. */
export function runTableAction(view: EditorView, action: string): boolean {
	if (view.state.readOnly) return false;
	if (action === "md-table-insert") return cmInsertTable(view);
	const ctx = activeTableAtCursor(view);
	if (!ctx) return false;
	const { table, row, col } = ctx;
	switch (action) {
		case "md-table-format":
			return dispatchTableEdit(view, formatTable(table, row, col), table.prefix);
		case "md-table-row-above":
			return dispatchTableEdit(view, insertTableRow(table, row, "above"), table.prefix);
		case "md-table-row-below":
			return dispatchTableEdit(view, insertTableRow(table, row, "below"), table.prefix);
		case "md-table-row-del":
			return dispatchTableEdit(view, deleteTableRow(table, row, col), table.prefix);
		case "md-table-row-up":
			return dispatchTableEdit(view, moveTableRow(table, row, col, -1), table.prefix);
		case "md-table-row-down":
			return dispatchTableEdit(view, moveTableRow(table, row, col, 1), table.prefix);
		case "md-table-col-left":
			return dispatchTableEdit(view, insertTableColumn(table, row, col, "left"), table.prefix);
		case "md-table-col-right":
			return dispatchTableEdit(view, insertTableColumn(table, row, col, "right"), table.prefix);
		case "md-table-col-del":
			return dispatchTableEdit(view, deleteTableColumn(table, row, col), table.prefix);
		case "md-table-col-move-left":
			return dispatchTableEdit(view, moveTableColumn(table, row, col, -1), table.prefix);
		case "md-table-col-move-right":
			return dispatchTableEdit(view, moveTableColumn(table, row, col, 1), table.prefix);
		case "md-table-align-left":
			return dispatchTableEdit(view, setTableAlignment(table, row, col, "left"), table.prefix);
		case "md-table-align-center":
			return dispatchTableEdit(view, setTableAlignment(table, row, col, "center"), table.prefix);
		case "md-table-align-right":
			return dispatchTableEdit(view, setTableAlignment(table, row, col, "right"), table.prefix);
		case "md-table-sort-asc":
			return dispatchTableEdit(view, sortTableByColumn(table, row, col, "asc"), table.prefix);
		case "md-table-sort-desc":
			return dispatchTableEdit(view, sortTableByColumn(table, row, col, "desc"), table.prefix);
		default:
			return false;
	}
}

/** `Shift+Enter` inside a Markdown table inserts a clean `<br>` line break inside the cell. */
export const cmTableShiftEnter: Command = (view) => {
	if (view.state.readOnly) return false;
	if (view.state.selection.ranges.length !== 1) return false;
	const ctx = activeTableAtCursor(view);
	if (!ctx || ctx.row < 0) return false;
	const r = view.state.selection.main;
	view.dispatch({
		changes: { from: r.from, to: r.to, insert: "<br>" },
		selection: EditorSelection.cursor(r.from + 4),
		scrollIntoView: true,
		userEvent: "input.table",
	});
	return true;
};

/** Smart Enter on tables, lists, and callouts/blockquotes. */
export const cmSmartEnter: Command = (view) => {
	if (view.state.readOnly) return false;
	const { ranges } = view.state.selection;
	if (ranges.length !== 1) {
		const doc = view.state.doc.toString();
		const enters = ranges.every((each) => each.empty) ? markdownEnters(doc, ranges.map((each) => each.head)) : null;
		return Boolean(enters && changeEach(view, enters.edit, "input.enter", enters.also));
	}
	const range = view.state.selection.main;
	// Beside a drawn table or callout it is a new line of the text.
	if (besideTheCursor(view.state)) return insertNewline(view);
	// 1. Inside a Markdown pipe table -> format and move to same column in next row (auto-adding row at end).
	const tbl = activeTableAtCursor(view);
	if (tbl) {
		const rawBlock = view.state.field(rawEditBlockField, false);
		const done = dispatchTableEdit(view, enterTableRow(tbl.table, tbl.row, tbl.col), tbl.table.prefix);
		if (done && !rawBlock) {
			const head = view.state.selection.main.head;
			if (!focusLiveWidgetAt(view, head, { select: true })) {
				requestAnimationFrame(() => focusLiveWidgetAt(view, head, { select: true }));
			}
		}
		return done;
	}

	// 2. A block of code, a list's item or a quote goes on as it does in the Source view.
	if (!range.empty) return false;
	const enters = markdownEnters(view.state.doc.toString(), [range.head]);
	if (!enters) return false;
	const edit = enters.edit(range.head);
	const fromCallout = edit.insert && parseCalloutHeader(view.state.doc.lineAt(range.head).text) && !view.state.field(rawEditBlockField, false);
	view.dispatch({
		changes: [{ from: edit.changeFrom, to: edit.changeTo, insert: edit.insert }, ...enters.also],
		selection: EditorSelection.cursor(edit.selFrom),
		scrollIntoView: true,
		userEvent: "input.enter",
	});
	if (fromCallout && !focusLiveWidgetAt(view, edit.selFrom, { suppressEnter: true })) {
		queueMicrotask(() => focusLiveWidgetAt(view, edit.selFrom, { suppressEnter: true }));
	}
	return true;
};

/** Smart Tab / Shift-Tab: navigates & auto-formats Markdown tables first, then list lines, then standard indent. */
function smartTab(direction: "indent" | "outdent"): Command {
	return (view) => {
		if (view.state.readOnly) return false;
		if (besideTheCursor(view.state)) return focusLiveWidgetAt(view, view.state.selection.main.head);
		if (view.state.selection.ranges.length === 1) {
			const tbl = activeTableAtCursor(view);
			if (tbl) return dispatchTableEdit(view, stepTableCell(tbl.table, tbl.row, tbl.col, direction === "indent" ? 1 : -1), tbl.table.prefix);
		}
		const docText = view.state.doc.toString();
		const fences = fenced(docText);
		const lineNums = new Set<number>();
		for (const range of view.state.selection.ranges) {
			const startLine = view.state.doc.lineAt(range.from).number;
			const endPos = range.to > range.from && view.state.doc.lineAt(range.to).from === range.to ? range.to - 1 : range.to;
			const endLine = view.state.doc.lineAt(endPos).number;
			for (let n = startLine; n <= endLine; n++) lineNums.add(n);
		}
		const sorted = [...lineNums].sort((a, b) => a - b);
		const edits: { lineFrom: number; lineTo: number; text: string; delta: number }[] = [];
		let anyList = false;
		for (const n of sorted) {
			const line = view.state.doc.line(n);
			if (fences.some(([from, to]) => line.from >= from && line.from < to)) continue;
			const res = smartListIndent(line.text, direction);
			if (res) {
				anyList = true;
				if (res.text !== line.text) edits.push({ lineFrom: line.from, lineTo: line.to, text: res.text, delta: res.delta });
			}
		}
		if (!anyList) return direction === "indent" ? indentMore(view) : indentLess(view);
		if (!edits.length) return true;
		const main = view.state.selection.main;
		const changes: ChangeSpec[] = edits.map((e) => ({ from: e.lineFrom, to: e.lineTo, insert: e.text }));
		const single = view.state.selection.ranges.length === 1 && main.empty;
		const mainDelta = edits.filter((e) => e.lineFrom <= main.head).reduce((sum, e) => sum + e.delta, 0);
		view.dispatch({
			changes,
			...(single ? { selection: EditorSelection.cursor(Math.max(0, main.head + mainDelta)) } : {}),
			scrollIntoView: true,
			userEvent: "input.indent",
		});
		return true;
	};
}

export const cmSmartTabIndent: Command = smartTab("indent");
export const cmSmartTabOutdent: Command = smartTab("outdent");

/** Smart Backspace right after a Markdown block marker (`- `, `- [ ] `, `## `, `> `). */
export const cmSmartBackspace: Command = (view) => {
	if (view.state.readOnly) return false;
	if (view.state.selection.ranges.length !== 1) return false;
	const range = view.state.selection.main;
	if (!range.empty) return false;
	const line = view.state.doc.lineAt(range.head);
	const col = range.head - line.from;
	const cut = smartListBackspace(line.text, col);
	if (!cut) return false;
	if (fenced(view.state.doc.toString()).some(([from, to]) => range.head >= from && range.head <= to)) return false;
	view.dispatch({
		changes: { from: line.from + cut.from, to: line.from + cut.to, insert: "" },
		selection: EditorSelection.cursor(line.from + cut.from),
		scrollIntoView: true,
		userEvent: "delete.backward",
	});
	return true;
};

/** Toggle Markdown HTML comment (`<!-- ... -->`) matching VS Code `Ctrl+/` and `Shift+Alt+A`. */
export const cmToggleComment: Command = (view) => {
	if (view.state.readOnly) return false;
	const range = view.state.selection.main;
	const doc = view.state.doc;
	if (!range.empty) {
		const text = doc.sliceString(range.from, range.to);
		const trimmed = /^<!--\s?([\s\S]*?)\s?-->$/.exec(text);
		if (trimmed) {
			view.dispatch({
				changes: { from: range.from, to: range.to, insert: trimmed[1]! },
				selection: EditorSelection.range(range.from, range.from + trimmed[1]!.length),
				userEvent: "input.comment",
			});
			return true;
		}
		const wrapped = `<!-- ${text} -->`;
		view.dispatch({
			changes: { from: range.from, to: range.to, insert: wrapped },
			selection: EditorSelection.range(range.from, range.from + wrapped.length),
			userEvent: "input.comment",
		});
		return true;
	}
	const line = doc.lineAt(range.head);
	const m = /^([ \t]*)<!--\s?(.*?)\s?-->([ \t]*)$/.exec(line.text);
	if (m) {
		const unwrapped = `${m[1]}${m[2]}${m[3]}`;
		view.dispatch({
			changes: { from: line.from, to: line.to, insert: unwrapped },
			userEvent: "input.comment",
		});
		return true;
	}
	const lead = /^[ \t]*/.exec(line.text)![0];
	const body = line.text.slice(lead.length);
	const commented = `${lead}<!-- ${body} -->`;
	view.dispatch({
		changes: { from: line.from, to: line.to, insert: commented },
		userEvent: "input.comment",
	});
	return true;
};

/**
 * Chooses all that is like what is chosen, or like the word the cursor is in, also with some of it chosen already. As in
 * the code editor a word that was not marked by hand is looked for whole. CodeMirror's own command did nothing then.
 */
const cmChooseAll: Command = (view) => {
	const { state } = view;
	const { main, ranges } = state.selection;
	const word = state.wordAt(main.head);
	const first = main.empty ? word : main;
	if (!first) return false;
	const whole = main.empty || (ranges.length > 1 && word?.eq(main));
	const all: SelectionRange[] = [];
	for (const at = new SearchCursor(state.doc, state.sliceDoc(first.from, first.to)); !at.next().done; ) {
		const { from, to } = at.value;
		const here = whole ? state.wordAt(from) : null;
		if (!whole || (here?.from === from && here.to === to)) all.push(EditorSelection.range(from, to));
	}
	view.dispatch({ selection: EditorSelection.create(all, Math.max(0, all.findIndex((each) => each.from === first.from))), userEvent: "select.search.matches" });
	return true;
};

/** Add a cursor directly above (-1) or below (+1) matching VS Code `Ctrl+Alt+Up/Down`. */
export function cmInsertCursor(view: EditorView, dir: -1 | 1): boolean {
	const doc = view.state.doc;
	const current = view.state.selection.ranges;
	const edge = dir < 0 ? current[0]! : current[current.length - 1]!;
	const line = doc.lineAt(edge.head);
	const col = edge.head - line.from;
	let nextLine = line;
	// The lines of a drawn table or callout are out of sight: past it, as past what is folded in the code editor.
	for (let box = null as ReturnType<typeof boxOver>; nextLine === line || box; box = boxOver(view.state, nextLine.from)) {
		const nextNum = (box ? doc.lineAt(dir < 0 ? box.from : box.to) : nextLine).number + dir;
		if (nextNum < 1 || nextNum > doc.lines) return false;
		nextLine = doc.line(nextNum);
	}
	const pos = nextLine.from + Math.min(col, nextLine.length);
	const ranges = [...current, EditorSelection.cursor(pos)];
	view.dispatch({
		selection: EditorSelection.create(ranges, ranges.length - 1),
		scrollIntoView: true,
	});
	return true;
}

/**
 * Moves the lines of the selection past a drawn table or callout in one step, and past the empty line behind it: right
 * under a table a line is one more row for Markdown. Line by line they went through the middle of it, and it was plain
 * text meanwhile.
 */
const moveLinesOr = (down: boolean, plain: Command): Command => (view) => {
	const { state } = view;
	const { doc } = state;
	const { main, ranges } = state.selection;
	if (state.readOnly || ranges.length > 1) return plain(view);
	const [first, end] = [doc.lineAt(main.from), doc.lineAt(main.to)];
	const last = !main.empty && main.to === end.from && end.number > first.number ? doc.line(end.number - 1) : end;
	const next = down ? last.number + 1 : first.number - 1;
	if (next < 1 || next > doc.lines) return plain(view);
	const nextLine = doc.line(next);
	const empty = !down && !nextLine.text.trim() && next > 1;
	const box = boxOver(state, empty ? doc.line(next - 1).from : nextLine.from);
	if (!box) return plain(view);
	const words = doc.sliceString(first.from, last.to);
	const after = down ? doc.lineAt(box.to) : null;
	const behind = after && after.number < doc.lines && !doc.line(after.number + 1).text.trim() ? doc.line(after.number + 1) : null;
	const insert = down ? `${behind ? "\n" : "\n\n"}${words}` : `${words}\n`;
	const at = down ? (behind ?? after!).to : box.from;
	const goes = down ? at - (last.to + 1) + (behind ? 1 : 2) : at - first.from;
	const changes = state.changes([down ? { from: first.from, to: last.to + 1 } : { from: first.from - 1, to: last.to }, { from: at, insert }]);
	// Lines that were chosen with their last break have none behind them at the end of the document.
	const there = (place: number) => Math.min(place + goes, changes.newLength);
	view.dispatch({
		changes,
		selection: EditorSelection.range(there(main.anchor), there(main.head)),
		scrollIntoView: true,
		userEvent: "move.line",
	});
	return true;
};
const cmMoveLinesUp = moveLinesOr(false, moveLineUp);
const cmMoveLinesDown = moveLinesOr(true, moveLineDown);

/** Expand selection (cursor -> word -> syntax node -> line -> document) matching VS Code `Shift+Alt+Right`. */
const selectionStack = new WeakMap<EditorView, EditorSelection[]>();

export const cmExpandSelection: Command = (view) => {
	const prev = view.state.selection;
	const stack = selectionStack.get(view) ?? [];
	stack.push(prev);
	selectionStack.set(view, stack.slice(-16));
	const main = prev.main;
	if (main.empty) {
		const word = view.state.wordAt(main.head);
		if (word) {
			view.dispatch({ selection: EditorSelection.range(word.from, word.to) });
			return true;
		}
	}
	if (selectParentSyntax(view)) {
		if (view.state.selection.main.from !== main.from || view.state.selection.main.to !== main.to) return true;
	}
	const line = view.state.doc.lineAt(main.from);
	const endLine = view.state.doc.lineAt(main.to);
	if (main.from > line.from || main.to < endLine.to) {
		view.dispatch({ selection: EditorSelection.range(line.from, endLine.to) });
		return true;
	}
	return selectAll(view);
};

export const cmShrinkSelection: Command = (view) => {
	const stack = selectionStack.get(view);
	const prev = stack?.pop();
	if (!prev) return false;
	view.dispatch({ selection: prev });
	return true;
};

// --- Sublime Text editing commands (pure helpers imported from markdownHtml.ts) ---

/** Sublime Text `Mod-Shift-d`: duplicate selection inline, or duplicate current line(s) below keeping cursor offset. */
export const cmDuplicateLineOrSelection: Command = (view) => {
	if (view.state.readOnly) return false;
	const doc = view.state.doc.toString();
	const spec = view.state.changeByRange((range) => {
		const edit = computeDuplicateLineOrSelection(doc, range.from, range.to);
		return {
			changes: { from: edit.changeFrom, to: edit.changeTo, insert: edit.insert },
			range: EditorSelection.range(edit.selFrom, edit.selTo),
		};
	});
	view.dispatch(spec, { scrollIntoView: true, userEvent: "input.duplicate" });
	return true;
};

/** Sublime Text `Mod-j`: join current line (or selected lines) with next line cleanly using a single space, merging overlapping multi-cursor spans. */
export const cmJoinLines: Command = (view) => {
	if (view.state.readOnly) return false;
	const doc = view.state.doc.toString();
	type JoinItem =
		| { kind: "edit"; edit: PureLineEdit; sourceIndices: number[] }
		| { kind: "noop"; from: number; to: number; sourceIndex: number };
	const items: JoinItem[] = [];

	for (let i = 0; i < view.state.selection.ranges.length; i++) {
		const range = view.state.selection.ranges[i]!;
		const edit = computeJoinLines(doc, range.from, range.to);
		if (!edit) {
			items.push({ kind: "noop", from: range.from, to: range.to, sourceIndex: i });
			continue;
		}
		const prev = items[items.length - 1];
		if (prev && prev.kind === "edit" && edit.changeFrom <= prev.edit.changeTo) {
			const mergedFrom = prev.edit.changeFrom;
			const mergedTo = Math.max(prev.edit.changeTo, edit.changeTo);
			if (mergedFrom !== prev.edit.changeFrom || mergedTo !== prev.edit.changeTo) {
				const merged = computeJoinLines(doc, mergedFrom, mergedTo);
				if (merged) prev.edit = merged;
			}
			prev.sourceIndices.push(i);
		} else {
			items.push({ kind: "edit", edit, sourceIndices: [i] });
		}
	}

	const changeSpecs: ChangeSpec[] = [];
	for (const item of items) {
		if (item.kind === "edit") {
			changeSpecs.push({ from: item.edit.changeFrom, to: item.edit.changeTo, insert: item.edit.insert });
		}
	}
	if (!changeSpecs.length) return true;

	const changeSet = view.state.changes(changeSpecs);
	const nextRanges: ReturnType<typeof EditorSelection.range>[] = [];
	let mainIndex = 0;
	let delta = 0;
	for (const item of items) {
		if (item.kind === "edit") {
			if (item.sourceIndices.includes(view.state.selection.mainIndex)) mainIndex = nextRanges.length;
			nextRanges.push(EditorSelection.range(item.edit.selFrom + delta, item.edit.selTo + delta));
			delta += item.edit.insert.length - (item.edit.changeTo - item.edit.changeFrom);
		} else {
			if (item.sourceIndex === view.state.selection.mainIndex) mainIndex = nextRanges.length;
			nextRanges.push(EditorSelection.range(changeSet.mapPos(item.from, 1), changeSet.mapPos(item.to, 1)));
		}
	}

	view.dispatch({
		changes: changeSet,
		selection: EditorSelection.create(nextRanges, Math.min(mainIndex, nextRanges.length - 1)),
		scrollIntoView: true,
		userEvent: "input.join",
	});
	return true;
};

/** Sublime Text `Mod-Enter`: insert blank line below current line without splitting text, preserving indent. */
export const cmInsertLineBelow: Command = (view) => {
	if (view.state.readOnly) return false;
	const doc = view.state.doc.toString();
	const spec = view.state.changeByRange((range) => {
		const edit = computeInsertLineBelow(doc, range.head);
		return {
			changes: { from: edit.changeFrom, to: edit.changeTo, insert: edit.insert },
			range: EditorSelection.range(edit.selFrom, edit.selTo),
		};
	});
	view.dispatch(spec, { scrollIntoView: true, userEvent: "input.enter" });
	return true;
};

/** Sublime Text `Mod-Shift-Enter`: insert blank line above current line without splitting text, preserving indent. */
export const cmInsertLineAbove: Command = (view) => {
	if (view.state.readOnly) return false;
	const doc = view.state.doc.toString();
	const spec = view.state.changeByRange((range) => {
		const edit = computeInsertLineAbove(doc, range.head);
		return {
			changes: { from: edit.changeFrom, to: edit.changeTo, insert: edit.insert },
			range: EditorSelection.range(edit.selFrom, edit.selTo),
		};
	});
	view.dispatch(spec, { scrollIntoView: true, userEvent: "input.enter" });
	return true;
};

/**
 * Sublime Text `Mod-Shift-l`, "split into lines": a selection that runs over several lines becomes a cursor at the
 * end of each of its lines (not of a last line it only reaches the start of), and a selection within one line a
 * cursor at its end. The code editor's command for the key does the same.
 */
export const cmSplitIntoLines: Command = (view) => {
	const { state } = view;
	const ranges = state.selection.ranges.flatMap((range) => {
		const first = state.doc.lineAt(range.from).number;
		const end = state.doc.lineAt(range.to);
		const last = end.number > first && range.to === end.from ? end.number - 1 : end.number;
		if (last === first) return [EditorSelection.cursor(range.empty ? range.head : range.to)];
		const lines = Array.from({ length: last - first + 1 }, (_, i) => state.doc.line(first + i)).filter((line) => !boxOver(state, line.from));
		return lines.length ? lines.map((line) => EditorSelection.cursor(line.to)) : [range];
	});
	view.dispatch({ selection: EditorSelection.create(ranges, ranges.length - 1), scrollIntoView: true, userEvent: "select" });
	return true;
};

/** Sublime Text / Monaco `Mod-l`: select full current line, expanding to the next line on repeated presses. */
export const cmSelectLine: Command = (view) => {
	const doc = view.state.doc.toString();
	const ranges = view.state.selection.ranges.map((r) => {
		const next = computeSelectLine(doc, r.from, r.to);
		return EditorSelection.range(next.from, next.to);
	});
	view.dispatch({
		selection: EditorSelection.create(ranges, view.state.selection.mainIndex),
		scrollIntoView: true,
		userEvent: "select",
	});
	return true;
};

async function cmCopy(view: EditorView, cut: boolean) {
	if (cut && view.state.readOnly) return;
	const startDoc = view.state.doc;
	const main = view.state.selection.main;
	let from = main.from;
	let to = main.to;
	let text = view.state.sliceDoc(from, to);
	if (!text) {
		const line = startDoc.lineAt(main.head);
		from = line.from;
		to = Math.min(startDoc.length, line.to + 1);
		text = `${line.text}\n`;
	}
	const copied = (await backend.clipboard(text).catch(() => false)) || (await navigator.clipboard?.writeText(text).then(() => true, () => false));
	if (!copied) return notify("Could not reach the clipboard.", "error");
	if (cut) {
		if (!view.dom.isConnected || view.state.readOnly || view.state.doc !== startDoc) return;
		view.dispatch({
			changes: { from, to, insert: "" },
			selection: EditorSelection.cursor(from),
			scrollIntoView: true,
			userEvent: "delete.cut",
		});
	}
}

/**
 * Resolves clipboard payload (`text/plain` + optional `text/html`) into smart Markdown:
 * 1. Plain-text paste (`plainOnly`) returns null so raw text inserts verbatim.
 * 2. Selected text + URL -> `[selected](url)`.
 * 3. Multi-row tabular TSV outside fenced code blocks -> GFM Markdown table.
 * 4. Rich semantic HTML outside fenced code blocks -> clean GFM Markdown.
 */
export function resolveSmartPasteText(opts: {
	plain: string;
	html?: string;
	selected: string;
	insideFence: boolean;
	beforeOnLine?: string;
	plainOnly?: boolean;
}): string | null {
	if (opts.plainOnly) return null;
	if (opts.selected) {
		const wrapped = pasteUrlOverSelection(opts.selected, opts.plain);
		if (wrapped) return wrapped;
	}
	if (!opts.insideFence) {
		const tsvTable = tsvToMarkdownTable(opts.plain);
		if (tsvTable) {
			const lead = opts.beforeOnLine?.trim() ? "\n\n" : "";
			return `${lead}${tsvTable}`;
		}
		if (opts.html && looksLikeRichHtml(opts.html)) {
			const md = htmlToMarkdown(opts.html);
			if (md && md !== opts.plain.trim()) return md;
		}
	}
	return null;
}

async function cmPaste(view: EditorView, plainOnly = false) {
	if (view.state.readOnly) return;
	const startEpoch = workspaceResetEpoch();
	const held = await readClipboard(plainOnly);
	if (workspaceResetEpoch() !== startEpoch || !view.dom.isConnected || view.state.readOnly) return;
	if (!held) return notify(`This window was not allowed to read the clipboard. Paste with ${displayKeyForPlatform("ctrl+v", isMacPlatform())}.`);
	const { plain, html } = held;
	const main = view.state.selection.main;
	const selected = view.state.sliceDoc(main.from, main.to);
	const insideFence = fenced(view.state.doc.toString()).some(([a, b]) => main.from >= a && main.from <= b);
	const line = view.state.doc.lineAt(main.from);
	const beforeOnLine = line.text.slice(0, main.from - line.from);
	const smart = resolveSmartPasteText({ plain, html, selected, insideFence, beforeOnLine, plainOnly });
	const insert = smart ?? plain.replace(/\r\n?/g, "\n");
	view.dispatch({
		changes: { from: main.from, to: main.to, insert },
		selection: EditorSelection.cursor(main.from + insert.length),
		scrollIntoView: true,
		userEvent: "input.paste",
	});
}

/** Pastes plain text verbatim (`Ctrl+Shift+V`), bypassing URL / TSV / HTML smart conversion. */
export const cmPastePlain: Command = (view) => {
	if (view.state.readOnly) return false;
	void cmPaste(view, true);
	return true;
};

/** Auto-wrap non-empty selection when typing a Markdown delimiter (`*`, `_`, `` ` ``, `~`, `=`, `[`, `(`). */
export const cmAutoWrapExtension: Extension = EditorView.inputHandler.of((view, from, to, text) => {
	if (view.state.readOnly) return false;
	if (from >= to || text.length !== 1) return false;
	const pair = WRAP_PAIRS[text];
	if (!pair) return false;
	const selected = view.state.sliceDoc(from, to);
	const [open, close] = pair;
	view.dispatch({
		changes: { from, to, insert: `${open}${selected}${close}` },
		selection: EditorSelection.range(from + open.length, from + open.length + selected.length),
		scrollIntoView: true,
		userEvent: "input.wrap",
	});
	return true;
});

/** The marks that end a block of code, typed over those that Enter had put there. */
export const cmClosingMarks: Extension = EditorView.inputHandler.of((view, from, to, text) => {
	if (view.state.readOnly || !/^[`~]$/.test(text) || view.state.selection.ranges.length !== 1) return false;
	const gone = closingMarksBelow(view.state.sliceDoc(0, from) + text + view.state.sliceDoc(to), from + 1);
	if (!gone) return false;
	view.dispatch({ changes: { from, to: to + gone.to - gone.from, insert: text }, selection: EditorSelection.cursor(from + 1), scrollIntoView: true, userEvent: "input.type" });
	return true;
});

/** Extracts pasted or dropped image files from a clipboard / drag-and-drop `DataTransfer`. */
export function extractImageFiles(dt: DataTransfer | null): File[] {
	if (!dt) return [];
	const out: File[] = [];
	if (dt.items) {
		for (const item of dt.items) {
			if (item.kind === "file" && item.type.startsWith("image/")) {
				const f = item.getAsFile();
				if (f) out.push(f);
			}
		}
	}
	if (!out.length && dt.files) {
		for (const f of dt.files) {
			if (f.type.startsWith("image/") || IMAGE_FILE_RE.test(f.name)) out.push(f);
		}
	}
	return out;
}

/**
 * Smart paste & drop:
 * 1. `Ctrl+Shift+V` pastes plain text verbatim, bypassing smart conversion.
 * 2. Pasting or dropping an image file saves it to workspace attachments and inserts `![alt](relative/path.png)`.
 * 3. Pasting an `http(s)://` URL over selected prose creates `[selected](url)`.
 * 4. Pasting multi-row TSV (Excel/Sheets) outside fenced code inserts a clean GFM table.
 * 5. Pasting rich semantic HTML outside fenced code converts it via `htmlToMarkdown`.
 */
/** Escapes closing square brackets in Markdown link/image label text so dropped filenames never break link syntax. */
const escapeLinkLabel = (label: string) => label.replace(/\]/g, "\\]");

/**
 * Pure multi-root-aware snippet builder for dropping an Explorer row or editor tab into Markdown Live Preview.
 * Enforces owning-folder isolation for relative links & images (CTR-13) and escapes `]` in link/alt text.
 */
export function buildDroppedPathMarkdown(opts: {
	curPath: string | null;
	droppedPath: string;
	shiftKey?: boolean;
	altKey?: boolean;
	ownerRoot?: string | null;
	primaryRoot?: string | null;
	docs?: readonly DocFile[];
}): { snippet: string } | { error: string } {
	const { curPath, droppedPath, shiftKey = false, altKey = false, ownerRoot, primaryRoot, docs: all = [] } = opts;
	const name = baseName(droppedPath);
	const stem = name.replace(/\.[^.]+$/, "");
	const safeName = escapeLinkLabel(name);
	const safeStem = escapeLinkLabel(stem);
	const inOwner = !ownerRoot || isInside(ownerRoot, droppedPath);

	if (IMAGE_FILE_RE.test(name)) {
		if (!inOwner) return { error: "Cannot link an image from a different workspace folder. Copy or paste it into this folder instead." };
		const relRaw = curPath ? relativePath(dirName(curPath), droppedPath) : name;
		const rel = linkWritten(relRaw.replace(/\\/g, "/"));
		return { snippet: `![${safeStem}](${rel})` };
	}

	if (/\.(md|markdown)$/i.test(name)) {
		const droppedCanon = canonical(droppedPath);
		const droppedDoc = all.find((d) => d.exists && canonical(d.path) === droppedCanon);
		if (shiftKey) {
			if (!inOwner) return { error: "Cannot insert a relative link across different workspace folders." };
			const relRaw = curPath ? relativePath(dirName(curPath), droppedPath) : name;
			const rel = linkWritten(relRaw.replace(/\\/g, "/"));
			return { snippet: `[${safeStem}](${rel})` };
		}
		if (!droppedDoc && !inOwner) {
			return { error: "Cannot link a Markdown file from a different workspace folder." };
		}
		const wikiName = (droppedDoc ? nameFor(droppedDoc, all, primaryRoot) : null) ?? stem;
		return { snippet: altKey ? `![[${wikiName}]]` : `[[${wikiName}]]` };
	}

	if (!inOwner) return { error: "Cannot link a file from a different workspace folder." };
	const relRaw = curPath ? relativePath(dirName(curPath), droppedPath) : name;
	const rel = linkWritten(relRaw.replace(/\\/g, "/"));
	return { snippet: altKey ? `![[${relRaw.replace(/\\/g, "/")}]]` : `[${safeName}](${rel})` };
}

/**
 * Saves one or more pasted/dropped image files into the owning folder's attachments directory and inserts their
 * Markdown snippets into `view`. Aborts cleanly across `workspaceResetEpoch()` or file-path drift (MD-C3-P2-4).
 */
export async function saveAndInsertImageAttachments(
	view: EditorView,
	files: File[],
	filePath: () => string,
	pos?: number,
): Promise<boolean> {
	const startEpoch = workspaceResetEpoch();
	const startFile = filePath();
	const snippets: string[] = [];
	for (const file of files) {
		if (workspaceResetEpoch() !== startEpoch || filePath() !== startFile || !view.dom.isConnected || view.state.readOnly) {
			return false;
		}
		const saved = await saveImageAttachment(file, startFile);
		if (workspaceResetEpoch() !== startEpoch || filePath() !== startFile || !view.dom.isConnected || view.state.readOnly) {
			return false;
		}
		if (saved) snippets.push(saved.markdown);
	}
	if (!snippets.length || workspaceResetEpoch() !== startEpoch || filePath() !== startFile || !view.dom.isConnected || view.state.readOnly) {
		return false;
	}
	const docLen = view.state.doc.length;
	const at = Math.max(0, Math.min(pos ?? view.state.selection.main.from, docLen));
	const to = Math.max(at, Math.min(pos ?? view.state.selection.main.to, docLen));
	const insert = snippets.join("\n");
	view.dispatch({
		changes: { from: at, to, insert },
		selection: EditorSelection.cursor(at + insert.length),
		scrollIntoView: true,
		userEvent: "input.paste",
	});
	view.focus();
	return true;
}

export function cmSmartPasteExtension(filePath: () => string): Extension {
	let plainPasteUntil = 0;
	let lastPasteAt = 0;

	const saveAndInsertImages = (view: EditorView, files: File[], pos?: number) =>
		saveAndInsertImageAttachments(view, files, filePath, pos);

	return EditorView.domEventHandlers({
		keydown(event, view) {
			if (!view.state.facet(EditorView.editable)) return false;
			if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === "v") {
				const pressedAt = performance.now();
				const startEpoch = workspaceResetEpoch();
				const startFile = filePath();
				plainPasteUntil = pressedAt + 400;
				// If the host webview does not emit a native `paste` event for Ctrl+Shift+V, fall back to clipboard readText.
				setTimeout(() => {
					if (
						workspaceResetEpoch() === startEpoch &&
						filePath() === startFile &&
						lastPasteAt < pressedAt &&
						view.dom.isConnected &&
						!view.state.readOnly &&
						view.hasFocus &&
						typeof navigator.clipboard?.readText === "function"
					) {
						plainPasteUntil = 0;
						void cmPaste(view, true);
					}
				}, 45);
			}
			return false;
		},
		paste(event, view) {
			if (!view.state.facet(EditorView.editable)) return false;
			const now = performance.now();
			lastPasteAt = now;
			const plainOnly = now < plainPasteUntil;
			plainPasteUntil = 0;

			const plain = event.clipboardData?.getData("text/plain") ?? "";
			const html = event.clipboardData?.getData("text/html") ?? "";
			const main = view.state.selection.main;

			if (plainOnly) {
				const verbatim = plain.replace(/\r\n?/g, "\n");
				event.preventDefault();
				view.dispatch({
					changes: { from: main.from, to: main.to, insert: verbatim },
					selection: EditorSelection.cursor(main.from + verbatim.length),
					scrollIntoView: true,
					userEvent: "input.paste",
				});
				return true;
			}

			// Save pasted image files (ignoring Excel/Calc bitmap previews that accompany TSV clipboard data).
			const images = extractImageFiles(event.clipboardData);
			if (images.length && !tsvToMarkdownTable(plain)) {
				event.preventDefault();
				void saveAndInsertImages(view, images);
				return true;
			}

			if (view.state.selection.ranges.length !== 1) return false;
			const selected = view.state.sliceDoc(main.from, main.to);
			const insideFence = fenced(view.state.doc.toString()).some(([a, b]) => main.from >= a && main.from <= b);
			const line = view.state.doc.lineAt(main.from);
			const beforeOnLine = line.text.slice(0, main.from - line.from);
			const smart = resolveSmartPasteText({ plain, html, selected, insideFence, beforeOnLine });
			if (smart === null) return false;
			event.preventDefault();
			view.dispatch({
				changes: { from: main.from, to: main.to, insert: smart },
				selection: EditorSelection.cursor(main.from + smart.length),
				scrollIntoView: true,
				userEvent: "input.paste",
			});
			return true;
		},
		dragover(event, view) {
			if (!view.state.facet(EditorView.editable)) return false;
			const dt = event.dataTransfer;
			if (!dt) return false;
			// Files from outside, a file's row, a tab: each leaves a link here and stays where it is, which is a copy.
			// The table that says so is the one the rows and the tabs take what they allow from (`DRAG_PAIRS`).
			const effect = dropEffectFor("markdown-editor", dt.types);
			if (effect === "none") return false;
			event.preventDefault();
			dt.dropEffect = effect;
			return true;
		},
		drop(event, view) {
			if (!view.state.facet(EditorView.editable)) return false;
			const dt = event.dataTransfer;
			if (!dt) return false;
			const dropPos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head;
			const droppedPath = dt.getData(DRAG_TYPE["explorer-row"]) || dt.getData(DRAG_TYPE.tab);
			if (droppedPath) {
				event.preventDefault();
				const curPath = filePath();
				const primaryRoot = appState.workspace?.root ?? null;
				const ownerRoot = (curPath ? folderForPath(curPath)?.path : undefined) ?? primaryRoot;
				const built = buildDroppedPathMarkdown({
					curPath,
					droppedPath,
					shiftKey: event.shiftKey,
					altKey: event.altKey,
					ownerRoot,
					primaryRoot,
					docs: docs(),
				});
				if ("error" in built) {
					notify(built.error, "error");
					return true;
				}
				const snippet = built.snippet;
				const at = Math.max(0, Math.min(dropPos, view.state.doc.length));
				view.dispatch({
					changes: { from: at, to: at, insert: snippet },
					selection: EditorSelection.cursor(at + snippet.length),
					scrollIntoView: true,
					userEvent: "input.drop",
				});
				view.focus();
				return true;
			}
			const images = extractImageFiles(dt);
			if (!images.length) return false;
			event.preventDefault();
			void saveAndInsertImages(view, images, dropPos);
			return true;
		},
	});
}

/**
 * Keyboard parity for CM6 Live Preview widgets (Wave 2.4): when pressing ArrowDown or ArrowUp
 * across the boundary into an adjacent interactive TableWidget or CalloutWidget, focus that widget directly.
 */
function cmStepIntoLiveWidget(dir: 1 | -1): Command {
	return (view) => {
		if (view.state.readOnly || view.state.selection.ranges.length !== 1) return false;
		if (completionStatus(view.state) === "active") return false;
		if (view.state.field(rawEditBlockField, false)) return false;
		const main = view.state.selection.main;
		if (!main.empty) return false;
		const doc = view.state.doc;
		const curLine = doc.lineAt(main.head);
		const beside = besideTheCursor(view.state);
		if (beside && main.head === (dir === 1 ? beside.from : beside.to)) return focusLiveWidgetAt(view, main.head);
		if (dir === 1) {
			if (curLine.number >= doc.lines) return false;
			// Only cross into the next line's widget if ArrowDown would actually leave this line (handles wrapped paragraphs).
			const moved = view.moveVertically(main, true);
			if (curLine.length > 0 && moved.head <= curLine.to) return false;
			const nextLine = doc.line(curLine.number + 1);
			return focusLiveWidgetAt(view, nextLine.from);
		}
		if (curLine.number <= 1) return false;
		const moved = view.moveVertically(main, false);
		if (curLine.length > 0 && moved.head >= curLine.from) return false;
		const prevLine = doc.line(curLine.number - 1);
		return focusLiveWidgetAt(view, prevLine.to);
	};
}

/** Left and Right go into a drawn table or callout from beside it: they went past it, or stopped before it. */
const cmStepInFromBeside =
	(end: "from" | "to"): Command =>
	(view) => {
		const box = view.state.readOnly ? null : besideTheCursor(view.state);
		return Boolean(box && view.state.selection.main.head === box[end] && focusLiveWidgetAt(view, box[end]));
	};

/**
 * The keys of this editor that no list in Settings holds: what Enter, Tab, Backspace and the arrows do in a
 * document, and undo. Every other key it has is one of two lists' (ADR 0041): Markdown's own keys, which the shell
 * reads before any editor does (commands.ts), and the code editor's keys for the commands this editor has too
 * (`liveKeymap`). Neither is written here a second time, so a key changed in Settings has nothing left behind it.
 */
const markdownBindings: KeyBinding[] = [
	// On a Mac these three are held with Cmd and Ctrl both, a press the shell's names for keys have no name for:
	// the code editor's are not listed with a key either, and stay (ADR 0039).
	{ mac: "Ctrl-Cmd-ArrowUp", run: cmMoveLinesUp, preventDefault: true },
	{ mac: "Ctrl-Cmd-ArrowDown", run: cmMoveLinesDown, preventDefault: true },
	{ mac: "Ctrl-Cmd-g", run: cmChooseAll, preventDefault: true },
	// Live Table & Callout keyboard entry on vertical boundary navigation.
	{ key: "ArrowDown", run: cmStepIntoLiveWidget(1) },
	{ key: "ArrowUp", run: cmStepIntoLiveWidget(-1) },
	{ key: "ArrowRight", run: cmStepInFromBeside("from") },
	{ key: "ArrowLeft", run: cmStepInFromBeside("to") },
	// Smart Markdown tables, lists, callouts & block markers.
	{ key: "Shift-Enter", run: cmTableShiftEnter },
	{ key: "Enter", run: cmSmartEnter },
	{ key: "Tab", run: cmSmartTabIndent },
	{ key: "Shift-Tab", run: cmSmartTabOutdent },
	{ key: "Backspace", run: cmSmartBackspace },
	{ key: "Mod-z", run: cmUndo, preventDefault: true },
	{ key: "Mod-y", run: cmRedo, preventDefault: true },
	{ key: "Mod-Shift-z", run: cmRedo, preventDefault: true },
];

/**
 * The code editor's commands this editor has, each with what runs it here: by the code editor's id for the
 * command, as Settings lists it (shared/editorKeymap.ts `LIVE_EDITOR_COMMANDS` names the same ones).
 */
export const LIVE_COMMANDS: Readonly<Partial<Record<string, Command>>> = {
	"editor.action.duplicateSelection": (view) => cmDuplicateLineOrSelection(view),
	"editor.action.joinLines": (view) => cmJoinLines(view),
	"editor.action.moveLinesUpAction": cmMoveLinesUp,
	"editor.action.moveLinesDownAction": cmMoveLinesDown,
	"editor.action.copyLinesUpAction": copyLineUp,
	"editor.action.copyLinesDownAction": copyLineDown,
	"editor.action.deleteLines": deleteLine,
	"editor.action.insertLineAfter": (view) => cmInsertLineBelow(view),
	"editor.action.insertLineBefore": (view) => cmInsertLineAbove(view),
	"editor.action.indentLines": indentMore,
	"editor.action.outdentLines": indentLess,
	deleteAllRight: deleteToLineEnd,
	deleteAllLeft: deleteToLineStart,
	"editor.action.commentLine": (view) => cmToggleComment(view),
	"editor.action.blockComment": (view) => cmToggleComment(view),
	expandLineSelection: (view) => cmSelectLine(view),
	"editor.action.smartSelect.expand": (view) => cmExpandSelection(view),
	"editor.action.smartSelect.shrink": (view) => cmShrinkSelection(view),
	"editor.action.addSelectionToNextFindMatch": selectNextOccurrence,
	"editor.action.selectHighlights": cmChooseAll,
	"editor.action.insertCursorAbove": (view) => cmInsertCursor(view, -1),
	"editor.action.insertCursorBelow": (view) => cmInsertCursor(view, 1),
	"editor.action.insertCursorAtEndOfEachLineSelected": (view) => cmSplitIntoLines(view),
	"editor.action.jumpToBracket": cursorMatchingBracket,
	"editor.action.selectToBracket": selectMatchingBracket,
	cursorUndo: undoSelection,
	cursorRedo: redoSelection,
	"actions.find": (view) => openFind(view, false),
	"editor.action.startFindReplaceAction": (view) => openFind(view, true),
	"editor.action.nextMatchFindAction": stepTo(findNext),
	"editor.action.previousMatchFindAction": stepTo(findPrevious),
	// The app's box at the top of the window, as in the code editor (ADR 0044).
	"editor.action.gotoLine": () => (openLinePicker(), true),
	"editor.fold": foldCode,
	"editor.unfold": unfoldCode,
	"editor.foldAll": foldAll,
	"editor.unfoldAll": unfoldAll,
};

/**
 * CodeMirror's own commands for what those commands do. Its lists of keys give each a key of CodeMirror's choosing
 * (Alt+L selects a line, Ctrl+Alt+[ folds everything), which no list in Settings shows and none could take away:
 * a key cleared there went on working. They are taken out, and the commands have the keys Settings gives them.
 */
const FROM_THE_LIST = new Set<unknown>([
	moveLineUp,
	moveLineDown,
	copyLineUp,
	copyLineDown,
	deleteLine,
	selectLine,
	selectParentSyntax,
	indentMore,
	indentLess,
	insertBlankLine,
	cursorMatchingBracket,
	toggleComment,
	toggleLineComment,
	toggleBlockComment,
	undoSelection,
	redoSelection,
	selectSelectionMatches,
	selectNextOccurrence,
	gotoLine,
	foldCode,
	unfoldCode,
	foldAll,
	unfoldAll,
]);
/** Finding, which CodeMirror's keys still do while the keyboard is in its find box: there they are the box's own. */
const IN_THE_FIND_BOX = new Set<unknown>([openSearchPanel, findNext]);

/**
 * CodeMirror's lists of keys as this editor keeps them. Besides the above, "Tab moves focus" is taken out: its
 * key (Ctrl+M) turns Tab off without a word, and was only ever kept from doing so by "go to bracket" being on it.
 */
export const cmOwnKeys: readonly KeyBinding[] = [...searchKeymap, ...historyKeymap.filter((b) => b.run !== undo && b.run !== redo), ...foldKeymap, ...defaultKeymap].flatMap((binding) => {
	if (FROM_THE_LIST.has(binding.run) || binding.run === toggleTabFocusMode) return [];
	return IN_THE_FIND_BOX.has(binding.run) ? [{ ...binding, scope: "search-panel" }] : [binding];
});

/** The commands whose keys do the same while the keyboard is in the find box, as in the code editor. */
const OPENS_THE_BAR = new Set(["actions.find", "editor.action.startFindReplaceAction"]);
const FINDING = new Set([...OPENS_THE_BAR, "editor.action.nextMatchFindAction", "editor.action.previousMatchFindAction"]);

/** The commands that choose one word more, or all of them. */
const CHOOSING_MORE = new Set(["editor.action.addSelectionToNextFindMatch", "editor.action.selectHighlights"]);

/**
 * The keys of the code editor's commands in this editor, from the editor's keys as they are now (the key's name
 * as the shell names it, to the command's id). A key this editor has no name for, or a command it has not, is
 * left out.
 */
export function liveKeyBindings(keys: Readonly<Record<string, string>>): KeyBinding[] {
	const bindings: KeyBinding[] = [];
	for (const [name, id] of Object.entries(keys)) {
		const key = liveKeyName(name);
		const run = LIVE_COMMANDS[id];
		if (!key || !run) continue;
		const finds = FINDING.has(id);
		bindings.push({ key, run, preventDefault: true, ...(finds ? { scope: "editor search-panel" } : {}) });
		if (finds) bindings.push({ key, run: (view) => fromTheBox(view, run, OPENS_THE_BAR.has(id)), preventDefault: true, scope: IN_A_BOX });
		if (CHOOSING_MORE.has(id)) bindings.push({ key, run: (view) => moreFromTheBox(view, run), preventDefault: true, scope: IN_A_BOX });
	}
	return bindings;
}

/** Where those keys are held in an editor, so that they can be put in afresh when Settings changes them. */
const liveKeys = new Compartment();
/** The extension that gives an editor those keys, to start with. */
export const liveKeymap = (keys: Readonly<Record<string, string>>): Extension => liveKeys.of(Prec.high(keymap.of(liveKeyBindings(keys))));
/** The same keys put in afresh, in an editor that has them already. */
export const setLiveKeys = (view: EditorView, keys: Readonly<Record<string, string>>) => view.dispatch({ effects: liveKeys.reconfigure(Prec.high(keymap.of(liveKeyBindings(keys)))) });

/** The keys every Live editor has whatever Settings says: its own few, and CodeMirror's that are no listed command's. */
export const cmMarkdownKeymap: Extension = [Prec.high(keymap.of(markdownBindings)), keymap.of([...cmOwnKeys])];

/**
 * Unified action dispatcher: runs any Monaco menu/command action id or Markdown
 * formatting action id on a live CodeMirror 6 view, keeping File/Edit/Selection/Go
 * menus and the command palette 100% consistent across engines.
 */
export function runCmAction(view: EditorView, id: string): boolean {
	const listed = LIVE_COMMANDS[id];
	// From a cell or a callout these do what their keys do there.
	if (listed && FINDING.has(id)) return fromTheBox(view, listed, OPENS_THE_BAR.has(id));
	if (listed && CHOOSING_MORE.has(id) && cardOf(view)) return moreFromTheBox(view, listed);
	const card = cardOf(view);
	if (card && !worksFromAPageBox(id)) {
		// Cells that are marked are copied, cut and pasted onto as their keys do it, and a table can be formatted from any of its cells.
		if (id === "editor.action.clipboardCopyAction" && card.__liveCopy?.()) return true;
		if (id === "editor.action.clipboardCutAction" && card.__liveCut?.()) return true;
		if (id === "editor.action.clipboardPasteAction" && card.__livePaste?.()) return true;
		if (id === "editor.action.selectAll" && !boxInUse()) return chooseAroundTheTable(view);
		if (id === "md-table-format" && card.__liveFormat?.()) return true;
		return !keptInABox(view);
	}
	if (!card) view.focus();
	if (listed) return listed(view);
	switch (id) {
		case "undo":
			return cmUndo(view);
		case "redo":
			return cmRedo(view);
		case "editor.action.clipboardCutAction":
			void cmCopy(view, true);
			return true;
		case "editor.action.clipboardCopyAction":
			void cmCopy(view, false);
			return true;
		case "editor.action.clipboardPasteAction":
			void cmPaste(view);
			return true;
		case "editor.action.pasteAsPlainText":
		case "md-paste-plain":
			return cmPastePlain(view);
		case "editor.action.selectAll":
			return selectAll(view);
		case "md-duplicate-line":
			return cmDuplicateLineOrSelection(view);
		case "md-join-lines":
			return cmJoinLines(view);
		case "md-insert-line-below":
			return cmInsertLineBelow(view);
		case "md-insert-line-above":
			return cmInsertLineAbove(view);
		case "editor.action.selectLine":
		case "md-select-line":
			return cmSelectLine(view);
		case "editor.action.quickOutline":
			showPanel("objects");
			return true;
		case "md-bold":
			return cmToggleBold(view);
		case "md-italic":
			return cmToggleItalic(view);
		case "md-strike":
			return cmToggleStrike(view);
		case "md-code":
			return cmToggleCode(view);
		case "md-highlight":
			return cmToggleHighlight(view);
		case "md-link":
			return cmInsertLink(view);
		case "md-checkbox":
			return cmToggleCheckbox(view);
		case "md-insert-footnote":
			return cmInsertFootnote(view);
		default:
			if (id.startsWith("md-table-")) return runTableAction(view, id);
			return false;
	}
}
