// Deterministic view-layer assurance tests for Explorer & Workspace Files
// (docs/features/explorer-and-workspace-files.md).
// Covers: Q1-Q7, B2-B4, B6-B11, pairwise matrices #1 & #2 (generated via pairwise.py),
// 27-theme WCAG AA contrast sweep, live state.ts fileChangedOnDisk / fileRenamed /
// fileRemoved / heldFromBefore tests, FilterBox lifecycle, FileMark/fileIcon, and a
// seeded 120-step Explorer UI state-machine test.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { withBrowse } from "./browseStandIn";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createRoot, createSignal, flush, snapshot } from "solid-js";
import { contrast, TEXT } from "../src/shared/contrast";
import { DRAG_TYPE, dragEffect, effectAllowedFor } from "../src/shared/editorDocHelpers";
import { htmlToMarkdown } from "../src/shared/htmlToMarkdown";
import { level } from "../src/shared/houseStyle";
import { flattenBarEntries, MENU_BAR } from "../src/shared/menuBar";
import { allOklchThemes } from "../src/shared/oklchTheme";
import { DEFAULT_SETTINGS } from "../src/shared/protocol";
import { dirName, isInside, joinPath } from "../src/shared/paths";
import { DialogQueue, type DialogOverlay } from "../src/view/dialogQueue";
import { docIcon, fileIcon, fileKind } from "../src/view/fileIcon";
import { filterKey, filterMenuItem, filterToggle } from "../src/view/FilterBox";
import { recall, remember } from "../src/view/graph/canvas";
import {
	ADD_FOLDER_TO_WORKSPACE,
	ancestorDirs,
	ATTACH_TO_AGENT,
	COPY,
	COPY_NAME,
	COPY_PATH,
	COPY_RELATIVE,
	CUT,
	FIND_IN_FOLDER,
	folderFor,
	holdsRoot,
	menuEntriesFor,
	edgeStep,
	nameProblem,
	placeNamed,
	sizeMark,
	NEW_FILE,
	NEW_FOLDER,
	OPEN,
	OPEN_GOVERNING_DOC,
	OPEN_SIDE,
	openFolders,
	PASTE,
	prunePathsToRoots,
	REMOVE_FOLDER_FROM_WORKSPACE,
	RENAME,
	RENAME_FOLDER_LABEL,
	retarget,
	REVEAL_IN_FILE_MANAGER,
	SCHEMA_FROM_SQL,
	SET_PRIMARY_FOLDER,
	TOGGLE_FOLDER_READONLY,
	TRASH,
	without,
} from "../src/view/panels/explorerMenu";
import { copyName, copyProblem, folderOf, moveProblem, type Clip } from "../src/view/panels/explorerMoves";
import { moveIndex, treeStep, typeAhead } from "../src/view/panels/rowMoves";
import dark from "../src/view/themes/studio-dark.json";
import light from "../src/view/themes/studio-light.json";
import { withEdits } from "./withEdits";
import { allAnswered } from "./late";
import { longestWait } from "./growth";

const readSrc = (rel: string) => readFileSync(join(import.meta.dir, "..", rel), "utf8").replace(/\r\n/g, "\n");

// --- Compatible headless browser & Monaco shims (captured & restored strictly in beforeAll/afterAll for 3-OS CI isolation) ---
const GLOBAL_KEYS = [
	"localStorage",
	"window",
	"document",
	"self",
	"CSS",
	"WebSocket",
	"location",
	"MutationObserver",
	"getComputedStyle",
	"requestAnimationFrame",
	"cancelAnimationFrame",
	"ResizeObserver",
] as const;
let savedGlobals: [string, boolean, unknown][] = [];
const storage = new Map<string, string>();

function makeFakeElement() {
	return {
		id: "",
		dataset: {} as Record<string, string>,
		style: { setProperty() {}, getPropertyValue: () => "" } as Record<string, any>,
		textContent: "",
		isConnected: false,
		tabIndex: -1,
		setAttribute() {},
		getAttribute: () => null,
		hasAttribute: () => false,
		addEventListener() {},
		removeEventListener() {},
		remove() {},
		appendChild() {},
		replaceChildren() {},
		contains: () => false,
		closest: () => null,
		matches: () => false,
		focus() {},
		select() {},
		scrollIntoView() {},
		getContext: () => null,
		getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
		querySelector: () => null,
		querySelectorAll: () => [],
	};
}

function installBrowserShims() {
	(globalThis as any).localStorage = {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => void storage.set(k, String(v)),
		removeItem: (k: string) => void storage.delete(k),
		clear: () => storage.clear(),
	};
	(globalThis as any).window = {
		Error,
		Map,
		Set,
		innerWidth: 1280,
		innerHeight: 900,
		addEventListener() {},
		removeEventListener() {},
		location: { href: "http://localhost/", protocol: "http:", host: "127.0.0.1:5197" },
		matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
	};
	(globalThis as any).document = {
		title: "",
		documentElement: { dataset: {}, style: { setProperty() {}, getPropertyValue: () => "" } },
		head: { append() {}, appendChild() {} },
		body: { style: {}, children: [], appendChild() {} },
		activeElement: null,
		hasFocus: () => true,
		getElementById: () => null,
		createElement: () => makeFakeElement(),
		querySelector: () => null,
		querySelectorAll: () => [],
		addEventListener() {},
		removeEventListener() {},
	};
	(globalThis as any).self = globalThis;
	(globalThis as any).CSS = { escape: (s: string) => s };
	(globalThis as any).MutationObserver = class {
		observe() {}
		disconnect() {}
		takeRecords() {
			return [];
		}
	};
	(globalThis as any).getComputedStyle = () => ({ getPropertyValue: () => "" });
	(globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number;
	(globalThis as any).cancelAnimationFrame = (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
	(globalThis as any).ResizeObserver = class {
		observe() {}
		disconnect() {}
	};
}

class FakeRange {
	constructor(
		public startLineNumber: number,
		public startColumn: number,
		public endLineNumber: number,
		public endColumn: number,
	) {}
}

const makeUri = (scheme: string, fsPath: string) => {
	const normalized = fsPath.replace(/\\/g, "/");
	const raw = scheme === "file" ? `file://${normalized.startsWith("/") ? "" : "/"}${normalized}` : `${scheme}:${fsPath}`;
	return { scheme, fsPath, path: normalized, toString: () => raw };
};

const fakeModels = new Map<string, any>();
function createFakeModel(value: string, language = "ssl", uri = makeUri("file", "/ws/a.ssl")) {
	let text = value;
	let eol = value.includes("\r\n") ? "\r\n" : "\n";
	let altVersion = 1;
	let disposed = false;
	const changeListeners = new Set<(e: any) => void>();
	const disposeListeners = new Set<() => void>();
	const key = uri.toString();
	const model: any = {
		uri,
		getLanguageId: () => language,
		getValue: () => text,
		setValue(next: string) {
			text = next;
			altVersion++;
			for (const cb of [...changeListeners]) cb({});
		},
		getEOL: () => eol,
		setEOL(seq: number) {
			eol = seq === 1 ? "\r\n" : "\n";
			text = text.replace(/\r?\n/g, eol);
			altVersion++;
			for (const cb of [...changeListeners]) cb({});
		},
		getLineCount: () => text.split(/\r?\n/).length,
		getLineContent: (n: number) => text.split(/\r?\n/)[n - 1] ?? "",
		getFullModelRange: () => {
			const ls = text.split(/\r?\n/);
			return new FakeRange(1, 1, ls.length, (ls[ls.length - 1]?.length ?? 0) + 1);
		},
		getAlternativeVersionId: () => altVersion,
		getVersionId: () => altVersion,
		isDisposed: () => disposed,
		detectIndentation() {},
		updateOptions() {},
		pushStackElement() {},
		pushEditOperations(_b: any[], edits: Parameters<typeof withEdits>[1]) {
			text = withEdits(text, edits);
			altVersion++;
			for (const cb of [...changeListeners]) cb({});
			return null;
		},
		onDidChangeContent(cb: (e: any) => void) {
			changeListeners.add(cb);
			return { dispose: () => void changeListeners.delete(cb) };
		},
		onWillDispose(cb: () => void) {
			disposeListeners.add(cb);
			return { dispose: () => void disposeListeners.delete(cb) };
		},
		dispose() {
			if (disposed) return;
			for (const cb of [...disposeListeners]) cb();
			disposed = true;
			fakeModels.delete(key);
		},
	};
	fakeModels.set(key, model);
	return model;
}

const noopProxy = (base: Record<string, any> = {}): any =>
	new Proxy(base, {
		get(target, prop) {
			if (prop in target) return target[prop as any];
			return () => ({ dispose() {} });
		},
	});

mock.module(`${resolve(import.meta.dir, "../src/view/editor/markdownLive.worker.ts")}?worker`, () => ({ default: class {} }));
mock.module("monaco-editor/editor/editor.worker?worker", () => ({ default: class {} }));
mock.module("monaco-editor/features/register.all", () => ({}));
mock.module("monaco-editor/editor/contrib/semanticTokens/browser/documentSemanticTokens", () => ({}));
for (const lang of [
	"markdown", "sql", "yaml", "xml", "ini", "shell", "powershell", "bat",
	"javascript", "typescript", "html", "css", "scss", "less", "csharp", "vb",
	"razor", "pgsql", "mysql", "python", "java", "cpp", "php", "dockerfile",
	"graphql", "r", "perl", "ruby", "go", "rust", "fsharp",
]) {
	mock.module(`monaco-editor/languages/definitions/${lang}/register`, () => ({}));
}

mock.module("monaco-editor/editor/editor.api", () => ({
	Range: FakeRange,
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
		ScrollType: { Immediate: 1 },
		getEditors: () => [],
		getModels: () => [...fakeModels.values()],
		getModel: (uri: any) => fakeModels.get(uri?.toString?.() ?? "") ?? null,
		createModel: (val: string, lang?: string, uri?: any) => createFakeModel(val, lang ?? "ssl", uri ?? makeUri("file", "/ws/new.ssl")),
		onDidCreateModel: () => ({ dispose() {} }),
		setModelMarkers() {},
		getModelMarkers: () => [],
		registerEditorOpener: () => ({ dispose() {} }),
	}),
}));

let connect: (typeof import("../src/view/backend"))["connect"];
let disconnectForTest: (typeof import("../src/view/backend"))["disconnectForTest"];
let changingOnDisk: (typeof import("../src/view/state"))["changingOnDisk"];
let documents: (typeof import("../src/view/state"))["documents"];
let fileChangedOnDisk: (typeof import("../src/view/state"))["fileChangedOnDisk"];
let fileRemoved: (typeof import("../src/view/state"))["fileRemoved"];
let fileRenamed: (typeof import("../src/view/state"))["fileRenamed"];
let forgetKeptRecord: (typeof import("../src/view/state"))["forgetKeptRecord"];
let handleRemoteWorkspaceChange: (typeof import("../src/view/state"))["handleRemoteWorkspaceChange"];
let heldFromBefore: (typeof import("../src/view/state"))["heldFromBefore"];
let historyChanged: (typeof import("../src/view/state"))["historyChanged"];
let newUntitled: (typeof import("../src/view/state"))["newUntitled"];
let openFolder: (typeof import("../src/view/state"))["openFolder"];
let save: (typeof import("../src/view/state"))["save"];
let setState: (typeof import("../src/view/state"))["setState"];
let state: (typeof import("../src/view/state"))["state"];
let closeReview: (typeof import("../src/view/editor/Review"))["closeReview"];
let Explorer: (typeof import("../src/view/panels/Explorer"))["Explorer"];
let browseFolderInExplorer: (typeof import("../src/view/panels/Explorer"))["browseFolderInExplorer"];
let clampExplorerHeight: (typeof import("../src/view/panels/Explorer"))["clampExplorerHeight"];
let decodeDroppedText: (typeof import("../src/view/panels/Explorer"))["decodeDroppedText"];
let dropFailure: (typeof import("../src/view/panels/Explorer"))["dropFailure"];
let explorerChordAction: (typeof import("../src/view/panels/Explorer"))["explorerChordAction"];
let explorerCopy: (typeof import("../src/view/panels/Explorer"))["explorerCopy"];
let explorerCut: (typeof import("../src/view/panels/Explorer"))["explorerCut"];
let explorerDelete: (typeof import("../src/view/panels/Explorer"))["explorerDelete"];
let explorerNewFile: (typeof import("../src/view/panels/Explorer"))["explorerNewFile"];
let explorerNewFolder: (typeof import("../src/view/panels/Explorer"))["explorerNewFolder"];
let explorerOutlineFilter: (typeof import("../src/view/panels/Explorer"))["explorerOutlineFilter"];
let explorerPaste: (typeof import("../src/view/panels/Explorer"))["explorerPaste"];
let explorerPathKey: (typeof import("../src/view/panels/Explorer"))["explorerPathKey"];
let explorerPrompts: (typeof import("../src/view/panels/Explorer"))["explorerPrompts"];
let explorerRowKeyAction: (typeof import("../src/view/panels/Explorer"))["explorerRowKeyAction"];
let explorerSnapshot: (typeof import("../src/view/panels/Explorer"))["explorerSnapshot"];
let gitKindMapFor: (typeof import("../src/view/panels/Explorer"))["gitKindMapFor"];
let hasOpenExplorerFolders: (typeof import("../src/view/panels/Explorer"))["hasOpenExplorerFolders"];
let importExternalFiles: (typeof import("../src/view/panels/Explorer"))["importExternalFiles"];
let isAttachableExplorerFile: (typeof import("../src/view/panels/Explorer"))["isAttachableExplorerFile"];
let LISTING_REFRESH_DEBOUNCE_MS: (typeof import("../src/view/panels/Explorer"))["LISTING_REFRESH_DEBOUNCE_MS"];
let MAX_DROP_FILE_BYTES: (typeof import("../src/view/panels/Explorer"))["MAX_DROP_FILE_BYTES"];
let OPEN_EDITORS_MAX_H: (typeof import("../src/view/panels/Explorer"))["OPEN_EDITORS_MAX_H"];
let OPEN_EDITORS_MIN_H: (typeof import("../src/view/panels/Explorer"))["OPEN_EDITORS_MIN_H"];
let openExplorerEntryMenu: (typeof import("../src/view/panels/Explorer"))["openExplorerEntryMenu"];
let persistExplorerTreeIfAllowed: (typeof import("../src/view/panels/Explorer"))["persistExplorerTreeIfAllowed"];
let planExplorerMenu: (typeof import("../src/view/panels/Explorer"))["planExplorerMenu"];
let readExplorerSectionOpen: (typeof import("../src/view/panels/Explorer"))["readExplorerSectionOpen"];
let reconcileExplorerWorkspace: (typeof import("../src/view/panels/Explorer"))["reconcileExplorerWorkspace"];
let renameFile: (typeof import("../src/view/panels/Explorer"))["renameFile"];
let resetExplorerWorkspaceState: (typeof import("../src/view/panels/Explorer"))["resetExplorerWorkspaceState"];
let resizeOpenEditorsHeight: (typeof import("../src/view/panels/Explorer"))["resizeOpenEditorsHeight"];
let picturesFolderNamed: (typeof import("../src/view/projectDocs"))["picturesFolderNamed"];
let retargetScopedFolder: (typeof import("../src/view/panels/Explorer"))["retargetScopedFolder"];
let sanitizeDropName: (typeof import("../src/view/panels/Explorer"))["sanitizeDropName"];
let setWorkspaceSectionOpen: (typeof import("../src/view/panels/Explorer"))["setWorkspaceSectionOpen"];
let showInExplorer: (typeof import("../src/view/panels/Explorer"))["showInExplorer"];
let trashFile: (typeof import("../src/view/panels/Explorer"))["trashFile"];
let trashEntry: (typeof import("../src/view/panels/Explorer"))["trashEntry"];
let explorerHost: (typeof import("../src/view/panels/Explorer"))["explorerHost"];
let nestedRepoTrashWarning: (typeof import("../src/view/panels/Explorer"))["nestedRepoTrashWarning"];
let useListing: (typeof import("../src/view/panels/Explorer"))["useListing"];
let writeExplorerSectionOpen: (typeof import("../src/view/panels/Explorer"))["writeExplorerSectionOpen"];
let copyPath: (typeof import("../src/view/commands"))["copyPath"];
let FileMark: (typeof import("../src/view/FileMark"))["FileMark"];
let DocMark: (typeof import("../src/view/FileMark"))["DocMark"];
let FilterBox: (typeof import("../src/view/FilterBox"))["FilterBox"];
let useProject: (typeof import("../src/view/project"))["useProject"];

const menuValues = (entries: ReturnType<typeof menuEntriesFor>): string[] =>
	entries.flatMap((e) =>
		typeof e === "string"
			? []
			: "children" in e
				? e.children.flatMap((c) => (typeof c === "string" || "children" in c ? [] : [c.value ?? c.label]))
				: [e.value ?? e.label],
	);

// --- Mock WebSocket RPC harness for live state.ts / commands.ts tests ---
let rpcHandlers: Record<string, (...args: any[]) => any> = {};

class MockRpcSocket extends EventTarget {
	static CONNECTING = 0;
	static OPEN = 1;
	static CLOSING = 2;
	static CLOSED = 3;
	readyState = 0;
	constructor(public url: string) {
		super();
		queueMicrotask(() => {
			this.readyState = 1;
			this.dispatchEvent(new Event("open"));
		});
	}
	send(raw: string) {
		const msg = JSON.parse(raw) as { id: number; method: string; args: unknown[] };
		queueMicrotask(async () => {
			const fn = rpcHandlers[msg.method];
			try {
				const result = fn ? await fn(...msg.args) : undefined;
				this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id: msg.id, result }) }));
			} catch (err: any) {
				this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id: msg.id, error: String(err?.message ?? err) }) }));
			}
		});
	}
	emitServerEvent(event: string, payload: unknown) {
		this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ event, payload }) }));
	}
	close() {
		this.readyState = 3;
	}
}

