// Active CodeMirror 6 Live Preview handle registry: lets the menu bar, command
// palette, status bar, navigation history, Agent panel, and working-doc actions
// talk to the Markdown Live view with the exact same ergonomics as Monaco.
import type { monaco } from "./monaco";
import { keptByTab } from "./places";
import { topOfSource, type PageTop } from "./topOfPage";
import { createSignal } from "solid-js";
import { whyNoTableStep } from "../../shared/markdownTables";
import { notify, onWorkspaceFullReset, state } from "../state";

const [liveSelectionVersion, setLiveSelectionVersion] = createSignal(0);
/** Reactive counter bumped when a mounted CM6 Live Preview selection changes. */
export { liveSelectionVersion };
export const bumpLiveSelection = () => setLiveSelectionVersion((v) => v + 1);

export type LivePosition = { lineNumber: number; column: number };
export type LiveSelection = {
	startLineNumber: number;
	startColumn: number;
	endLineNumber: number;
	endColumn: number;
	isEmpty(): boolean;
};

export type LiveEditorHandle = {
	readonly path: string;
	focus(): void;
	hasFocus(): boolean;
	getPosition(): LivePosition;
	getSelection(): LiveSelection;
	getSelectedText(): string;
	reveal(range: { line: number; column?: number; endLine?: number; endColumn?: number }): void;
	runAction(id: string): boolean;
	openLinkAtCursor(): boolean;
	/** Leaves the table or callout that has the keyboard, for the text below it. */
	leaveBox?(): void;
	/** Puts text where the cursor is. False, and said, while the keyboard is in a table or a callout: the cursor is not there. */
	insertText(text: string, cursorOffset?: number, opts?: { asBlock?: boolean }): boolean;
	getTopLine?(): number;
	foldAll?(): void;
	unfoldAll?(): void;
};

const liveEditors: Record<number, LiveEditorHandle | undefined> = {};
const readFinders: Record<number, (() => void) | undefined> = {};
const tableFinders: Record<number, ((replace?: boolean) => void) | undefined> = {};
const tableColumnJumpers: Record<number, ((colIndex: number) => void) | undefined> = {};

/** Where one was in a document: the cursor, whether it was in sight, what was at the top of the page, and whether the Live view left it. */
export type Place = { line: number; column: number; seen?: boolean; live?: boolean } & Partial<PageTop>;
export type MarkdownSyncAnchor = Place & { at: number };
const syncAnchors = keptByTab(new Map<string, MarkdownSyncAnchor>());
onWorkspaceFullReset(() => {
	syncAnchors.clear();
});

/** What of the Source view's editor tells the other views where one is. */
type SourceEditor = Pick<monaco.editor.ICodeEditor, "getPosition" | "getVisibleRanges" | "getScrollTop" | "getTopForLineNumber" | "getBottomForLineNumber">;
/** Where one is in the Source view. */
export function placeInSource(editor: SourceEditor, top?: number): Place {
	const [at, visible] = [editor.getPosition() ?? { lineNumber: 1, column: 1 }, editor.getVisibleRanges()];
	return {
		line: at.lineNumber,
		column: at.column,
		...(topOfSource(editor) ?? { topLine: top ?? at.lineNumber }),
		seen: visible.some(({ startLineNumber, endLineNumber }) => startLineNumber <= at.lineNumber && at.lineNumber <= endLineNumber),
	};
}

/** Saves cursor/scroll position before toggling between Markdown Live/Read and Source modes. */
export function saveMarkdownSyncAnchor(group: number, path: string, anchor: Place) {
	syncAnchors.set(`${group}:${path}`, { ...anchor, at: Date.now() });
}

/** Reads and consumes a recent (<3s) Live<->Source cursor/scroll handoff anchor. */
export function takeMarkdownSyncAnchor(group: number, path: string): MarkdownSyncAnchor | null {
	const key = `${group}:${path}`;
	const found = syncAnchors.get(key);
	if (!found) return null;
	syncAnchors.delete(key);
	return Date.now() - found.at < 3000 ? found : null;
}

