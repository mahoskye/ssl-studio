// Two medium findings of the pass 4 audit in the live Markdown editor that were on main before the branch:
//
// P2. What is done in the editor stays out of the front matter while it is hidden (Move Line Up on the first line
//     of the body swapped it with the closing `---`).
// P3. An edit of one cell of a live table changes that cell's text and nothing else, and no action on a table
//     drops the cells a row has beyond the header's columns.
//
// Bun has no DOM. The front matter's guard is a transaction filter, so it is asked here as the editor asks it: a
// state built with the editor's own field and filter, and CodeMirror's and the editor's own commands run on it.
// A table's widget cannot be drawn: what its cell editor writes is a pure function, run here on its own and
// through the widget the editor's field builds; that the widget calls it is read from the source.
import { describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	copyLineDown,
	copyLineUp,
	deleteCharBackward,
	deleteLine,
	history,
	indentLess,
	indentMore,
	moveLineDown,
	moveLineUp,
	redo,
	transposeChars,
	undo,
} from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { getSearchQuery, openSearchPanel, search, SearchQuery, selectNextOccurrence, selectSelectionMatches, setSearchQuery } from "@codemirror/search";
import { EditorSelection, EditorState, Transaction, type Extension, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

// --- The same headless window and Monaco stand-ins as pass4LowsLiveEditor.test.ts, so the view's modules load under bun ---
const storage = new Map<string, string>();
if (typeof (globalThis as any).localStorage === "undefined") {
	(globalThis as any).localStorage = {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => void storage.set(k, String(v)),
		removeItem: (k: string) => void storage.delete(k),
		clear: () => storage.clear(),
	};
}
if (typeof (globalThis as any).window === "undefined") {
	(globalThis as any).window = {
		Error,
		Map,
		Set,
		innerWidth: 1280,
		innerHeight: 900,
		addEventListener() {},
		removeEventListener() {},
		location: { href: "http://localhost/", protocol: "http:", host: "127.0.0.1:5190" },
		matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
	};
} else {
	if (!(globalThis as any).window.Error) (globalThis as any).window.Error = Error;
	if (!(globalThis as any).window.Map) (globalThis as any).window.Map = Map;
	if (!(globalThis as any).window.Set) (globalThis as any).window.Set = Set;
}
if (typeof (globalThis as any).document === "undefined") {
	(globalThis as any).document = {
		documentElement: { dataset: {}, style: {} },
		head: { appendChild() {} },
		body: { style: {} },
		activeElement: null,
		getElementById: () => null,
		createElement: () => ({ style: {}, getContext: () => null }),
		querySelector: () => null,
		addEventListener() {},
		removeEventListener() {},
	};
} else {
	if (!(globalThis as any).document.body) (globalThis as any).document.body = { style: {} };
	else if (!(globalThis as any).document.body.style) (globalThis as any).document.body.style = {};
	if (!(globalThis as any).document.addEventListener) (globalThis as any).document.addEventListener = () => {};
	if (!(globalThis as any).document.removeEventListener) (globalThis as any).document.removeEventListener = () => {};
}
if (typeof (globalThis as any).self === "undefined") {
	(globalThis as any).self = globalThis;
}

const makeUri = (scheme: string, fsPath: string) => {
	const normalized = fsPath.replace(/\\/g, "/");
	const raw = scheme === "file" ? `file://${normalized.startsWith("/") ? "" : "/"}${normalized}` : `${scheme}:${fsPath}`;
	return { scheme, fsPath, path: normalized, toString: () => raw };
};

mock.module(`${resolve(import.meta.dir, "../src/view/editor/markdownLive.worker.ts")}?worker`, () => ({
	default: class {},
}));
mock.module("monaco-editor/editor/editor.worker?worker", () => ({ default: class {} }));
mock.module("monaco-editor/features/register.all", () => ({}));
mock.module("monaco-editor/editor/contrib/semanticTokens/browser/documentSemanticTokens", () => ({}));
for (const lang of ["markdown", "sql", "yaml", "xml", "ini", "shell", "powershell", "bat", "javascript", "typescript", "html", "css", "scss", "less", "csharp", "vb", "razor", "pgsql", "mysql", "python", "java", "cpp", "php", "dockerfile", "graphql", "r", "perl", "ruby", "go", "rust", "fsharp"]) {
	mock.module(`monaco-editor/languages/definitions/${lang}/register`, () => ({}));
}

const noopProxy = (base: Record<string, any> = {}): any =>
	new Proxy(base, {
		get(target, prop) {
			if (prop in target) return target[prop as any];
			return () => ({ dispose() {} });
		},
	});

mock.module("monaco-editor/editor/editor.api", () => ({
	Range: class {
		constructor(
			public startLineNumber: number,
			public startColumn: number,
			public endLineNumber: number,
			public endColumn: number,
		) {}
	},
	Selection: class {
		constructor(
			public selectionStartLineNumber: number,
			public selectionStartColumn: number,
			public positionLineNumber: number,
			public positionColumn: number,
		) {}
	},
	Emitter: class {
		event = () => ({ dispose() {} });
		fire() {}
		dispose() {}
	},
	Uri: {
		from: () => ({}),
		file: (p: string) => makeUri("file", p),
		parse: (raw: string) => {
			if (raw.startsWith("file://")) return makeUri("file", raw.slice("file://".length));
			if (raw.startsWith("untitled:")) return makeUri("untitled", raw.slice("untitled:".length));
			return makeUri("file", raw);
		},
	},
	MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
	KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512 },
	KeyCode: { KeyF: 36, KeyZ: 56, KeyY: 55 },
	languages: noopProxy({
		CompletionItemKind: { File: 1, Keyword: 2, Text: 3, Snippet: 4, Field: 5, Struct: 6 },
		SymbolKind: { Module: 1, Namespace: 2, Package: 3, Class: 4, Method: 5, Function: 11, Variable: 12, Constant: 13, String: 14, Object: 18, Key: 19, Struct: 22 },
		FoldingRangeKind: { Comment: "comment", Imports: "imports", Region: "region" },
		CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
	}),
	editor: noopProxy({
		EndOfLineSequence: { LF: 0, CRLF: 1 },
		EndOfLinePreference: { LF: 1 },
		ScrollType: { Immediate: 1 },
		getEditors: () => [],
		getModels: () => [],
		getModel: () => null,
		createModel: () => null,
		onDidCreateModel: () => ({ dispose() {} }),
		setModelMarkers() {},
		getModelMarkers: () => [],
		registerEditorOpener: () => ({ dispose() {} }),
	}),
}));

// The view finds its backend from the page's address (as r4aMarkdownCm6.test.ts gives it one).
if (typeof (globalThis as any).location === "undefined") {
	(globalThis as any).location = (globalThis as any).window.location ?? { href: "http://localhost/", protocol: "http:", host: "127.0.0.1:5190" };
}

const { liveBlockField, liveCallbacksFacet, liveInteractionExtension } = await import("../src/view/editor/cmLivePlugin");
const { continueLists, runMonacoMarkdownAction } = await import("../src/view/editor/markdownKeys");
const { cmClosingMarks, cmDuplicateLineOrSelection, cmInsertCursor, cmInsertLineAbove, cmJoinLines, cmOwnKeys, cmSmartEnter, cmToggleComment, LIVE_COMMANDS, liveKeyBindings, cmInsertLink, cmToggleBold, runTableAction } = await import("../src/view/editor/cmKeymap");
const { extraCellsNote, mergeTsvIntoTable } = await import("../src/view/editor/cmLiveTable");
const { frontMatter } = await import("../src/shared/frontMatter");
const {
	cellValueForEdit,
	deleteTableColumn,
	deleteTableRow,
	enterTableRow,
	formatTable,
	insertTableColumn,
	insertTableRow,
	moveTableColumn,
	moveTableRow,
	parseTableRaw,
	serializeTableCell,
	setTableAlignment,
	sortTableByColumn,
	splitTableRow,
	stepTableCell,
	TABLE_STEPS,
	tableCellTextEdit,
	updateTableCell,
} = await import("../src/shared/markdownTables");
type MarkdownTable = NonNullable<ReturnType<typeof parseTableRaw>>;

const source = (rel: string) => readFileSync(resolve(import.meta.dir, "..", rel), "utf8");

// --- P2. The hidden front matter -----------------------------------------------------------------------------

const FM = "---\ntitle: Sample note\nstatus: open\n---";
const BODY = "Remember: call the lab\nSecond line\nThird line\n";
const DOC = `${FM}\n${BODY}`;
/** Where the body starts: after the block and its line break. */
const B = FM.length + 1;

/** A document in the live editor: the editor's own block field and its own filter, several cursors allowed as there. */
const liveState = (doc: string, selection: EditorSelection | number, extra: Extension[] = []) =>
	EditorState.create({
		doc,
		selection: typeof selection === "number" ? EditorSelection.cursor(selection) : selection,
		extensions: [
			EditorState.allowMultipleSelections.of(true),
			markdown({ base: markdownLanguage }),
			liveCallbacksFacet.of({ filePath: () => "/w/docs/note.md" } as any),
			liveBlockField,
			liveInteractionExtension,
			...extra,
		],
	});

/** As much of a view as a command needs to be run: a state, and a dispatch that goes through the state's filters. */
function headless(state: EditorState): EditorView {
	const view: any = {
		state,
		dom: { isConnected: true },
		lineWrapping: false,
		moveVertically: (range: unknown) => range,
		dispatch(...specs: (Transaction | TransactionSpec)[]) {
			const tr = specs[0] instanceof Transaction ? specs[0] : view.state.update(...(specs as TransactionSpec[]));
			view.state = tr.state;
		},
		focus() {},
	};
	return view as EditorView;
}

const text = (view: EditorView) => view.state.doc.toString();
const cursors = (view: EditorView) => view.state.selection.ranges.map((r) => [r.anchor, r.head]);
/** What the editor draws nothing for: the range its hidden front matter widget replaces. */
function hidden(state: EditorState): string | null {
	let out: string | null = null;
	state.field(liveBlockField).between(0, state.doc.length, (from, to, deco) => {
		if (deco.spec.widget?.constructor.name === "HiddenFrontmatterWidget") out = state.sliceDoc(from, to);
	});
	return out;
}
/** Text typed at the main cursor, as the editor's input handler dispatches it. */
function type(view: EditorView, typed: string) {
	const at = view.state.selection.main.head;
	view.dispatch({ changes: { from: at, insert: typed }, selection: EditorSelection.cursor(at + typed.length), userEvent: "input.type" });
}
/** The document's text arriving from the model: how MarkdownLiveEditor's model listener dispatches it. */
function fromModel(view: EditorView, next: string, cursor: number) {
	view.dispatch({
		changes: { from: 0, to: view.state.doc.length, insert: next },
		selection: EditorSelection.cursor(Math.min(cursor, next.length)),
		annotations: [Transaction.addToHistory.of(false)],
	});
}