// Isolate dialogs.tsx against other test files' mock.module("../src/view/dialogs.tsx") stubs
// using the real FIFO DialogQueue so cross-file alphabetical CI order stays deterministic across OSes.
const [explorerDialogOverlay, setExplorerDialogOverlay] = createSignal<DialogOverlay | null>(null);
const explorerDialogQueue = DialogQueue.unified(setExplorerDialogOverlay);
const currentDialogOverlay = () => explorerDialogOverlay();
const finishDialogOverlay = (overlay: DialogOverlay, value: any) => explorerDialogQueue.finishOverlay(overlay, value);
function installExplorerDialogsMock() {
	mock.module(resolve(import.meta.dir, "../src/view/dialogs.tsx"), () => withBrowse({
		currentDialogOverlay,
		finishDialogOverlay,
		ask: (title: string, value = "", options?: { secret?: boolean }) => explorerDialogQueue.ask(title, value, options),
		choose: (title: string, buttons: string[], options: { danger?: string; details?: Record<string, string> } = {}) =>
			explorerDialogQueue.choose(title, buttons, options),
		quickPick: (options: any) => (options?.canPickMany ? explorerDialogQueue.quickPickMany(options) : explorerDialogQueue.quickPick(options)),
		quickPickMany: (options: any) => explorerDialogQueue.quickPickMany(options),
		browseWorkspaceFile: (options: any) => explorerDialogQueue.browseWorkspaceFile({ ...options, exclude: new Set(options?.exclude ?? []) }),
		Dialogs: () => null,
		FileBrowserModal: () => null,
	}));
}

beforeAll(async () => {
	savedGlobals = GLOBAL_KEYS.map((k) => [k, k in globalThis, (globalThis as any)[k]]);
	installBrowserShims();
	installExplorerDialogsMock();
	(globalThis as any).WebSocket = MockRpcSocket;
	(globalThis as any).location = { protocol: "http:", host: "127.0.0.1:5197" };

	const backendMod = await import("../src/view/backend");
	connect = backendMod.connect;
	disconnectForTest = backendMod.disconnectForTest;

	const stateMod = await import("../src/view/state");
	changingOnDisk = stateMod.changingOnDisk;
	documents = stateMod.documents;
	fileChangedOnDisk = stateMod.fileChangedOnDisk;
	fileRemoved = stateMod.fileRemoved;
	fileRenamed = stateMod.fileRenamed;
	forgetKeptRecord = stateMod.forgetKeptRecord;
	handleRemoteWorkspaceChange = stateMod.handleRemoteWorkspaceChange;
	heldFromBefore = stateMod.heldFromBefore;
	historyChanged = stateMod.historyChanged;
	newUntitled = stateMod.newUntitled;
	openFolder = stateMod.openFolder;
	save = stateMod.save;
	setState = stateMod.setState;
	state = stateMod.state;

	({ closeReview } = await import("../src/view/editor/Review"));

	const expMod = await import("../src/view/panels/Explorer");
	Explorer = expMod.Explorer;
	browseFolderInExplorer = expMod.browseFolderInExplorer;
	clampExplorerHeight = expMod.clampExplorerHeight;
	decodeDroppedText = expMod.decodeDroppedText;
	dropFailure = expMod.dropFailure;
	explorerChordAction = expMod.explorerChordAction;
	explorerCopy = expMod.explorerCopy;
	explorerCut = expMod.explorerCut;
	explorerDelete = expMod.explorerDelete;
	explorerNewFile = expMod.explorerNewFile;
	explorerNewFolder = expMod.explorerNewFolder;
	explorerOutlineFilter = expMod.explorerOutlineFilter;
	explorerPaste = expMod.explorerPaste;
	explorerPathKey = expMod.explorerPathKey;
	explorerPrompts = expMod.explorerPrompts;
	explorerRowKeyAction = expMod.explorerRowKeyAction;
	explorerSnapshot = expMod.explorerSnapshot;
	gitKindMapFor = expMod.gitKindMapFor;
	hasOpenExplorerFolders = expMod.hasOpenExplorerFolders;
	importExternalFiles = expMod.importExternalFiles;
	isAttachableExplorerFile = expMod.isAttachableExplorerFile;
	LISTING_REFRESH_DEBOUNCE_MS = expMod.LISTING_REFRESH_DEBOUNCE_MS;
	MAX_DROP_FILE_BYTES = expMod.MAX_DROP_FILE_BYTES;
	OPEN_EDITORS_MAX_H = expMod.OPEN_EDITORS_MAX_H;
	OPEN_EDITORS_MIN_H = expMod.OPEN_EDITORS_MIN_H;
	openExplorerEntryMenu = expMod.openExplorerEntryMenu;
	persistExplorerTreeIfAllowed = expMod.persistExplorerTreeIfAllowed;
	planExplorerMenu = expMod.planExplorerMenu;
	readExplorerSectionOpen = expMod.readExplorerSectionOpen;
	reconcileExplorerWorkspace = expMod.reconcileExplorerWorkspace;
	renameFile = expMod.renameFile;
	resetExplorerWorkspaceState = expMod.resetExplorerWorkspaceState;
	resizeOpenEditorsHeight = expMod.resizeOpenEditorsHeight;
	picturesFolderNamed = (await import("../src/view/projectDocs")).picturesFolderNamed;
	retargetScopedFolder = expMod.retargetScopedFolder;
	sanitizeDropName = expMod.sanitizeDropName;
	setWorkspaceSectionOpen = expMod.setWorkspaceSectionOpen;
	showInExplorer = expMod.showInExplorer;
	trashFile = expMod.trashFile;
	trashEntry = expMod.trashEntry;
	explorerHost = expMod.explorerHost;
	nestedRepoTrashWarning = expMod.nestedRepoTrashWarning;
	useListing = expMod.useListing;
	writeExplorerSectionOpen = expMod.writeExplorerSectionOpen;

	({ copyPath } = await import("../src/view/commands"));
	({ FileMark, DocMark } = await import("../src/view/FileMark"));
	({ FilterBox } = await import("../src/view/FilterBox"));
	({ useProject } = await import("../src/view/project"));

	await connect();
});

afterAll(() => {
	try {
		disconnectForTest?.();
		resetExplorerWorkspaceState?.();
		setWorkspaceSectionOpen?.(true);
		closeReview?.();
		forgetKeptRecord?.();
		documents?.clear();
		fakeModels.clear();
		if (setState) {
			setState((s) => {
				s.workspace = null;
				s.project = null;
				s.info = null;
				s.settings = structuredClone(DEFAULT_SETTINGS);
				s.groups = [{ tabs: [], active: null }];
				s.activeGroup = 0;
				s.dirty = {};
				s.conflicts = {};
				s.messages = [];
				s.leftView = "explorer";
				s.centerView = "editors";
			});
			flush();
		}
		storage.clear();
	} finally {
		for (const [k, existed, val] of savedGlobals) {
			if (existed) (globalThis as any)[k] = val;
			else delete (globalThis as any)[k];
		}
		savedGlobals = [];
	}
});

beforeEach(() => {
	rpcHandlers = {};
});

const until = async (ok: () => boolean) => {
	for (let i = 0; i < 5000 && !ok(); i++) await Bun.sleep(1);
	expect(ok()).toBe(true);
};

describe("Q1 [REQ-04] — Command Palette & File menu split New file… and New folder…", () => {
	test("commands.ts registers separate New file…, New folder…, and Reveal in File Manager", () => {
		const cmdSrc = readSrc("src/view/commands.ts");
		expect(cmdSrc).toContain('id: "new-file", label: "File: New File…"');
		expect(cmdSrc).toContain('id: "new-folder", label: "File: New Folder…"');
		expect(cmdSrc).toContain('id: "reveal-in-file-manager", label: `Reveal in ${OS.fileManager}`');
		expect(cmdSrc).not.toContain('label: "New file or folder…"');
	});

	test("File menu uses New file…, adds New folder… and Reveal in File Manager under File Actions, and stays <= 17 top rows", () => {
		const fileMenu = MENU_BAR.find((m) => m.name === "File")!;
		const topNonSep = fileMenu.entries.filter((e) => e !== "separator");
		expect(topNonSep.length).toBeLessThanOrEqual(17);
		const flat = flattenBarEntries(fileMenu.entries);
		expect(flat.some((e) => "command" in e && e.command === "new-file" && e.label === "New file…")).toBe(true);
		expect(flat.some((e) => "command" in e && e.command === "new-folder" && e.label === "New folder…")).toBe(true);
		expect(flat.some((e) => "command" in e && e.command === "reveal-in-file-manager")).toBe(true);
	});
});

describe("Q2, Q3 & Q6 [REQ-06][REQ-15][REQ-19][REQ-22][ERR-10] — Browser trash guard, Reveal in File Manager, SQL icons & dotfile guard", () => {
	test("menuEntriesFor omits Move to trash when canTrash is false (browser mode) with zero trailing/adjacent separators", () => {
		for (const kind of ["file", "dir"] as const) {
			const entries = menuEntriesFor(kind, kind === "file" ? "/w/src/A.ssl" : "/w/src", "/w", false, { canTrash: false });
			expect(menuValues(entries)).not.toContain(TRASH);
			expect(entries[entries.length - 1]).not.toBe("separator");
			for (let i = 1; i < entries.length; i++) {
				expect(entries[i] === "separator" && entries[i - 1] === "separator").toBe(false);
			}
		}
	});

	test("menuEntriesFor includes Reveal in File Manager across files, dirs, single-root, multi-root, and read-only entries", () => {
		const cases = [
			menuEntriesFor("file", "/w/src/A.ssl", "/w", false),
			menuEntriesFor("file", "/w/src/A.ssl", "/w", false, { readOnly: true }),
			menuEntriesFor("dir", "/w/src", "/w", false),
			menuEntriesFor("dir", "/w/src", "/w", false, { readOnly: true }),
			menuEntriesFor("dir", "/w", "/w", false),
			menuEntriesFor("dir", "/w", "/w", false, { readOnly: true }),
			menuEntriesFor("dir", "/w/ref", ["/w/app", "/w/ref"], false, {
				readOnly: true,
				workspaceFolder: { primary: false, readOnly: true, canRemove: true },
			}),
		];
		for (const entries of cases) {
			expect(menuValues(entries)).toContain(REVEAL_IN_FILE_MANAGER);
		}
	});

	test("fileKind maps extended SQL dialect extensions (.ddl, .pks, .pkb, .pls, .pgsql, .mysql) and .tab to data and FileMark/docIcon render Codicons", () => {
		for (const name of ["schema.ddl", "pkg.pks", "pkg.pkb", "proc.pls", "query.pgsql", "query.mysql", "UPPER.PKS", "a.ds.txt", "a.sql", "a.csv", "a.tsv", "Sample.tab", "UPPER.TAB"]) {
			expect(fileKind(name)).toBe("data");
			expect(fileIcon(name).kind).toBe("data");
			expect(fileIcon(name).glyph).toMatch(/^[\ue000-\uf8ff]$/);
		}
		expect(fileIcon("Orders.ssl").kind).toBe("script");
		expect(fileIcon("Build.plan.json").kind).toBe("plan");
		expect(fileIcon("Spec.md").kind).toBe("doc");
		expect(fileIcon("project.toml").kind).toBe("config");
		expect(fileIcon("src", { open: false }).glyph).not.toBe(fileIcon("src", { open: true }).glyph);
		expect(docIcon({ name: "DEMO-1.md", group: "tickets" }).what).toBe("Ticket");
		expect(readSrc("src/view/FileMark.tsx")).toContain('aria-hidden="true"');
	});
});