type SplitScrollPayload = { sourceGroup: number; path: string; topLine: number; ratio: number };
const splitScrollListeners = new Set<(payload: SplitScrollPayload) => void>();

/** Broadcasts vertical scroll position so a split Read preview of the same Markdown file stays in sync. */
export function emitSplitScrollSync(sourceGroup: number, path: string, topLine: number, ratio: number) {
	for (const fn of splitScrollListeners) fn({ sourceGroup, path, topLine, ratio });
}

export function onSplitScrollSync(listener: (payload: SplitScrollPayload) => void): () => void {
	splitScrollListeners.add(listener);
	return () => splitScrollListeners.delete(listener);
}

export function registerTableFind(group: number, opener: ((replace?: boolean) => void) | undefined) {
	if (opener) tableFinders[group] = opener;
	else delete tableFinders[group];
}

/** Identity-checked unregistration: clears `group` only when `opener` is still the registered instance. */
export function unregisterTableFind(group: number, opener: (replace?: boolean) => void): boolean {
	if (tableFinders[group] !== opener) return false;
	delete tableFinders[group];
	return true;
}

/** Opens the TableView Find/Replace bar on the active group when a CSV/TSV table is visible. */
export function openTableFind(replace = false): boolean {
	const fn = tableFinders[state.activeGroup];
	if (!fn) return false;
	fn(replace);
	return true;
}

export function hasTableFind(): boolean {
	return Boolean(tableFinders[state.activeGroup]);
}

export function registerTableColumnJump(group: number, jumper: ((colIndex: number) => void) | undefined) {
	if (jumper) tableColumnJumpers[group] = jumper;
	else delete tableColumnJumpers[group];
}

/** Identity-checked unregistration: clears `group` only when `jumper` is still the registered instance. */
export function unregisterTableColumnJump(group: number, jumper: (colIndex: number) => void): boolean {
	if (tableColumnJumpers[group] !== jumper) return false;
	delete tableColumnJumpers[group];
	return true;
}

export function jumpToTableColumn(colIndex: number): boolean {
	const fn = tableColumnJumpers[state.activeGroup];
	if (!fn) return false;
	fn(colIndex);
	return true;
}

export function registerLiveEditor(group: number, handle: LiveEditorHandle | undefined) {
	if (handle) liveEditors[group] = handle;
	else delete liveEditors[group];
}

/** Identity-checked unregistration: clears `group` only when `handle` is still the registered instance. */
export function unregisterLiveEditor(group: number, handle: LiveEditorHandle): boolean {
	if (liveEditors[group] !== handle) return false;
	delete liveEditors[group];
	return true;
}

export function registerReadFind(group: number, opener: (() => void) | undefined) {
	if (opener) readFinders[group] = opener;
	else delete readFinders[group];
}

/** Identity-checked unregistration: clears `group` only when `opener` is still the registered instance. */
export function unregisterReadFinder(group: number, opener: () => void): boolean {
	if (readFinders[group] !== opener) return false;
	delete readFinders[group];
	return true;
}

/** Any group's Read-mode find opener by group index. */
export const readFinderAt = (group: number): (() => void) | undefined => readFinders[group];

/** Opens the CM6 Find panel on the active group when it is in Read-only Markdown view. */
export function openReadFind(): boolean {
	const fn = readFinders[state.activeGroup];
	if (!fn) return false;
	fn();
	return true;
}

/** What holds such boxes. It has the keyboard itself with several cells marked, or after a click beside them. */
export const CARDS = ".cm-md-table-card, .cm-md-callout";
/** The boxes of a page's drawn tables and callouts: a cell, a callout's text and its title. */
export const PAGE_BOXES = ".cm-tbl-cell-input, .cm-callout-body-input, .cm-callout-title-input";
/**
 * What the menu and the list of commands do with the keyboard in one of those boxes: finding, undo, and what is for the
 * whole document. The others work where the text's own cursor is, which is somewhere else then, and out of sight.
 */