describe("P2: the hidden front matter: what is done in the editor stays out of it", () => {
	test("the block is hidden, and the cursor of these tests is on the first line of the body", () => {
		const state = liveState(DOC, B + 3);
		expect(hidden(state)).toBe(FM);
		expect(state.doc.lineAt(B + 3).text).toBe("Remember: call the lab");
	});

	test("Move Line Up on the first line of the body does nothing, however long the key is held", () => {
		const view = headless(liveState(DOC, B + 3));
		for (let press = 0; press < 6; press++) moveLineUp(view);
		expect(text(view)).toBe(DOC);
		expect(cursors(view)).toEqual([[B + 3, B + 3]]);
		expect(hidden(view.state)).toBe(FM);
		expect(frontMatter(text(view)).values).toEqual({ title: "Sample note", status: "open" });
		// What is typed next is typed in the body, where the cursor still is.
		type(view, "ZZ");
		expect(text(view)).toBe(`${FM}\nRemZZember: call the lab\nSecond line\nThird line\n`);
	});

	test("with an empty line under the block the line goes up to it, and no further", () => {
		const doc = `${FM}\n\nFirst paragraph\nSecond\n`;
		const view = headless(liveState(doc, doc.indexOf("First") + 2));
		moveLineUp(view);
		expect(text(view)).toBe(`${FM}\nFirst paragraph\n\nSecond\n`);
		moveLineUp(view);
		moveLineUp(view);
		expect(text(view)).toBe(`${FM}\nFirst paragraph\n\nSecond\n`);
		expect(hidden(view.state)).toBe(FM);
	});

	test("a selection that starts on the first line of the body, and one cursor of several there: nothing moves", () => {
		const selected = headless(liveState(DOC, EditorSelection.single(B + 2, DOC.indexOf("Second") + 3)));
		moveLineUp(selected);
		expect(text(selected)).toBe(DOC);
		expect(cursors(selected)).toEqual([[B + 2, DOC.indexOf("Second") + 3]]);

		const two = EditorSelection.create([EditorSelection.cursor(B + 2), EditorSelection.cursor(DOC.indexOf("Third") + 1)], 1);
		const several = headless(liveState(DOC, two));
		moveLineUp(several);
		expect(text(several)).toBe(DOC);
		expect(cursors(several)).toEqual([[B + 2, B + 2], [DOC.indexOf("Third") + 1, DOC.indexOf("Third") + 1]]);
	});

	test("lines of the body move as they did: down from the first line, up from the second", () => {
		const down = headless(liveState(DOC, B + 3));
		moveLineDown(down);
		expect(text(down)).toBe(`${FM}\nSecond line\nRemember: call the lab\nThird line\n`);
		const up = headless(liveState(DOC, DOC.indexOf("Second") + 2));
		moveLineUp(up);
		expect(text(up)).toBe(`${FM}\nSecond line\nRemember: call the lab\nThird line\n`);
		expect(hidden(up.state)).toBe(FM);
		// A selection over the first two lines of the body goes down as one.
		const both = headless(liveState(DOC, EditorSelection.single(B + 2, DOC.indexOf("Second") + 3)));
		moveLineDown(both);
		expect(text(both)).toBe(`${FM}\nThird line\nRemember: call the lab\nSecond line\n`);
		expect(hidden(both.state)).toBe(FM);
	});

	test("Transpose Characters at the start of the body does not join its first letter to the closing fence", () => {
		const view = headless(liveState(DOC, B));
		transposeChars(view);
		expect(text(view)).toBe(DOC);
		expect(hidden(view.state)).toBe(FM);
		// Inside the line it still swaps two letters.
		const inside = headless(liveState(DOC, B + 2));
		transposeChars(inside);
		expect(text(inside)).toBe(`${FM}\nRmeember: call the lab\nSecond line\nThird line\n`);
	});

	test("Backspace with a second cursor at the start of the body does not join the body to the closing fence", () => {
		// The main cursor is elsewhere: the guard on Backspace looked at the main cursor alone.
		const two = EditorSelection.create([EditorSelection.cursor(B), EditorSelection.cursor(DOC.indexOf("Third") + 2)], 1);
		const view = headless(liveState(DOC, two));
		deleteCharBackward(view);
		expect(text(view)).toBe(DOC);
		expect(hidden(view.state)).toBe(FM);
	});

	test("the commands on whole lines work on the first line of the body and leave the block as it was", () => {
		const run = (command: (view: EditorView) => boolean, at = B + 3) => {
			const view = headless(liveState(DOC, at));
			command(view);
			expect(hidden(view.state)).toBe(FM);
			expect(text(view).startsWith(`${FM}\n`)).toBe(true);
			return text(view).slice(B);
		};
		expect(run(copyLineUp)).toBe(`Remember: call the lab\n${BODY}`);
		expect(run(copyLineDown)).toBe(`Remember: call the lab\n${BODY}`);
		expect(run(cmDuplicateLineOrSelection)).toBe(`Remember: call the lab\n${BODY}`);
		// Delete Line takes the line break before the line, which is the block's: the block still ends in one after it.
		expect(run(deleteLine)).toBe("Second line\nThird line\n");
		expect(run(cmJoinLines)).toBe("Remember: call the lab Second line\nThird line\n");
		expect(run(indentMore)).toBe(`  ${BODY}`);
		expect(run(indentLess)).toBe(BODY);
		expect(run(cmInsertLineAbove)).toBe(`\n${BODY}`);
		expect(run(cmToggleComment)).toBe("<!-- Remember: call the lab -->\nSecond line\nThird line\n");
	});

	test("Delete Line on the only line of the body leaves the block its line break, and the next letter goes under it", () => {
		const doc = `${FM}\nOnly line`;
		const view = headless(liveState(doc, B + 2));
		deleteLine(view);
		expect(text(view)).toBe(`${FM}\n`);
		expect(cursors(view)).toEqual([[B, B]]);
		type(view, "x");
		expect(text(view)).toBe(`${FM}\nx`);
		expect(hidden(view.state)).toBe(FM);
		expect(frontMatter(text(view)).values).toEqual({ title: "Sample note", status: "open" });
	});

	test("Select Next Occurrence and Select All Occurrences take no word of the hidden block, and typing over them leaves it", () => {
		const doc = `${FM}\nit is open\nand open again\n`;
		const first = doc.indexOf("open", B);
		const second = doc.indexOf("open", first + 1);
		const view = headless(liveState(doc, EditorSelection.single(first, first + 4)));
		selectNextOccurrence(view);
		expect(cursors(view)).toEqual([[first, first + 4], [second, second + 4]]);
		// The next one is the property's `open`: it is not selected.
		selectNextOccurrence(view);
		expect(cursors(view)).toEqual([[first, first + 4], [second, second + 4]]);
		view.dispatch(view.state.replaceSelection("closed"), { userEvent: "input.type" });
		expect(text(view)).toBe(`${FM}\nit is closed\nand closed again\n`);

		const all = headless(liveState(doc, EditorSelection.single(first, first + 4)));
		LIVE_COMMANDS["editor.action.selectHighlights"]!(all);
		expect(cursors(all)).toEqual([[first, first + 4], [second, second + 4]]);
	});

	test("a range of several in the block: a selection goes, one that reaches into it is cut, a cursor stops at the body", () => {
		const body = EditorSelection.cursor(DOC.indexOf("Second") + 2);
		const set = (ranges: ReturnType<typeof EditorSelection.range>[], main: number) => {
			const view = headless(liveState(DOC, B + 3));
			view.dispatch({ selection: EditorSelection.create(ranges, main) });
			return cursors(view);
		};
		expect(set([EditorSelection.range(4, 9), body], 1)).toEqual([[body.head, body.head]]);
		expect(set([EditorSelection.range(4, B + 4), body], 1)).toEqual([[B, B + 4], [body.head, body.head]]);
		expect(set([EditorSelection.cursor(6), body], 1)).toEqual([[B, B], [body.head, body.head]]);
		// As before for the main one: it stops at the body's start (the others are let go, as they were).
		expect(set([EditorSelection.cursor(6), body], 0)).toEqual([[B, B]]);
		// Add Cursor Above from the first line of the body puts its new cursor there too.
		const view = headless(liveState(DOC, B));
		cmInsertCursor(view, -1);
		expect(cursors(view)).toEqual([[B, B]]);
	});

	test("the model's text is taken as it comes: a property written in the Info panel, a file read again", () => {
		const view = headless(liveState(DOC, B + 3));
		const written = DOC.replace("status: open", "status: in review\nowner: lab");
		fromModel(view, written, B + 3);
		expect(text(view)).toBe(written);
		expect(frontMatter(text(view)).values).toEqual({ title: "Sample note", status: "in review", owner: "lab" });
		// The block grew past the cursor's number: the cursor is put at the body, not left in the YAML.
		const bodyNow = written.indexOf("Remember");
		expect(cursors(view)).toEqual([[bodyNow, bodyNow]]);
		type(view, "ZZ");
		expect(text(view)).toBe(written.replace("Remember", "ZZRemember"));
		// A file read again with no front matter at all.
		fromModel(view, "No front matter now\n", 3);
		expect(text(view)).toBe("No front matter now\n");
		expect(cursors(view)).toEqual([[3, 3]]);
	});

	test("the undo of a write to the block leaves the cursor in the body, and what is typed next goes there", () => {
		// MarkdownLiveEditor's model listener puts the cursor at the end of what an undo changed: here, in the block.
		const view = headless(liveState(DOC.replace("status: open", "status: done"), B + 3));
		fromModel(view, DOC, DOC.indexOf("open") + 4);
		expect(text(view)).toBe(DOC);
		expect(cursors(view)).toEqual([[B, B]]);
		type(view, "ZZ");
		expect(text(view)).toBe(`${FM}\nZZ${BODY}`);
	});

	test("undo and redo of the editor's own history may write in the block", () => {
		const view = headless(liveState(DOC, B + 3, [history()]));
		type(view, "ZZ");
		undo(view);
		expect(text(view)).toBe(DOC);
		redo(view);
		expect(text(view)).toBe(`${FM}\nRemZZember: call the lab\nSecond line\nThird line\n`);
		// A change that undoes one in the block (the history's own transactions carry these user events).
		for (const userEvent of ["undo", "redo"]) {
			const at = headless(liveState(DOC, B + 3));
			at.dispatch({ changes: { from: DOC.indexOf("open"), to: DOC.indexOf("open") + 4, insert: "done" }, userEvent });
			expect(text(at)).toBe(DOC.replace("status: open", "status: done"));
		}
	});

	test("a document written again whole is applied when it leaves the block as it was, and refused when it does not", () => {
		// The context menu's "Fix broken link" writes the whole document.
		const view = headless(liveState(DOC, B + 3));
		const mended = DOC.replace("call the lab", "call the [lab](lab.md)");
		view.dispatch({ changes: { from: 0, to: DOC.length, insert: mended }, userEvent: "input.fix" });
		expect(text(view)).toBe(mended);
		// The cursor of a text replaced whole is at its top, which is in the block: it is put at the body.
		expect(cursors(view)).toEqual([[B, B]]);
		view.dispatch({ changes: { from: 0, to: mended.length, insert: mended.replace("status: open", "status: shut") }, userEvent: "input.fix" });
		expect(text(view)).toBe(mended);
	});

	test("whatever the user event, and with none: a change in the block is refused, one beside it is not", () => {
		for (const userEvent of ["input.type", "input.paste", "input.drop", "delete.cut", "move.line", "input.table", undefined]) {
			const view = headless(liveState(DOC, B + 3));
			view.dispatch({ changes: { from: 6, insert: "Z" }, ...(userEvent ? { userEvent } : {}) });
			expect(text(view)).toBe(DOC);
			// At the end of the closing fence: the fence would no longer be one.
			view.dispatch({ changes: { from: FM.length, insert: "Z" }, ...(userEvent ? { userEvent } : {}) });
			expect(text(view)).toBe(DOC);
			// A new first line of the body, written from the block's end: the block is as it was.
			view.dispatch({ changes: { from: FM.length, insert: "\nNew first line" }, ...(userEvent ? { userEvent } : {}) });
			expect(text(view)).toBe(`${FM}\nNew first line\n${BODY}`);
			expect(hidden(view.state)).toBe(FM);
		}
	});

	test("while a search shows the block as text it can be edited there, as before", () => {
		const view = headless(liveState(DOC, B + 3, [search()]));
		openSearchPanel(view);
		view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: "Sample" })) });
		expect(hidden(view.state)).toBeNull();
		view.dispatch({ changes: { from: DOC.indexOf("Sample"), insert: "A " }, userEvent: "input.type" });
		expect(text(view)).toBe(DOC.replace("Sample", "A Sample"));
		// A query that is not in the block: it is hidden again, and kept.
		view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: "Third" })) });
		expect(hidden(view.state)).toBe(FM.replace("Sample", "A Sample"));
		const before = text(view);
		view.dispatch({ changes: { from: 6, insert: "Z" }, userEvent: "input.type" });
		expect(text(view)).toBe(before);
	});

	test("Replace All still writes the matches of the body and skips the block's", () => {
		const doc = `${FM}\nit is open\n`;
		const view = headless(liveState(doc, B));
		view.dispatch({
			changes: [
				{ from: doc.indexOf("open"), to: doc.indexOf("open") + 4, insert: "shut" },
				{ from: doc.lastIndexOf("open"), to: doc.lastIndexOf("open") + 4, insert: "shut" },
			],
			userEvent: "input.replace.all",
		});
		expect(text(view)).toBe(`${FM}\nit is shut\n`);
	});

	test("a document that is its front matter and nothing more can still be typed in", () => {
		// No body to keep the cursor in: the guard stands aside, as the cursor's clamp always did there, and does
		// not refuse every key. (Where the letter goes is as it was.)
		const view = headless(liveState(FM, FM.length));
		type(view, "x");
		expect(text(view)).toContain("x");
		// A line break typed at its end starts the body, and from then on the block is kept.
		const started = headless(liveState(FM, FM.length));
		type(started, "\n");
		type(started, "x");
		expect(text(started)).toBe(`${FM}\nx`);
		started.dispatch({ changes: { from: 6, insert: "Z" }, userEvent: "input.type" });
		expect(text(started)).toBe(`${FM}\nx`);
	});

	test("where it is wired (read from the source: the key and the model listener need a window)", () => {
		const keymap = source("src/view/editor/cmKeymap.ts");
		// "Move line up" is CodeMirror's own command here where no drawn block is in the way, on whatever key Settings has it (ADR 0041).
		expect(keymap).toContain('"editor.action.moveLinesUpAction": cmMoveLinesUp,');
		expect(keymap).toContain("const cmMoveLinesUp = moveLinesOr(false, moveLineUp);");
		const editor = source("src/view/editor/MarkdownLiveEditor.tsx");
		// The filter is one of the live editor's extensions, and the model's text is dispatched with the mark the filter lets through.
		expect(editor).toMatch(/liveBlockField,[\s\S]{0,200}liveInteractionExtension,/);
		expect(editor).toContain("annotations: [externalSyncAnnotation.of(true), Transaction.addToHistory.of(false), ");
	});
});