describe("D1-D4 & Pass 1 Ratchets [REQ-04][REQ-06][REQ-12][REQ-13][REQ-15][REQ-16][KNOB-02][KNOB-07][STATE-04][STATE-06][ERR-10] — live Explorer commands, workspace reconciliation, attachable filter & shortcuts", () => {
	test("D1 [REQ-04][KNOB-02] explorerNewFile and explorerNewFolder open & persist folded Workspace section, create nested entries (B9), and honor scope (B7)", async () => {
		const createdCalls: { path: string; kind: string }[] = [];
		rpcHandlers.create = (path: string, kind: string) => {
			createdCalls.push({ path, kind });
		};
		rpcHandlers.read = (path: string) => ({ path, text: "", mtime: 100, encoding: "utf-8" });
		rpcHandlers.sizes = () => ({});
		rpcHandlers.list = () => [];

		setState((s) => {
			s.workspace = {
				root: "/w/app",
				name: "app",
				folders: [
					{ path: "/w/app", name: "app", primary: true },
					{ path: "/w/ref", name: "ref", readOnly: true },
				],
			};
			s.groups = [{ tabs: [], active: null }];
			s.activeGroup = 0;
			s.messages = [];
		});
		flush();

		const origAsk = explorerPrompts.ask;
		try {
			// Fold Workspace section first and verify persisted "closed"
			setWorkspaceSectionOpen(false);
			flush();
			expect(explorerSnapshot().wsOpen).toBe(false);
			expect(recall("explorer.workspace")).toBe("closed");

			// Command Palette New file… opens & persists Workspace and expands intermediate nested folders
			explorerPrompts.ask = async () => "deep/nested/Demo.ssl";
			await explorerNewFile();
			flush();
			expect(createdCalls[0]).toEqual({ path: "/w/app/deep/nested/Demo.ssl", kind: "file" });
			expect(explorerSnapshot().wsOpen).toBe(true);
			expect(recall("explorer.workspace")).toBe("open");
			expect(explorerSnapshot().expanded).toContain("/w/app");
			expect(explorerSnapshot().expanded).toContain("/w/app/deep");
			expect(explorerSnapshot().expanded).toContain("/w/app/deep/nested");

			// Fold again and verify Command Palette New folder… also opens & persists Workspace
			setWorkspaceSectionOpen(false);
			flush();
			expect(recall("explorer.workspace")).toBe("closed");
			explorerPrompts.ask = async () => "sub/Reports";
			await explorerNewFolder();
			flush();
			expect(createdCalls[1]).toEqual({ path: "/w/app/sub/Reports", kind: "dir" });
			expect(explorerSnapshot().wsOpen).toBe(true);
			expect(recall("explorer.workspace")).toBe("open");
			expect(explorerSnapshot().expanded).toContain("/w/app/sub");

			// B7: When Explorer is scoped to a subfolder, explorerNewFile() creates inside the scope
			const origQS = document.querySelector;
			document.querySelector = (() => ({ querySelector: () => null })) as any;
			try {
				browseFolderInExplorer("/w/app/docs", "Docs");
				flush();
				explorerPrompts.ask = async () => "ScopedNote.md";
				await explorerNewFile();
				flush();
				expect(createdCalls[2]).toEqual({ path: "/w/app/docs/ScopedNote.md", kind: "file" });
				retargetScopedFolder("/w/app/docs", null);
				flush();
			} finally {
				document.querySelector = origQS;
			}
		} finally {
			explorerPrompts.ask = origAsk;
		}
	});

	test("D2, D3 & D7 [STATE-04][STATE-06][REQ-11] reconcileExplorerWorkspace prunes clip/roots on multi->single AND expands Primary+new roots on single->multi", () => {
		// Multi-root [app (Primary), ref] -> standalone [app] (IDENTICAL root, DIFFERENT key)
		const multiClip: Clip = { path: "/w/ref/ReadOnly.ssl", kind: "file", cut: false };
		const sameRootSwitch = reconcileExplorerWorkspace({
			root: "/w/app",
			key: "/w/app",
			roots: ["/w/app"],
			keeps: true,
			recalledFor: "/w/qa.ssl-workspace",
			expanded: new Set(["/w/app", "/w/ref", "/w/ref/sub"]),
			seenMultiRoots: new Set(["/w/app", "/w/ref"]),
			clip: multiClip,
			scoped: { path: "/w/ref/sub", label: "sub" },
			recallTree: () => null,
		});
		expect(sameRootSwitch.recalledFor).toBe("/w/app");
		expect(sameRootSwitch.clip).toBeNull();
		expect(sameRootSwitch.scoped).toBeNull();
		expect([...sameRootSwitch.seenMultiRoots]).toEqual([]);
		expect([...sameRootSwitch.expanded]).toEqual([]);
		expect(hasOpenExplorerFolders(sameRootSwitch.expanded, ["/w/app"], null)).toBe(false);

		// In-place removal of secondary root (same key): prunes removed root, strips bare single root, clears seenMultiRoots (D7)
		const inPlaceRemove = reconcileExplorerWorkspace({
			root: "/w/app",
			key: "/w/qa.ssl-workspace",
			roots: ["/w/app"],
			keeps: true,
			recalledFor: "/w/qa.ssl-workspace",
			expanded: new Set(["/w/app", "/w/ref"]),
			seenMultiRoots: new Set(["/w/app", "/w/ref"]),
			clip: multiClip,
			scoped: null,
			recallTree: () => null,
		});
		expect(inPlaceRemove.clip).toBeNull();
		expect([...inPlaceRemove.seenMultiRoots]).toEqual([]);
		expect([...inPlaceRemove.expanded]).toEqual([]);

		// D7 Case A: Re-adding secondary root after reverting to single-root auto-expands BOTH Primary app AND ref
		const reAddMulti = reconcileExplorerWorkspace({
			root: "/w/app",
			key: "/w/qa.ssl-workspace",
			roots: ["/w/app", "/w/ref"],
			keeps: true,
			recalledFor: inPlaceRemove.recalledFor,
			expanded: inPlaceRemove.expanded,
			seenMultiRoots: inPlaceRemove.seenMultiRoots,
			clip: null,
			scoped: null,
			recallTree: () => null,
		});
		expect(reAddMulti.expanded.has("/w/app")).toBe(true);
		expect(reAddMulti.expanded.has("/w/ref")).toBe(true);
		expect([...reAddMulti.seenMultiRoots]).toEqual(["/w/app", "/w/ref"]);

		// D7 Case B: Standalone single-root [app] with open subfolder `app/src` upgrading to multi-root [app, ref] expands BOTH roots + keeps subfolder
		const upgradeMulti = reconcileExplorerWorkspace({
			root: "/w/app",
			key: "/w/new.ssl-workspace",
			roots: ["/w/app", "/w/ref"],
			keeps: true,
			recalledFor: "/w/app",
			expanded: new Set(["/w/app/src"]),
			seenMultiRoots: new Set(),
			clip: null,
			scoped: null,
			recallTree: (k) => (k === "tree:/w/app" ? JSON.stringify(["/w/app/src"]) : null),
		});
		expect(upgradeMulti.expanded.has("/w/app")).toBe(true);
		expect(upgradeMulti.expanded.has("/w/ref")).toBe(true);
		expect(upgradeMulti.expanded.has("/w/app/src")).toBe(true);

		// Even if bare single root is passed directly, hasOpenExplorerFolders returns false (toolbar shows Expand, not Collapse)
		expect(hasOpenExplorerFolders(["/w/app"], ["/w/app"], null)).toBe(false);
		expect(hasOpenExplorerFolders(["/w/app", "/w/app/src"], ["/w/app"], null)).toBe(true);
		// Multi-root treats expanded root rows as open
		expect(hasOpenExplorerFolders(["/w/app"], ["/w/app", "/w/ref"], null)).toBe(true);
		expect(hasOpenExplorerFolders([], ["/w/app", "/w/ref"], null)).toBe(false);
		// Scoped subfolder ignores the scope root itself and only counts inner subfolders
		expect(hasOpenExplorerFolders(["/w/app/docs"], ["/w/app"], "/w/app/docs")).toBe(false);
		expect(hasOpenExplorerFolders(["/w/app/docs/tickets"], ["/w/app"], "/w/app/docs")).toBe(true);
	});

	test("D4 [REQ-15][REQ-16] isAttachableExplorerFile blocks all imageType extensions (incl. .avif), binaries, and dotfiles while allowing text/SQL/SVG", () => {
		for (const img of ["a.png", "b.jpg", "c.jpeg", "d.gif", "e.webp", "f.avif", "g.bmp", "h.ico", "UPPER.AVIF"]) {
			expect(isAttachableExplorerFile(img, `assets/${img}`), img).toBe(false);
		}
		for (const bin of ["spec.pdf", "doc.docx", "pack.zip", "app.bin", "font.woff2"]) {
			expect(isAttachableExplorerFile(bin, `files/${bin}`), bin).toBe(false);
		}
		for (const dot of [".env", ".gitignore", ".github/ci.yml", "sub/.secret"]) {
			expect(isAttachableExplorerFile(dot.split("/").pop()!, dot), dot).toBe(false);
		}
		expect(isAttachableExplorerFile("escape.ssl", "../escape.ssl")).toBe(false);
		for (const ok of ["src/Orders.ssl", "sql/schema.ddl", "sql/pkg.pks", "docs/Spec.md", "assets/logo.svg"]) {
			expect(isAttachableExplorerFile(ok.split("/").pop()!, ok), ok).toBe(true);
		}
	});

	test("[REQ-13] showInExplorer switches sidebar to explorer, opens & persists Workspace, clears unrelated scope, and expands all ancestor dirs", () => {
		const origQS = document.querySelector;
		document.querySelector = (() => ({ querySelector: () => null })) as any;
		try {
			setState((s) => {
				s.workspace = {
					root: "/w/app",
					name: "app",
					folders: [
						{ path: "/w/app", name: "app", primary: true },
						{ path: "/w/ref", name: "ref" },
					],
				};
				s.leftView = "search";
				s.messages = [];
			});
			flush();

			browseFolderInExplorer("/w/app/other", "Other");
			setWorkspaceSectionOpen(false);
			flush();
			expect(explorerSnapshot().scopedFolder?.path).toBe("/w/app/other");
			expect(explorerSnapshot().wsOpen).toBe(false);

			showInExplorer("/w/app/docs/tickets/T-1/notes.md");
			flush();
			expect(snapshot(state).leftView).toBe("explorer");
			expect(explorerSnapshot().wsOpen).toBe(true);
			expect(recall("explorer.workspace")).toBe("open");
			expect(explorerSnapshot().scopedFolder).toBeNull();
			expect(explorerSnapshot().expanded).toContain("/w/app");
			expect(explorerSnapshot().expanded).toContain("/w/app/docs");
			expect(explorerSnapshot().expanded).toContain("/w/app/docs/tickets");
			expect(explorerSnapshot().expanded).toContain("/w/app/docs/tickets/T-1");

			// Outside path notifies clearly without crashing
			showInExplorer("/outside/secret.ssl");
			flush();
			expect(snapshot(state).messages.some((m) => m.text.includes("not in this workspace"))).toBe(true);
		} finally {
			document.querySelector = origQS;
		}
	});

	test("[REQ-12] browseFolderInExplorer sets scope and retargetScopedFolder tracks renames (incl. trailing slash B6) and clears on trash", () => {
		const origQS = document.querySelector;
		document.querySelector = (() => ({ querySelector: () => null })) as any;
		try {
			setState((s) => {
				s.workspace = { root: "/w/app", name: "app", folders: [{ path: "/w/app", name: "app", primary: true }] };
				s.messages = [];
			});
			flush();

			setWorkspaceSectionOpen(false);
			browseFolderInExplorer("/w/app/docs", "Docs");
			flush();
			expect(explorerSnapshot().wsOpen).toBe(true);
			expect(recall("explorer.workspace")).toBe("open");
			expect(explorerSnapshot().scopedFolder).toEqual({ path: "/w/app/docs", label: "Docs" });

			retargetScopedFolder("/w/app/docs/", "/w/app/handbook");
			flush();
			expect(explorerSnapshot().scopedFolder).toEqual({ path: "/w/app/handbook", label: "Docs" });

			retargetScopedFolder("/w/app/handbook", "/w/app/guide", "Guide");
			flush();
			expect(explorerSnapshot().scopedFolder).toEqual({ path: "/w/app/guide", label: "Guide" });

			retargetScopedFolder("/w/app/guide", null);
			flush();
			expect(explorerSnapshot().scopedFolder).toBeNull();
		} finally {
			document.querySelector = origQS;
		}
	});

	test("[REQ-06][ERR-10] browser-host trashFile and explorerDelete guard pre-modal with desktop-only error and zero backend trash RPCs (Q2)", async () => {
		const called: string[] = [];
		rpcHandlers.trash = () => {
			called.push("trash");
		};
		rpcHandlers.linksTo = () => (called.push("linksTo"), []);
		rpcHandlers.namesIn = () => (called.push("namesIn"), []);

		setState((s) => {
			s.workspace = { root: "/w/app", name: "app", folders: [{ path: "/w/app", name: "app", primary: true }] };
			s.groups = [{ tabs: ["/w/app/src/Orders.ssl"], active: "/w/app/src/Orders.ssl" }];
			s.activeGroup = 0;
			s.messages = [];
		});
		flush();

		await trashFile("/w/app/src/Orders.ssl");
		flush();
		expect(called).toEqual([]);
		expect(snapshot(state).messages.some((m) => m.kind === "error" && m.text.includes("only available in the desktop app"))).toBe(true);

		setState((s) => {
			s.messages = [];
		});
		flush();
		await explorerDelete();
		flush();
		expect(called).toEqual([]);
		expect(snapshot(state).messages.some((m) => m.kind === "error" && m.text.includes("only available in the desktop app"))).toBe(true);
	});

	test("[REQ-02][KNOB-07] Explorer row shortcuts (F2, Delete, Ctrl+X/C/V + key-code fallback) and roving tree navigation (rowMoves)", () => {
		expect(explorerChordAction("x", "KeyX")).toBe(CUT);
		expect(explorerChordAction("C", "KeyC")).toBe(COPY);
		expect(explorerChordAction("v", "KeyV")).toBe(PASTE);
		// Non-Latin keyboard layout falls back to physical key code
		expect(explorerChordAction("ч", "KeyX")).toBe(CUT);
		expect(explorerChordAction("с", "KeyC")).toBe(COPY);
		expect(explorerChordAction("м", "KeyV")).toBe(PASTE);
		expect(explorerChordAction("a", "KeyA")).toBeNull();

		expect(explorerRowKeyAction("F2")).toBe(RENAME);
		expect(explorerRowKeyAction("Delete")).toBe(TRASH);
		expect(explorerRowKeyAction("Enter")).toBeNull();

		// Tree keyboard model: ArrowRight opens collapsed dir then steps to first child; ArrowLeft closes open dir then steps to parent
		const rows = [
			{ level: 1, expanded: false },
			{ level: 1, expanded: true },
			{ level: 2, expanded: undefined },
			{ level: 2, expanded: undefined },
		];
		expect(treeStep(rows, 0, "ArrowRight")).toEqual({ toggle: true, index: 0 });
		expect(treeStep(rows, 1, "ArrowRight")).toEqual({ toggle: false, index: 2 });
		expect(treeStep(rows, 2, "ArrowLeft")).toEqual({ toggle: false, index: 1 });
		expect(treeStep(rows, 1, "ArrowLeft")).toEqual({ toggle: true, index: 1 });
		expect(moveIndex(4, 0, "End")).toBe(3);
		expect(moveIndex(4, 3, "Home")).toBe(0);
		expect(typeAhead(["docs", "Orders.ssl", "Outline.ssl", "src"], 0, "o")).toBe(1);
		expect(typeAhead(["docs", "Orders.ssl", "Outline.ssl", "src"], 1, "oo")).toBe(2);
		expect(typeAhead(["docs", "Orders.ssl", "Outline.ssl", "src"], 0, "out")).toBe(2);
	});
});

describe("B6, B8, B9 & Path/Drop Helpers [REQ-05][REQ-07][REQ-08][REQ-09][KNOB-06][KNOB-09][KNOB-10][CTR-05][CTR-11][ERR-02][ERR-04][ERR-08][ERR-09]", () => {
	test("B6 [REQ-05]: retarget handles trailing separators and Windows slashes without losing the separator", () => {
		expect(retarget(["/w/src", "/w/src/a.ssl", "/w/src/deep/b.ssl", "/w/src2/c.ssl"], "/w/src/", "/w/lib")).toEqual([
			"/w/lib",
			"/w/lib/a.ssl",
			"/w/lib/deep/b.ssl",
			"/w/src2/c.ssl",
		]);
		expect(retarget(["C:\\w\\src\\a.ssl", "c:/w/src/sub/b.ssl"], "C:\\w\\src\\", "C:\\w\\lib\\")).toEqual([
			"C:\\w\\lib\\a.ssl",
			"C:\\w\\lib\\sub\\b.ssl",
		]);
		expect(without(["/w/src", "/w/src/a.ssl", "/w/src2/b.ssl"], "/w/src")).toEqual(["/w/src2/b.ssl"]);
	});

	test("B3 & B9 [REQ-04][REQ-05]: prunePathsToRoots drops removed roots and ancestorDirs returns every intermediate folder inside viewRoot", () => {
		expect(prunePathsToRoots(["/w/app/src", "/w/ref", "/w/ref/lib", "/w/app/docs"], ["/w/app"])).toEqual(["/w/app/src", "/w/app/docs"]);
		expect(prunePathsToRoots(["/w/app/src"], [])).toEqual([]);

		// Single-root nested create `a/b/c.ssl` expands `a/b` and `a` without adding root `/w`
		expect(ancestorDirs("/w/a/b/c.ssl", "/w", false)).toEqual(["/w/a/b", "/w/a"]);
		// Single-root direct child `a.ssl` returns [] (root is not an expandable treeitem in single-root)
		expect(ancestorDirs("/w/a.ssl", "/w", false)).toEqual([]);
		// Multi-root includes owning root `/w`
		expect(ancestorDirs("/w/a/b/c.ssl", "/w", true)).toEqual(["/w/a/b", "/w/a", "/w"]);
		expect(ancestorDirs("/w/a.ssl", "/w", true)).toEqual(["/w"]);
		// Outside viewRoot returns []
		expect(ancestorDirs("/other/a.ssl", "/w", true)).toBeArrayOfSize(0);
	});

	test("B8 [KNOB-09][CTR-11][ERR-02]: nameProblem and sanitizeDropName reject/strip NUL/control chars and reserved .ssl-studio-tmp suffixes", () => {
		expect(nameProblem("bad\u0000name.ssl")).not.toBe("");
		expect(nameProblem("bad\nname.ssl")).not.toBe("");
		expect(nameProblem("bad\x1fname.ssl")).not.toBe("");
		expect(nameProblem("ghost.ssl-studio-tmp")).not.toBe("");
		expect(nameProblem("sub/ghost.SSL-STUDIO-TMP")).not.toBe("");
		expect(nameProblem("   ")).not.toBe("");
		expect(nameProblem("../escape.ssl")).not.toBe("");
		expect(nameProblem("ok.ssl")).toBe("");
		expect(nameProblem("sub/deep/ok.ssl")).toBe("");
		// Held at an edge of the tree, a thing dragged takes the tree on; in the middle it stays.
		expect([edgeStep(300, 100, 500), edgeStep(133, 100, 500), edgeStep(467, 100, 500)]).toEqual([0, 0, 0]);
		expect(edgeStep(101, 100, 500)).toBeLessThan(edgeStep(125, 100, 500));
		expect(edgeStep(125, 100, 500)).toBeLessThan(0);
		expect(edgeStep(499, 100, 500)).toBe(-edgeStep(101, 100, 500));
		// Where a typed name puts it: under the folder, beside it, and never outside of what is open (ADR 0093).
		const roots = ["/w/app", "/w/lib"];
		expect(placeNamed("/w/app/src/Orders", "Days.ssl", roots)).toEqual({ path: "/w/app/src/Orders/Days.ssl" });
		expect(placeNamed("/w/app/src/Orders", " ../Shared/Days.ssl ", roots)).toEqual({ path: "/w/app/src/Shared/Days.ssl" });
		expect(placeNamed("C:\\p\\src\\Orders", "..\\Shared\\Days.ssl", ["C:\\p"])).toEqual({ path: "C:\\p\\src\\Shared\\Days.ssl" });
		// The other folder is open as well.
		expect(placeNamed("/w/app/src/Orders", "../../../lib/Days.ssl", roots)).toEqual({ path: "/w/lib/Days.ssl" });
		for (const name of ["../../../Days.ssl", "../../../libs/Days.ssl", "../../../app", "../../../lib"]) expect(placeNamed("/w/app/src/Orders", name, roots).problem).toContain("outside the open folder");
		for (const name of ["", "..", "a/../b.ssl", "a//b.ssl"]) expect(placeNamed("/w/app/src/Orders", name, roots).problem).not.toBeUndefined();

		expect(sanitizeDropName("ghost.ssl-studio-tmp")).toBe("ghost");
		expect(sanitizeDropName(".ssl-studio-tmp")).toBe("imported");
		expect(sanitizeDropName("a.ssl-studio-tmp.SSL-STUDIO-TMP")).toBe("a");
		expect(sanitizeDropName("bad\x00file:name?.ssl")).toBe("badfile-name-.ssl");
		expect(MAX_DROP_FILE_BYTES).toBe(20 * 1024 * 1024);
	});

	test("[REQ-07][REQ-08][REQ-09][KNOB-06][KNOB-10][CTR-05][ERR-04][ERR-08][ERR-09] moves, copies, drag pairs, Q4 HTML->MD conversion & attachmentsFolder", () => {
		expect(copyName("Order.plan.json", (n) => n === "Order copy.plan.json")).toBe("Order copy 2.plan.json");
		expect(copyName("v1.2 notes", () => false, "dir")).toBe("v1.2 notes copy");
		expect(folderOf({ path: "/w/src/A.ssl", kind: "file" })).toBe("/w/src");
		expect(folderOf({ path: "/w/src", kind: "dir" })).toBe("/w/src");

		expect(moveProblem("/w/src/a.ssl", "/w/src", "/w")).toContain("already in");
		expect(moveProblem("/w/src", "/w/src/sub", "/w")).toContain("into itself");
		expect(moveProblem("/w", "/w/src", "/w")).toContain("workspace folder");
		expect(copyProblem("/w/src", "/w/src/sub", "/w")).toContain("into itself");
		expect(copyProblem("/w/src/a.ssl", "/w/src", "/w")).toBe("");

		expect(DRAG_TYPE["explorer-row"]).toBe("application/x-ssl-studio-file");
		expect(effectAllowedFor("explorer-row")).toBe("copyMove");
		expect(dragEffect("explorer-row", "explorer-folder")).toBe("move");
		expect(dragEffect("os-files", "explorer-folder")).toBe("copy");

		// External drop UTF-16 BOM, unmarked UTF-16, UTF-8, Win-1252, and invalid UTF-16/NUL rejection
		expect(decodeDroppedText(new Uint8Array([0xff, 0xfe, 0x41, 0x00, 0x42, 0x00]))).toBe("AB");
		expect(decodeDroppedText(new Uint8Array(Buffer.from("SELECT 1", "utf16le")))).toBe("SELECT 1");
		expect(decodeDroppedText(new Uint8Array([0x63, 0x61, 0x66, 0xe9]))).toBe("café");
		expect(() => decodeDroppedText(new Uint8Array([0xff, 0xfe, 0x41, 0x00, 0x00, 0x00]))).toThrow(/cannot be dropped/);
		expect(() => decodeDroppedText(new Uint8Array([0xff, 0xfe, 0x41]))).toThrow(/cannot be dropped/);
		expect(dropFailure("Spec.docx", "Spec copy.docx", "Spec copy.docx is not a Word document.")).toBe("Spec.docx is not a Word document.");

		// Q4 behavioral: external .html/.htm drop decodes UTF-8 & Win-1252 and converts via htmlToMarkdown
		const utf8Html = new TextEncoder().encode("<h1>Order Spec</h1><p>Check <strong>status</strong>.</p>");
		const mdUtf8 = htmlToMarkdown(decodeDroppedText(utf8Html));
		expect(mdUtf8).toContain("# Order Spec");
		expect(mdUtf8).toContain("**status**");
		const win1252Html = new Uint8Array([...Buffer.from("<p>Caf"), 0xe9, ...Buffer.from("</p>")]);
		expect(htmlToMarkdown(decodeDroppedText(win1252Html))).toContain("Café");

		// KNOB-06 behavioral: the folder that the settings name is one of the folder of the workspace that is dropped into; with none, the backend goes by the pages there.
		setState((s) => {
			s.workspace = { root: "/w/app", name: "app", folders: [{ path: "/w/app", name: "app", primary: true }, { path: "/w/rivers", name: "rivers" }] } as any;
		});
		const named = (folder: string | undefined, into: string) => {
			setState((s) => void ((s.settings as any).attachmentsFolder = folder));
			flush();
			return picturesFolderNamed(into);
		};
		expect(named("assets/uploads", "/w/app/docs")).toBe("/w/app/assets/uploads");
		expect(named("/media\\img", "/w/rivers/docs")).toBe("/w/rivers/media/img");
		expect(named("", "/w/app/docs")).toBeUndefined();
		expect(named(undefined, "/w/app/docs")).toBeUndefined();
	});
});