const FROM_A_PAGE_BOX = new Set([
	"undo",
	"redo",
	"actions.find",
	"editor.action.startFindReplaceAction",
	"editor.action.nextMatchFindAction",
	"editor.action.previousMatchFindAction",
	"editor.action.addSelectionToNextFindMatch",
	"editor.action.selectHighlights",
	"editor.action.gotoLine",
	"editor.action.quickOutline",
	"editor.foldAll",
	"editor.unfoldAll",
]);
export const worksFromAPageBox = (command: string) => FROM_A_PAGE_BOX.has(command);

/** Says why a command for tables changed nothing, where that is not plain to see. */
export function sayNoStep(step: string, at: { row: number } | null): void {
	const why = whyNoTableStep(step, at);
	if (why) notify(why);
}

/** Commands of the app's own list that write where the text's cursor is. */
const AT_THE_CURSOR = new Set(["md-insert-template", "md-insert-callout", "md-insert-table", "md-insert-image", "md-insert-footnote", "md-format-code-block"]);
export const NOT_FROM_A_BOX = "That is for the text of the document. The keyboard is in a table or a callout.";
/** Why such a command is not run now. Run, it asked what to put in and then wrote it out of sight, where the cursor was last. */
export const whyNotFromABox = (command: string, has: Element | null = document.activeElement): string => (AT_THE_CURSOR.has(command) && has?.closest?.(CARDS) ? NOT_FROM_A_BOX : "");
/** The active group's live Markdown editor, when it is mounted and showing Markdown Live mode. */
export const activeLiveEditor = (): LiveEditorHandle | undefined => liveEditors[state.activeGroup];

/** Any group's live Markdown editor by group index. */
export const liveEditorAt = (group: number): LiveEditorHandle | undefined => liveEditors[group];

/**
 * Whether the keyboard is in the box of a drawn table's cell or of a callout's text, where a Markdown command works
 * as it does in the text around it. A line of a table can be no task, so a cell leaves that command's keys alone:
 * Ctrl+Alt+Enter adds a row there.
 */
export function markdownBoxTakes(target: EventTarget | null, command: string): boolean {
	const el = typeof Element !== "undefined" && target instanceof Element ? target : null;
	return Boolean(el?.closest(command === "md-checkbox" ? ".cm-callout-body-input" : ".cm-tbl-cell-input, .cm-callout-body-input"));
}

/**
 * True when keyboard focus is inside a Markdown text editor (either CodeMirror 6
 * Live Preview or Monaco in Source mode on a Markdown file), so text-editing
 * shortcuts like Ctrl+B (Bold) take precedence over non-editing window shortcuts.
 */
export function isInMarkdownTextEditor(target: EventTarget | null, activeLanguage?: string): boolean {
	const el = typeof Element !== "undefined" && target instanceof Element ? target : typeof document !== "undefined" ? document.activeElement : null;
	if (!el) return false;
	if (el.closest(".cm-panels, .cm-md-table-wrap, .find-widget, .rename-input")) return false;
	// Not one of the editor's boxes. The code editor's own text is typed into a text area too (by its version,
	// and while a character is being composed): that one is the text.
	if (el.closest("input, textarea:not(.inputarea):not(.ime-text-area)")) return false;
	if (el.closest(".cm-editor") && !el.closest(".cm-md-read")) return true;
	if (el.closest(".monaco-editor") && activeLanguage === "markdown") return true;
	return false;
}

/** Gives the keyboard to a document that is only read. Its page moves by the keys then, and stays where it is. Only one who comes there with Tab sees a frame around it. */
export function keyboardToReader(host: HTMLElement | null | undefined) {
	if (!host) return;
	host.dataset.given = "";
	host.addEventListener("blur", () => delete host.dataset.given, { once: true });
	host.focus({ preventScroll: true });
}