// --- P3. A live table: one cell edited, and the cells beyond the header's columns ---------------------------------

/** The text of a table after one cell was edited as the live table edits it. */
function editCell(raw: string, row: number, col: number, value: string): string {
	const table = parseTableRaw(raw)!;
	const edit = tableCellTextEdit(raw, table, row, col, value);
	return edit ? raw.slice(0, edit.from) + edit.insert + raw.slice(edit.to) : raw;
}

/** A table's rows with the cells each has beyond the header's columns. */
const rowsWithExtra = (table: MarkdownTable) => table.rows.map((cells, r) => ({ cells, extra: table.extra?.[r] ?? [] }));

const OPERATORS = ["| Operator | Meaning |", "|---|---|", "| `a` | plain |", "| or | written a | b in SSL |", "| and | both |"].join("\n");

// A small seeded generator, so that a failure can be run again from its seed.
function seeded(seed: number) {
	let s = seed >>> 0;
	return () => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = s;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
const CELLS = ["a", "b c", "", "`x\\|y`", "a \\| b", "1", "**bold**", "ends\\\\", "tail\\", "<br>two", "ü", "`code`", "-", ":-:", "x  y", "\\|", "a\\\\\\|b", "[l](u)"];
const VALUES = ["new", "", "a|b", "`p|q`", "line1\nline2", "ends with \\", "\\", " padded ", "a\\|b", "x\\\\", "|", "||", "---", "ü ö", "tab\there", "a | b | c"];

/**
 * A table as people and tools write them: with or without the outer pipes, padded with spaces, a tab or nothing,
 * in a quote or indented, rows indented further, with LF or CRLF line ends, rows shorter and longer than the
 * header, a row that is one pipe, empty headers, escaped pipes, code with pipes and trailing backslashes in cells.
 */
function randomTable(next: () => number): { raw: string; eol: string } {
	const pick = <X>(xs: X[]) => xs[Math.floor(next() * xs.length)]!;
	const cols = 1 + Math.floor(next() * 4);
	const prefix = pick(["", "", "", "> ", "  ", "> > "]);
	const eol = pick(["\n", "\n", "\r\n"]);
	const style = () => ({ lead: next() < 0.85, trail: next() < 0.85, pad: pick(["", " ", " ", "  ", "\t"]), indent: pick(["", "", "", " ", "   "]) });
	const row = (cells: string[], st = style()) => {
		if (cells.length === 1 && !cells[0] && next() < 0.3) return `${prefix}${st.indent}|`;
		// Written without its leading pipe a row cannot open with an empty cell, nor with what begins an item of a list, and a row needs one pipe to be one.
		const lead = st.lead || !cells[0]?.trim() || /^(?:[-*+]|1[.)])\s/.test(`${cells[0]} `);
		const trail = st.trail || !cells[cells.length - 1]?.trim() || cells.length === 1;
		// A cell that ends in an odd number of backslashes has a space before the pipe after it, or it would not be that cell.
		const escapes = (c: string) => /\\*$/.exec(c)![0].length % 2 === 1;
		const body = cells.map((c) => `${st.pad}${c}${escapes(c) && !st.pad ? " " : st.pad}`).join("|");
		return `${prefix}${st.indent}${lead ? "|" : ""}${body}${trail ? "|" : ""}${pick(["", "", " ", "  "])}`;
	};
	const header = Array.from({ length: cols }, (_, i) => pick(["H", "Name", `Col ${i}`, "`h\\|h`", "x", ""]));
	const delimiter = Array.from({ length: cols }, () => pick(["---", ":--", "--:", ":-:", "-", "-----"]));
	const lines = [row(header, { lead: true, trail: true, pad: " ", indent: "" }), row(delimiter, { lead: true, trail: true, pad: pick(["", " "]), indent: "" })];
	const bodyRows = Math.floor(next() * 5);
	for (let i = 0; i < bodyRows; i++) {
		const count = Math.max(1, cols + Math.floor(next() * 5) - 2);
		lines.push(row(Array.from({ length: count }, () => pick(CELLS))));
	}
	return { raw: lines.join(eol), eol };
}