describe("B4, B10 & Visual/A11y Invariants [REQ-03][REQ-11][REQ-14][KNOB-03][KNOB-05][KNOB-08][CTR-13]", () => {
	test("size badge thresholds, height clamps, CSS icon buttons, focus-visible dirty close & 27-theme WCAG AA contrast", () => {
		// KNOB-05: limits.bytes default (50 KB) drives near (>=80%) and over (>100%)
		expect(DEFAULT_SETTINGS.limits.bytes).toBe(50 * 1024);
		expect(level(10 * 1024, DEFAULT_SETTINGS.limits.bytes)).toBe("ok");
		expect(level(45 * 1024, DEFAULT_SETTINGS.limits.bytes)).toBe("near");
		expect(level(55 * 1024, DEFAULT_SETTINGS.limits.bytes)).toBe("over");
		expect(["Big.ssl", "Big.ds", "night.log", "price-list.csv", "seed.sql"].map((name) => sizeMark(name, 55 * 1024, DEFAULT_SETTINGS.limits.bytes))).toEqual(["over", "over", "ok", "ok", "ok"]);

		// KNOB-03 / KNOB-08 helpers
		expect(clampExplorerHeight("999", OPEN_EDITORS_MIN_H, OPEN_EDITORS_MAX_H, 120)).toBe(OPEN_EDITORS_MAX_H);
		expect(clampExplorerHeight("10", OPEN_EDITORS_MIN_H, OPEN_EDITORS_MAX_H, 120)).toBe(OPEN_EDITORS_MIN_H);
		expect(resizeOpenEditorsHeight(120, 42, 10)).toBe(130);
		expect(openFolders('["/w/src","/outside","/w/docs"]', "/w")).toEqual(["/w/src", "/w/docs"]);
		expect(openFolders("{corrupt", "/w")).toEqual([]);
		expect(gitKindMapFor(null).size).toBe(0);
		expect(LISTING_REFRESH_DEBOUNCE_MS).toBeGreaterThan(0);

		// B4 & B10 CSS selectors
		const css = readSrc("src/view/style.css");
		expect(css).toContain(".explorer-section-actions > button");
		expect(css).toContain(".explorer-scope-acts > button");
		expect(css).toContain(".explorer-title-actions > button");
		expect(css).toContain(".open-editor-row.dirty .open-editor-close:focus-visible .open-editor-dot");
		expect(css).toContain(".open-editor-row.dirty .open-editor-close:focus-visible .open-editor-x");

		// Explorer structural & accessibility invariants (Q7 aria-current, ARIA tree, SR cut text)
		const src = readSrc("src/view/panels/Explorer.tsx");
		expect(src).toContain('role="tree"');
		expect(src).toContain('role="treeitem"');
		expect(src).toContain('aria-current={item().active ? "true" : undefined}');
		expect(src).toContain("This folder is empty.");
		expect(src).toContain("Reading the folder…");
		expect(src).toContain("This folder could not be read:");
		expect(src).toContain(" (cut, waiting to be pasted)");

		// 27-theme WCAG AA contrast sweep for Explorer scope bar, badges, and selection
		const parseHex = (h: string): [number, number, number] => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
		const toHex = ([r, g, b]: [number, number, number]) =>
			"#" + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("");
		const mix = (a: string, pct: number, b: string) => {
			const ca = parseHex(a);
			const cb = parseHex(b);
			const p = pct / 100;
			return toHex([ca[0] * p + cb[0] * (1 - p), ca[1] * p + cb[1] * (1 - p), ca[2] * p + cb[2] * (1 - p)]);
		};
		const allThemes = [
			...allOklchThemes().map((t) => ({
				name: t.name,
				sideBg: t.studio.sideBg,
				panelBg: t.studio.panelBg,
				accent: t.studio.accent,
				warning: t.studio.warning,
				muted: t.studio.muted,
				fg: t.studio.fg,
				strongFg: t.studio.strongFg,
				selected: t.studio.selected,
			})),
			{
				name: "Classic Dark",
				sideBg: dark.colors["sideBar.background"]!,
				panelBg: dark.colors["panel.background"] ?? dark.colors["sideBar.background"]!,
				accent: dark.colors["focusBorder"]!,
				warning: dark.colors["editorWarning.foreground"]!,
				muted: dark.colors["descriptionForeground"]!,
				fg: dark.colors["editor.foreground"]!,
				strongFg: dark.colors["tab.activeForeground"]!,
				selected: dark.colors["list.activeSelectionBackground"]!,
			},
			{
				name: "Classic Light",
				sideBg: light.colors["sideBar.background"]!,
				panelBg: light.colors["panel.background"] ?? light.colors["sideBar.background"]!,
				accent: light.colors["focusBorder"]!,
				warning: light.colors["editorWarning.foreground"]!,
				muted: light.colors["descriptionForeground"]!,
				fg: light.colors["editor.foreground"]!,
				strongFg: light.colors["tab.activeForeground"]!,
				selected: light.colors["list.activeSelectionBackground"]!,
			},
		];
		expect(allThemes.length).toBe(27);
		for (const t of allThemes) {
			const scopeBg = mix(t.accent, 8, t.sideBg);
			expect(contrast(t.muted, scopeBg), `${t.name} .explorer-scope-path`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(t.fg, t.panelBg), `${t.name} .explorer-scope-back`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(t.strongFg, mix(t.accent, 16, t.sideBg)), `${t.name} .ws-badge-primary`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(t.strongFg, mix(t.warning, 16, t.sideBg)), `${t.name} .ws-badge-ro`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(t.strongFg, t.selected), `${t.name} .tree-row.selected`).toBeGreaterThanOrEqual(TEXT);
		}
	});
	test("[STATE-01][STATE-02][STATE-03][REQ-01] useListing handles empty dir, loading/stale cancellation, burst coalescing (B11), and unreadable folder recovery", async () => {
		const calls: string[] = [];
		const pending: { resolve: ((v: any[]) => void) | null } = { resolve: null };
		let failAccess = false;
		rpcHandlers.list = (p: string) => {
			calls.push(p);
			if (p === "/ws/slow") {
				return new Promise<any[]>((resolve) => {
					pending.resolve = resolve;
				});
			}
			if (p === "/ws/denied") {
				if (failAccess) return Promise.reject(new Error("EACCES: permission denied"));
				return [{ name: "Recovered.ssl", path: "/ws/denied/Recovered.ssl", kind: "file" }];
			}
			if (p === "/ws/empty") return [];
			return [{ name: "Alpha.ssl", path: `${p}/Alpha.ssl`, kind: "file" }];
		};

		const { setKey, listing, dispose } = createRoot((dispose) => {
			const [key, setKey] = createSignal<readonly [string, number] | null>(["/ws/slow", 1]);
			const listing = useListing(key);
			return { setKey, listing, dispose };
		});
		try {
			flush();
			await Bun.sleep(10);
			// STATE-02: initial load starts immediately; before resolve, path is still ""
			expect(calls).toEqual(["/ws/slow"]);
			expect(snapshot(listing).path).toBe("");

			// Switch to empty folder before /ws/slow resolves; late /ws/slow response must be ignored (stale guard)
			setKey(["/ws/empty", 1]);
			flush();
			await allAnswered();
			expect(snapshot(listing).path).toBe("/ws/empty");
			expect(snapshot(listing).entries).toEqual([]);
			expect(snapshot(listing).error).toBe("");
			pending.resolve?.([{ name: "Stale.ssl", path: "/ws/slow/Stale.ssl", kind: "file" }]);
			await allAnswered();
			expect(snapshot(listing).path).toBe("/ws/empty");
			expect(snapshot(listing).entries).toEqual([]);

			// B11: 5 rapid treeVersion bumps on already-loaded /ws/empty coalesce into ONE backend.list call
			const beforeBurst = calls.length;
			for (let v = 2; v <= 6; v++) {
				setKey(["/ws/empty", v]);
				flush();
			}
			expect(calls.length).toBe(beforeBurst); // debounced, not immediate
			await until(() => calls.length > beforeBurst);
			await allAnswered();

			// STATE-03: Unreadable folder sets error and recovers cleanly on retry
			failAccess = true;
			setKey(["/ws/denied", 1]);
			flush();
			await until(() => snapshot(listing).path === "/ws/denied");
			// One question for each of the five would have come before this folder's.
			expect(calls.slice(beforeBurst)).toEqual(["/ws/empty", "/ws/denied"]);
			expect(snapshot(listing).error).toContain("EACCES");
			expect(snapshot(listing).entries).toEqual([]);

			failAccess = false;
			setKey(["/ws/denied", 2]);
			flush();
			await until(() => snapshot(listing).error === "");
			expect(snapshot(listing).entries.map((e) => e.name)).toEqual(["Recovered.ssl"]);
		} finally {
			dispose();
		}
	});
});

describe("[REQ-10][REQ-18][STATE-07][STATE-08][STATE-09] — copyPath, live fileRenamed/fileRemoved/heldFromBefore, and coalesced fileChangedOnDisk", () => {
	test("copyPath copies whole, relative (with native separators), name, untitled, and notifies fallback on clipboard error", async () => {
		const copied: string[] = [];
		rpcHandlers.clipboard = (text: string) => {
			copied.push(text);
			return true;
		};
		setState((s) => {
			s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] };
			s.messages = [];
		});
		flush();

		await copyPath("whole", "/ws/src/Orders.ssl");
		await copyPath("relative", "/ws/src/Orders.ssl");
		await copyPath("name", "/ws/src/Orders.ssl");
		await copyPath("whole", "untitled:Untitled-1");
		expect(copied).toEqual(["/ws/src/Orders.ssl", "src/Orders.ssl", "Orders.ssl", "Untitled-1"]);

		// Windows workspace root converts relative slashes to backslashes
		setState((s) => {
			s.workspace = { root: "C:\\Work\\Proj", name: "Proj", folders: [{ path: "C:\\Work\\Proj", name: "Proj", primary: true }] };
			s.messages = [];
		});
		flush();
		await copyPath("relative", "C:\\Work\\Proj\\src\\Orders.ssl");
		expect(copied[copied.length - 1]).toBe("src\\Orders.ssl");

		// Clipboard error fallback notifies user with the text (and truncates >300 chars)
		rpcHandlers.clipboard = () => {
			throw new Error("clipboard unavailable");
		};
		await copyPath("whole", "/ws/src/Fallback.ssl");
		flush();
		const errMsg = snapshot(state).messages.find((m) => m.kind === "error" && m.text.includes("Could not reach the clipboard"));
		expect(errMsg?.text).toContain("/ws/src/Fallback.ssl");

		const longPath = `/ws/${"a".repeat(320)}.ssl`;
		await copyPath("whole", longPath);
		flush();
		const truncMsg = snapshot(state).messages.filter((m) => m.kind === "error" && m.text.includes("Could not reach the clipboard")).pop();
		expect(truncMsg?.text).toContain("…");
	});

	test("fileChangedOnDisk coalesces burst deferTree events, reloads clean tabs, flags dirty conflicts, bumps binary kindVersion, and keeps open tab on external delete", async () => {
		documents.clear();
		const cleanPath = "/ws/clean.ssl";
		const dirtyPath = "/ws/dirty.ssl";
		const binPath = "/ws/logo.png";
		const readonlyCachePath = "/ws/peek.ssl";

		const cleanModel = createFakeModel("old\n", "ssl", makeUri("file", cleanPath));
		const dirtyModel = createFakeModel("unsaved edit\n", "ssl", makeUri("file", dirtyPath));
		const binModel = createFakeModel("", "plaintext", makeUri("file", binPath));
		const peekModel = createFakeModel("peek\n", "ssl", makeUri("file", readonlyCachePath));

		documents.set(cleanPath, { path: cleanPath, model: cleanModel, savedVersion: 1, savedText: "old\n", mtime: 100 });
		documents.set(dirtyPath, { path: dirtyPath, model: dirtyModel, savedVersion: 1, savedText: "orig\n", mtime: 100 });
		documents.set(binPath, { path: binPath, model: binModel, savedVersion: 1, savedText: "", mtime: 100, binary: { size: 10, image: "image/png" } });
		documents.set(readonlyCachePath, { path: readonlyCachePath, model: peekModel, savedVersion: 1, savedText: "peek\n", mtime: 100 });

		setState((s) => {
			s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] };
			s.groups = [{ tabs: [cleanPath, dirtyPath, binPath], active: cleanPath }];
			s.activeGroup = 0;
			s.dirty = { [dirtyPath]: true };
			s.conflicts = {};
			s.treeVersion = 10;
			s.kindVersion = 1;
		});
		flush();

		const disk: Record<string, any> = {
			[cleanPath]: { path: cleanPath, text: "reloaded\n", mtime: 200, encoding: "utf-8" },
			[dirtyPath]: { path: dirtyPath, text: "external\n", mtime: 200, encoding: "utf-8" },
			[binPath]: { path: binPath, text: "", mtime: 300, binary: { size: 42, image: "image/png" } },
		};
		rpcHandlers.read = (p: string) => {
			if (p in disk) return disk[p];
			throw new Error(`ENOENT: no such file, open '${p}'`);
		};

		// B11: Burst of 5 watcher events with deferTree coalesces into ONE treeVersion increment
		const vBefore = snapshot(state).treeVersion;
		const waited = await longestWait(async () => {
			await Promise.all([
				fileChangedOnDisk("/ws/x1.txt", { deferTree: true }),
				fileChangedOnDisk("/ws/x2.txt", { deferTree: true }),
				fileChangedOnDisk("/ws/x3.txt", { deferTree: true }),
				fileChangedOnDisk("/ws/x4.txt", { deferTree: true }),
				fileChangedOnDisk("/ws/x5.txt", { deferTree: true }),
			]);
			expect(snapshot(state).treeVersion).toBe(vBefore);
			await until(() => snapshot(state).treeVersion > vBefore);
		});
		// A file that a program made is in the Explorer before one looks for it.
		expect(waited).toBeLessThanOrEqual(250);
		// One more, later: with each of the five counted, theirs would all be there before it.
		void fileChangedOnDisk("/ws/x6.txt", { deferTree: true });
		expect(snapshot(state).treeVersion).toBe(vBefore + 1);
		await until(() => snapshot(state).treeVersion > vBefore + 1);
		expect(snapshot(state).treeVersion).toBe(vBefore + 2);

		// Clean tab reloads in place
		await fileChangedOnDisk(cleanPath);
		expect(cleanModel.getValue()).toBe("reloaded\n");

		// Dirty tab flags conflict without clobbering unsaved edits
		await fileChangedOnDisk(dirtyPath);
		expect(dirtyModel.getValue()).toBe("unsaved edit\n");
		expect(snapshot(state).conflicts[dirtyPath]).toBe(true);

		// Binary tab updates mtime & bumps kindVersion
		const kBefore = snapshot(state).kindVersion;
		await fileChangedOnDisk(binPath);
		expect(snapshot(state).kindVersion).toBe(kBefore + 1);
		expect(documents.get(binPath)?.binary?.size).toBe(42);

		// changingOnDisk suppresses watcher notifications while active
		let readCalled = false;
		const prevRead = rpcHandlers.read;
		rpcHandlers.read = (p: string) => {
			readCalled = true;
			return prevRead(p);
		};
		await changingOnDisk(cleanPath, async () => {
			await fileChangedOnDisk(cleanPath);
		});
		expect(readCalled).toBe(false);
		rpcHandlers.read = prevRead;

		// External delete drops non-tab read-only cache (peek.ssl) but keeps open tab (clean.ssl)
		delete disk[cleanPath];
		await fileChangedOnDisk(readonlyCachePath);
		expect(documents.has(readonlyCachePath)).toBe(false);
		expect(peekModel.isDisposed()).toBe(true);
		await fileChangedOnDisk(cleanPath);
		expect(documents.has(cleanPath)).toBe(true);

		// fileRemoved closes clean tab and keeps dirty tab open; heldFromBefore guards lingering tab path
		rpcHandlers.sizes = () => ({});
		fileRemoved(cleanPath);
		fileRemoved(dirtyPath);
		flush();
		expect(snapshot(state).groups[0]!.tabs).not.toContain(cleanPath);
		expect(snapshot(state).groups[0]!.tabs).toContain(dirtyPath);
		expect(await heldFromBefore(dirtyPath)).toBe(true);
		// If file exists on disk again, heldFromBefore yields to disk's own collision error
		rpcHandlers.sizes = (paths: string[]) => Object.fromEntries(paths.map((p) => [p, 5]));
		expect(await heldFromBefore(dirtyPath)).toBe(false);

		// fileRenamed moves dirty tab + edits cleanly to new path
		fileRenamed(dirtyPath, "/ws/renamed.ssl");
		flush();
		expect(snapshot(state).groups[0]!.tabs).toContain("/ws/renamed.ssl");
		expect(snapshot(state).groups[0]!.tabs).not.toContain(dirtyPath);
		expect(snapshot(state).dirty["/ws/renamed.ssl"]).toBe(true);
		expect(documents.get("/ws/renamed.ssl")?.model.getValue()).toBe("unsaved edit\n");

		documents.clear();
	});
});

describe("Pairwise Matrix #1 [REQ-15][REQ-19][ERR-10] — 13-row 2-way covering array over Explorer context menus (115/115 pairs)", () => {
	// Generated with ~/.gemini/config/plugins/feature-assurance/skills/test-backing/scripts/pairwise.py
	const MATRIX_1 = [
		{ workspaceKind: "multi", readOnly: false, hostKind: "app", scoped: false, entryKind: "file", hasClip: false, fileSubtype: "ssl" },
		{ workspaceKind: "single", readOnly: true, hostKind: "browser", scoped: true, entryKind: "file", hasClip: true, fileSubtype: "dotfile" },
		{ workspaceKind: "single", readOnly: true, hostKind: "browser", scoped: false, entryKind: "dir", hasClip: false, fileSubtype: "ssl" },
		{ workspaceKind: "multi", readOnly: false, hostKind: "browser", scoped: true, entryKind: "file", hasClip: true, fileSubtype: "sql" },
		{ workspaceKind: "single", readOnly: true, hostKind: "app", scoped: true, entryKind: "file", hasClip: true, fileSubtype: "binary" },
		{ workspaceKind: "single", readOnly: false, hostKind: "app", scoped: false, entryKind: "root", hasClip: true, fileSubtype: "ssl" },
		{ workspaceKind: "single", readOnly: true, hostKind: "app", scoped: true, entryKind: "file", hasClip: false, fileSubtype: "sql" },
		{ workspaceKind: "multi", readOnly: false, hostKind: "app", scoped: true, entryKind: "dir", hasClip: true, fileSubtype: "ssl" },
		{ workspaceKind: "multi", readOnly: true, hostKind: "browser", scoped: false, entryKind: "file", hasClip: false, fileSubtype: "binary" },
		{ workspaceKind: "multi", readOnly: false, hostKind: "app", scoped: false, entryKind: "file", hasClip: false, fileSubtype: "dotfile" },
		{ workspaceKind: "multi", readOnly: true, hostKind: "browser", scoped: false, entryKind: "root", hasClip: false, fileSubtype: "ssl" },
		{ workspaceKind: "multi", readOnly: false, hostKind: "app", scoped: false, entryKind: "file", hasClip: true, fileSubtype: "sql" },
		{ workspaceKind: "multi", readOnly: false, hostKind: "browser", scoped: true, entryKind: "file", hasClip: false, fileSubtype: "binary" },
	] as const;

	for (const [idx, row] of MATRIX_1.entries()) {
		test(`row #${idx + 1}: ${row.workspaceKind} ro=${row.readOnly} ${row.hostKind} scoped=${row.scoped} ${row.entryKind} clip=${row.hasClip} ${row.fileSubtype}`, () => {
			const roots = row.workspaceKind === "multi" ? ["/w/app", "/w/ref"] : ["/w/app"];
			const activeRoots = row.scoped ? ["/w/app/docs/tickets/T-1"] : roots;
			const fileName =
				row.fileSubtype === "sql"
					? "Schema.pks"
					: row.fileSubtype === "dotfile"
						? ".env"
						: row.fileSubtype === "binary"
							? "logo.png"
							: "Orders.ssl";
			const path =
				row.entryKind === "root"
					? row.workspaceKind === "multi"
						? "/w/ref"
						: "/w/app"
					: row.entryKind === "dir"
						? `${activeRoots[0]}/sub`
						: `${activeRoots[0]}/${fileName}`;

			const entries = menuEntriesFor(
				row.entryKind === "file" ? "file" : "dir",
				path,
				activeRoots,
				row.hasClip,
				{
					readOnly: row.readOnly,
					canTrash: row.hostKind === "app",
					...(row.entryKind === "file"
						? {
								sql: !row.readOnly && row.fileSubtype === "sql",
								governingCount: row.fileSubtype === "ssl" ? 2 : 0,
								attachable: row.fileSubtype !== "binary" && row.fileSubtype !== "dotfile",
							}
						: {}),
					...(row.entryKind === "root" && row.workspaceKind === "multi"
						? {
								workspaceFolder: {
									primary: false,
									readOnly: row.readOnly,
									canRemove: true,
								},
							}
						: {}),
				},
			);
			const vals = menuValues(entries);

			// Universal invariants: zero leading/trailing/adjacent separators, Reveal always present
			expect(entries.length).toBeGreaterThan(0);
			expect(entries[0]).not.toBe("separator");
			expect(entries[entries.length - 1]).not.toBe("separator");
			for (let i = 1; i < entries.length; i++) {
				expect(entries[i] === "separator" && entries[i - 1] === "separator").toBe(false);
			}
			expect(vals).toContain(REVEAL_IN_FILE_MANAGER);
			expect(vals).toContain(COPY_PATH);

			// Root protection invariant (CTR-05)
			if (row.entryKind === "root") {
				expect(vals).not.toContain(CUT);
				expect(vals).not.toContain(COPY);
				expect(vals).not.toContain(RENAME);
				expect(vals).not.toContain(TRASH);
				if (row.workspaceKind === "multi") {
					expect(vals).toContain(ADD_FOLDER_TO_WORKSPACE);
					expect(vals).toContain(SET_PRIMARY_FOLDER);
					expect(vals).toContain(TOGGLE_FOLDER_READONLY);
					expect(vals).toContain(RENAME_FOLDER_LABEL);
					expect(vals).toContain(REMOVE_FOLDER_FROM_WORKSPACE);
				}
			}

			// Read-only invariant
			if (row.readOnly) {
				expect(vals).not.toContain(NEW_FILE);
				expect(vals).not.toContain(NEW_FOLDER);
				expect(vals).not.toContain(CUT);
				expect(vals).not.toContain(PASTE);
				expect(vals).not.toContain(RENAME);
				expect(vals).not.toContain(TRASH);
				if (row.entryKind !== "root") expect(vals).toContain(COPY);
			} else {
				// Writable non-root entries
				if (row.entryKind !== "root") {
					expect(vals).toContain(CUT);
					expect(vals).toContain(COPY);
					expect(vals).toContain(RENAME);
					// Q2: Browser host omits Trash, desktop app includes Trash
					expect(vals.includes(TRASH)).toBe(row.hostKind === "app");
				}
				expect(vals.includes(PASTE)).toBe(row.hasClip);
			}

			// File-specific actions (Q6)
			if (row.entryKind === "file") {
				expect(vals).toContain(OPEN);
				expect(vals).toContain(OPEN_SIDE);
				expect(vals).toContain(COPY_RELATIVE);
				expect(vals).toContain(COPY_NAME);
				expect(vals.includes(SCHEMA_FROM_SQL)).toBe(!row.readOnly && row.fileSubtype === "sql");
				expect(vals.includes(OPEN_GOVERNING_DOC)).toBe(row.fileSubtype === "ssl");
				expect(vals.includes(ATTACH_TO_AGENT)).toBe(row.fileSubtype !== "binary" && row.fileSubtype !== "dotfile");
			} else {
				expect(vals).toContain(FIND_IN_FOLDER);
				expect(vals).not.toContain(OPEN);
			}
		});
	}
});

describe("Pairwise Matrix #2 [KNOB-01][KNOB-02][KNOB-03][KNOB-04][REQ-11][REQ-14][REQ-21] — 8-row section/filter/selftest covering array (40/40 pairs)", () => {
	// Generated with ~/.gemini/config/plugins/feature-assurance/skills/test-backing/scripts/pairwise.py
	const MATRIX_2 = [
		{ openEditors: "closed", workspace: "open", outline: "closed", outlineFilter: "empty", selftest: true },
		{ openEditors: "open", workspace: "closed", outline: "open", outlineFilter: "active", selftest: false },
		{ openEditors: "closed", workspace: "closed", outline: "open", outlineFilter: "active", selftest: true },
		{ openEditors: "open", workspace: "open", outline: "closed", outlineFilter: "empty", selftest: false },
		{ openEditors: "closed", workspace: "open", outline: "open", outlineFilter: "empty", selftest: false },
		{ openEditors: "open", workspace: "closed", outline: "closed", outlineFilter: "active", selftest: true },
		{ openEditors: "open", workspace: "open", outline: "open", outlineFilter: "active", selftest: true },
		{ openEditors: "open", workspace: "closed", outline: "closed", outlineFilter: "empty", selftest: false },
	] as const;

	for (const [idx, row] of MATRIX_2.entries()) {
		test(`section row #${idx + 1}: ed=${row.openEditors} ws=${row.workspace} out=${row.outline} filter=${row.outlineFilter} selftest=${row.selftest}`, () => {
			localStorage.clear();
			// Real localStorage persistence for all 3 Explorer accordion sections (KNOB-01, KNOB-02, REQ-14)
			writeExplorerSectionOpen("openEditors", row.openEditors === "open");
			writeExplorerSectionOpen("workspace", row.workspace === "open");
			writeExplorerSectionOpen("outline", row.outline === "open");
			expect(readExplorerSectionOpen("openEditors")).toBe(row.openEditors === "open");
			expect(readExplorerSectionOpen("workspace")).toBe(row.workspace === "open");
			expect(readExplorerSectionOpen("outline")).toBe(row.outline === "open");

			let sectionOpened = readExplorerSectionOpen("outline");
			const { text, toggle, item, dispose } = createRoot((dispose) => {
				const [text, setText] = createSignal(row.outlineFilter === "active" ? "Due" : "");
				const toggle = filterToggle(text, setText);
				const item = filterMenuItem(toggle, () => {
					sectionOpened = true;
					writeExplorerSectionOpen("outline", true);
				});
				return { text, toggle, item, dispose };
			});
			try {
				flush();

				// ADR 0050: hidden when empty & not asked, visible when holding text
				expect(toggle.shown()).toBe(row.outlineFilter === "active");

				// Invoking Filter… menu opens folded outline section first, persists it, then shows box
				if (item !== "separator") item.run();
				flush();
				expect(sectionOpened).toBe(true);
				expect(readExplorerSectionOpen("outline")).toBe(true);
				expect(toggle.shown()).toBe(true);

				// Blur (settle) keeps box if non-empty, hides if empty
				toggle.settle();
				flush();
				expect(toggle.shown()).toBe(row.outlineFilter === "active");

				// Ctrl+F inside list opens box; inside input ignores
				const fakeRow = { closest: () => null };
				const fakeEvt = { key: "f", ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, target: fakeRow, preventDefault() {}, stopPropagation() {} };
				expect(filterKey(fakeEvt as any, toggle)).toBe(true);
				flush();
				expect(toggle.shown()).toBe(true);

				// Clear empties text and hides box
				toggle.clear();
				flush();
				expect(text()).toBe("");
				expect(toggle.shown()).toBe(false);

				// Real tree persistence gate (KNOB-04): writes only when !selftest AND recalledFor matches wsKey
				const wsKey = `/w/matrix-${idx}`;
				expect(persistExplorerTreeIfAllowed(wsKey, ["/w/src"], !row.selftest, "/w/other")).toBe(false);
				expect(recall(`tree:${wsKey}`)).toBeNull();
				const wrote = persistExplorerTreeIfAllowed(wsKey, ["/w/src"], !row.selftest, wsKey);
				expect(wrote).toBe(!row.selftest);
				expect(recall(`tree:${wsKey}`)).toBe(row.selftest ? null : JSON.stringify(["/w/src"]));
				expect(openFolders(recall(`tree:${wsKey}`), "/w")).toEqual(row.selftest ? [] : ["/w/src"]);
			} finally {
				dispose();
			}
		});
	}
});

describe("Seeded Explorer UI State-Machine [REQ-04][REQ-05][REQ-07][REQ-08][REQ-12][STATE-04][STATE-05][STATE-06]", () => {
	test("seed=20261204: 120 randomized transitions over real reconcileExplorerWorkspace & hasOpenExplorerFolders maintain all invariants", () => {
		const SEED = 20261204;
		let s = SEED;
		const next = () => {
			s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
			return s / 0x100000000;
		};
		const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(next() * arr.length)]!;

		let roots = ["/w/app", "/w/ref"];
		let wsKey = "/w/qa.ssl-workspace";
		let recalledFor: string | undefined = wsKey;
		let expanded = new Set<string>(roots);
		let seenMultiRoots = new Set<string>(roots);
		let clip: Clip | null = null;
		let scoped: { path: string; label?: string } | null = null;

		const reconcileNow = () => {
			const res = reconcileExplorerWorkspace({
				root: roots[0],
				key: wsKey,
				roots,
				keeps: true,
				recalledFor,
				expanded,
				seenMultiRoots,
				clip,
				scoped,
				recallTree: () => null,
			});
			recalledFor = res.recalledFor;
			expanded = res.expanded;
			seenMultiRoots = res.seenMultiRoots;
			clip = res.clip;
			scoped = res.scoped;
		};

		const dirsPool = ["/w/app/src", "/w/app/src/deep", "/w/app/docs", "/w/app/docs/tickets/T-1", "/w/ref/lib", "/w/extra/pkg"];

		for (let step = 0; step < 120; step++) {
			const op = Math.floor(next() * 10);
			if (op === 0) {
				// Nested create (B9)
				const parent = pick(roots);
				const created = joinPath(parent, "sub", `nested${step % 3}`, `F${step}.ssl`);
				const viewRoot = scoped && isInside(scoped.path, created) ? scoped.path : parent;
				const includeRoot = !scoped && roots.length > 1;
				for (const d of ancestorDirs(created, viewRoot, includeRoot)) expanded.add(d);
				expect(expanded.has(dirName(created)), `seed=${SEED} step=${step} nested create parent expanded`).toBe(true);
			} else if (op === 1) {
				// Cut or copy a non-root path
				const target = pick(dirsPool.filter((d) => roots.some((r) => isInside(r, d))));
				if (target && !holdsRoot(roots, target)) {
					clip = { path: `${target}/File.ssl`, kind: "file", cut: next() < 0.5 };
				}
			} else if (op === 2) {
				// Drag-drop moveInto (B2 + B6 trailing separator)
				const from = "/w/app/src/";
				const to = "/w/app/archive/src";
				if (roots.includes("/w/app")) {
					expanded = new Set(retarget(expanded, from, to));
					if (clip !== null) {
						const currentClip: Clip = clip;
						clip = { ...currentClip, path: retarget([currentClip.path], from, to)[0]! };
					}
					if (scoped !== null && isInside("/w/app/src", scoped.path)) {
						const currentScoped: { path: string; label?: string } = scoped;
						scoped = { ...currentScoped, path: retarget([currentScoped.path], from, to)[0]! };
					}
					for (const p of expanded) expect(p, `seed=${SEED} step=${step}`).not.toMatch(/archive\/src[^/]/);
					if (clip) expect(clip.path, `seed=${SEED} step=${step}`).not.toMatch(/archive\/src[^/]/);
				}
			} else if (op === 3) {
				// Trash removes from expanded, clip, and scoped
				const victim = "/w/app/archive";
				expanded = new Set(without(expanded, victim));
				if (clip && !without([clip.path], victim).length) clip = null;
				if (scoped && !without([scoped.path], victim).length) scoped = null;
			} else if (op === 4) {
				// Scope into ticket bundle folder (REQ-12)
				if (roots.includes("/w/app")) {
					scoped = { path: "/w/app/docs/tickets/T-1", label: "T-1" };
				}
			} else if (op === 5) {
				// Add or remove secondary root (B3 + D3) using real reconcileExplorerWorkspace
				if (roots.includes("/w/ref")) {
					roots = roots.filter((r) => r !== "/w/ref");
					reconcileNow();
					expect([...expanded].some((p) => isInside("/w/ref", p)), `seed=${SEED} step=${step}`).toBe(false);
					expect(seenMultiRoots.has("/w/ref"), `seed=${SEED} step=${step}`).toBe(false);
					if (clip) expect(isInside("/w/ref", clip.path), `seed=${SEED} step=${step}`).toBe(false);
					// D3 & D7 invariants: bare single root must never linger in expanded and seenMultiRoots stays empty in single-root
					if (roots.length === 1) {
						expect(expanded.has(roots[0]!), `seed=${SEED} step=${step} bare single root`).toBe(false);
						expect(seenMultiRoots.size, `seed=${SEED} step=${step} single-root seenMultiRoots`).toBe(0);
					}
				} else {
					roots = [...roots, "/w/ref"];
					reconcileNow();
					expect(expanded.has("/w/app"), `seed=${SEED} step=${step} auto-expand primary on single->multi`).toBe(true);
					expect(expanded.has("/w/ref"), `seed=${SEED} step=${step} auto-expand new multi-root`).toBe(true);
				}
			} else if (op === 6) {
				// D2: Same-root multi-root <-> standalone workspace key switch
				if (wsKey === "/w/qa.ssl-workspace") {
					wsKey = "/w/app";
					roots = ["/w/app"];
				} else {
					wsKey = "/w/qa.ssl-workspace";
					roots = ["/w/app", "/w/ref"];
				}
				reconcileNow();
				expect(clip, `seed=${SEED} step=${step} clip cleared on wsKey switch`).toBeNull();
			} else if (op === 7) {
				// Collapse all (2-stage in multi-root) using real hasOpenExplorerFolders
				const openNow = hasOpenExplorerFolders(expanded, roots, scoped?.path ?? null);
				if (!scoped && roots.length > 1) {
					const rootSet = new Set(roots);
					const hasSub = [...expanded].some((p) => !rootSet.has(p));
					expanded = hasSub ? new Set(roots) : openNow ? new Set() : new Set(roots);
				} else if (openNow) {
					expanded = scoped ? new Set([...expanded].filter((p) => !isInside(scoped!.path, p))) : new Set();
				}
			} else if (op === 8) {
				// Scope-filtered folderFor (B7)
				const focusedOutside = { path: "/w/ref/lib/Util.ssl", kind: "file" as const };
				const targetRoots = scoped ? [scoped.path] : roots;
				const targetRow = targetRoots.some((r) => isInside(r, focusedOutside.path)) ? focusedOutside : null;
				const chosen = folderFor(targetRow, null, targetRoots);
				expect(targetRoots.some((r) => isInside(r, chosen)), `seed=${SEED} step=${step} B7 scope leak`).toBe(true);
			} else {
				// Unscope back to All files
				scoped = null;
			}

			// Global invariants checked after EVERY step
			for (const p of expanded) {
				expect(roots.some((r) => isInside(r, p)), `seed=${SEED} step=${step} stray expanded ${p}`).toBe(true);
			}
			if (clip) {
				expect(roots.some((r) => isInside(r, clip!.path)), `seed=${SEED} step=${step} stray clip ${clip.path}`).toBe(true);
			}
			if (scoped) {
				expect(roots.some((r) => isInside(r, scoped!.path)), `seed=${SEED} step=${step} stray scope ${scoped.path}`).toBe(true);
			}
			if (expanded.size === 0) {
				expect(hasOpenExplorerFolders(expanded, roots, scoped?.path ?? null), `seed=${SEED} step=${step} anyOpen`).toBe(false);
			}
		}
	});
});