describe("P3: a live table: an edit of one cell changes that cell's text and nothing else", () => {
	test("a cell of another row edited: the row with a cell more than the header keeps it, and no line is repadded", () => {
		expect(editCell(OPERATORS, 1, 1, "plain text")).toBe(
			["| Operator | Meaning |", "|---|---|", "| `a` | plain text |", "| or | written a | b in SSL |", "| and | both |"].join("\n"),
		);
	});

	test("the row's own cells edited: the cell after them stays", () => {
		expect(editCell(OPERATORS, 2, 0, "either")).toBe(OPERATORS.replace("| or |", "| either |"));
		expect(editCell(OPERATORS, 2, 1, "one | other")).toBe(OPERATORS.replace("| written a |", "| one \\| other |"));
		expect(editCell(OPERATORS, 2, 1, "")).toBe(OPERATORS.replace("| written a |", "|  |"));
		expect(parseTableRaw(editCell(OPERATORS, 2, 1, ""))!.extra![2]).toEqual(["b in SSL"]);
	});

	test("an action on rows or columns leaves every row that is the same as it is written; a table that is lined up stays so", () => {
		const lines = OPERATORS.split("\n");
		expect(updateTableCell(parseTableRaw(OPERATORS)!, 1, 1, "plain text").lines).toEqual([...lines.slice(0, 2), "| `a` | plain text |", ...lines.slice(3)]);
		expect(insertTableRow(parseTableRaw(OPERATORS)!, 1, "below").lines).toEqual([...lines.slice(0, 3), "|  |  |", ...lines.slice(3)]);
		expect(moveTableRow(parseTableRaw(OPERATORS)!, 2, 0, 1)!.lines).toEqual([...lines.slice(0, 3), lines[4]!, lines[3]!]);
		expect(setTableAlignment(parseTableRaw(OPERATORS)!, 0, 1, "right").lines).toEqual([lines[0]!, "| --- | ---: |", ...lines.slice(2)]);
		// One that somebody has lined up is lined up again.
		const lined = formatTable(parseTableRaw(OPERATORS)!, 0, 0).text;
		expect(updateTableCell(parseTableRaw(lined)!, 1, 1, "plain text").text).toBe(
			["| Operator | Meaning    |", "| -------- | ---------- |", "| `a`      | plain text |", "| or       | written a  | b in SSL |", "| and      | both       |"].join("\n"),
		);
	});

	test("a cell of a table that is lined up takes its blanks and gives them back; elsewhere none come or go", () => {
		const lined = ["| Status    | Who   |", "| --------- | ----- |", "| \`DONE\`    | LEAD  |".replaceAll("\\", ""), "|           | SALES |"].join("\n");
		expect(editCell(lined, 1, 0, "`HELD`")).toBe(lined.replace("DONE", "HELD"));
		expect(editCell(lined, 1, 0, "`CLOSED`")).toBe(lined.replace("`DONE`   ", "`CLOSED` "));
		expect(editCell(lined, 2, 0, "`OPEN`")).toBe(lined.replace("|           | SALES", "| `OPEN`    | SALES"));
		expect(editCell(lined, 2, 1, "JOB")).toBe(lined.replace("SALES |", "JOB   |"));
		// More than there is room for: the row is longer, and no other line is touched.
		expect(editCell(lined, 1, 0, "`NOT_DONE_YET`")).toBe(lined.replace("`DONE`   ", "`NOT_DONE_YET`"));
		expect(editCell(OPERATORS, 2, 1, "it")).toBe(OPERATORS.replace("written a", "it"));
	});

	test("odd spacing, escaped pipes, code with a pipe and a header written without outer pipes stay as written", () => {
		const raw = ["Name|Notes", ":--|--:", "  `a\\|b`   |x \\| y", "|plain|   spaced   out   |", "last | row"].join("\n");
		expect(editCell(raw, 2, 1, "edited")).toBe(raw.replace("   spaced   out   ", "   edited   "));
		expect(editCell(raw, 1, 1, "x | y | z")).toBe(raw.replace("x \\| y", "x \\| y \\| z"));
		expect(editCell(raw, 1, 0, "`a|c`")).toBe(raw.replace("`a\\|b`", "`a\\|c`"));
		expect(editCell(raw, 0, 0, "Title")).toBe(raw.replace("Name|", "Title|"));
		expect(editCell(raw, 3, 1, "two\nlines")).toBe(raw.replace("last | row", "last | two<br>lines"));
	});

	test("a cell the row does not have is written after its last cell, and nothing is written while it is empty", () => {
		const raw = ["| A | B | C |", "|---|---|---|", "| 1 |", "| 1 | 2", "x | y"].join("\n");
		expect(editCell(raw, 1, 2, "three")).toBe(raw.replace("| 1 |\n", "| 1 |  | three |\n"));
		expect(editCell(raw, 2, 2, "three")).toBe(raw.replace("| 1 | 2\n", "| 1 | 2 | three\n"));
		expect(editCell(raw, 3, 2, "z")).toBe(raw.replace("x | y", "x | y | z"));
		expect(editCell(raw, 1, 2, "")).toBe(raw);
		expect(tableCellTextEdit(raw, parseTableRaw(raw)!, 1, 2, "  ")).toBeNull();
		expect(parseTableRaw(editCell(raw, 1, 2, "three"))!.rows[1]).toEqual(["1", "", "three"]);
	});

	test("a value that ends in a backslash does not escape the pipe after it", () => {
		const raw = ["|A|B|", "|-|-|", "|one|two|"].join("\n");
		const next = editCell(raw, 1, 0, "path\\");
		expect(next).toBe(raw.replace("|one|", "|path\\ |"));
		expect(parseTableRaw(next)!.rows[1]).toEqual(["path\\", "two"]);
	});

	test("the first cell of a row written without a leading pipe is emptied without moving its other cells left", () => {
		const raw = ["| A | B |", "|---|---|", "one | two"].join("\n");
		const next = editCell(raw, 1, 0, "");
		expect(next).toBe(raw.replace("one | two", "| | two"));
		expect(parseTableRaw(next)!.rows[1]).toEqual(["", "two"]);
	});

	test("a table read with its CRLF line ends: the change is where the cell is, and every `\\r` stays", () => {
		const raw = OPERATORS.replace(/\n/g, "\r\n");
		expect(editCell(raw, 2, 0, "either")).toBe(raw.replace("| or |", "| either |"));
		expect(editCell(raw, 3, 1, "all")).toBe(raw.replace("| both |", "| all |"));
		expect(editCell(raw, 3, 1, "all").split("\r\n").length).toBe(5);
	});

	test("a cell that already says what was typed, and a cell that is not in the table, change nothing", () => {
		const table = parseTableRaw(OPERATORS)!;
		expect(tableCellTextEdit(OPERATORS, table, 1, 1, "plain")).toBeNull();
		expect(tableCellTextEdit(OPERATORS, table, 1, 1, " plain  ")).toBeNull();
		expect(tableCellTextEdit(OPERATORS, table, 1, 2, "x")).toBeNull();
		expect(tableCellTextEdit(OPERATORS, table, 9, 0, "x")).toBeNull();
		expect(tableCellTextEdit(OPERATORS, table, -1, 0, "x")).toBeNull();
	});

	test("random tables, one random cell edited: every other line is byte for byte, and the table reads back with the edit", () => {
		const seen = { tables: 0, extra: 0, short: 0, missing: 0, crlf: 0, bare: 0 };
		for (let seed = 1; seed <= 4000; seed++) {
			const next = seeded(seed);
			const { raw, eol } = randomTable(next);
			const table = parseTableRaw(raw)!;
			const lines = raw.split(eol);
			expect(table.endLine).toBe(lines.length - 1);
			const row = Math.floor(next() * table.rows.length);
			const col = Math.floor(next() * table.alignments.length);
			const value = VALUES[Math.floor(next() * VALUES.length)]!;
			const want = serializeTableCell(value);
			const lineIdx = row === 0 ? 0 : row + 1;
			const written = splitTableRow(lines[lineIdx]!, table.prefix)!.length;
			seen.tables++;
			if (table.extra?.[row]?.length) seen.extra++;
			if (written < table.alignments.length) seen.short++;
			if (col >= written) seen.missing++;
			if (eol === "\r\n") seen.crlf++;
			if (!lines[lineIdx]!.slice(table.prefix.length).trimStart().startsWith("|")) seen.bare++;

			const edit = tableCellTextEdit(raw, table, row, col, value);
			const at = `seed ${seed}: ${JSON.stringify({ raw, row, col, value, edit })}`;
			if (!edit) {
				// Nothing to write: the cell says it already (a cell the row does not have says nothing).
				expect(table.rows[row]![col], at).toBe(want);
				continue;
			}
			const after = raw.slice(0, edit.from) + edit.insert + raw.slice(edit.to);
			const afterLines = after.split(eol);
			expect(afterLines.length, at).toBe(lines.length);
			afterLines.forEach((line, i) => {
				if (i !== lineIdx) expect(line, at).toBe(lines[i]!);
			});
			const read = parseTableRaw(after)!;
			expect(read, at).not.toBeNull();
			expect(read.rows, at).toEqual(table.rows.map((cells, r) => cells.map((cell, c) => (r === row && c === col ? want : cell))));
			expect(read.extra ?? [], at).toEqual(table.extra ?? []);
			expect(read.alignments, at).toEqual(table.alignments);
			expect([read.prefix, read.endLine], at).toEqual([table.prefix, table.endLine]);
			expect(cellValueForEdit(read.rows[row]![col]!), at).toBe(cellValueForEdit(want));
		}
		// The cases the test is for were met, each many times.
		expect(seen.tables).toBe(4000);
		for (const count of [seen.extra, seen.short, seen.missing, seen.crlf, seen.bare]) expect(count).toBeGreaterThan(150);
	});

	test("through the editor: the widget the field builds over the table, and the change its cell editor dispatches", () => {
		const doc = `Intro\n\n${OPERATORS}\n\nAfter\n`;
		const state = EditorState.create({
			doc,
			selection: EditorSelection.cursor(0),
			extensions: [markdown({ base: markdownLanguage }), liveCallbacksFacet.of({ filePath: () => "/w/docs/note.md" } as any), liveBlockField, liveInteractionExtension],
		});
		const widgetOf = (s: EditorState) => {
			let found: { raw: string; from: number } | null = null;
			s.field(liveBlockField).between(0, s.doc.length, (_from, _to, deco) => {
				if (deco.spec.widget?.constructor.name === "TableWidget") found = { raw: (deco.spec.widget as any).raw, from: (deco.spec.widget as any).from };
			});
			return found as { raw: string; from: number } | null;
		};
		const widget = widgetOf(state)!;
		expect(widget.raw).toBe(OPERATORS);
		expect(state.sliceDoc(widget.from, widget.from + widget.raw.length)).toBe(OPERATORS);
		// What commitActiveCell does with the cell's textarea: the cell's own change, at the table's place.
		const edit = tableCellTextEdit(widget.raw, parseTableRaw(widget.raw)!, 1, 1, "plain text")!;
		const tr = state.update({ changes: { from: widget.from + edit.from, to: widget.from + edit.to, insert: edit.insert }, userEvent: "input.table" });
		expect(tr.state.doc.toString()).toBe(doc.replace("| plain |", "| plain text |"));
		let changed = 0;
		tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
			changed++;
			expect(state.sliceDoc(fromA, toA)).toBe("plain");
			expect(inserted.toString()).toBe("plain text");
		});
		expect(changed).toBe(1);
		// The table is still one table to the editor, and its widget has the new text.
		expect(widgetOf(tr.state)!.raw).toBe(OPERATORS.replace("| plain |", "| plain text |"));
	});

	test("the widget writes a cell through that function, and Tab and Enter no longer write the table (read from the source: it needs a DOM)", () => {
		const widget = source("src/view/editor/cmLiveTable.ts");
		const commit = widget.slice(widget.indexOf("const commitActiveCell = (typed?: Event): boolean => {"), widget.indexOf("const sortByColumnInPlace"));
		expect(commit).toContain("tableCellTextEdit(ctrl.raw, ctrl.table, row, col, nextVal)");
		expect(commit).toContain("changes: { from: at + edit.from, to: at + edit.to, insert: edit.insert }");
		expect(commit).not.toContain("updateTableCell");
		// Nothing but an action that adds a row is written whole from the cell's key handler.
		expect(widget).not.toContain("dispatchEdit(updated");
		expect(widget.match(/commitActiveCell\(\);\n\t+ctrl\.openCell\(/g)?.length).toBeGreaterThanOrEqual(3);
	});
});

test("code that begins on a list item's own line is drawn as code of its language, and the item keeps its number", async () => {
	const { liveInlinePlugin } = await import("../src/view/editor/cmLivePlugin");
	/** The heads of the blocks of code that are drawn: the text each stands for, and its language. */
	const heads = (doc: string) => {
		const view: any = Object.assign(headless(liveState(doc, doc.length)), { visibleRanges: [{ from: 0, to: doc.length }] });
		const found: string[][] = [];
		(liveInlinePlugin as any).create(view).decorations.between(0, doc.length, (from: number, to: number, deco: any) => {
			if (deco.spec.widget?.constructor.name === "CodeHeaderWidget") found.push([doc.slice(from, to), deco.spec.widget.lang]), rooms.push(deco.spec.widget.after);
		});
		return found;
	};
	/** The columns each head leaves to what stands before it on its line. */
	const rooms: number[] = [];
	expect(heads("1. ```ssl\n   x := 1;\n   ```\n2. Run it\n")).toEqual([["```ssl", "ssl"]]);
	expect(heads("10. ```sql\n    select 1\n    ```\n\nend\n")).toEqual([["```sql", "sql"]]);
	expect(heads("- ```mermaid\n  graph TD\n  ```\n\nend\n")).toEqual([["```mermaid", "mermaid"]]);
	expect(heads("```ssl\nx := 1;\n```\n\n   ~~~js\n   1\n   ~~~\n\nend\n")).toEqual([["```ssl", "ssl"], ["   ~~~js", "js"]]);
	expect(rooms).toEqual([3, 4, 2, 0, 0]);
	heads("1.\t```sql\n\tselect 1\n\t```\n\nend\n");
	expect(rooms.at(-1)).toBe(4);
});