describe("Cycle 2 Pass 1 Ratchets [REQ-04][REQ-05][REQ-07][REQ-11][REQ-12][REQ-13][REQ-15][REQ-21][REQ-22][CTR-05][CTR-13][STATE-04][STATE-05][STATE-06][ERR-05]", () => {
	test("C2-D1 [REQ-15][CTR-05][ERR-05] right-clicking an intermediate folder enclosing a nested root targets that folder (never its enclosing parent root)", () => {
		const folders = [
			{ path: "/ws/primary", name: "Primary App", primary: true },
			{ path: "/ws/primary/sub/nested-ro", name: "Nested Frozen", readOnly: true },
		];

		// Intermediate folder holding nested root: MUST plan "entry" titled "Actions for sub" targeting `sub`,
		// omitting Cut/Copy/Rename/Trash AND omitting workspace-root actions for Primary App!
		const intermediate = planExplorerMenu(
			{ name: "sub", path: "/ws/primary/sub", kind: "dir", size: 0 },
			null,
			folders,
			true,
			{ readOnly: false, canTrash: true },
		);
		expect(intermediate.kind).toBe("entry");
		if (intermediate.kind === "entry") {
			expect(intermediate.title).toBe("Actions for sub");
			expect(intermediate.home).toBe("/ws/primary/sub");
			const vals = menuValues(intermediate.entries);
			expect(vals).toContain(NEW_FILE);
			expect(vals).toContain(NEW_FOLDER);
			expect(vals).toContain(FIND_IN_FOLDER);
			expect(vals).toContain(PASTE);
			expect(vals).toContain(COPY_PATH);
			expect(vals).toContain(REVEAL_IN_FILE_MANAGER);
			expect(vals).not.toContain(CUT);
			expect(vals).not.toContain(COPY);
			expect(vals).not.toContain(RENAME);
			expect(vals).not.toContain(TRASH);
			expect(vals).not.toContain(REMOVE_FOLDER_FROM_WORKSPACE);
			expect(vals).not.toContain(TOGGLE_FOLDER_READONLY);
		}

		// Exact nested workspace root path inside parent tree: plans "rootFolder" for Nested Frozen (NOT Primary App!)
		const nestedExact = planExplorerMenu(
			{ name: "nested-ro", path: "/ws/primary/sub/nested-ro", kind: "dir", size: 0 },
			null,
			folders,
			false,
			{ readOnly: true, canTrash: true },
		);
		expect(nestedExact).toEqual({ kind: "rootFolder", folder: folders[1]! });

		// Exact top-level root path: plans "rootFolder" for Primary App
		const primaryExact = planExplorerMenu(
			{ name: "Primary App", path: "/ws/primary", kind: "dir", size: 0 },
			null,
			folders,
			false,
			{ readOnly: false, canTrash: true },
		);
		expect(primaryExact).toEqual({ kind: "rootFolder", folder: folders[0]! });

		// Scoped subfolder root: plans "entry" titled "New in sub" with home=undefined
		const scopedRoot = planExplorerMenu(
			{ name: "sub", path: "/ws/primary/sub", kind: "dir", size: 0 },
			{ path: "/ws/primary/sub", label: "sub" },
			folders,
			false,
			{ readOnly: false, canTrash: true },
		);
		expect(scopedRoot.kind).toBe("entry");
		if (scopedRoot.kind === "entry") {
			expect(scopedRoot.title).toBe("New in sub");
			expect(scopedRoot.home).toBeUndefined();
		}

		// C2-P2-1: Scoped subfolder enclosing nested workspace roots MUST still enforce CTR-05 holdsRoot!
		const scopedFolders = [
			{ path: "/ws/primary", name: "Primary App", primary: true },
			{ path: "/ws/primary/sub/nested-ro", name: "Nested Frozen", readOnly: true },
			{ path: "/ws/primary/sub/mid/nested-w", name: "Nested Writable" },
		];
		const subScope = { path: "/ws/primary/sub", label: "sub" };
		for (const protectedCase of [
			{ entry: { name: "mid", path: "/ws/primary/sub/mid", kind: "dir" as const, size: 0 }, readOnly: false },
			{ entry: { name: "nested-w", path: "/ws/primary/sub/mid/nested-w", kind: "dir" as const, size: 0 }, readOnly: false },
			{ entry: { name: "nested-ro", path: "/ws/primary/sub/nested-ro", kind: "dir" as const, size: 0 }, readOnly: true },
		]) {
			const planned = planExplorerMenu(protectedCase.entry, subScope, scopedFolders, true, {
				readOnly: protectedCase.readOnly,
				canTrash: true,
			});
			expect(planned.kind, protectedCase.entry.name).toBe("entry");
			if (planned.kind === "entry") {
				const vals = menuValues(planned.entries);
				expect(vals, `${protectedCase.entry.name} omits CUT`).not.toContain(CUT);
				expect(vals, `${protectedCase.entry.name} omits COPY`).not.toContain(COPY);
				expect(vals, `${protectedCase.entry.name} omits RENAME`).not.toContain(RENAME);
				expect(vals, `${protectedCase.entry.name} omits TRASH`).not.toContain(TRASH);
				expect(vals, `${protectedCase.entry.name} keeps COPY_PATH`).toContain(COPY_PATH);
				expect(vals, `${protectedCase.entry.name} keeps REVEAL`).toContain(REVEAL_IN_FILE_MANAGER);
			}
		}
		// Normal sibling file inside the same scope still offers Cut/Copy/Rename/Trash
		const siblingPlanned = planExplorerMenu(
			{ name: "Helper.ssl", path: "/ws/primary/sub/Helper.ssl", kind: "file", size: 12 },
			subScope,
			scopedFolders,
			false,
			{ readOnly: false, canTrash: true },
		);
		expect(siblingPlanned.kind).toBe("entry");
		if (siblingPlanned.kind === "entry") {
			const vals = menuValues(siblingPlanned.entries);
			expect(vals).toContain(CUT);
			expect(vals).toContain(COPY);
			expect(vals).toContain(RENAME);
			expect(vals).toContain(TRASH);
		}
	});

	test("C2-D2 [REQ-04] multi-root Primary-at-index-1+: explorerNewFile/Folder prefer writable Primary over index-0 secondary (default and RO fallback)", async () => {
		const created: string[] = [];
		rpcHandlers.create = (p: string) => {
			created.push(p);
		};
		rpcHandlers.read = (p: string) => ({ path: p, text: "", mtime: 100, encoding: "utf-8" });
		rpcHandlers.sizes = () => ({});
		rpcHandlers.list = () => [];

		const origAsk = explorerPrompts.ask;
		try {
			// Case 1: [SecondaryWritable (0), PrimaryWritable (1)], no focus / no active file
			setState((s) => {
				s.workspace = {
					id: "/w/p1.ssl-workspace",
					workspaceFile: "/w/p1.ssl-workspace",
					root: "/w/primary",
					name: "p1",
					folders: [
						{ path: "/w/secondary", name: "Secondary" },
						{ path: "/w/primary", name: "Primary", primary: true },
					],
				};
				s.groups = [{ tabs: [], active: null }];
				s.activeGroup = 0;
				s.messages = [];
			});
			flush();
			explorerPrompts.ask = async () => "FromPrimary.ssl";
			await explorerNewFile();
			expect(created[0]).toBe("/w/primary/FromPrimary.ssl");

			// Case 2: [RO (0), SecondaryWritable (1), PrimaryWritable (2)], active file is in RO (0) -> RO fallback prefers Primary (2)
			setState((s) => {
				s.workspace = {
					id: "/w/p2.ssl-workspace",
					workspaceFile: "/w/p2.ssl-workspace",
					root: "/w/primary",
					name: "p2",
					folders: [
						{ path: "/w/ref", name: "Ref", readOnly: true },
						{ path: "/w/secondary", name: "Secondary" },
						{ path: "/w/primary", name: "Primary", primary: true },
					],
				};
				s.groups = [{ tabs: ["/w/ref/Read.ssl"], active: "/w/ref/Read.ssl" }];
				s.activeGroup = 0;
				s.messages = [];
			});
			flush();
			explorerPrompts.ask = async () => "FallbackDir";
			await explorerNewFolder();
			expect(created[1]).toBe("/w/primary/FallbackDir");
		} finally {
			explorerPrompts.ask = origAsk;
		}
	});

	test("C2-D3 [REQ-13] Windows drive-letter casing: showInExplorer matches C:\\... workspace roots when active path uses lowercase c:\\...", () => {
		const queries: string[] = [];
		const origQS = document.querySelector;
		document.querySelector = ((sel: string) => {
			queries.push(sel);
			return {} as any;
		}) as any;
		try {
			setState((s) => {
				s.workspace = {
					root: "C:\\Work\\Proj",
					name: "Proj",
					folders: [{ path: "C:\\Work\\Proj", name: "Proj", primary: true }],
				};
				s.messages = [];
			});
			flush();
			showInExplorer("c:\\Work\\Proj\\src\\Orders.ssl");
			flush();
			// Expanded ancestors must normalize consistently and match C:\Work\Proj\src
			expect(explorerPathKey("C:\\Work\\Proj\\src")).toBe("c:\\Work\\Proj\\src");
			expect(explorerPathKey("C:/Work/Proj/src")).toBe("c:\\Work\\Proj\\src");
			expect(explorerSnapshot().expanded).toContain("c:\\Work\\Proj\\src");
			expect(queries.some((q) => q.includes("c:\\Work\\Proj\\src\\Orders.ssl"))).toBe(true);
			// folderFor must NOT treat lowercase c:\Work\Proj as strictly inside C:\Work\Proj and climb to c:\
			expect(folderFor(null, "c:\\Work\\Proj", ["C:\\Work\\Proj"])).toBe("C:\\Work\\Proj");
		} finally {
			document.querySelector = origQS;
		}
	});

	test("C2-D4 [REQ-04][REQ-12][STATE-05][STATE-06] unmounted Explorer clears stale scopedFolder/clip/expanded on workspace switch so explorerNewFile cannot escape", async () => {
		const origQS = document.querySelector;
		document.querySelector = (() => ({ querySelector: () => null })) as any;
		const origAsk = explorerPrompts.ask;
		const created: string[] = [];
		rpcHandlers.create = (p: string) => {
			created.push(p);
		};
		rpcHandlers.read = (p: string) => ({ path: p, text: "", mtime: 100, encoding: "utf-8" });
		rpcHandlers.sizes = () => ({});
		rpcHandlers.list = () => [];
		rpcHandlers.openFolder = (p: string) => ({
			id: p,
			root: p,
			name: "ws-b",
			folders: [{ path: p, name: "ws-b", primary: true }],
		});
		rpcHandlers.settings = () => ({ user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] });
		rpcHandlers.project = () => null;
		rpcHandlers.info = () => ({
			app: "test",
			host: "browser",
			lsp: { ok: false, message: "test" },
			opencode: { ok: false, message: "test" },
		});
		rpcHandlers.lspState = () => ({ state: "stopped" });
		rpcHandlers.recent = () => [];
		rpcHandlers.unsavedKept = () => [];
		rpcHandlers.debugPersistedLoad = () => ({ breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null });
		rpcHandlers.agentThreadsList = () => [];
		try {
			// Start in workspace A with Explorer UNMOUNTED and scope set to /w/ws-a/tickets/T-1
			setState((s) => {
				s.workspace = {
					id: "/w/ws-a",
					root: "/w/ws-a",
					name: "ws-a",
					folders: [{ path: "/w/ws-a", name: "ws-a", primary: true }],
				};
				s.groups = [{ tabs: [], active: null }];
				s.activeGroup = 0;
				s.dirty = {};
				s.messages = [];
			});
			flush();
			browseFolderInExplorer("/w/ws-a/tickets/T-1", "T-1");
			flush();
			expect(explorerSnapshot().scopedFolder?.path).toBe("/w/ws-a/tickets/T-1");

			// Switch to workspace B while Explorer is NOT mounted!
			await openFolder("/w/ws-b");
			flush();
			expect(explorerSnapshot().scopedFolder).toBeNull();
			expect(explorerSnapshot().expanded).toEqual([]);
			expect(explorerSnapshot().clip).toBeNull();

			// Command Palette New file… MUST create inside /w/ws-b, never inside old /w/ws-a/tickets/T-1!
			explorerPrompts.ask = async () => "Fresh.ssl";
			await explorerNewFile();
			expect(created).toEqual(["/w/ws-b/Fresh.ssl"]);
		} finally {
			explorerPrompts.ask = origAsk;
			document.querySelector = origQS;
		}
	});

	test("C2-D5 [STATE-04][STATE-06][KNOB-04] promoting Secondary to Primary inside the same saved .ssl-workspace preserves clip and collapsed roots", async () => {
		rpcHandlers.list = () => [];
		localStorage.clear();
		resetExplorerWorkspaceState();
		const wsFile = "/w/team.ssl-workspace";
		// Remember ONLY /w/alpha expanded (/w/beta deliberately collapsed)
		remember(`tree:${wsFile}`, JSON.stringify(["/w/alpha"]));

		setState((s) => {
			s.workspace = {
				id: wsFile,
				workspaceFile: wsFile,
				root: "/w/alpha",
				name: "team",
				folders: [
					{ path: "/w/alpha", name: "Alpha", primary: true },
					{ path: "/w/beta", name: "Beta" },
				],
			};
			s.groups = [{ tabs: [], active: null }];
			s.activeGroup = 0;
			s.info = null;
			s.messages = [];
		});
		flush();

		const dispose = createRoot((d) => {
			Explorer();
			return d;
		});
		try {
			flush();
			expect(explorerSnapshot().expanded).toEqual(["/w/alpha"]);
			await explorerCut({ name: "Orders.ssl", path: "/w/alpha/Orders.ssl", kind: "file", size: 10 });
			flush();
			expect(explorerSnapshot().clip?.path).toBe("/w/alpha/Orders.ssl");

			// Promote Beta to Primary inside the SAME saved .ssl-workspace (wsKey stays wsFile)
			setState((s) => {
				s.workspace = {
					id: wsFile,
					workspaceFile: wsFile,
					root: "/w/beta",
					name: "team",
					folders: [
						{ path: "/w/alpha", name: "Alpha" },
						{ path: "/w/beta", name: "Beta", primary: true },
					],
				};
			});
			flush();
			// Beta must stay collapsed AND clip must stay intact!
			expect(explorerSnapshot().expanded).toEqual(["/w/alpha"]);
			expect(explorerSnapshot().clip?.path).toBe("/w/alpha/Orders.ssl");
		} finally {
			dispose();
			resetExplorerWorkspaceState();
		}
	});

	test("C2-D6 [REQ-04][REQ-05][REQ-07][ERR-05][STATE-04][STATE-06] create/rename block nested-RO destinations & mid-prompt switches, and paste preserves newer clip", async () => {
		const created: string[] = [];
		const renamed: [string, string][] = [];
		rpcHandlers.create = (p: string) => {
			created.push(p);
		};
		rpcHandlers.rename = (from: string, to: string) => {
			renamed.push([from, to]);
		};
		rpcHandlers.sizes = () => ({});
		rpcHandlers.list = () => [];
		rpcHandlers.files = () => [];
		rpcHandlers.docs = () => [];
		rpcHandlers.linksTo = () => [];
		rpcHandlers.namesIn = () => [];

		const origAsk = explorerPrompts.ask;
		try {
			resetExplorerWorkspaceState();
			setState((s) => {
				s.workspace = {
					id: "/w/nested.ssl-workspace",
					workspaceFile: "/w/nested.ssl-workspace",
					root: "/w/app",
					name: "nested",
					folders: [
						{ path: "/w/app", name: "App", primary: true },
						{ path: "/w/app/sub/frozen", name: "Frozen", readOnly: true },
					],
				};
				s.groups = [{ tabs: [], active: null }];
				s.activeGroup = 0;
				s.messages = [];
			});
			flush();

			// 1. User tries to create "sub/frozen/Bad.ssl" from writable parent /w/app -> blocked BEFORE backend.create!
			explorerPrompts.ask = async () => "sub/frozen/Bad.ssl";
			await explorerNewFile();
			flush();
			expect(created).toEqual([]);
			expect(snapshot(state).messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

			// 2. User tries to rename "/w/app/Ok.ssl" into nested RO "sub/frozen/Ok.ssl" -> blocked BEFORE backend.rename!
			setState((s) => {
				s.messages = [];
			});
			flush();
			explorerPrompts.ask = async () => "sub/frozen/Ok.ssl";
			await renameFile("/w/app/Ok.ssl");
			flush();
			expect(renamed).toEqual([]);
			expect(snapshot(state).messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

			// 3. In-flight cut-paste: cutting a NEW file while moveInto() awaits backend.rename must NOT be clobbered!
			let releaseRename!: () => void;
			rpcHandlers.rename = (from: string, to: string) => {
				renamed.push([from, to]);
				return new Promise((resolve) => {
					releaseRename = () => resolve(undefined);
				});
			};
			await explorerCut({ name: "First.ssl", path: "/w/app/First.ssl", kind: "file", size: 10 });
			flush();
			const pasting = explorerPaste({ name: "dest", path: "/w/app/dest", kind: "dir", size: 0 });
			await Bun.sleep(10);
			// While First.ssl paste is in flight, user copies Second.ssl
			await explorerCopy({ name: "Second.ssl", path: "/w/app/Second.ssl", kind: "file", size: 10 });
			flush();
			releaseRename();
			await pasting;
			flush();
			expect(explorerSnapshot().clip).toEqual({ path: "/w/app/Second.ssl", kind: "file", cut: false });

			// 4. Workspace switches while prompt is awaiting user input -> aborts without calling backend.create!
			explorerPrompts.ask = async () => {
				setState((s) => {
					s.workspace = {
						id: "/w/other",
						root: "/w/other",
						name: "other",
						folders: [{ path: "/w/other", name: "Other", primary: true }],
					};
				});
				flush();
				return "LateFile.ssl";
			};
			await explorerNewFile();
			flush();
			expect(created).toEqual([]);
		} finally {
			explorerPrompts.ask = origAsk;
			resetExplorerWorkspaceState();
		}
	});

	test("[REQ-07] a paste takes what was copied last: in the tree, or in the system's file manager", async () => {
		const copies: [string, string, string][] = [];
		let clipboard: { path: string; kind: "file" | "dir" }[] | null = null;
		let offers: string[][] = [];
		rpcHandlers.list = (dir: string) => (dir === "/w/app/dest" ? [{ name: "Form.pdf", path: "/w/app/dest/Form.pdf", kind: "file", size: 1 }] : []);
		rpcHandlers.files = () => [];
		rpcHandlers.copy = (from: string, to: string) => void copies.push(["here", from, to]);
		rpcHandlers.copyFromClipboard = (from: string, to: string) => void copies.push(["outside", from, to]);
		rpcHandlers.filesOnClipboard = () => clipboard;
		rpcHandlers.filesToClipboard = (paths: string[]) => (offers.push(paths), (clipboard = paths.map((path) => ({ path, kind: "file" as const }))), paths);
		setState((s) => {
			s.workspace = { id: "/w/app", root: "/w/app", name: "app", folders: [{ path: "/w/app", name: "app", primary: true }] };
			s.messages = [];
		});
		flush();
		const dest = { name: "dest", path: "/w/app/dest", kind: "dir" as const, size: 0 };
		try {
			await explorerCopy({ name: "A.ssl", path: "/w/app/A.ssl", kind: "file", size: 10 });
			await explorerPaste(dest);
			expect(offers).toEqual([["/w/app/A.ssl"]]);
			expect(copies).toEqual([["here", "/w/app/A.ssl", "/w/app/dest/A.ssl"]]);

			// Since then two files were copied in File Explorer. One's name is taken: nothing is written over.
			clipboard = [{ path: "/home/lab/Form.pdf", kind: "file" }, { path: "/home/lab/Lots", kind: "dir" }];
			copies.length = 0;
			await explorerPaste(dest);
			flush();
			expect(copies).toEqual([["outside", "/home/lab/Form.pdf", "/w/app/dest/Form copy.pdf"], ["outside", "/home/lab/Lots", "/w/app/dest/Lots"]]);
			expect(snapshot(state).mentioned).toBe("Copied 2 files and folders into dest.");
		} finally {
			for (const name of ["copyFromClipboard", "filesOnClipboard", "filesToClipboard", "copy"]) delete rpcHandlers[name];
			resetExplorerWorkspaceState();
		}
	});

	test("C2-D7 [REQ-11][REQ-21][REQ-22][CTR-13][STATE-06] Solid 2.0.3 live createRoot mounts survive scopedFolder, A->A reload, [A,B]->[A,C] reset, folder removal, and RO toggle with 0 dev warnings", async () => {
		rpcHandlers.list = () => [
			{ name: "Orders.ssl", path: "/w/live/Orders.ssl", kind: "file", size: 1024 },
			{ name: "Sample.tab", path: "/w/live/Sample.tab", kind: "file", size: 256 },
		];
		rpcHandlers.settings = () => ({ user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] });
		rpcHandlers.project = () => null;
		rpcHandlers.lspState = () => ({ state: "stopped" });
		rpcHandlers.recent = () => [];
		rpcHandlers.unsavedKept = () => [];
		rpcHandlers.debugPersistedLoad = () => ({ breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null });
		rpcHandlers.agentThreadsList = () => [];
		rpcHandlers.info = () => ({
			app: "test",
			host: "browser",
			lsp: { ok: false, message: "" },
			opencode: { ok: false, message: "" },
		});
		const origWarn = console.warn;
		const origErr = console.error;
		const warns: string[] = [];
		const errs: string[] = [];
		console.warn = (...args: unknown[]) => warns.push(args.map(String).join(" "));
		console.error = (...args: unknown[]) => errs.push(args.map(String).join(" "));

		setState((s) => {
			s.workspace = {
				id: "/w/live.ssl-workspace",
				workspaceFile: "/w/live.ssl-workspace",
				root: "/w/live",
				name: "live",
				folders: [
					{ path: "/w/live-ro", name: "Ref", readOnly: true },
					{ path: "/w/live", name: "Live", primary: true },
				],
			};
			s.groups = [{ tabs: ["/w/live/Orders.ssl"], active: "/w/live/Orders.ssl" }];
			s.activeGroup = 0;
			s.dirty = { "/w/live/Orders.ssl": true };
			s.messages = [];
		});
		flush();

		const disposers: (() => void)[] = [];
		try {
			disposers.push(
				createRoot((d) => {
					Explorer();
					return d;
				}),
				createRoot((d) => {
					FileMark({ name: "Orders.ssl" });
					FileMark({ name: "Sample.tab" });
					FileMark({ name: "src", folder: { open: true } });
					DocMark({ file: { name: "DEMO-1.md", group: "tickets" } });
					return d;
				}),
			);
			const filterHandle = createRoot((d) => {
				const [val, setVal] = createSignal("");
				const tog = filterToggle(val, setVal);
				FilterBox({
					toggle: tog,
					value: val(),
					onInput: setVal,
					label: "Filter outline",
					placeholder: "Filter…",
				});
				return { val, setVal, tog, dispose: d };
			});
			disposers.push(filterHandle.dispose);
			flush();

			// Exercise reactive writes outside owned render scope (like real user events)
			filterHandle.tog.open();
			flush();
			expect(filterHandle.tog.shown()).toBe(true);
			filterHandle.setVal("Order");
			flush();
			expect(filterHandle.val()).toBe("Order");
			filterHandle.tog.clear();
			flush();
			expect(filterHandle.tog.shown()).toBe(false);

			// Exercise scopedFolder, live RO toggle, live folder removal, A -> A reload, and [A, B] -> [A, C] reset
			browseFolderInExplorer("/w/live/docs/tickets/T-1", "T-1");
			flush();
			expect(explorerSnapshot().scopedFolder?.path).toBe("/w/live/docs/tickets/T-1");
			setState((s) => {
				s.workspace = {
					id: "/w/live.ssl-workspace",
					workspaceFile: "/w/live.ssl-workspace",
					root: "/w/live",
					name: "live",
					folders: [
						{ path: "/w/live-ro", name: "Ref", readOnly: false },
						{ path: "/w/live", name: "Live", primary: true },
					],
				};
				s.treeVersion += 1;
				s.dirty = {};
			});
			flush();
			// Live secondary removal
			setState((s) => {
				s.workspace = {
					id: "/w/live.ssl-workspace",
					workspaceFile: "/w/live.ssl-workspace",
					root: "/w/live",
					name: "live",
					folders: [{ path: "/w/live", name: "Live", primary: true }],
				};
			});
			flush();
			// Same-Primary [A, B] -> [A, C] full reset & A -> A reload
			await handleRemoteWorkspaceChange(
				{
					id: "/w/live",
					root: "/w/live",
					name: "live + C",
					folders: [
						{ path: "/w/live", name: "Live", primary: true },
						{ path: "/w/live-c", name: "C" },
					],
				},
				"reset",
			);
			flush();
			await handleRemoteWorkspaceChange(
				{
					id: "/w/live",
					root: "/w/live",
					name: "live + C",
					folders: [
						{ path: "/w/live", name: "Live", primary: true },
						{ path: "/w/live-c", name: "C" },
					],
				},
				"reset",
			);
			flush();
			await Bun.sleep(20);
		} finally {
			for (const d of disposers) d();
			resetExplorerWorkspaceState();
			console.warn = origWarn;
			console.error = origErr;
		}
		const solidWarnings = [...warns, ...errs].filter((m) =>
			/STRICT_READ_UNTRACKED|PRIMITIVE_IN_EFFECT_CALLBACK|REACTIVE_WRITE_IN_OWNED_SCOPE|ReferenceError/i.test(m),
		);
		expect(solidWarnings).toEqual([]);
	});
});