test("two highlights in a line are two, however short their words are", async () => {
	const { liveInlinePlugin } = await import("../src/view/editor/cmLivePlugin");
	const highlighted = (doc: string) => {
		const view: any = Object.assign(headless(liveState(doc, doc.length)), { visibleRanges: [{ from: 0, to: doc.length }] });
		const found: string[] = [];
		(liveInlinePlugin as any).create(view).decorations.between(0, doc.length, (from: number, to: number, deco: any) => void (/\bcm-md-highlight\b/.test(deco.spec.class ?? "") && found.push(doc.slice(from, to))));
		return found;
	};
	expect(highlighted("Doses ==1== and ==2== of ==three== and ==a = b==.\n\nend")).toEqual(["1", "2", "three", "a = b"]);
	expect(highlighted("a == b and c ==\n\nend")).toEqual([]);
});

test("a highlight goes round a whole link and a piece of code, and none of its signs is shown", async () => {
	const { liveInlinePlugin } = await import("../src/view/editor/cmLivePlugin");
	/** What is highlighted, and the line as it is shown with the cursor at the end of the text. */
	const drawn = (line: string) => {
		const doc = `${line}\n\nend`;
		const view: any = Object.assign(headless(liveState(doc, doc.length)), { visibleRanges: [{ from: 0, to: doc.length }] });
		const [lit, gone]: [string[], number[]] = [[], []];
		(liveInlinePlugin as any).create(view).decorations.between(0, doc.length, (from: number, to: number, deco: any) => {
			if (/\bcm-md-highlight\b/.test(deco.spec.class ?? "")) lit.push(doc.slice(from, to));
			else if (deco.point && from < to) for (let at = from; at < to; at++) gone.push(at);
		});
		return [lit, [...line].filter((_, at) => !gone.includes(at)).join("")];
	};
	expect(drawn("Now ==see [a](b.md)== and ==[c](d.md)==.")).toEqual([["see [a](b.md)", "[c](d.md)"], "Now see a and c."]);
	// Two equals signs in code or in an address are no sign of it, and one in the words of a link is for these alone.
	expect(drawn("==so `c == d` it [is](e.md?q==1) now== or not")).toEqual([["so `c == d` it [is](e.md?q==1) now"], "so c == d it is now or not"]);
	expect(drawn("In [one ==two== three](a.md) and [a ==b](c.md) d==")).toEqual([["two"], "In one two three and a ==b d=="]);
});

describe("P3: actions that write the table again keep the cells beyond the header's columns", () => {
	const table = () => parseTableRaw(OPERATORS)!;
	const read = (edit: { text: string } | null) => rowsWithExtra(parseTableRaw(edit!.text)!);
	const or = { cells: ["or", "written a"], extra: ["b in SSL"] };

	test("the table as it is read: the row's cells under the header, and the rest beside them", () => {
		expect(table().rows[2]).toEqual(["or", "written a"]);
		expect(table().extra).toEqual([[], [], ["b in SSL"], []]);
		// A table with no such row is as it was read before.
		expect("extra" in parseTableRaw("| A |\n|---|\n| 1 |")!).toBe(false);
	});

	test("Format, and Tab or Enter in a table edited as text: the cell stays in its row, after the last column", () => {
		expect(formatTable(table(), 1, 0).lines[3]).toBe("| or       | written a | b in SSL |");
		expect(stepTableCell(table(), 1, 0, 1).lines[3]).toBe("| or | written a | b in SSL |");
		expect(enterTableRow(table(), 1, 0).lines[3]).toBe("| or | written a | b in SSL |");
		// Format of what Format wrote changes nothing more.
		const once = formatTable(table(), 1, 0).text;
		expect(formatTable(parseTableRaw(once)!, 1, 0).text).toBe(once);
	});

	test("a row added, removed, moved or sorted: the cell goes where its row goes", () => {
		expect(read(insertTableRow(table(), 1, "below"))).toEqual([
			{ cells: ["Operator", "Meaning"], extra: [] },
			{ cells: ["`a`", "plain"], extra: [] },
			{ cells: ["", ""], extra: [] },
			or,
			{ cells: ["and", "both"], extra: [] },
		]);
		expect(read(deleteTableRow(table(), 1, 0))[1]).toEqual(or);
		expect(read(deleteTableRow(table(), 2, 0)).some((row) => row.extra.length)).toBe(false);
		expect(read(moveTableRow(table(), 2, 0, 1))[3]).toEqual(or);
		expect(read(moveTableRow(table(), 2, 0, -1))[1]).toEqual(or);
		expect(read(sortTableByColumn(table(), 1, 0, "asc")).map((row) => row.cells[0])).toEqual(["Operator", "`a`", "and", "or"]);
		expect(read(sortTableByColumn(table(), 1, 0, "asc"))[3]).toEqual(or);
		expect(read(sortTableByColumn(table(), 1, 0, "desc"))[1]).toEqual(or);
		// A row added at the end by Tab from the last cell, or by Enter on the last row.
		expect(read(stepTableCell(table(), 3, 1, 1))[2]).toEqual(or);
		expect(read(enterTableRow(table(), 3, 1))[2]).toEqual(or);
	});

	test("a column added, removed, moved or aligned: the cell stays after the row's last column, in no column", () => {
		expect(insertTableColumn(table(), 0, 0, "left").lines[3]).toBe("|  | or | written a | b in SSL |");
		expect(insertTableColumn(table(), 0, 1, "right").lines[3]).toBe("| or | written a |  | b in SSL |");
		expect(read(insertTableColumn(table(), 0, 1, "right"))[2]).toEqual({ cells: ["or", "written a", ""], extra: ["b in SSL"] });
		expect(read(deleteTableColumn(table(), 0, 1))[2]).toEqual({ cells: ["or"], extra: ["b in SSL"] });
		expect(read(deleteTableColumn(table(), 0, 0))[2]).toEqual({ cells: ["written a"], extra: ["b in SSL"] });
		expect(read(moveTableColumn(table(), 0, 0, 1))[2]).toEqual({ cells: ["written a", "or"], extra: ["b in SSL"] });
		expect(read(setTableAlignment(table(), 0, 1, "right"))[2]).toEqual(or);
		expect(read(updateTableCell(table(), 2, 0, "either"))[2]).toEqual({ cells: ["either", "written a"], extra: ["b in SSL"] });
	});

	test("cells pasted over the table, growing it by a column: the cell is not taken for the new column", () => {
		const merged = mergeTsvIntoTable(table(), 1, 1, "x\ty\nz\tw")!;
		expect(read(merged)[2]).toEqual({ cells: ["or", "z", "w"], extra: ["b in SSL"] });
	});

	test("the Format action on a table edited as text keeps it in the document (the command the menu and the palette run)", () => {
		const doc = `Intro\n\n${OPERATORS}\n`;
		const view = headless(EditorState.create({ doc, selection: EditorSelection.cursor(doc.indexOf("| or |") + 3), extensions: [markdown({ base: markdownLanguage })] }));
		expect(runTableAction(view, "md-table-format")).toBe(true);
		expect(view.state.doc.toString()).toContain("| or       | written a | b in SSL |");
		expect(runTableAction(view, "md-table-row-below")).toBe(true);
		expect(view.state.doc.toString()).toContain("| or       | written a | b in SSL |");
	});

	test("random tables, every action: each row that stays has the cells beyond the header that it had", () => {
		type Action = (t: MarkdownTable, row: number, col: number) => { text: string } | null;
		const actions: [string, Action, (rows: ReturnType<typeof rowsWithExtra>, row: number, t: MarkdownTable) => string[][]][] = [
			["format", (t, row, col) => formatTable(t, row, col), (rows) => rows.map((r) => r.extra)],
			["cell", (t, row, col) => updateTableCell(t, row, col, "edited"), (rows) => rows.map((r) => r.extra)],
			["align", (t, row, col) => setTableAlignment(t, row, col, "center"), (rows) => rows.map((r) => r.extra)],
			["column left", (t, row, col) => insertTableColumn(t, row, col, "left"), (rows) => rows.map((r) => r.extra)],
			["column right", (t, row, col) => insertTableColumn(t, row, col, "right"), (rows) => rows.map((r) => r.extra)],
			["column gone", (t, row, col) => deleteTableColumn(t, row, col), (rows) => rows.map((r) => r.extra)],
			["column moved", (t, row, col) => moveTableColumn(t, row, col, 1), (rows) => rows.map((r) => r.extra)],
			["row below", (t, row) => insertTableRow(t, row, "below"), (rows, row) => [...rows.slice(0, row + 1).map((r) => r.extra), [], ...rows.slice(row + 1).map((r) => r.extra)]],
			["row gone", (t, row, col) => deleteTableRow(t, row, col), (rows, row) => rows.filter((_, r) => r !== row).map((r) => r.extra)],
			[
				"row down",
				(t, row, col) => moveTableRow(t, row, col, 1),
				(rows, row) => {
					const out = rows.map((r) => r.extra);
					[out[row], out[row + 1]] = [out[row + 1]!, out[row]!];
					return out;
				},
			],
			["row at the end", (t, _row, col) => stepTableCell(t, t.rows.length - 1, t.alignments.length - 1, 1) && enterTableRow(t, t.rows.length - 1, col), (rows) => [...rows.map((r) => r.extra), []]],
		];
		let withExtra = 0;
		for (let seed = 1; seed <= 1500; seed++) {
			const next = seeded(seed);
			const { raw } = randomTable(next);
			const t = parseTableRaw(raw)!;
			const row = Math.floor(next() * t.rows.length);
			const col = Math.floor(next() * t.alignments.length);
			const before = rowsWithExtra(t);
			if (before.some((r) => r.extra.length)) withExtra++;
			for (const [name, run, expected] of actions) {
				const edit = run(t, row, col);
				if (!edit) continue;
				const after = parseTableRaw(edit.text)!;
				expect(rowsWithExtra(after).map((r) => r.extra), `seed ${seed}, ${name}: ${JSON.stringify({ raw, row, col, text: edit.text })}`).toEqual(expected(before, row, t));
			}
			// Sorted: each row is still with its own cells, whatever the order.
			const key = (r: { cells: string[]; extra: string[] }) => JSON.stringify([r.cells, r.extra]);
			const sorted = rowsWithExtra(parseTableRaw(sortTableByColumn(t, row, col, "asc").text)!);
			expect(sorted.slice(1).map(key).sort(), `seed ${seed}, sort: ${JSON.stringify(raw)}`).toEqual(before.slice(1).map(key).sort());
			// The action leaves the table it was given as it was.
			expect(rowsWithExtra(t)).toEqual(before);
		}
		expect(withExtra).toBeGreaterThan(400);
	});
});