describe("Cycle 3 Adversarial QA View Ratchets (C3-5..C3-10)", () => {
	test("C3-5 [REQ-04][ERR-11][CTR-02] saving an untitled buffer writes directly via backend.write without pre-creating a 0-byte orphan via backend.create", async () => {
		const createCalls: string[] = [];
		const writeCalls: { path: string; text: string }[] = [];
		rpcHandlers.create = (p: string) => {
			createCalls.push(p);
		};
		rpcHandlers.sizes = () => ({});
		rpcHandlers.write = (p: string, text: string) => {
			writeCalls.push({ path: p, text });
			if (/\.png$/i.test(p)) throw new Error(`${p} is not text: it is not written over from here.`);
			return { mtime: 500, encoding: "utf-8" };
		};

		setState((s) => {
			s.workspace = {
				id: "/w/app",
				root: "/w/app",
				name: "app",
				folders: [{ path: "/w/app", name: "app", primary: true }],
			};
			s.groups = [{ tabs: [], active: null }];
			s.activeGroup = 0;
			s.dirty = {};
			s.messages = [];
		});
		flush();

		const untitledPath = newUntitled();
		const doc = documents.get(untitledPath)!;
		doc.model.setValue(":RETURN 1;\n");
		flush();

		// Saving to a rejected image target MUST fail cleanly without calling backend.create (no 0-byte orphan!)
		const savingBad = save(untitledPath);
		await Bun.sleep(5);
		const overlay1 = currentDialogOverlay();
		expect(overlay1?.kind).toBe("dialog");
		if (overlay1) finishDialogOverlay(overlay1, { button: "OK", value: "bad.png" });
		const badSaved = await savingBad;
		expect(badSaved).toBe(false);
		expect(createCalls).toEqual([]);
		expect(writeCalls.map((w) => w.path)).toEqual(["/w/app/bad.png"]);

		// Saving to a valid .ssl target also uses backend.write directly without redundant backend.create
		const savingGood = save(untitledPath);
		await Bun.sleep(5);
		const overlay2 = currentDialogOverlay();
		expect(overlay2?.kind).toBe("dialog");
		if (overlay2) finishDialogOverlay(overlay2, { button: "OK", value: "Good.ssl" });
		const goodSaved = await savingGood;
		expect(goodSaved).toBe(true);
		expect(createCalls).toEqual([]);
		expect(writeCalls.at(-1)).toEqual({ path: "/w/app/Good.ssl", text: ":RETURN 1;\n" });
	});

	test("C3-6 [STATE-06][KNOB-04][REQ-11] reconcileExplorerWorkspace auto-expands roots on single->multi saved subfolder reuse AND [A,B]->[A,C] resets while keeping collapsed roots on reload", () => {
		// 1. Single-root A saved `tree:A = '["/w/a/src"]'` -> opening unsaved multi-root [A, B] (same key A) MUST open BOTH roots A & B!
		const singleToUnsavedMulti = reconcileExplorerWorkspace({
			root: "/w/a",
			key: "/w/a",
			roots: ["/w/a", "/w/b"],
			keeps: true,
			recalledFor: undefined,
			expanded: new Set(),
			seenMultiRoots: new Set(),
			clip: null,
			scoped: null,
			recallTree: (k) => (k === "tree:/w/a" ? JSON.stringify(["/w/a/src"]) : null),
		});
		expect(singleToUnsavedMulti.expanded.has("/w/a")).toBe(true);
		expect(singleToUnsavedMulti.expanded.has("/w/b")).toBe(true);
		expect(singleToUnsavedMulti.expanded.has("/w/a/src")).toBe(true);
		expect(hasOpenExplorerFolders(singleToUnsavedMulti.expanded, ["/w/a", "/w/b"], null)).toBe(true);
		// If all multi-root roots are collapsed, hasOpenExplorerFolders MUST be false even if an inner subfolder key remains.
		expect(hasOpenExplorerFolders(["/w/a/src"], ["/w/a", "/w/b"], null)).toBe(false);

		// 2. Same-Primary reset [A, B] -> [A, C] with persisted tree-roots:A (even if B was collapsed) auto-expands brand-new C!
		const abToAcTracked = reconcileExplorerWorkspace({
			root: "/w/a",
			key: "/w/a",
			roots: ["/w/a", "/w/c"],
			keeps: true,
			recalledFor: undefined,
			expanded: new Set(),
			seenMultiRoots: new Set(),
			clip: null,
			scoped: null,
			recallTree: (k) => {
				if (k === "tree:/w/a") return JSON.stringify(["/w/a", "/w/a/src"]);
				if (k === "tree-roots:/w/a") return JSON.stringify(["/w/a", "/w/b"]);
				return null;
			},
		});
		expect(abToAcTracked.expanded.has("/w/a")).toBe(true);
		expect(abToAcTracked.expanded.has("/w/a/src")).toBe(true);
		expect(abToAcTracked.expanded.has("/w/c")).toBe(true);

		// 3. Same-Primary reset [A, B] -> [A, C] without tree-roots:A fallback (legacy storage with pruned /w/b) auto-expands C and prunes B!
		const abToAcFallback = reconcileExplorerWorkspace({
			root: "/w/a",
			key: "/w/a",
			roots: ["/w/a", "/w/c"],
			keeps: true,
			recalledFor: undefined,
			expanded: new Set(),
			seenMultiRoots: new Set(),
			clip: null,
			scoped: null,
			recallTree: (k) => (k === "tree:/w/a" ? JSON.stringify(["/w/a", "/w/a/src", "/w/b"]) : null),
		});
		expect(abToAcFallback.expanded.has("/w/a")).toBe(true);
		expect(abToAcFallback.expanded.has("/w/c")).toBe(true);
		expect(abToAcFallback.expanded.has("/w/b")).toBe(false);

		// 4. Reloading identical [A, B] with B deliberately collapsed preserves B collapsed.
		const reloadAb = reconcileExplorerWorkspace({
			root: "/w/a",
			key: "/w/a",
			roots: ["/w/a", "/w/b"],
			keeps: true,
			recalledFor: undefined,
			expanded: new Set(),
			seenMultiRoots: new Set(),
			clip: null,
			scoped: null,
			recallTree: (k) => {
				if (k === "tree:/w/a") return JSON.stringify(["/w/a"]);
				if (k === "tree-roots:/w/a") return JSON.stringify(["/w/a", "/w/b"]);
				return null;
			},
		});
		expect(reloadAb.expanded.has("/w/a")).toBe(true);
		expect(reloadAb.expanded.has("/w/b")).toBe(false);

		// 5. persistExplorerTreeIfAllowed persists tree-roots:<key> for multi-root workspaces.
		localStorage.clear();
		expect(persistExplorerTreeIfAllowed("/w/a", ["/w/a", "/w/b"], true, "/w/a", ["/w/a", "/w/b"])).toBe(true);
		expect(recall("tree-roots:/w/a")).toBe(JSON.stringify(["/w/a", "/w/b"]));
	});

	test("C3-7 [REQ-21][STATE-06] Outline FilterBox clears and hides automatically on workspace full reset", async () => {
		rpcHandlers.list = () => [];
		rpcHandlers.openFolder = (p: string) => ({
			id: p,
			root: p,
			name: "ws-b",
			folders: [{ path: p, name: "ws-b", primary: true }],
		});
		rpcHandlers.settings = () => ({ user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] });
		rpcHandlers.project = () => null;
		rpcHandlers.info = () => ({
			app: "test",
			host: "browser",
			lsp: { ok: false, message: "" },
			opencode: { ok: false, message: "" },
		});
		rpcHandlers.lspState = () => ({ state: "stopped" });
		rpcHandlers.recent = () => [];
		rpcHandlers.unsavedKept = () => [];
		rpcHandlers.debugPersistedLoad = () => ({ breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null });
		rpcHandlers.agentThreadsList = () => [];

		setState((s) => {
			s.workspace = {
				id: "/w/ws-a",
				root: "/w/ws-a",
				name: "ws-a",
				folders: [{ path: "/w/ws-a", name: "ws-a", primary: true }],
			};
			s.groups = [{ tabs: [], active: null }];
			s.activeGroup = 0;
			s.dirty = {};
		});
		flush();

		const dispose = createRoot((d) => {
			Explorer();
			return d;
		});
		try {
			explorerOutlineFilter.toggle.open();
			explorerOutlineFilter.set("DueRules");
			flush();
			expect(explorerSnapshot().outlineFilter).toBe("DueRules");
			expect(explorerSnapshot().outlineFilterShown).toBe(true);

			await openFolder("/w/ws-b");
			flush();
			expect(explorerSnapshot().outlineFilter).toBe("");
			expect(explorerSnapshot().outlineFilterShown).toBe(false);
		} finally {
			dispose();
			resetExplorerWorkspaceState();
		}
	});

	test("C3-8 [REQ-09][REQ-05][ERR-05][STATE-06] importExternalFiles scopes project.docs to Primary, aborts on mid-drop removal/RO, and rename/move/import fire historyChanged", async () => {
		const historyEvents: string[] = [];
		const offHistory = historyChanged.listen((p) => historyEvents.push(p));
		const docxCalls: any[] = [];
		const written: string[] = [];

		const origAsk = explorerPrompts.ask;
		try {
			// 1. Dropping .docx into Secondary root uses the attachments folder of Secondary, where the settings name one
			rpcHandlers.list = () => [];
			rpcHandlers.sizes = () => ({});
			rpcHandlers.importDocxBytes = (req: any) => {
				docxCalls.push(req);
				return { path: `${req.destDir}/${req.fileName.replace(/\.docx$/i, ".md")}`, images: [`${req.destDir}/images/Spec-image1.png`], warnings: ["Left out 1 text box."] };
			};
			rpcHandlers.write = (p: string) => {
				written.push(p);
				return { mtime: 100, encoding: "utf-8" };
			};
			rpcHandlers.read = (p: string) => ({ path: p, text: "# Doc\n", mtime: 100, encoding: "utf-8" });
			rpcHandlers.rename = () => {};

			setState((s) => {
				s.workspace = {
					id: "/w/multi.ssl-workspace",
					workspaceFile: "/w/multi.ssl-workspace",
					root: "/w/primary",
					name: "multi",
					folders: [
						{ path: "/w/primary", name: "Primary", primary: true },
						{ path: "/w/secondary", name: "Secondary" },
					],
				};
				s.project = { path: "/w/primary/.ssl-studio/project.toml", docs: "custom-docs", specs: "specs", plans: "plans", tickets: "tickets", schema: "schema" } as any;
				s.settings = { ...structuredClone(DEFAULT_SETTINGS), attachmentsFolder: "media" };
				s.groups = [{ tabs: [], active: null }];
				s.activeGroup = 0;
				s.messages = [];
			});
			flush();

			const docxFile = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], "Spec.docx");
			await importExternalFiles([docxFile], "/w/secondary/notes");
			expect(docxCalls).toHaveLength(1);
			expect(docxCalls[0].attachmentsDir).toBe("/w/secondary/media");
			expect(state.messages.map((each) => each.text)).toEqual(["Imported notes/Spec.md, with 1 picture in notes/images.", "Spec.md: Left out 1 text box."]);
			expect(historyEvents).toContain("/w/secondary/notes/Spec.md");

			// 2. Dropping text file when target folder is removed mid-backend.list MUST abort before backend.write!
			written.length = 0;
			rpcHandlers.list = async () => {
				setState((s) => {
					s.workspace = {
						id: "/w/multi.ssl-workspace",
						workspaceFile: "/w/multi.ssl-workspace",
						root: "/w/primary",
						name: "multi",
						folders: [{ path: "/w/primary", name: "Primary", primary: true }],
					};
				});
				flush();
				return [];
			};
			const txtFile = new File(["hello\n"], "Late.txt");
			await importExternalFiles([txtFile], "/w/secondary/notes");
			expect(written).toEqual([]);

			// 3. Dropping text file when target folder becomes Read-Only mid-sizes check MUST abort before backend.write!
			setState((s) => {
				s.workspace = {
					id: "/w/multi.ssl-workspace",
					workspaceFile: "/w/multi.ssl-workspace",
					root: "/w/primary",
					name: "multi",
					folders: [
						{ path: "/w/primary", name: "Primary", primary: true },
						{ path: "/w/secondary", name: "Secondary" },
					],
				};
			});
			flush();
			rpcHandlers.list = () => [];
			rpcHandlers.sizes = async () => {
				setState((s) => {
					s.workspace = {
						id: "/w/multi.ssl-workspace",
						workspaceFile: "/w/multi.ssl-workspace",
						root: "/w/primary",
						name: "multi",
						folders: [
							{ path: "/w/primary", name: "Primary", primary: true },
							{ path: "/w/secondary", name: "Secondary", readOnly: true },
						],
					};
				});
				flush();
				return {};
			};
			await importExternalFiles([new File(["hello\n"], "RoRace.txt")], "/w/secondary/notes");
			expect(written).toEqual([]);

			// 4. renameFile and cut-paste moveInto fire historyChanged for both old and new paths!
			historyEvents.length = 0;
			rpcHandlers.sizes = () => ({});
			rpcHandlers.files = () => [];
			rpcHandlers.docs = () => [];
			rpcHandlers.linksTo = () => [];
			rpcHandlers.namesIn = () => [];
			rpcHandlers.search = () => [];
			explorerPrompts.ask = async () => "Renamed.ssl";
			await renameFile("/w/primary/Old.ssl");
			expect(historyEvents).toContain("/w/primary/Old.ssl");
			expect(historyEvents).toContain("/w/primary/Renamed.ssl");

			historyEvents.length = 0;
			await explorerCut({ name: "Renamed.ssl", path: "/w/primary/Renamed.ssl", kind: "file", size: 10 });
			await explorerPaste({ name: "sub", path: "/w/primary/sub", kind: "dir", size: 0 });
			expect(historyEvents).toContain("/w/primary/Renamed.ssl");
			expect(historyEvents).toContain("/w/primary/sub/Renamed.ssl");
		} finally {
			offHistory();
			explorerPrompts.ask = origAsk;
			resetExplorerWorkspaceState();
		}
	});

	test("C3-9 [STATE-06][REQ-15][REQ-04][REQ-05] entryMenu, OPEN_GOVERNING_DOC quickPick, and post-RPC continuations abort on mid-flight workspace switch or folder removal", async () => {
		const origMenu = explorerPrompts.chooseFromMenu;
		const origQuickPick = explorerPrompts.quickPick;
		const origAsk = explorerPrompts.ask;
		const readCalls: string[] = [];
		const createCalls: string[] = [];
		rpcHandlers.read = (p: string) => {
			readCalls.push(p);
			return { path: p, text: "", mtime: 100, encoding: "utf-8" };
		};
		rpcHandlers.list = () => [];
		rpcHandlers.sizes = () => ({});
		rpcHandlers.files = () => [];
		rpcHandlers.linksTo = () => [];
		rpcHandlers.namesIn = () => [];
		rpcHandlers.settings = () => ({ user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] });
		rpcHandlers.project = () => null;
		rpcHandlers.lspState = () => ({ state: "stopped" });
		rpcHandlers.recent = () => [];
		rpcHandlers.unsavedKept = () => [];
		rpcHandlers.debugPersistedLoad = () => ({ breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null });
		rpcHandlers.agentThreadsList = () => [];
		rpcHandlers.info = () => ({
			app: "test",
			host: "browser",
			lsp: { ok: false, message: "" },
			opencode: { ok: false, message: "" },
		});

		try {
			resetExplorerWorkspaceState();
			setState((s) => {
				s.workspace = {
					id: "/w/ws-1.ssl-workspace",
					workspaceFile: "/w/ws-1.ssl-workspace",
					root: "/w/a",
					name: "ws-1",
					folders: [
						{ path: "/w/a", name: "A", primary: true },
						{ path: "/w/b", name: "B" },
					],
				};
				s.groups = [{ tabs: [], active: null }];
				s.activeGroup = 0;
				s.messages = [];
			});
			flush();

			// 1. entryMenu aborts when secondary folder is removed while chooseFromMenu is open
			explorerPrompts.chooseFromMenu = async () => {
				setState((s) => {
					s.workspace = {
						id: "/w/ws-1.ssl-workspace",
						workspaceFile: "/w/ws-1.ssl-workspace",
						root: "/w/a",
						name: "ws-1",
						folders: [{ path: "/w/a", name: "A", primary: true }],
					};
				});
				flush();
				return OPEN;
			};
			await openExplorerEntryMenu({ name: "FromB.ssl", path: "/w/b/FromB.ssl", kind: "file", size: 10 });
			expect(readCalls).toEqual([]);

			// 2. OPEN_GOVERNING_DOC aborts when workspace resets while quickPick is awaiting user selection
			rpcHandlers.docs = () => [
				{ path: "/w/a/docs/specs/S1.md", name: "S1.md", group: "specs", exists: true, targets: ["src/Orders.ssl"] },
				{ path: "/w/a/docs/specs/S2.md", name: "S2.md", group: "specs", exists: true, targets: ["src/Orders.ssl"] },
			];
			const disposeProj = createRoot((d) => {
				useProject();
				return d;
			});
			try {
				setState((s) => {
					s.treeVersion += 1;
				});
				flush();
				await Bun.sleep(210);

				explorerPrompts.chooseFromMenu = async () => OPEN_GOVERNING_DOC;
				explorerPrompts.quickPick = async (opts: any) => {
					await handleRemoteWorkspaceChange(
						{
							id: "/w/other",
							root: "/w/other",
							name: "other",
							folders: [{ path: "/w/other", name: "Other", primary: true }],
						},
						"reset",
					);
					flush();
					return opts.items[0]?.value ?? null;
				};
				await openExplorerEntryMenu({ name: "Orders.ssl", path: "/w/a/src/Orders.ssl", kind: "file", size: 10 });
				expect(readCalls).toEqual([]);
			} finally {
				disposeProj();
			}

			// 3. Post-RPC continuation in create() aborts without expanding/opening if secondary folder was removed mid-RPC
			setState((s) => {
				s.workspace = {
					id: "/w/ws-2.ssl-workspace",
					workspaceFile: "/w/ws-2.ssl-workspace",
					root: "/w/a",
					name: "ws-2",
					folders: [
						{ path: "/w/a", name: "A", primary: true },
						{ path: "/w/b", name: "B" },
					],
				};
				s.groups = [{ tabs: ["/w/b/Existing.ssl"], active: "/w/b/Existing.ssl" }];
			});
			flush();
			resetExplorerWorkspaceState();
			rpcHandlers.create = async (p: string) => {
				createCalls.push(p);
				setState((s) => {
					s.workspace = {
						id: "/w/ws-2.ssl-workspace",
						workspaceFile: "/w/ws-2.ssl-workspace",
						root: "/w/a",
						name: "ws-2",
						folders: [{ path: "/w/a", name: "A", primary: true }],
					};
				});
				flush();
			};
			explorerPrompts.ask = async () => "sub/CreatedInB.ssl";
			await explorerNewFile();
			expect(createCalls).toEqual(["/w/b/sub/CreatedInB.ssl"]);
			expect(readCalls).toEqual([]);
			expect(explorerSnapshot().expanded.some((p) => p.startsWith("/w/b"))).toBe(false);
		} finally {
			explorerPrompts.chooseFromMenu = origMenu;
			explorerPrompts.quickPick = origQuickPick;
			explorerPrompts.ask = origAsk;
			resetExplorerWorkspaceState();
		}
	});

	test("C3-10 [STATE-02][REQ-01] useListing resets loadedPath on collapse so re-expanding fetches immediately (0ms)", async () => {
		let listCalls = 0;
		rpcHandlers.list = () => {
			listCalls++;
			return [{ name: "Item.ssl", path: "/w/dir/Item.ssl", kind: "file", size: 10 }];
		};

		const [key, setKey] = createSignal<readonly [string, number] | false>(["/w/dir", 0]);
		const dispose = createRoot((d) => {
			useListing(key);
			return d;
		});
		try {
			flush();
			await Bun.sleep(10);
			expect(listCalls).toBe(1);

			// Collapse (falsy key) then re-expand the same folder -> MUST load immediately (0ms, well below 50ms debounce)
			setKey(false);
			flush();
			setKey(["/w/dir", 0]);
			flush();
			await Bun.sleep(10);
			expect(listCalls).toBe(2);
		} finally {
			dispose();
		}
	});

	test("F-12 [REQ-06][CTR-05] nestedRepoTrashWarning names the repo itself, up to 3 nested repos (+N more), ignores foreign paths, and flags an incomplete scan", () => {
		expect(nestedRepoTrashWarning("/w/app/plain", [], "/w/app")).toBe("");
		expect(nestedRepoTrashWarning("/w/app/self", ["/w/app/self"], "/w/app")).toBe(
			" Warning: self is a Git repository of its own (.git); its history goes to the trash with it.",
		);
		expect(nestedRepoTrashWarning("/w/app/vendor", ["/w/app/vendor/sub"], "/w/app")).toBe(
			" Warning: contains a nested Git repository (vendor/sub/.git); its history goes to the trash with it.",
		);
		const five = ["a", "b", "c", "d", "e"].map((n) => `/w/app/vendor/${n}`);
		expect(nestedRepoTrashWarning("/w/app/vendor", five, "/w/app")).toBe(
			" Warning: contains 5 nested Git repositories (vendor/a/.git, vendor/b/.git, vendor/c/.git and 2 more); their history goes to the trash with it.",
		);
		// Paths that are not the entry or below it (sibling-prefix, outside) never appear in the dialog.
		expect(nestedRepoTrashWarning("/w/app/vendor", ["/w/app/vendor-old/x", "/elsewhere/repo"], "/w/app")).toBe("");
		// A bounded scan that stopped early says so instead of implying an all-clear.
		expect(nestedRepoTrashWarning("/w/app/huge", [], "/w/app", true)).toBe(
			" Note: the check for nested Git repositories could not look through the whole folder, so it may hold some.",
		);
		expect(nestedRepoTrashWarning("/w/app/huge", ["/w/app/huge/r"], "/w/app", true)).toContain(
			"(huge/r/.git); its history goes to the trash with it. The check could not look through the whole folder, so there may be more.",
		);
	});

	test("F-12 [REQ-06][STATE-09][ERR-10] desktop Explorer folder trash names nested repos in the danger dialog, trashes only after confirmation, and never scans files", async () => {
		const origChoose = explorerPrompts.choose;
		const origCanTrash = explorerHost.canTrash;
		const asked: { title: string; buttons: string[]; danger?: string }[] = [];
		const scanned: string[] = [];
		const trashed: string[] = [];
		let answer: string | null = TRASH;
		let scanResult: unknown = { repos: ["/w/app/vendor/subrepo", "/w/app/vendor/deep/worktree"], truncated: false };
		rpcHandlers.linksTo = () => [];
		rpcHandlers.namesIn = () => [];
		rpcHandlers.docs = () => [];
		rpcHandlers.files = () => [];
		rpcHandlers.sizes = () => ({});
		rpcHandlers.nestedRepos = (p: string) => {
			scanned.push(p);
			if (scanResult instanceof Error) throw scanResult;
			return scanResult;
		};
		rpcHandlers.trash = (p: string) => void trashed.push(p);
		explorerHost.canTrash = () => true;
		explorerPrompts.choose = (async (title: string, buttons: string[], options: { danger?: string } = {}) => {
			asked.push({ title, buttons, danger: options.danger });
			return answer;
		}) as typeof explorerPrompts.choose;
		try {
			resetExplorerWorkspaceState();
			setState((s) => {
				s.workspace = { root: "/w/app", name: "app", folders: [{ path: "/w/app", name: "app", primary: true }] };
				s.groups = [{ tabs: [], active: null }];
				s.activeGroup = 0;
				s.messages = [];
			});
			flush();
			const vendor = { name: "vendor", path: "/w/app/vendor", kind: "dir" as const, size: 0 };

			// Cancel: the dialog named both nested repos with a danger button, and nothing was trashed.
			answer = null;
			await trashEntry(vendor);
			expect(scanned).toEqual(["/w/app/vendor"]);
			expect(asked).toHaveLength(1);
			expect(asked[0]!.buttons).toEqual([TRASH]);
			expect(asked[0]!.danger).toBe(TRASH);
			expect(asked[0]!.title).toStartWith("Move the folder vendor and everything in it to the trash?");
			expect(asked[0]!.title).toContain("2 nested Git repositories (vendor/subrepo/.git, vendor/deep/worktree/.git)");
			expect(trashed).toEqual([]);

			// Confirm: Option B still trashes intentionally after the named warning.
			answer = TRASH;
			await trashEntry(vendor);
			expect(asked[1]!.title).toContain("vendor/subrepo/.git");
			expect(trashed).toEqual(["/w/app/vendor"]);

			// A folder that IS a repository is named as such.
			scanResult = { repos: ["/w/app/library"], truncated: false };
			await trashEntry({ name: "library", path: "/w/app/library", kind: "dir", size: 0 });
			expect(asked[2]!.title).toContain("Warning: library is a Git repository of its own (.git)");

			// A failed scan never reads as an all-clear: it says the check was incomplete.
			scanResult = new Error("scan failed");
			await trashEntry({ name: "big", path: "/w/app/big", kind: "dir", size: 0 });
			expect(asked[3]!.title).toContain("could not look through the whole folder");

			// Files are never scanned and carry no repository warning.
			const before = scanned.length;
			await trashEntry({ name: "App.ssl", path: "/w/app/App.ssl", kind: "file", size: 10 });
			expect(scanned.length).toBe(before);
			expect(asked[4]!.title).toBe("Move App.ssl to the trash?");

			// A workspace switch while the scan is in flight aborts before the dialog opens (no stale confirm).
			let release!: () => void;
			scanResult = { repos: ["/w/app/slow/r"], truncated: false };
			rpcHandlers.nestedRepos = (p: string) =>
				new Promise((done) => {
					scanned.push(p);
					release = () => done(scanResult);
				});
			const askedBefore = asked.length;
			const trashedBefore = trashed.length;
			const pending = trashEntry({ name: "slow", path: "/w/app/slow", kind: "dir", size: 0 });
			await Bun.sleep(5);
			setState((s) => {
				s.workspace = { root: "/w/other", name: "other", folders: [{ path: "/w/other", name: "other", primary: true }] };
			});
			flush();
			release();
			await pending;
			expect(asked.length).toBe(askedBefore);
			expect(trashed.length).toBe(trashedBefore);
		} finally {
			explorerPrompts.choose = origChoose;
			explorerHost.canTrash = origCanTrash;
			delete rpcHandlers.nestedRepos;
			resetExplorerWorkspaceState();
		}
	});
});