describe("P3: a row with more cells than the table has columns says so", () => {
	const table = parseTableRaw(OPERATORS)!;

	test("the mark at the end of such a row, and what it says in Live and in Read", () => {
		expect(extraCellsNote(table, 2, false)).toEqual({
			label: "+1",
			title: "1 more cell in this row than the table has columns: b in SSL. Use Raw to edit it.",
		});
		expect(extraCellsNote(table, 2, true)).toEqual({ label: "+1", title: "1 more cell in this row than the table has columns: b in SSL" });
		const three = parseTableRaw("| A |\n|---|\n| 1 | 2 | `x\\|y` |  |")!;
		// The empty cell at the row's end is not counted: there is nothing in it to find.
		expect(extraCellsNote(three, 1, false)).toEqual({
			label: "+2",
			title: "2 more cells in this row than the table has columns: 2 | `x\\|y`. Use Raw to edit them.",
		});
	});

	test("no mark for a row that fits, for the header, or for a row whose further cells are all empty", () => {
		expect(extraCellsNote(table, 0, false)).toBeNull();
		expect(extraCellsNote(table, 1, false)).toBeNull();
		expect(extraCellsNote(parseTableRaw("| A |\n|---|\n| 1 | | |")!, 1, false)).toBeNull();
		expect(extraCellsNote(parseTableRaw("| A |\n|---|\n| 1 |")!, 1, false)).toBeNull();
	});

	test("it is drawn in the row's last cell and styled by the editor's theme (read from the source: it needs a DOM)", () => {
		const widget = source("src/view/editor/cmLiveTable.ts");
		const draw = widget.slice(widget.indexOf("const renderCellDisplay ="), widget.indexOf("const renderHoverBar ="));
		expect(draw).toContain("Number(cellEl.dataset.col) === ctrl.table.alignments.length - 1");
		expect(draw).toContain("extraCellsNote(ctrl.table, Number(cellEl.dataset.row), ctrl.readMode)");
		expect(draw).toContain('note.className = "cm-tbl-extra"');
		expect(source("src/view/editor/cmLivePlugin.ts")).toContain('".cm-tbl-extra": {');
	});
});

describe("ADR 0034 — the Markdown editor has the code editor's keys: split into lines", () => {
	test("a selection over several lines becomes a cursor at the end of each, and one within a line a cursor at its end", async () => {
		const { cmSplitIntoLines } = await import("../src/view/editor/cmKeymap");
		const heads = (view: EditorView) => view.state.selection.ranges.map((r) => (r.empty ? r.head : -1));
		const endOf = (word: string) => DOC.indexOf(word) + DOC.slice(DOC.indexOf(word)).indexOf("\n");

		// From inside the first line of the body to inside the third: three cursors, at the three line ends.
		const three = headless(liveState(DOC, EditorSelection.single(B + 3, DOC.indexOf("Third") + 2)));
		expect(cmSplitIntoLines(three)).toBe(true);
		expect(heads(three)).toEqual([endOf("Remember"), endOf("Second"), endOf("Third")]);
		expect(text(three)).toBe(DOC);

		// A selection that only reaches the start of the next line does not take that line in.
		const toLineStart = headless(liveState(DOC, EditorSelection.single(B, DOC.indexOf("Third"))));
		cmSplitIntoLines(toLineStart);
		expect(heads(toLineStart)).toEqual([endOf("Remember"), endOf("Second")]);

		// Within one line: a cursor where the selection ended. A cursor alone stays where it is.
		const within = headless(liveState(DOC, EditorSelection.single(B + 2, B + 8)));
		cmSplitIntoLines(within);
		expect(heads(within)).toEqual([B + 8]);
		const cursor = headless(liveState(DOC, B + 4));
		cmSplitIntoLines(cursor);
		expect(heads(cursor)).toEqual([B + 4]);
	});
});

// --- The Live editor's keys are the code editor's, for the commands it has (ADR 0041) -------------------------

describe("the Live editor's keys come from the editor's list of keys", () => {
	test("it has a command for each of the listed commands said to be its own, and for no other", async () => {
		const { EDITOR_COMMANDS, LIVE_EDITOR_COMMANDS, LIVE_KEYS_AS_THEY_CAME } = await import("../src/shared/editorKeymap");
		expect(Object.keys(LIVE_COMMANDS).sort()).toEqual([...LIVE_EDITOR_COMMANDS].sort());
		const listed = new Set(EDITOR_COMMANDS.map((command) => command.id));
		expect(LIVE_EDITOR_COMMANDS.filter((id) => !listed.has(id))).toEqual([]);
		expect(new Set(LIVE_EDITOR_COMMANDS).size).toBe(LIVE_EDITOR_COMMANDS.length);
		// The keys it falls back on are keys of its own commands, each with a name this editor can be given.
		expect(Object.values(LIVE_KEYS_AS_THEY_CAME).filter((id) => !LIVE_COMMANDS[id])).toEqual([]);
		expect(liveKeyBindings(LIVE_KEYS_AS_THEY_CAME).filter((binding) => binding.scope !== "box").length).toBe(Object.keys(LIVE_KEYS_AS_THEY_CAME).length);
	});

	test("a key of the list is a key here, by this editor's name for it; two presses and unknown commands are not", async () => {
		const { LIVE_KEYS_AS_THEY_CAME } = await import("../src/shared/editorKeymap");
		const bindings = liveKeyBindings({
			"ctrl+shift+d": "editor.action.duplicateSelection",
			"ctrl+shift+{": "editor.fold",
			"alt+shift+arrowup": "editor.action.insertCursorAbove",
			f3: "editor.action.nextMatchFindAction",
			"cmd+shift+d": "editor.action.joinLines",
			"ctrl+k ctrl+0": "editor.unfoldAll",
			"ctrl+alt+u": "editor.action.transformToUppercase",
			"ctrl+é": "editor.action.joinLines",
		});
		expect(bindings.filter((binding) => binding.scope !== "box").map((binding) => binding.key)).toEqual(["Ctrl-Shift-d", "Ctrl-Shift-[", "Alt-Shift-ArrowUp", "F3", "Cmd-Shift-d"]);
		expect(bindings.every((binding) => binding.preventDefault === true && typeof binding.run === "function")).toBe(true);
		expect(bindings[0]!.run).toBe(LIVE_COMMANDS["editor.action.duplicateSelection"]);
		// In the find box the finding ones work too: Ctrl+H there opens the second half, and no key of the text's reaches it.
		expect(bindings.filter((binding) => binding.scope?.includes("search-panel")).map((binding) => binding.key)).toEqual(["F3"]);
		// And in the box of a table's cell or of a callout, where a find ends and the next one begins. More words like the
		// one the caret is in are chosen from there as well.
		const finding = ["Ctrl-f", "Ctrl-h", "F3", "Shift-F3"];
		for (const [scope, keys] of [["editor search-panel", finding], ["box", ["Alt-F3", "Ctrl-d", ...finding]]] as const) {
			const inTheBox = liveKeyBindings(LIVE_KEYS_AS_THEY_CAME).filter((binding) => binding.scope === scope);
			expect(inTheBox.map((binding) => binding.key).sort()).toEqual([...keys]);
		}
		expect(liveKeyBindings({})).toEqual([]);
	});

	test("what is chosen is looked for as it stands, also two lines and a path with a letter t behind its backslash", async () => {
		const { cmSearchTop } = await import("../src/view/editor/cmKeymap");
		const facet = headless(liveState("- one\n- two C:\\temp", EditorSelection.single(2, 11), [cmSearchTop])) as any;
		Object.assign(facet, { root: { activeElement: null } });
		openSearchPanel(facet);
		expect(getSearchQuery(facet.state)).toMatchObject({ search: "one\n- two", literal: true });
	});

	test("the keys run their commands in a document", () => {
		const run = (id: string, doc: string, at: number) => {
			const view = headless(liveState(doc, at));
			LIVE_COMMANDS[id]!(view);
			return view.state.doc.toString();
		};
		expect(run("editor.action.duplicateSelection", "one\ntwo", 0)).toBe("one\none\ntwo");
		expect(run("editor.action.joinLines", "one\ntwo", 0)).toBe("one two");
		expect(run("editor.action.moveLinesDownAction", "one\ntwo", 0)).toBe("two\none");
		expect(run("editor.action.deleteLines", "one\ntwo", 0)).toBe("two");
		expect(run("editor.action.indentLines", "one\ntwo", 0)).not.toBe("one\ntwo");
		// The two that delete to an end of the line ask the drawn editor where a line is: they are tried in the app.
	});

	test("CodeMirror's own keys for those commands are gone, and so is the key that turns Tab off", () => {
		const keys = cmOwnKeys.flatMap((binding) => [binding.key, binding.mac, binding.win, binding.linux].filter(Boolean)) as string[];
		// Each of these ran a listed command by a key no list in Settings shows.
		for (const key of ["Alt-ArrowUp", "Shift-Alt-ArrowDown", "Alt-l", "Mod-i", "Mod-[", "Mod-]", "Shift-Mod-k", "Shift-Mod-\\", "Mod-/", "Alt-A", "Mod-Enter", "Mod-u", "Alt-u", "Mod-d", "Mod-Shift-l", "Mod-Alt-g", "Ctrl-Shift-[", "Ctrl-Alt-[", "Ctrl-Alt-]", "Ctrl-m"]) {
			expect([key, keys.includes(key)]).toEqual([key, false]);
		}
		expect(cmOwnKeys.some((binding) => [moveLineUp, moveLineDown, copyLineUp, copyLineDown, deleteLine, indentMore, indentLess, selectNextOccurrence, selectSelectionMatches].includes(binding.run as never))).toBe(false);
		// Finding keeps CodeMirror's keys in its own box, and nowhere else.
		const finding = cmOwnKeys.filter((binding) => binding.key === "Mod-f" || binding.key === "F3" || binding.key === "Mod-g");
		expect(finding.length).toBe(3);
		expect(finding.every((binding) => binding.scope === "search-panel")).toBe(true);
		// What is no listed command stays: the cursor's keys, selecting all, closing the find box.
		for (const key of ["ArrowLeft", "Mod-a", "Escape", "Mod-Alt-\\"]) expect([key, keys.includes(key)]).toEqual([key, true]);
	});

	test("the editor's own list holds no key that Settings has (read from the source)", () => {
		const keymap = source("src/view/editor/cmKeymap.ts");
		const own = keymap.slice(keymap.indexOf("const markdownBindings: KeyBinding[] = ["), keymap.indexOf("export const LIVE_COMMANDS"));
		const written = [...own.matchAll(/\{ (?:key|mac): "([^"]+)"/g)].map((match) => match[1]);
		expect(written).toEqual(["Ctrl-Cmd-ArrowUp", "Ctrl-Cmd-ArrowDown", "Ctrl-Cmd-g", "ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Shift-Enter", "Enter", "Tab", "Shift-Tab", "Backspace", "Mod-z", "Mod-y", "Mod-Shift-z"]);
		// Markdown's commands have no key of their own in the code editor either.
		const source_mode = source("src/view/editor/markdownKeys.ts");
		expect(source_mode).not.toMatch(/KeyCode\.Key[BIKXHC]\b/);
	});

	/** Enter in the Source view: what it leaves in the text, and the cursor, both as if lines ended in \n. */
	/** The Source view's own editor, with the cursor at a place of the document, and what is done there: Enter, or letters. */
	let written = 0;
	const inSource = (doc: string, at: number | readonly (readonly [number, number])[], eol: string, keys = "", command = "") => {
		let text = doc.replaceAll("\n", eol);
		const offsetAt = (p: { lineNumber: number; column: number }) => text.split(eol).slice(0, p.lineNumber - 1).reduce((sum, line) => sum + line.length + eol.length, 0) + p.column - 1;
		const positionAt = (offset: number) => ({ lineNumber: text.slice(0, offset).split(eol).length, column: offset - text.slice(0, offset).lastIndexOf("\n") });
		const place = (offset: number) => positionAt(doc.slice(0, offset).replaceAll("\n", eol).length);
		/** The first one is the one that was there first. */
		let cursors = (typeof at === "number" ? [[at, at] as const] : at).map(([from, to]) => ({ from: place(from), to: place(to) }));
		let cursor = cursors[0]!.to;
		const put = (from: number, to: number, words: string) => void (text = text.slice(0, from) + words.replace(/\r?\n/g, eol) + text.slice(to));
		const selection = ({ from, to } = { from: cursor, to: cursor }) => ({ isEmpty: () => offsetAt(from) === offsetAt(to), getPosition: () => to, getStartPosition: () => from, getEndPosition: () => to, startLineNumber: from.lineNumber, endLineNumber: to.lineNumber, endColumn: to.column });
		const actions: any[] = [];
		const hearing: ((typed: string) => void)[] = [];
		const editor: any = {
			addAction: (action: any) => (actions.push(action), { dispose() {} }),
			onDidType: (hear: (typed: string) => void) => (hearing.push(hear), { dispose() {} }),
			getModel: () => ({ uri: { scheme: "untitled" }, getLineContent: (n: number) => text.split(eol)[n - 1]!, getLanguageId: () => "markdown", getValue: (as?: number) => (as === 1 ? text.replaceAll(eol, "\n") : text), getLineMaxColumn: (n: number) => text.split(eol)[n - 1]!.length + 1, getValueInRange: (range: any) => text.slice(offsetAt({ lineNumber: range.startLineNumber, column: range.startColumn }), offsetAt({ lineNumber: range.endLineNumber, column: range.endColumn })), getEOL: () => eol, getOffsetAt: offsetAt, getPositionAt: positionAt }),
			getSelections: () => cursors.map(selection),
			getSelection: () => selection(cursors[0]),
			getPosition: () => cursor,
			setSelections: (all: any[]) => {
				cursors = all.map((to) => ({ from: { lineNumber: to.selectionStartLineNumber, column: to.selectionStartColumn }, to: { lineNumber: to.positionLineNumber, column: to.positionColumn } }));
				cursor = cursors[0]!.to;
			},
			setSelection: (one: any) => editor.setSelections([one]),
			// All of them are said of the text as it was.
			executeEdits: (_source: string, edits: any[]) => (written++, edits).toSorted((a, b) => b.range.startLineNumber - a.range.startLineNumber || b.range.startColumn - a.range.startColumn).forEach(({ range, text: words }) => put(offsetAt({ lineNumber: range.startLineNumber, column: range.startColumn }), offsetAt({ lineNumber: range.endLineNumber, column: range.endColumn }), words)),
			trigger: (_source: string, _what: string, { text: words }: { text: string }) => {
				const from = offsetAt(cursor);
				put(from, from, words);
				cursor = positionAt(from + eol.length);
			},
			pushUndoStop() {},
			revealPosition() {},
			focus() {},
		};
		continueLists(editor);
		for (const key of keys) {
			const from = offsetAt(cursor);
			put(from, from, key);
			cursor = positionAt(from + 1);
			for (const hear of hearing) hear(key);
		}
		if (command) runMonacoMarkdownAction(editor, command);
		else if (!keys) actions.find((action) => action.id === "app.markdown-enter").run();
		const offset = (of: { lineNumber: number; column: number }) => text.slice(0, offsetAt(of)).replaceAll(eol, "\n").length;
		return { text: text.replaceAll(eol, "\n"), at: offset(cursor), all: cursors.map(({ from, to }) => [offset(from), offset(to)]) };
	};

	test("the commands for tables do in the plain source what they do in the drawn text", () => {
		const doc = "before\n\n| A | B |\n| --- | --- |\n| one | 1 |\n| two | 2 |\n\nafter";
		const at = doc.indexOf("one") + 1;
		for (const step of Object.keys(TABLE_STEPS)) {
			const view = headless(EditorState.create({ doc, selection: { anchor: at }, extensions: [markdown({ base: markdownLanguage })] }));
			runTableAction(view, step);
			const { from, to } = view.state.selection.main;
			for (const eol of ["\n", "\r\n"]) expect([step, eol, inSource(doc, at, eol, "", step)]).toEqual([step, eol, { text: text(view), at: to, all: [[from, to]] }]);
		}
		expect(inSource(doc, at, "\r\n", "", "md-table-row-below").text).toContain("| one | 1 |\n|  |  |\n| two | 2 |");
		// What is chosen counts, and not the line below, where the cursor stands after it: whole rows, or cells of one.
		const rows = (step: string, from: string, to: string, more = 0) => {
			const chosen = [[doc.indexOf(from), doc.indexOf(to) + more]] as [number, number][];
			const view = headless(EditorState.create({ doc, selection: { anchor: chosen[0]![0], head: chosen[0]![1] }, extensions: [markdown({ base: markdownLanguage })] }));
			runTableAction(view, step);
			const now = inSource(doc, chosen, "\r\n", "", step).text;
			expect(text(view)).toBe(now);
			return now.split("\n").filter((line) => line.startsWith("|")).map((line) => line.replace(/\s+/g, "")).join(" ");
		};
		expect(rows("md-table-row-del", "| one", "| two")).toBe("|A|B| |---|---| |two|2|");
		expect(rows("md-table-row-del", "| one", "| two", 1)).toBe("|A|B| |---|---|");
		expect(rows("md-table-row-del", "| ---", "\nafter")).toBe("|A|B| |---|---|");
		expect(rows("md-table-row-below", "| one", "\nafter")).toBe("|A|B| |---|---| |one|1| |two|2| |||");
		expect(rows("md-table-align-center", "ne |", " |\n| two")).toBe("|A|B| |:---:|:---:| |one|1| |two|2|");
		// Moved once they are chosen still, and a second step moves them on together.
		const three = doc.replace("| two | 2 |", "| two | 2 |\n| six | 3 |\n| ten | 4 |");
		const view = headless(EditorState.create({ doc: three, selection: { anchor: three.indexOf("| one"), head: three.indexOf("| six") }, extensions: [markdown({ base: markdownLanguage })] }));
		for (const words of ["| one | 1 |\n| two | 2 |", "| one | 1 |\n| two | 2 |"]) {
			const { from, to } = view.state.selection.main;
			const now = inSource(text(view), [[from, to]], "\r\n", "", "md-table-row-down");
			expect(runTableAction(view, "md-table-row-down")).toBe(true);
			const { main } = view.state.selection;
			expect([text(view).slice(main.from, main.to), now.text, now.all]).toEqual([words, text(view), [[main.from, main.to]]]);
		}
		expect(text(view)).toBe(three.replace("| one | 1 |\n| two | 2 |\n| six | 3 |\n| ten | 4 |", "| six | 3 |\n| ten | 4 |\n| one | 1 |\n| two | 2 |"));
		// Nothing is written where nothing changes, so that Undo does not take back what nobody saw.
		const lined = "| A   | B   |\n| --- | --- |\n| one | 1   |";
		for (const [step, changes] of [["md-table-format", 0], ["md-table-align-left", 1], ["md-table-row-below", 1]] as const) {
			written = 0;
			const view = headless(EditorState.create({ doc: lined, selection: { anchor: 3 }, extensions: [markdown({ base: markdownLanguage })] }));
			const was = view.state;
			expect([step, runTableAction(view, step), Number(!view.state.doc.eq(was.doc) || view.state !== was), (inSource(lined, 3, "\n", "", step), written)]).toEqual([step, true, changes, changes]);
		}
		// Outside a table, and in a table that is only shown as code, nothing is written.
		for (const [other, place] of [[doc, 2], [`\`\`\`\n${doc}\n\`\`\``, at + 4]] as const) expect(inSource(other, place, "\n", "", "md-table-row-below").text).toBe(other);
	});

	test("with several cursors Enter goes on with each list and quote, and marks are put around each word, in both views", () => {
		const both = (doc: string, places: [number, number][], command = "") => {
			const view = headless(EditorState.create({ doc, selection: EditorSelection.create(places.map(([from, to]) => EditorSelection.range(from, to)), 1), extensions: [EditorState.allowMultipleSelections.of(true), markdown({ base: markdownLanguage })] }));
			expect((command === "md-bold" ? cmToggleBold : command ? cmInsertLink : cmSmartEnter)(view)).toBe(true);
			const { ranges, main } = view.state.selection;
			const now = { text: text(view), all: [main, ...ranges.filter((each) => each !== main)].map(({ from, to }) => [from, to]) };
			// The one that was there first is the first one of the Source view.
			for (const eol of ["\n", "\r\n"]) expect(inSource(doc, [places[1]!, places[0]!, ...places.slice(2)], eol, "", command)).toMatchObject(now);
			return now;
		};
		const doc = "- one\n- [x] two\n\n> said\n\n  plain here\n- \nend";
		const after = (words: string) => doc.indexOf(words) + words.length;
		expect(both(doc, [after("one"), after("two"), after("said"), after("plain"), after("here\n- ")].map((at) => [at, at] as [number, number]))).toEqual({
			text: "- one\n- \n- [x] two\n- [ ] \n\n> said\n> \n\n  plain\n   here\n\nend",
			all: [[25, 25], [8, 8], [36, 36], [48, 48], [54, 54]],
		});
		const words = "due one\ndue two and overdue\n";
		expect(both(words, [[0, 3], [8, 11], [16, 19]], "md-bold")).toEqual({ text: "**due** one\n**due** two **and** overdue\n", all: [[14, 17], [2, 5], [26, 29]] });
		// Two cursors in one word make it bold once, and both stay where they were in it.
		expect(both(words, [[1, 1], [2, 2]], "md-bold")).toEqual({ text: "**due** one\ndue two and overdue\n", all: [[4, 4], [3, 3]] });
		// The second press takes from all what the first one gave, and a cursor goes out of the pair without a change.
		const bold = both(words, [[0, 3], [8, 11]], "md-bold");
		expect(both(bold.text, [[2, 5], [14, 17]], "md-bold")).toEqual({ text: words, all: [[8, 11], [0, 3]] });
		expect(both(bold.text, [[5, 5], [17, 17]], "md-bold")).toEqual({ text: bold.text, all: [[19, 19], [7, 7]] });
		expect(both(words, [[0, 3], [8, 11]], "md-link")).toEqual({ text: "[due]() one\n[due]() two and overdue\n", all: [[18, 18], [6, 6]] });
		// Two cursors that ask for the same change: a quote's line without words is given up once. And one cursor in the blanks
		// that the other one's Enter takes makes no line of its own. The Source view refuses two edits of the same place.
		for (const [at, now] of [[["> one\n>   \nend", 8, 9], "> one\n\nend"], [["- one   two\nend", 5, 7], "- one\n- two\nend"]] as [[string, number, number], string][]) {
			for (const eol of ["\n", "\r\n"]) expect(inSource(at[0], [[at[2], at[2]], [at[1], at[1]]], eol).text).toBe(now);
			const view = headless(EditorState.create({ doc: at[0], selection: EditorSelection.create([EditorSelection.cursor(at[1]), EditorSelection.cursor(at[2])]), extensions: [EditorState.allowMultipleSelections.of(true), markdown({ base: markdownLanguage })] }));
			expect([cmSmartEnter(view), text(view)]).toEqual([true, now]);
		}
		// A task of every line that has one of them.
		for (const eol of ["\n", "\r\n"]) expect(inSource("one\ntwo\nthree", [[1, 1], [9, 9]], eol, "", "md-checkbox").text).toBe("- [ ] one\ntwo\n- [ ] three");
	});

	test("Enter in a numbered list numbers the items below again, for each cursor and in both views", () => {
		/** `|` stands for a cursor. */
		const enter = (marked: string) => {
			const parts = marked.split("|");
			const doc = parts.join("");
			const places = parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("").length).map((at) => [at, at] as const);
			const shown = (words: string, all: readonly number[]) => [...all].sort((x, y) => y - x).reduce((now, at) => `${now.slice(0, at)}|${now.slice(at)}`, words);
			const view = headless(EditorState.create({ doc, selection: EditorSelection.create(places.map(([at]) => EditorSelection.cursor(at))), extensions: [EditorState.allowMultipleSelections.of(true), markdown({ base: markdownLanguage })] }));
			expect(cmSmartEnter(view)).toBe(true);
			const now = shown(text(view), view.state.selection.ranges.map(({ head }) => head));
			for (const eol of ["\n", "\r\n"]) {
				const source = inSource(doc, places, eol);
				expect(shown(source.text, source.all.map(([at]) => at!))).toBe(now);
			}
			return now;
		};
		for (const [before, after] of [
			["1. one|\n2. two\n3. three\n\nend", "1. one\n2. |\n3. two\n4. three\n\nend"],
			["1. on|e\n2. two", "1. on\n2. |e\n3. two"],
			["> 1) one|\n> 2) two\n\n1) other", "> 1) one\n> 2) |\n> 3) two\n\n1) other"],
			// What stands under an item, a lazy line, code and empty lines do not end the list.
			["1. one|\n   more\n2. two\nlazy\n\n   - kid\n     5. five\n\n3. three\n   ```\n   4. code\n   ```\n4. four\n\nend", "1. one\n2. |\n   more\n3. two\nlazy\n\n   - kid\n     5. five\n\n4. three\n   ```\n   4. code\n   ```\n5. four\n\nend"],
			// A list of its own, or one whose numbers go another way, is left as it is.
			["1. one|\n1. two\n1. three", "1. one\n2. |\n1. two\n1. three"],
			["1. one|\n2. two\n7. seven\n8. eight", "1. one\n2. |\n3. two\n7. seven\n8. eight"],
			["1. one|\n2) two", "1. one\n2. |\n2) two"],
			["1. one|\n\nwords\n\n2. two", "1. one\n2. |\n\nwords\n\n2. two"],
			["1. one|\n## Head\n2. two", "1. one\n2. |\n## Head\n2. two"],
			["1. one\n   1. in|\n   2. ner\n2. two", "1. one\n   1. in\n   2. |\n   3. ner\n2. two"],
			// Under a longer number what belongs to it goes in as far.
			["8. eight|\n9. nine\n   - kid\n     deep\n10. ten\n    - kid", "8. eight\n9. |\n10. nine\n    - kid\n      deep\n11. ten\n    - kid"],
			// And what stood under the item itself is under the one that comes in behind it.
			["9. nine|\n   - kid\n     deep\n10. ten", "9. nine\n10. |\n    - kid\n      deep\n11. ten"],
			["9. nine\n10. |\n    - kid", "9. nine\n|\n    - kid"],
			// Numbers of one length keep it.
			["01. one|\n02. two", "01. one\n02. |\n03. two"],
			["09. nine|\n10. ten", "09. nine\n10. |\n11. ten"],
			["1. one\n01. two|", "1. one\n01. two\n02. |"],
			// An empty item ends the list, and Enter twice leaves the numbers as they were.
			["1. one\n2. |\n3. two\n4. three", "1. one\n|\n2. two\n3. three"],
			// Several cursors, also two in one item, and in a list and the one within it.
			["1. one|\n2. two|\n3. three\n\n- a|", "1. one\n2. |\n3. two\n4. |\n5. three\n\n- a\n- |"],
			["1. o|n|e\n2. two", "1. o\n2. |n\n3. |e\n4. two"],
			["1. one|\n   1. in|\n   2. ner\n2. two", "1. one\n2. |\n   1. in\n   2. |\n   3. ner\n3. two"],
			["9. nine|\n10. ten|\n11. more", "9. nine\n10. |\n11. ten\n12. |\n13. more"],
		] as const)
			expect(enter(before)).toBe(after);
	});

	test("Enter after a fence that nothing closes opens a line in it and closes it under that, as Obsidian does", () => {
		const enter = (doc: string, at = doc.length) => {
			const view = headless(EditorState.create({ doc, selection: EditorSelection.cursor(at), extensions: [markdown({ base: markdownLanguage })] }));
			const done = cmSmartEnter(view);
			const text = view.state.doc.toString();
			// The Source view does the same with it, also where the file's lines end as Windows ends them.
			const plain = `${doc.slice(0, at)}\n${doc.slice(at)}`;
			for (const eol of ["\n", "\r\n"]) expect(inSource(doc, at, eol)).toMatchObject(done ? { text, at: view.state.selection.main.head } : { text: plain, at: at + 1 });
			return { done, text, at: view.state.selection.main.head };
		};
		expect(enter("# A\n\n```ssl")).toEqual({ done: true, text: "# A\n\n```ssl\n\n```", at: 12 });
		// In a quote, the quote goes on; in the middle of a document, before an empty line, too.
		expect(enter("> ```md").text).toBe("> ```md\n> \n> ```");
		expect(enter("```sql\n\nText after.", 6).text).toBe("```sql\n\n```\n\nText after.");
		// Not where a line of text follows: a block put round lines already written is closed by hand.
		expect(enter("```\nx := 1;", 3).text).toBe("```\nx := 1;");
		// After an item's mark the code stands under it, also where an item follows, and in code that is closed already.
		expect(enter("1. ```ssl")).toEqual({ done: true, text: "1. ```ssl\n   \n   ```", at: 13 });
		expect(enter("- ```ssl\n- next", 8).text).toBe("- ```ssl\n  \n- next");
		expect(enter("1. ```ssl\n   x := 1;\n   ```", 9)).toEqual({ done: true, text: "1. ```ssl\n   \n   x := 1;\n   ```", at: 13 });
		// In a quote each line of the code begins as the code does, under its item, and an empty one does not end the quote.
		expect(enter("> 1. ```ssl")).toEqual({ done: true, text: "> 1. ```ssl\n>    \n>    ```", at: 17 });
		expect(enter("> 1. ```ssl\n>    x := 1;\n>    ```", 24)).toEqual({ done: true, text: "> 1. ```ssl\n>    x := 1;\n>    \n>    ```", at: 30 });
		expect(enter("> ```ssl\n>   x := 1;\n> ```", 20)).toEqual({ done: true, text: "> ```ssl\n>   x := 1;\n>   \n> ```", at: 25 });
		expect(enter("> ```ssl\n> \n> ```", 11).text).toBe("> ```ssl\n> \n> \n> ```");
		// Before the first letter of the code, and before the quote's own mark, the whole of it goes down, and no mark into it.
		for (const at of [9, 10, 11]) expect([at, enter("> ```ssl\n> x := 1;\n> ```", at)]).toEqual([at, { done: true, text: "> ```ssl\n> \n> x := 1;\n> ```", at: 14 }]);
		expect(enter("> 1. ```ssl\n>    x := 1;\n>    ```", 17)).toEqual({ done: true, text: "> 1. ```ssl\n>    \n>    x := 1;\n>    ```", at: 23 });
		expect(enter("> ```\n>x\n> ```", 7).text).toBe("> ```\n>\n> x\n> ```");
		// A list goes on, and so does a quote. An empty item or line of it ends it, and a line's end is no more than that.
		expect(enter("- one")).toEqual({ done: true, text: "- one\n- ", at: 8 });
		expect(enter("> words here", 7).text).toBe("> words\n> here");
		expect(enter("> a\n> ")).toEqual({ done: true, text: "> a\n", at: 4 });
		expect(enter("\nplain", 0)).toEqual({ done: false, text: "\nplain", at: 0 });
		// Nor at a fence that closes one.
		expect(enter("```\nx\n```").text).toBe("```\nx\n```");
	});

	test("the marks that close a block, typed by hand, take the place of those that Enter had put below", async () => {
		const { EditorView } = await import("@codemirror/view");
		/** What is typed at the bar, one letter after the other, in the live text and in the Source view. */
		const typed = (marked: string, letters: string) => {
			const [doc, at] = [marked.replace("|", ""), marked.indexOf("|")];
			let state = EditorState.create({ doc, selection: EditorSelection.cursor(at), extensions: [markdown({ base: markdownLanguage }), cmClosingMarks] });
			for (const letter of letters) {
				const view: any = { get state() { return state; }, dispatch: (...specs: any[]) => void (state = state.update(...specs).state) };
				const { head } = state.selection.main;
				if (!state.facet(EditorView.inputHandler).some((hear) => hear(view, head, head, letter, () => null as any))) view.dispatch(state.replaceSelection(letter));
			}
			const live = { text: state.doc.toString(), at: state.selection.main.head };
			for (const eol of ["\n", "\r\n"]) expect(inSource(doc, at, eol, letters)).toMatchObject(live);
			return `${live.text.slice(0, live.at)}|${live.text.slice(live.at)}`;
		};
		expect(typed("```ssl\nx := 1;\n|\n```\n\nafter", "```")).toBe("```ssl\nx := 1;\n```|\n\nafter");
		expect(typed("~~~\nx\n|\n~~~", "~~~")).toBe("~~~\nx\n~~~|");
		expect(typed("> ```ssl\n> x := 1;\n> |\n> ```\n\nafter", "```")).toBe("> ```ssl\n> x := 1;\n> ```|\n\nafter");
		expect(typed("1. ```ssl\n   x := 1;\n   |\n   ```", "```")).toBe("1. ```ssl\n   x := 1;\n   ```|");
		// Not those of another block, nor marks that are part of the code, nor where something stands behind the cursor.
		expect(typed("```ssl\nx := 1;\n|\n```js\ny\n```", "```")).toBe("```ssl\nx := 1;\n```|\n```js\ny\n```");
		expect(typed("```md\n|\n~~~\n```", "~~~")).toBe("```md\n~~~|\n~~~\n```");
		expect(typed("```ssl\nx\n| y\n```", "```")).toBe("```ssl\nx\n```| y\n```");
		// Also where something else in the document is still open.
		expect(typed("```ssl\nx\n|\n```\n\nafter\n\n~~~\nz", "```")).toBe("```ssl\nx\n```|\n\nafter\n\n~~~\nz");
		// A new block above one that is there keeps that one whole.
		expect(typed("```ssl\nx\n|\n```\ny\n```", "```")).toBe("```ssl\nx\n```|\n```\ny\n```");
		expect(typed("|\n```\nx\n```", "```")).toBe("```|\n```\nx\n```");
	});
});
