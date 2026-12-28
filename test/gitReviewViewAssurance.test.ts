// Spec-derived deterministic view-layer, ReviewView, StatusBar, gitMarks,
// Git panel, command-flow, and 27-theme WCAG AA contrast assurance tests for
// Source Control & Review (docs/features/source-control-and-review.md).
import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { withBrowse } from "./browseStandIn";
import DOMPurify from "dompurify";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRoot, createSignal, flush, snapshot } from "solid-js";
import type { GitStatus } from "../src/shared/gitStatus";
import { DEFAULT_SETTINGS, type BackendEvents, type Workspace, type WorkspaceGitRepo } from "../src/shared/protocol";
import { contrast, TEXT } from "../src/shared/contrast";
import { allOklchThemes } from "../src/shared/oklchTheme";
import { DialogQueue, type DialogOverlay } from "../src/view/dialogQueue";
import { diffCsvTables, shouldCloseComparisonOnEscape } from "../src/view/editor/reviewFlow";
import { folderRowMenuEntries, folderTrailInRepo, pruneRepoDrafts, relPathInRepo } from "../src/view/panels/gitTree";
import dark from "../src/view/themes/studio-dark.json";
import light from "../src/view/themes/studio-light.json";
import { withEdits } from "./withEdits";

// --- 3-OS CI isolated browser, DOM & Monaco shims (capture ALL originals BEFORE mutating) ---
const GLOBAL_KEYS = [
	"localStorage",
	"window",
	"document",
	"self",
	"location",
	"Element",
	"HTMLElement",
	"getComputedStyle",
	"requestAnimationFrame",
	"cancelAnimationFrame",
	"ResizeObserver",
] as const;
const savedGlobals: [string, boolean, unknown][] = GLOBAL_KEYS.map((k) => [k, k in globalThis, (globalThis as any)[k]]);

const memStorage = new Map<string, string>();
const winListeners = new Map<string, Set<(...args: any[]) => void>>();

class MockElement {
	tagName: string;
	className: string;
	attrs: Record<string, string>;
	children: MockElement[] = [];
	parentElement: MockElement | null = null;
	style: Record<string, any> = { setProperty() {}, getPropertyValue: () => "" };
	dataset: Record<string, string> = {};
	isConnected = true;
	disabled = false;
	tabIndex = 0;
	focused = false;
	visible = true;
	scrollLeft = 0;
	scrollTop = 0;
	scrollWidth = 600;
	scrollHeight = 400;
	clientWidth = 600;
	clientHeight = 400;
	offsetTop = 0;
	offsetHeight = 24;

	constructor(tag = "div", cls = "", attrs: Record<string, string> = {}) {
		this.tagName = tag.toUpperCase();
		this.className = cls;
		this.attrs = { ...attrs };
	}
	get classList() {
		const parts = () => this.className.split(/\s+/).filter(Boolean);
		return { contains: (c: string) => parts().includes(c) };
	}
	appendChild(child: MockElement) {
		child.parentElement = this;
		this.children.push(child);
		return child;
	}
	getAttribute(name: string) {
		return this.attrs[name] ?? null;
	}
	hasAttribute(name: string) {
		return name in this.attrs;
	}
	setAttribute(name: string, val: string) {
		this.attrs[name] = val;
	}
	matches(selector: string): boolean {
		return selector.split(",").some((raw) => {
			let s = raw.trim();
			if (!s) return false;
			if (s.includes(":not([disabled])")) {
				if (this.disabled || this.hasAttribute("disabled")) return false;
				s = s.replace(/:not\(\[disabled\]\)/g, "");
			}
			if (s.includes(':not([tabindex="-1"])')) {
				if (this.getAttribute("tabindex") === "-1") return false;
				s = s.replace(/:not\(\[tabindex="-1"\]\)/g, "");
			}
			if (s.includes("[href]")) {
				if (!this.hasAttribute("href")) return false;
				s = s.replace(/\[href\]/g, "");
			}
			if (s.includes("[inert]")) {
				if (!(this as any).inert && !this.hasAttribute("inert")) return false;
				s = s.replace(/\[inert\]/g, "");
			}
			for (const attr of [...s.matchAll(/\[([a-z0-9-]+)(?:="([^"]*)")?\]/gi)]) {
				const k = attr[1]!;
				const v = attr[2];
				if (v !== undefined) {
					if (this.getAttribute(k) !== v) return false;
				} else if (!this.hasAttribute(k)) return false;
			}
			s = s.replace(/\[[^\]]+\]/g, "");
			const classes = [...s.matchAll(/\.([a-z0-9_-]+)/gi)].map((m) => m[1]!);
			for (const c of classes) {
				if (!this.classList.contains(c)) return false;
			}
			const tag = s.replace(/\.[a-z0-9_-]+/gi, "").trim();
			if (tag && this.tagName !== tag.toUpperCase()) return false;
			return true;
		});
	}
	closest(selector: string): MockElement | null {
		let cur: MockElement | null = this;
		while (cur) {
			if (cur.matches(selector)) return cur;
			cur = cur.parentElement;
		}
		return null;
	}
	contains(node: any): boolean {
		let cur = node as MockElement | null;
		while (cur) {
			if (cur === this) return true;
			cur = cur.parentElement ?? null;
		}
		return false;
	}
	querySelectorAll(selector: string): MockElement[] {
		const branches = selector
			.split(",")
			.map((b) => b.trim().split(/\s+/).filter(Boolean))
			.filter((p) => p.length > 0);
		const results: MockElement[] = [];
		const matchChain = (el: MockElement, parts: string[], idx: number): boolean => {
			if (!el.matches(parts[idx]!)) return false;
			if (idx === 0) return true;
			let anc = el.parentElement;
			while (anc) {
				if (matchChain(anc, parts, idx - 1)) return true;
				anc = anc.parentElement;
			}
			return false;
		};
		const walk = (node: MockElement) => {
			for (const child of node.children) {
				if (branches.some((parts) => matchChain(child, parts, parts.length - 1))) results.push(child);
				walk(child);
			}
		};
		walk(this);
		return results;
	}
	querySelector(selector: string): MockElement | null {
		return this.querySelectorAll(selector)[0] ?? null;
	}
	getBoundingClientRect() {
		return this.visible
			? { left: 0, top: 0, right: 120, bottom: 28, width: 120, height: 28 }
			: { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
	}
	focus() {
		this.focused = true;
		(globalThis as any).document.activeElement = this;
	}
	scrollIntoView() {}
	addEventListener() {}
	removeEventListener() {}
}

const mockBody = new MockElement("body");
(globalThis as any).Element = MockElement;
(globalThis as any).HTMLElement = MockElement;
(globalThis as any).localStorage = {
	getItem: (k: string) => (memStorage.has(k) ? memStorage.get(k)! : null),
	setItem: (k: string, v: string) => void memStorage.set(k, String(v)),
	removeItem: (k: string) => void memStorage.delete(k),
	clear: () => memStorage.clear(),
};
(globalThis as any).window = {
	Error,
	Map,
	Set,
	innerWidth: 1280,
	innerHeight: 900,
	addEventListener(type: string, fn: (...args: any[]) => void) {
		let set = winListeners.get(type);
		if (!set) {
			set = new Set();
			winListeners.set(type, set);
		}
		set.add(fn);
	},
	removeEventListener(type: string, fn: (...args: any[]) => void) {
		winListeners.get(type)?.delete(fn);
	},
	location: { protocol: "http:", host: "127.0.0.1:0", href: "http://127.0.0.1:0/" },
	matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
	open: () => null,
};
(globalThis as any).document = {
	body: mockBody,
	documentElement: new MockElement("html"),
	activeElement: mockBody,
	createElement: (tag = "div") => new MockElement(tag),
	querySelector: () => null,
	querySelectorAll: () => [],
	addEventListener() {},
	removeEventListener() {},
};
(globalThis as any).self = globalThis;
(globalThis as any).getComputedStyle = () => ({ display: "block", visibility: "visible", getPropertyValue: () => "" });
(globalThis as any).requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0) as unknown as number;
(globalThis as any).cancelAnimationFrame = (id: number) => clearTimeout(id);
(globalThis as any).ResizeObserver = class {
	observe() {}
	disconnect() {}
};

function dispatchWindowEvent(type: string, event: Record<string, any>) {
	for (const fn of [...(winListeners.get(type) ?? [])]) fn(event);
}

class MockRange {
	constructor(
		public startLineNumber: number,
		public startColumn: number,
		public endLineNumber: number,
		public endColumn: number,
	) {}
	getStartPosition() {
		return { lineNumber: this.startLineNumber, column: this.startColumn };
	}
	getEndPosition() {
		return { lineNumber: this.endLineNumber, column: this.endColumn };
	}
	static fromPositions(a: { lineNumber: number; column: number }, b: { lineNumber: number; column: number }) {
		return new MockRange(a.lineNumber, a.column, b.lineNumber, b.column);
	}
}

class MockUri {
	readonly scheme: string;
	readonly path: string;
	readonly fsPath: string;
	constructor(scheme: string, path: string) {
		this.scheme = scheme;
		this.path = path;
		this.fsPath = path;
	}
	toString() {
		return this.scheme === "file" ? `file://${encodeURI(this.path)}` : `${this.scheme}:${this.path}`;
	}
	static file(p: string) {
		return new MockUri("file", p.replace(/\\/g, "/"));
	}
	static parse(raw: string) {
		if (raw.startsWith("file://")) return new MockUri("file", decodeURI(raw.slice("file://".length)));
		const idx = raw.indexOf(":");
		return idx >= 0 ? new MockUri(raw.slice(0, idx), raw.slice(idx + 1)) : new MockUri("file", raw);
	}
	static from(parts: { scheme: string; path?: string }) {
		return new MockUri(parts.scheme, parts.path ?? "/");
	}
}

const mockModels = new Map<string, any>();
let syntheticModelId = 0;
const diffEditorOptionsLog: Record<string, any>[] = [];
function createMockModel(text: string, language: string, uri?: MockUri) {
	const modelUri = uri ?? new MockUri("inmemory", `/model-${++syntheticModelId}`);
	let value = text;
	let version = 1;
	let disposed = false;
	let eol = text.includes("\r\n") ? "\r\n" : "\n";
	const listeners: (() => void)[] = [];
	const model = {
		uri: modelUri,
		getValueLength: () => model.getValue().length,
		validatePosition: (at: unknown) => at,
		getValue: () => value,
		setValue: (next: string) => {
			value = next;
			version++;
			for (const l of listeners) l();
		},
		getLanguageId: () => language,
		getVersionId: () => version,
		getAlternativeVersionId: () => version,
		getEOL: () => eol,
		getEndOfLineSequence: () => (eol === "\r\n" ? 1 : 0),
		setEOL: (seq: number) => {
			eol = seq === 1 ? "\r\n" : "\n";
		},
		getLineCount: () => value.split(/\r?\n/).length,
		getLinesContent: () => value.split(/\r?\n/),
		getLineContent: (line: number) => value.split(/\r?\n/)[line - 1] ?? "",
		getLineMaxColumn: (line: number) => (value.split(/\r?\n/)[line - 1]?.length ?? 0) + 1,
		getFullModelRange: () => new MockRange(1, 1, value.split(/\r?\n/).length, 1000),
		getPositionAt: (offset: number) => {
			const before = value.slice(0, offset).split("\n");
			return { lineNumber: before.length, column: (before.at(-1)?.length ?? 0) + 1 };
		},
		pushStackElement: () => {},
		pushEditOperations: (_sel: any, edits: Parameters<typeof withEdits>[1]) => {
			if (edits.length) {
				value = withEdits(value, edits);
				version++;
				for (const l of listeners) l();
			}
			return null;
		},
		onDidChangeContent: (fn: () => void) => {
			listeners.push(fn);
			return { dispose: () => {} };
		},
		getOptions: () => ({ insertSpaces: false, tabSize: 4 }),
		onDidChangeOptions: () => ({ dispose: () => {} }),
		onWillDispose: () => ({ dispose: () => {} }),
		detectIndentation: () => {},
		deltaDecorations: (_gone: string[], drawn: unknown[]) => drawn.map((_, at) => `place ${at}`),
		isDisposed: () => disposed,
		dispose: () => {
			disposed = true;
			mockModels.delete(modelUri.toString());
		},
	};
	mockModels.set(modelUri.toString(), model);
	return model;
}

const codeEditorFocusCalls: number[] = [];
function createMockCodeEditor() {
	let model: any = null;
	return noopProxy({
		getModel: () => model,
		setModel: (m: any) => {
			model = m;
		},
		focus: () => {
			codeEditorFocusCalls.push(1);
		},
		hasTextFocus: () => false,
		updateOptions: () => {},
		layout: () => {},
		dispose: () => {},
		saveViewState: () => null,
		restoreViewState: () => {},
		getPosition: () => ({ lineNumber: 1, column: 1 }),
		setPosition: () => {},
		revealPositionInCenter: () => {},
		revealRangeInCenter: () => {},
		createContextKey: () => ({ set() {}, reset() {}, get: () => true }),
		addCommand: () => "",
		getDomNode: () => null,
		getOption: () => 0,
		createDecorationsCollection: () => ({ set() {}, clear() {} }),
	});
}

/** What a comparison shows as changed, as the test sets it, where its cursor is, and who is told when that was worked out. */
const shownDiff = { changes: [] as { originalStartLineNumber: number; originalEndLineNumber: number; modifiedStartLineNumber: number; modifiedEndLineNumber: number }[], line: 1, told: new Set<() => void>() };

function createMockSideEditor() {
	let model: any = null;
	return noopProxy({
		hasTextFocus: () => false,
		getSelection: () => ({ isEmpty: () => true, startLineNumber: shownDiff.line, endLineNumber: shownDiff.line, endColumn: 1 }),
		getPosition: () => ({ lineNumber: shownDiff.line, column: 1 }),
		setPosition: ({ lineNumber }: { lineNumber: number }) => void (shownDiff.line = lineNumber),
		getModel: () => model,
		setModel: (m: any) => {
			model = m;
		},
		focus: () => {},
		createContextKey: () => ({ set() {}, reset() {}, get: () => true }),
		onDidChangeModel: () => ({ dispose() {} }),
		onDidChangeModelContent: () => ({ dispose() {} }),
		onMouseMove: () => ({ dispose() {} }),
		onMouseLeave: () => ({ dispose() {} }),
		getDomNode: () => null,
		createDecorationsCollection: () => ({ set() {}, clear() {} }),
	});
}

function createMockDiffEditor(_host: any, initialOpts: Record<string, any> = {}) {
	diffEditorOptionsLog.push({ ...initialOpts });
	const origSide = createMockSideEditor();
	const modSide = createMockSideEditor();
	return {
		getModel: () => (origSide.getModel() ? { original: origSide.getModel(), modified: modSide.getModel() } : null),
		setModel: (pair: { original: any; modified: any } | null) => {
			origSide.setModel(pair?.original ?? null);
			modSide.setModel(pair?.modified ?? null);
		},
		getOriginalEditor: () => origSide,
		getModifiedEditor: () => modSide,
		onDidUpdateDiff: (run: () => void) => (shownDiff.told.add(run), { dispose: () => void shownDiff.told.delete(run) }),
		getLineChanges: () => shownDiff.changes,
		updateOptions: (opts: Record<string, any>) => {
			diffEditorOptionsLog.push({ ...opts });
		},
		layout: () => {},
		dispose: () => {},
	};
}

const noopProxy = (extra: Record<string, any> = {}) =>
	new Proxy(extra, { get: (target, prop) => (prop in target ? target[prop as any] : () => ({ dispose() {} })) });

/** Who offers words over the lines of a file, and of which kind of file. */
const lensProviders: [string, any][] = [];

mock.module("monaco-editor/editor/editor.api", () => ({
	Range: MockRange,
	Selection: MockRange,
	Emitter: class {
		told = new Set<(what: unknown) => void>();
		event = (run: (what: unknown) => void) => (this.told.add(run), { dispose: () => void this.told.delete(run) });
		fire(what: unknown) {
			for (const run of [...this.told]) run(what);
		}
		dispose() {
			this.told.clear();
		}
	},
	Uri: MockUri,
	MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
	KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512 },
	KeyCode: {},
	languages: noopProxy({ getLanguages: () => [], registerCodeLensProvider: (language: string, provider: any) => (lensProviders.push([language, provider]), { dispose() {} }) }),
	editor: noopProxy({
		EndOfLineSequence: { LF: 0, CRLF: 1 },
		OverviewRulerLane: { Left: 1, Center: 2, Right: 4, Full: 7 },
		getEditors: () => [],
		ScrollType: { Immediate: 1 },
		createModel: (text: string, language: string, uri?: MockUri) => createMockModel(text, language, uri),
		createDiffEditor: (host: any, opts?: Record<string, any>) => createMockDiffEditor(host, opts),
		create: (_host: any, _opts?: Record<string, any>) => createMockCodeEditor(),
		getModels: () => [...mockModels.values()],
		getModel: (uri: MockUri) => mockModels.get(uri.toString()) ?? null,
		setModelLanguage: () => {},
		setModelMarkers: () => {},
		getModelMarkers: () => [],
	}),
}));
mock.module("monaco-editor/features/register.all", () => ({}));
mock.module("monaco-editor/editor/contrib/semanticTokens/browser/documentSemanticTokens", () => ({}));
mock.module("monaco-editor/editor/editor.worker?worker", () => ({ default: class {} }));
mock.module(`${resolve(import.meta.dir, "../src/view/editor/markdownLive.worker.ts")}?worker`, () => ({ default: class {} }));

// Full DialogQueue.unified export isolation so alphabetical LC_ALL=C CI order never poisons downstream view tests (C3-11).
const [gitDialogOverlay, setGitDialogOverlay] = createSignal<DialogOverlay | null>(null);
const gitDialogQueue = DialogQueue.unified(setGitDialogOverlay);
let askHandler: ((prompt: string, initial?: string) => Promise<string | null> | string | null) | null = () => null;
let chooseHandler: ((prompt: string, options?: string[], opts?: any) => Promise<string | null> | string | null) | null = () => null;
let quickPickHandler: ((options: any) => Promise<any> | any) | null = () => null;
mock.module(resolve(import.meta.dir, "../src/view/dialogs.tsx"), () => withBrowse({
	currentDialogOverlay: () => gitDialogOverlay(),
	finishDialogOverlay: (overlay: DialogOverlay, value: any) => gitDialogQueue.finishOverlay(overlay, value),
	ask: async (prompt: string, initial = "", options?: { secret?: boolean }) =>
		askHandler ? askHandler(prompt, initial) : gitDialogQueue.ask(prompt, initial, options),
	choose: async (prompt: string, options: string[] = [], opts: any = {}) =>
		chooseHandler ? chooseHandler(prompt, options, opts) : gitDialogQueue.choose(prompt, options, opts),
	quickPick: async (options: any) =>
		quickPickHandler ? quickPickHandler(options) : options?.canPickMany ? gitDialogQueue.quickPickMany(options) : gitDialogQueue.quickPick(options),
	quickPickMany: async (options: any) => gitDialogQueue.quickPickMany(options),
	browseWorkspaceFile: async (options: any) => gitDialogQueue.browseWorkspaceFile({ ...options, exclude: new Set(options?.exclude ?? []) }),
	Dialogs: () => null,
	FileBrowserModal: () => null,
}));

const readSrc = (rel: string) => readFileSync(resolve(import.meta.dir, "..", rel), "utf8").replace(/\r\n/g, "\n");

/** Captures Solid 2.0.3 dev runtime diagnostics during live createRoot mounts. */
async function captureSolidDiagnostics(fn: () => Promise<void> | void): Promise<string[]> {
	const found: string[] = [];
	const origWarn = console.warn;
	const origErr = console.error;
	const check = (args: unknown[]) => {
		const msg = args.map(String).join(" ");
		if (
			msg.includes("STRICT_READ_UNTRACKED") ||
			msg.includes("PRIMITIVE_IN_EFFECT_CALLBACK") ||
			msg.includes("REACTIVE_WRITE_IN_OWNED_SCOPE") ||
			msg.includes("ReferenceError") ||
			msg.includes("TypeError")
		) {
			found.push(msg);
		}
	};
	console.warn = (...args: unknown[]) => {
		check(args);
	};
	console.error = (...args: unknown[]) => {
		check(args);
	};
	try {
		await fn();
	} finally {
		console.warn = origWarn;
		console.error = origErr;
	}
	return found;
}

/** How many turns of the loop have gone since the view last asked its backend something or was answered. */
let quiet = 0;
/** Waits, and then for as long as questions and answers still go to and fro: on a busy computer a time alone is too short. */
async function rest(ms: number) {
	await Bun.sleep(ms);
	for (quiet = 0; quiet < 4; quiet++) await Bun.sleep(1);
}

async function withMockBackendWs<T>(
	handler: (method: string, args: unknown[]) => unknown | Promise<unknown>,
	fn: (ctx: { push: <K extends keyof BackendEvents>(event: K, payload: BackendEvents[K]) => void }) => Promise<T>,
): Promise<T> {
	const clients = new Set<any>();
	const server = Bun.serve({
		port: 0,
		fetch(req, srv) {
			if (srv.upgrade(req)) return undefined;
			return new Response("ok");
		},
		websocket: {
			open(ws) {
				clients.add(ws);
			},
			close(ws) {
				clients.delete(ws);
			},
			async message(ws, raw) {
				const call = JSON.parse(String(raw)) as { id: number; method: string; args: unknown[] };
				quiet = 0;
				try {
					const result = await handler(call.method, call.args);
					quiet = 0;
					ws.send(JSON.stringify({ id: call.id, result }));
				} catch (err: any) {
					ws.send(JSON.stringify({ id: call.id, error: String(err?.message ?? err) }));
				}
			},
		},
	});
	const prevLoc = (globalThis as any).window.location;
	const prevGlobalLoc = (globalThis as any).location;
	const nextLoc = {
		protocol: "http:",
		host: `127.0.0.1:${server.port}`,
		href: `http://127.0.0.1:${server.port}/`,
	};
	(globalThis as any).window.location = nextLoc;
	(globalThis as any).location = nextLoc;
	const push = <K extends keyof BackendEvents>(event: K, payload: BackendEvents[K]) => {
		const msg = JSON.stringify({ event, payload });
		for (const ws of clients) ws.send(msg);
	};
	try {
		const { connect, disconnectForTest } = await import("../src/view/backend");
		await connect();
		try {
			return await fn({ push });
		} finally {
			disconnectForTest();
		}
	} finally {
		for (const ws of clients) {
			try {
				ws.close();
			} catch {}
		}
		server.stop(true);
		(globalThis as any).window.location = prevLoc;
		if (prevGlobalLoc === undefined) delete (globalThis as any).location;
		else (globalThis as any).location = prevGlobalLoc;
	}
}

const {
	setState,
	state,
	documents,
	openFile,
	closeTab,
	activePath,
	focusRequest,
	handleRemoteWorkspaceChange,
} = await import("../src/view/state");
const {
	canTrashInHost,
	discard,
	discardMany,
	gitFailure,
	gitRepos,
	gitStatus,
	gitVersion,
	reconcileOpenTabsForRepo,
	refreshGit,
	showChange,
	stageSelection,
	takeSide,
	useGit,
	commit,
} = await import("../src/view/git");
const { closeReview, openComparison, openReview, otherFileInFront, partStep, renderMarkdownBlockHtml, resolveReviewTargetPath, review, reviewNow, ReviewView } = await import("../src/view/editor/Review");
const { useProject } = await import("../src/view/project");
const { gitCheckoutAtForRepo, gitRemoteForRepo, gitRevertForRepo, gitCherryPickForRepo, gitCreateBranchFromForRepo, gitCreateTagForRepo, gitDeleteTagForRepo, gitPushTagForRepo, gitFilesSinceCommand, gitStashForRepo, gitSwitchBranchForRepo, runCommand } = await import("../src/view/commands");
const { useGitMarks } = await import("../src/view/editor/gitMarks");
const gitPanelMod = await import("../src/view/panels/Git");
const { commitShortcutLabel, GitPanel, gitPanelStateForTest, repoMultiSelectLabel, startAmend, undoLastCommit } = gitPanelMod;
const { StatusBar } = await import("../src/view/StatusBar");
const { focusCenterSurface } = await import("../src/view/shellEffects");

const origStateSettings = structuredClone(snapshot(state).settings);
const hadDomPurifySanitize = typeof (DOMPurify as any).sanitize === "function";
const origDomPurifySanitize = (DOMPurify as any).sanitize;
if (!hadDomPurifySanitize) {
	(DOMPurify as any).sanitize = (html: string) => html;
}

function resetViewTestState() {
	askHandler = () => null;
	chooseHandler = () => null;
	quickPickHandler = () => null;
	closeReview();
	for (const p of [...documents.keys()]) {
		try {
			documents.get(p)?.model?.dispose?.();
		} catch {}
	}
	documents.clear();
	setState((s) => {
		s.workspace = null;
		s.info = null;
		s.settings = structuredClone(origStateSettings);
		s.cursor = { line: 1, column: 1 };
		s.dirty = {};
		s.messages = [];
		s.centerView = "editors";
		s.groups = [{ tabs: [], active: null, pinned: [], preview: null }];
		s.activeGroup = 0;
	});
	flush();
	void refreshGit();
	memStorage.clear();
	winListeners.clear();
	diffEditorOptionsLog.length = 0;
	codeEditorFocusCalls.length = 0;
	(globalThis as any).document.activeElement = mockBody;
}

afterEach(() => {
	resetViewTestState();
});

afterAll(() => {
	resetViewTestState();
	// Release local handler overrides so subsequent test files in alphabetical CI order fall through to real DialogQueue.unified (C3-11).
	askHandler = null;
	chooseHandler = null;
	quickPickHandler = null;
	if (hadDomPurifySanitize) (DOMPurify as any).sanitize = origDomPurifySanitize;
	else delete (DOMPurify as any).sanitize;
	for (const [k, existed, val] of savedGlobals) {
		if (existed) (globalThis as any)[k] = val;
		else delete (globalThis as any)[k];
	}
});

// =============================================================================
// 1. Pure View Helpers (B3, B9, B10, Q5, Q7b)
// =============================================================================
describe("View pure helpers: CSV LCS diff, Escape guard, multi-root paths, draft pruning & folder menus", () => {
	test("[REQ-15][STATE-10] diffCsvTables aligns unique keys and uses Myers LCS fallback when col-0 has duplicates or blanks (Q7b)", () => {
		// Unique col-0 alignment
		const unique = diffCsvTables("id,name\n1,Alpha\n2,Beta\n", "id,name\n1,Alpha\n2,Beta2\n3,Gamma\n");
		expect(unique.stats).toEqual({ added: 1, removed: 0, modified: 1, same: 1 });

		// Duplicate col-0 keys with a row inserted at top: LCS aligns unchanged rows instead of cascading every row!
		const dupBefore = "group,value\nA,one\nA,two\nA,three\n";
		const dupAfter = "group,value\nA,inserted\nA,one\nA,two\nA,three\n";
		const dup = diffCsvTables(dupBefore, dupAfter);
		expect(dup.stats.same).toBe(3);
		expect(dup.stats.added).toBe(1);
		expect(dup.stats.removed).toBe(0);
		expect(dup.stats.modified).toBe(0);

		// Blank col-0 keys with a middle insertion
		const blankBefore = "key,note\n,first\n,second\n";
		const blankAfter = "key,note\n,first\n,mid\n,second\n";
		const blank = diffCsvTables(blankBefore, blankAfter);
		expect(blank.stats.same).toBe(2);
		expect(blank.stats.added).toBe(1);

		// Header change + TSV tab parsing
		const tsv = diffCsvTables("a\tb\n1\t2\n", "a\tB\n1\t2\n");
		expect(tsv.headers[1]!.changed).toBe(true);
		expect(tsv.stats.same).toBe(1);
	});

	test("[REQ-14][REQ-16][CTR-10] shouldCloseComparisonOnEscape enforces ADR 0034 priority and read-only guard (Q5)", () => {
		const base = {
			isCompare: true,
			key: "Escape",
			defaultPrevented: false,
			isComposing: false,
			modalOpen: false,
			inInteractiveTarget: false,
		};
		expect(shouldCloseComparisonOnEscape(base)).toBe(true);
		expect(shouldCloseComparisonOnEscape({ ...base, isCompare: false })).toBe(false);
		expect(shouldCloseComparisonOnEscape({ ...base, key: "Enter" })).toBe(false);
		expect(shouldCloseComparisonOnEscape({ ...base, defaultPrevented: true })).toBe(false);
		expect(shouldCloseComparisonOnEscape({ ...base, isComposing: true })).toBe(false);
		expect(shouldCloseComparisonOnEscape({ ...base, modalOpen: true })).toBe(false);
		expect(shouldCloseComparisonOnEscape({ ...base, inInteractiveTarget: true })).toBe(false);
	});

	test("[REQ-19] relPathInRepo & folderTrailInRepo resolve shared-repo multi-root paths cleanly without ../ leaks (B10)", () => {
		const folderRoots = ["/work/monorepo/pkgA", "/work/monorepo/pkgB"];
		const repoTop = "/work/monorepo";
		expect(relPathInRepo("/work/monorepo/pkgB/src/Calc.ssl", "/work/monorepo/pkgA", repoTop, folderRoots)).toBe("pkgB/src/Calc.ssl");
		expect(relPathInRepo("/work/monorepo/pkgA/src/Main.ssl", "/work/monorepo/pkgA", repoTop, folderRoots)).toBe("src/Main.ssl");
		expect(folderTrailInRepo("/work/monorepo/pkgB/src/Calc.ssl", "/work/monorepo/pkgA", repoTop, folderRoots)).toBe("pkgB/src");
		expect(relPathInRepo("/work/single/src/Main.ssl", "/work/single")).toBe("src/Main.ssl");
	});

	test("[REQ-19] pruneRepoDrafts retains drafts for surviving roots on live folder add/remove and drops removed roots (B3)", () => {
		const prev = { "/ws/a": "WIP A", "/ws/b": "WIP B", "/ws/old": "Old" };
		expect(pruneRepoDrafts(prev, ["/ws/a", "/ws/c"])).toEqual({ "/ws/a": "WIP A" });
		expect(pruneRepoDrafts(prev, ["/ws/x"])).toEqual({});
	});

	test("[REQ-11][CTR-10] folderRowMenuEntries exposes keyboard-accessible Stage/Unstage/Discard folder actions (B9)", () => {
		const vals = (entries: ReturnType<typeof folderRowMenuEntries>) =>
			entries.map((e) => (typeof e === "string" ? e : "value" in e ? e.value : e.label));
		expect(vals(folderRowMenuEntries({ staged: false, isMerge: false, readOnly: false, discardableCount: 2 }))).toEqual([
			"Stage",
			"separator",
			"Discard changes…",
		]);
		expect(vals(folderRowMenuEntries({ staged: false, isMerge: false, readOnly: false, discardableCount: 0 }))).toEqual([
			"Stage",
		]);
		expect(vals(folderRowMenuEntries({ staged: true, isMerge: false, readOnly: false, discardableCount: 2 }))).toEqual([
			"Unstage",
		]);
		expect(folderRowMenuEntries({ staged: false, isMerge: true, readOnly: false, discardableCount: 2 })).toEqual([]);
		expect(folderRowMenuEntries({ staged: false, isMerge: false, readOnly: true, discardableCount: 2 })).toEqual([]);
	});
});

// =============================================================================
// 2. Live View State & RPC Integration Tests (B1, B5, B7, B8, B12, Q1, Q2, Q3, Q7a)
// =============================================================================
describe("View state & RPC integration: ReviewView, discard, refreshGit, branch/stash, blame & gitMarks", () => {
	test("[REQ-14][REQ-16] openReview & openComparison switch state.centerView back to editors (B1)", async () => {
		setState((s) => {
			s.centerView = "settings";
		});
		flush();
		expect(snapshot(state).centerView).toBe("settings");

		const opened = await openComparison({
			title: "Diff A.ssl",
			path: "/ws/A.ssl",
			before: "old\n",
			after: "new\n",
			beforeLabel: "HEAD",
			afterLabel: "Working tree",
			language: "ssl",
		});
		flush();
		expect(opened).toBe(true);
		expect(snapshot(state).centerView).toBe("editors");
		expect(review()?.title).toBe("Diff A.ssl");

		closeReview();
		flush();
		expect(review()).toBeNull();

		setState((s) => {
			s.centerView = "graph";
		});
		flush();
		const openedActionable = await openReview({
			title: "Accept edit",
			path: "/ws/A.ssl",
			original: "old\n",
			proposed: "new\n",
			language: "ssl",
			onAccept: async () => {},
		});
		flush();
		expect(openedActionable).toBe(true);
		expect(snapshot(state).centerView).toBe("editors");
		closeReview();
		flush();
	});

	test("[REQ-06][ERR-08][STATE-08] browser host omits/blocks untracked trash and warns on unsaved edits in bulk discard (Q2, B8)", async () => {
		const calls: string[] = [];
		const ws: Workspace = {
			id: "ws-b8",
			root: "/ws",
			name: "ws",
			folders: [{ path: "/ws", name: "ws", primary: true }],
		};
		const st: GitStatus = {
			branch: "main",
			detached: false,
			initial: false,
			ahead: 0,
			behind: 0,
			files: [
				{ path: "/ws/tracked.ssl", staged: null, unstaged: "modified" },
				{ path: "/ws/new.ssl", staged: null, unstaged: "untracked" },
			],
		};

		await withMockBackendWs(
			async (method, args) => {
				calls.push(method);
				if (method === "read") return { text: "saved-disk\n", encoding: "utf8", binary: false, size: 11, mtime: 100 };
				if (method === "gitStatus") return st;
				if (method === "gitDiscard") return undefined;
				if (method === "sizes") {
					const paths = Array.isArray(args[0]) ? (args[0] as string[]) : [String(args[0])];
					return Object.fromEntries(paths.map((p) => [p, 11]));
				}
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = ws;
					s.info = { host: "browser", platform: "linux", app: "test" } as any;
					s.messages = [];
				});
				flush();
				expect(canTrashInHost()).toBe(false);

				// Single untracked discard in browser host refuses without calling gitDiscard
				await discard({ path: "/ws/new.ssl", staged: null, unstaged: "untracked" });
				flush();
				expect(calls).not.toContain("gitDiscard");
				expect(snapshot(state).messages.some((m) => /desktop app|trash/i.test(m.text))).toBe(true);

				// Open tracked file and make it dirty -> bulk discard must name unsaved edits in confirmation prompt
				await openFile("/ws/tracked.ssl");
				documents.get("/ws/tracked.ssl")?.model.setValue("unsaved-in-editor\n");
				setState((s) => {
					s.dirty["/ws/tracked.ssl"] = true;
				});
				flush();

				let seenPrompt = "";
				chooseHandler = async (prompt, options) => {
					seenPrompt = prompt;
					return options?.[0] ?? null; // choose Discard
				};
				await discardMany([
					{ path: "/ws/tracked.ssl", staged: null, unstaged: "modified" },
					{ path: "/ws/new.ssl", staged: null, unstaged: "untracked" },
				]);
				expect(seenPrompt).toMatch(/unsaved/i);
				expect(seenPrompt).toContain("tracked.ssl");
				expect(calls.filter((c) => c === "gitDiscard").length).toBe(1);

				closeTab("/ws/tracked.ssl");
				setState((s) => {
					s.workspace = null;
				});
				flush();
			},
		);
	});

	test("[REQ-18][REQ-19][ERR-01][STATE-01][STATE-08] refreshGit avoids double-polling single root and isolates multi-repo errors (B7)", async () => {
		const singleCalls: string[] = [];
		const singleWs: Workspace = {
			id: "ws-single",
			root: "/ws1",
			name: "ws1",
			folders: [{ path: "/ws1", name: "ws1", primary: true }],
		};
		const okStatus: GitStatus = { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [] };

		await withMockBackendWs(
			async (method) => {
				singleCalls.push(method);
				if (method === "gitStatus") return okStatus;
				if (method === "gitRepos") return [{ root: "/ws1", name: "ws1", primary: true, readOnly: false, status: okStatus }];
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = singleWs;
				});
				flush();
				await refreshGit();
				expect(singleCalls.filter((c) => c === "gitStatus").length).toBe(1);
				expect(singleCalls.filter((c) => c === "gitRepos").length).toBe(0);
				expect(gitStatus()?.branch).toBe("main");
				expect(gitFailure()).toBe("");
			},
		);

		// Multi-root: broken secondary repo surfaces in gitFailure while healthy Primary stays intact
		const multiWs: Workspace = {
			id: "ws-multi",
			root: "/wsA",
			name: "multi",
			folders: [
				{ path: "/wsA", name: "RepoA", primary: true },
				{ path: "/wsB", name: "RepoB", primary: false },
			],
		};
		const multiRepos: WorkspaceGitRepo[] = [
			{ root: "/wsA", name: "RepoA", readOnly: false, status: okStatus },
			{ root: "/wsB", name: "RepoB", readOnly: false, status: null, error: "corrupt index" },
		];
		await withMockBackendWs(
			async (method) => {
				if (method === "gitRepos") return multiRepos;
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = multiWs;
				});
				flush();
				await refreshGit();
				expect(gitRepos()?.length).toBe(2);
				expect(gitStatus()?.branch).toBe("main");
				expect(gitFailure()).toContain("RepoB");
				expect(gitFailure()).toContain("corrupt index");

				// STATE-01: clearing workspace resets state cleanly
				setState((s) => {
					s.workspace = null;
				});
				flush();
				await refreshGit();
				expect(gitStatus()).toBeUndefined();
				expect(gitRepos()).toBeUndefined();
				expect(gitFailure()).toBe("");
			},
		);
	});

	test("[REQ-21][REQ-22] a push asks before it publishes or pulls, and a pull before it merges; what is refused is not done", async () => {
		const steps: unknown[][] = [];
		const answers: Record<string, any>[] = [];
		const asked: string[] = [];
		const ws: Workspace = { id: "ws-remote", root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] };
		await withMockBackendWs(
			async (method, args) => {
				if (method === "gitRemote") return steps.push(args.slice(0, 2)), answers.shift() ?? { ok: true, message: "Done." };
				if (method === "gitStatus") return { branch: "LIMS-1", detached: false, initial: false, ahead: 1, behind: 0, files: [] };
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = ws;
				});
				flush();
				const say = (word: string | null) =>
					(chooseHandler = (prompt) => {
						asked.push(prompt);
						return word;
					});
				answers.push({ ok: false, stop: "publish", message: "The branch LIMS-1 is not on a remote yet." });
				say(null);
				await gitRemoteForRepo("push", "/ws");
				expect(steps).toEqual([["push", {}]]);
				expect(asked[0]).toContain("is not on a remote yet");

				steps.length = 0;
				answers.push({ ok: false, stop: "publish", message: "The branch LIMS-1 is not on a remote yet." }, { ok: false, stop: "choose", message: "Which?", remotes: ["backup", "origin"] });
				say("Publish branch");
				quickPickHandler = async (options) => options.items[1].value;
				await gitRemoteForRepo("push", "/ws");
				expect(steps).toEqual([["push", {}], ["push", { publish: true }], ["push", { publish: true, remote: "origin" }]]);

				// Where one of them has it already the question names that one, and a yes goes there and asks no more.
				steps.length = 0;
				answers.push({ ok: false, stop: "publish", there: "fork", message: "The branch LIMS-1 does not follow fork/LIMS-1, which is there already." });
				await gitRemoteForRepo("push", "/ws");
				expect(asked.at(-1)).toBe("The branch LIMS-1 does not follow fork/LIMS-1, which is there already. Push to it, and follow it from now on?");
				expect(steps).toEqual([["push", {}], ["push", { publish: true, remote: "fork" }]]);

				// Behind: it offers the pull, and that stops again where both sides went on.
				steps.length = 0;
				answers.push({ ok: false, stop: "behind", message: "origin/LIMS-1 has commits you don't have yet." }, { ok: false, stop: "diverged", message: "Both went on." });
				chooseHandler = (prompt) => (prompt.includes("Pull them first") ? "Pull" : null);
				await gitRemoteForRepo("push", "/ws");
				expect(steps).toEqual([["push", {}], ["pull", {}]]);
				setState((s) => {
					s.workspace = null;
				});
				flush();
			},
		);
	});

	test("[REQ-23][REQ-24] the message box turns to the last commit and back, and an undone commit gives its message back", async () => {
		const calls: { method: string; args: unknown[] }[] = [];
		const ws: Workspace = { id: "ws-amend", root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] };
		let last: Record<string, unknown> = { sha: "abc", message: "Add C\n\nWhy.", parents: 1 };
		const box = () => gitPanelStateForTest().drafts()["/ws"] ?? "";
		await withMockBackendWs(
			async (method, args) => {
				calls.push({ method, args });
				if (method === "gitLastCommit") return last;
				if (method === "gitUndoCommit") return last.message;
				if (method === "gitAmend") return "[main abc] Add C";
				if (method === "gitStatus") return { branch: "main", detached: false, initial: false, ahead: 1, behind: 0, files: [] };
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = ws;
				});
				flush();
				// Chosen from a menu, the keyboard goes to the message: the new words can be typed at once.
				const typed: string[] = [];
				const area = { dataset: { messageFor: "/ws" }, value: "Add C", focus: () => typed.push("focus"), setSelectionRange: (from: number) => typed.push(`at ${from}`) };
				const query = document.querySelectorAll;
				(document as any).querySelectorAll = (selector: string) => (selector.includes("data-message-for") ? [area] : []);
				try {
					await startAmend("/ws");
					await rest(60);
				} finally {
					(document as any).querySelectorAll = query;
				}
				expect(typed).toEqual(["focus", "at 5"]);
				flush();
				expect(box()).toBe("Add C\n\nWhy.");
				expect(gitPanelStateForTest().amending()["/ws"]?.sha).toBe("abc");
				expect(await commit("Add C, and D", "/ws", "abc")).toBe(true);
				expect(calls.find((c) => c.method === "gitAmend")?.args).toEqual(["Add C, and D", "abc", "/ws"]);
				expect(calls.some((c) => c.method === "gitCommit")).toBe(false);

				// Undone: the box is no longer changing a commit, and holds the message to commit again.
				await undoLastCommit("/ws");
				flush();
				expect(gitPanelStateForTest().amending()["/ws"]).toBeUndefined();
				expect(box()).toBe("Add C\n\nWhy.");

				// On a remote: neither is begun, and it says why.
				calls.length = 0;
				last = { ...last, onRemote: "origin/main" };
				await startAmend("/ws");
				await undoLastCommit("/ws");
				flush();
				expect(calls.some((c) => c.method === "gitUndoCommit")).toBe(false);
				expect(gitPanelStateForTest().amending()["/ws"]).toBeUndefined();
				expect(snapshot(state).messages.some((m) => m.text.includes("already on origin/main"))).toBe(true);
				setState((s) => {
					s.workspace = null;
				});
				flush();
			},
		);
	});

	test("[REQ-08][REQ-09][ERR-06] branch switch & stash confirm dirty files, support stash@{n} Apply/Pop, and reconcile clean tabs (Q1, Q3, B12)", async () => {
		const calls: { method: string; args: unknown[] }[] = [];
		let diskText = "branch-main\n";
		const ws: Workspace = {
			id: "ws-q13",
			root: "/ws",
			name: "ws",
			folders: [{ path: "/ws", name: "ws", primary: true }],
		};

		await withMockBackendWs(
			async (method, args) => {
				calls.push({ method, args });
				if (method === "read") return { text: diskText, encoding: "utf8", binary: false, size: diskText.length, mtime: 200 };
				if (method === "write") {
					diskText = String(args[1] ?? "");
					return { mtime: 201 };
				}
				if (method === "sizes") {
					const paths = Array.isArray(args[0]) ? (args[0] as string[]) : [String(args[0])];
					return Object.fromEntries(paths.map((p) => [p, diskText.length]));
				}
				if (method === "gitStatus") return { branch: "main", detached: false, initial: false, files: [] };
				if (method === "gitBranches") {
					return {
						current: "main",
						branches: [
							{ name: "main", current: true, lastSubject: "Main tip" },
							{ name: "feat/demo", current: false, lastSubject: "Feature tip" },
						],
						remote: [],
						further: [],
					};
				}
				if (method === "gitCheckout") {
					diskText = "branch-feat\n";
					return { ok: true, message: "Switched to branch 'feat/demo'" };
				}
				if (method === "gitStash") {
					if (args[0] === "list") {
						return {
							ok: true,
							message: "2 stashes",
							entries: [
								{ ref: "stash@{0}", message: "WIP on main: latest", id: "a".repeat(40) },
								{ ref: "stash@{1}", message: "WIP on main: older", id: "b".repeat(40) },
							],
						};
					}
					diskText = "from-stash-1\n";
					return { ok: true, message: `Applied ${args[1]}` };
				}
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = ws;
				});
				flush();
				await openFile("/ws/dirty.ssl");
				documents.get("/ws/dirty.ssl")?.model.setValue("edited-unsaved\n");
				setState((s) => {
					s.dirty["/ws/dirty.ssl"] = true;
				});
				flush();

				// Q1 Cancel: dirty confirm returns Cancel -> gitCheckout is NOT called
				quickPickHandler = async () => "feat/demo";
				chooseHandler = async () => "Cancel";
				await gitSwitchBranchForRepo("/ws");
				expect(calls.some((c) => c.method === "gitCheckout")).toBe(false);

				// Q1 Save all & continue -> writes dirty file, switches branch, and reconciles clean open tab to new branch text!
				chooseHandler = async () => "Save all & continue";
				const treeBefore = snapshot(state).treeVersion;
				await gitSwitchBranchForRepo("/ws");
				expect(calls.some((c) => c.method === "write")).toBe(true);
				expect(calls.some((c) => c.method === "gitCheckout" && c.args[0] === "feat/demo")).toBe(true);
				expect(documents.get("/ws/dirty.ssl")?.model.getValue()).toBe("branch-feat\n");
				expect(snapshot(state).treeVersion).toBeGreaterThan(treeBefore);

				// Q3: List stashes -> pick stash@{1} -> pick Apply stash@{1}
				const pickQueue = ["list", "stash@{1}", "apply"];
				let actions: any;
				const asked: string[] = [];
				quickPickHandler = async (opts) => ((actions ??= opts), asked.push(opts.title), pickQueue.shift() ?? null);
				await gitStashForRepo("/ws");
				// One stash goes by its name, as its row does.
				expect(asked.at(-1)).toMatch(/older$/);
				// "pop", as git and the command call it, finds it: the list said "Nothing is stashed." to that.
				expect(actions.items.filter((item: any) => /pop/.test(item.keywords ?? "")).map((item: any) => item.value)).toEqual(["pop", "list"]);
				expect(actions.empty).toBe("No matching action.");
				expect(calls.some((c) => c.method === "gitStash" && c.args[0] === "apply" && c.args[1] === "stash@{1}")).toBe(true);
				expect(documents.get("/ws/dirty.ssl")?.model.getValue()).toBe("from-stash-1\n");

				// With nothing changed there is one thing to do with a stash: "Stash changes…" stood first, and chosen.
				expect(actions.items.map((item: any) => item.value)).toEqual(["pop", "list"]);

				// One is dropped after a yes, by its commit, and the note has the way back.
				const stashCalls = () => calls.filter((c) => c.method === "gitStash" && c.args[0] !== "list").map((c) => [c.args[0], c.args[1], (c.args[3] as any)?.id]);
				const before = stashCalls().length;
				for (const answer of [null, "Drop it"]) {
					const queue = ["list", "stash@{1}", "drop"];
					quickPickHandler = async () => queue.shift() ?? null;
					chooseHandler = async () => answer;
					await gitStashForRepo("/ws");
				}
				flush();
				expect(stashCalls().slice(before)).toEqual([["drop", "stash@{1}", "b".repeat(40)]]);
				const dropped = snapshot(state).notices.at(-1)!;
				expect(dropped.action?.label).toBe("Undo");
				dropped.action!.run();
				for (let tries = 0; tries < 5000 && stashCalls().length < before + 2; tries++) await Bun.sleep(1);
				expect(stashCalls().at(-1)).toEqual(["store", "WIP on main: older", "b".repeat(40)]);

				// ERR-06: Read-only repo hides Apply/Pop in stash entry follow-up menu (only Copy summary offered)
				setState((s) => {
					s.workspace = {
						...ws,
						folders: [{ path: "/ws", name: "ws", primary: true, readOnly: true }],
					};
				});
				flush();
				let seenFollowupItems: any[] = [];
				let pickStep = 0;
				quickPickHandler = async (opts) => {
					pickStep++;
					if (pickStep === 1) return "list";
					if (pickStep === 2) return "stash@{0}";
					seenFollowupItems = opts?.items ?? [];
					return null;
				};
				await gitStashForRepo("/ws");
				expect(seenFollowupItems.map((i) => i.value)).toEqual(["copy"]);

				closeTab("/ws/dirty.ssl");
				setState((s) => {
					s.workspace = null;
				});
				flush();
			},
		);
	});

	test("[REQ-21] a commit, a push and a fetch that brings something show by themselves, and only what came to nothing has a notice", async () => {
		let answer: { ok: boolean; message: string; idle?: true; unseen?: true } = { ok: true, message: "" };
		await withMockBackendWs(
			async (method) => {
				if (method === "gitStatus") return { branch: "main", detached: false, initial: false, upstream: "origin/main", ahead: 1, behind: 0, files: [] };
				if (method === "gitCommit") return "[main 1a2b3c4] Due days";
				if (method === "gitRemote") return answer;
				return null;
			},
			async () => {
				const { commit, refreshGit } = await import("../src/view/git");
				const { gitRemoteForRepo } = await import("../src/view/commands");
				setState((s) => {
					s.workspace = { id: "ws-said", root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] };
				});
				flush();
				await refreshGit();
				flush();
				/** What stands over the work after it, and what is kept in Output and read aloud. */
				const said = async (work: () => Promise<unknown>) => {
					setState((s) => { s.messages = []; s.mentioned = ""; });
					flush();
					await work();
					flush();
					const { messages, mentioned, outputEntries } = snapshot(state);
					expect(outputEntries.at(-1)!.text).toContain(mentioned || messages[0]!.text);
					return [messages.map((m) => m.text), mentioned];
				};
				expect(await said(() => commit("Due days", "/ws"))).toEqual([[], "Committed: [main 1a2b3c4] Due days"]);
				for (const [step, message, more] of [["push", "Pushed 1 commit to origin/main.", {}], ["fetch", "Fetched. 2 commits to pull.", {}], ["push", "Nothing to push: origin/main has everything.", { idle: true }], ["fetch", "Fetched. New branch origin/GN-97-snow.", { unseen: true }], ["pull", "The remote did not answer.", { ok: false }]] as const) {
					answer = { ok: true, message, ...more };
					expect(await said(() => gitRemoteForRepo(step, "/ws"))).toEqual(Object.keys(more).length ? [[message], ""] : [[], message]);
				}
			},
		);
	});

	test("[REQ-26] a merge goes first to what is settled in its text, and asks of a file without marks which side it is to be, where that has no page that offers both", async () => {
		const both = "<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> pipettes\n";
		const left = new Map<string, object>([["/ws/Gone.ssl", { gone: "here" }], ["/ws/scan.bin", {}], ["/ws/Due.ssl", { twoTexts: true }]]);
		const taken: unknown[] = [];
		await withMockBackendWs(
			async (method, args) => {
				if (method === "read") return String(args[0]).endsWith(".bin") ? { text: "", binary: true, size: 3, mtime: 1 } : { text: both, encoding: "utf8", binary: false, size: both.length, mtime: 1 };
				if (method === "sizes") return Object.fromEntries((args[0] as string[]).map((path) => [path, 1]));
				if (method === "gitStatus") return { branch: "main", detached: false, initial: false, merging: "Merge", files: [...left].map(([path, more]) => ({ path, staged: null, unstaged: "conflict", ...more })) };
				if (method === "gitTakeSide") return taken.push(args), left.delete(String(args[0])), null;
				return null;
			},
			async () => {
				const { conflictWithoutMarks, openFirstConflict, refreshGit } = await import("../src/view/git");
				setState((s) => {
					s.workspace = { id: "ws-sides", root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] };
				});
				flush();
				await refreshGit();
				flush();
				let offered: any;
				quickPickHandler = async (opts) => ((offered = opts), "Accept incoming");
				await openFirstConflict("/ws");
				flush();
				expect(snapshot(state).groups[0]!.active).toBe("/ws/Due.ssl");
				expect(offered).toBeUndefined();
				left.delete("/ws/Due.ssl");
				await refreshGit();
				flush();
				await openFirstConflict("/ws");
				expect([offered.title, offered.placeholder]).toEqual(["Gone.ssl", "Removed here, and changed in what comes in."]);
				expect(taken).toEqual([["/ws/Gone.ssl", "incoming"]]);
				flush();
				expect(snapshot(state).mentioned).toBe("Gone.ssl is taken as it came in, and staged.");
				// The next one is no text: its page says so and offers both, and no question lies over it.
				expect(snapshot(state).groups[0]!.active).toBe("/ws/scan.bin");
				expect(conflictWithoutMarks("/ws/scan.bin")).toBeDefined();
				expect(conflictWithoutMarks("/ws/Due.ssl")).toBeUndefined();
				await openFirstConflict("/ws");
				expect(taken).toHaveLength(1);
				closeTab("/ws/scan.bin");
				closeTab("/ws/Due.ssl");
				setState((s) => {
					s.workspace = null;
				});
				flush();
			},
		);
	});

	test("no words stand over a conflict in a folder that is read-only, where nothing could be taken", async () => {
		const { useConflictMarks } = await import("../src/view/editor/conflictMarks");
		createRoot((dispose) => (useConflictMarks(noopProxy({ getModel: () => null, createDecorationsCollection: () => ({ set() {}, clear() {} }) }) as any), dispose))();
		const provider = lensProviders.find(([language]) => language === "*")![1];
		const words = (path: string) => (provider.provideCodeLenses(createMockModel("<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> side\n", "ssl", MockUri.file(path)))?.lenses ?? []).length;
		setState((s) => {
			s.workspace = { id: "ws-words", root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }, { path: "/rain", name: "rain", readOnly: true }] };
		});
		flush();
		expect(["/ws/Due.ssl", "/rain/Due.ssl", "/rainy/Due.ssl"].map(words)).toEqual([3, 0, 3]);
		setState((s) => void (s.workspace!.folders![1]!.readOnly = false));
		flush();
		expect(words("/rain/Due.ssl")).toBe(3);
		setState((s) => {
			s.workspace = null;
		});
		flush();
	});

	test("[REQ-26] the words over a conflict are asked for again when the keyboard leaves the editor, and a second conflict is shown as text again", async () => {
		const { useConflictMarks } = await import("../src/view/editor/conflictMarks");
		const { markdownMode, setConflictedPaths, setMarkdownMode } = await import("../src/view/state");
		const model = createMockModel("ours\n", "markdown", MockUri.file("/ws/words.md"));
		let left = () => {};
		const editor = noopProxy({ getModel: () => model, onDidBlurEditorText: (run: () => void) => ((left = run), { dispose: () => void (left = () => {}) }), createDecorationsCollection: () => ({ set() {}, clear() {} }) });
		const stop = createRoot((dispose) => (useConflictMarks(editor as any), dispose));
		const provider = lensProviders.find(([language]) => language === "*")![1];
		let asked = 0;
		const listening = provider.onDidChange(() => asked++);
		// Without a conflict there is nothing to ask for.
		left();
		await rest(5);
		expect(asked).toBe(0);
		model.setValue("<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> side\n");
		left();
		await rest(5);
		expect(asked).toBe(1);
		expect(provider.provideCodeLenses(model).lenses.map((each: any) => each.command.title)).toEqual(["Accept current", "Accept incoming", "Accept both"]);
		stop();
		left();
		await rest(5);
		expect(asked).toBe(1);
		listening.dispose();

		// Turned to Live by hand it stays so, through whatever git says next. A merge given up and made again shows the text.
		model.setValue("ours\n");
		setConflictedPaths(["/ws/words.md"]);
		flush();
		expect(markdownMode("/ws/words.md")).toBe("source");
		setMarkdownMode("/ws/words.md", "live");
		flush();
		setConflictedPaths(["/ws/words.md"]);
		flush();
		expect(markdownMode("/ws/words.md")).toBe("live");
		await withMockBackendWs(
			(method) => (method === "read" ? { text: "text\n", encoding: "utf8", binary: false, size: 5, mtime: 1 } : null),
			async () => {
				setState((s) => {
					s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] };
				});
				flush();
				await openFile("/ws/words.md", { keep: true });
				flush();
				expect(documents.has("/ws/words.md")).toBe(true);
				setConflictedPaths([]);
				flush();
				expect(markdownMode("/ws/words.md")).toBe("live");
				setConflictedPaths(["/ws/words.md"]);
				flush();
				expect(markdownMode("/ws/words.md")).toBe("source");
				closeTab("/ws/words.md");
				setConflictedPaths([]);
				setState((s) => {
					s.workspace = null;
				});
				flush();
			},
		);
	});

	test("[REQ-26] settled and saved, a document has the view back that it had, where it was read, and one turned by hand stays", async () => {
		const { editorMode, focusRequest, markdownMode, planMode, setConflictedPaths, setMarkdownMode, setPlanMode, setTableTextMode, tableTextMode, takePlaceInHalf } = await import("../src/view/state");
		const { refreshGit } = await import("../src/view/git");
		const { whileShown } = await import("../src/view/editor/places");
		const folder = (path: string, primary = false) => ({ path, name: path.slice(1), primary });
		const conflict = (path: string, settled = false) => ({ path, staged: null, unstaged: "conflict", twoTexts: true, settled });
		let gauges: object = {};
		const wells = { status: { branch: "main", files: [] } };
		const answers = (files: object[]) => void (gauges = { status: { branch: "main", files } });
		const views = () => {
			flush();
			return [markdownMode("/gauges/readings.md", 0), tableTextMode("/gauges/stations.csv", 0)];
		};
		const has = document.activeElement;
		await withMockBackendWs(
			(method) => (method === "gitRepos" ? [{ root: "/gauges", name: "gauges", folderRoots: ["/gauges"], ...gauges }, { root: "/wells", name: "wells", folderRoots: ["/wells"], ...wells }] : method === "read" ? { text: "text\n", encoding: "utf8", binary: false, size: 5, mtime: 1 } : null),
			async () => {
				setState((s) => {
					s.workspace = { root: "/gauges", name: "water", folders: [folder("/gauges", true), folder("/wells")] };
				});
				flush();
				await openFile("/gauges/readings.md", { keep: true });
				flush();
				setMarkdownMode("/gauges/readings.md", "live", 0);
				setTableTextMode("/gauges/stations.csv", false, 0);
				await Bun.sleep(1);
				expect(views()).toEqual(["live", false]);
				const stop = whileShown(() => "/gauges/readings.md", () => 0, () => {}, () => ({ line: 41, column: 7, top: 30 }));
				let asked = 0;
				const listening = focusRequest.listen(() => void asked++);
				try {
					answers([conflict("/gauges/readings.md"), conflict("/gauges/stations.csv")]);
					await refreshGit();
					expect(views()).toEqual(["source", true]);
					// What git could not say this time is as it said last: no page turns over a lock file.
					gauges = { status: null, error: "index.lock is there" };
					await refreshGit();
					await refreshGit();
					expect(views()).toEqual(["source", true]);

					// The last mark is gone and the file is saved. The keyboard was in the text, and goes along.
					(document as any).activeElement = { closest: (what: string) => what === ".editor-sheet" };
					answers([conflict("/gauges/readings.md", true), conflict("/gauges/stations.csv")]);
					await refreshGit();
					expect(views()).toEqual(["live", true]);
					expect(takePlaceInHalf("/gauges/readings.md", 0)).toEqual({ line: 41, column: 7, top: 30 });
					await Bun.sleep(1);
					expect(asked).toBe(1);

					// Turned to its text by hand meanwhile, a document stays so, and nothing takes the keyboard from where it is.
					answers([conflict("/gauges/readings.md")]);
					await refreshGit();
					expect(views()).toEqual(["source", false]);
					setMarkdownMode("/gauges/readings.md", "source", 0);
					answers([]);
					await refreshGit();
					expect(views()).toEqual(["source", false]);
					expect(takePlaceInHalf("/gauges/readings.md", 0)).toBeUndefined();
					await Bun.sleep(1);
					// Once more for the text it was turned to when the conflict came back, and not since.
					expect(asked).toBe(2);

					// A flow chart and a script shown as blocks are read as text in a conflict too. Git's marks make neither.
					const others = () => (flush(), [planMode("/gauges/alarm.plan.json", 0), editorMode("/gauges/Levels.ssl", 0), editorMode("/gauges/Rain.ssl", 0)]);
					setPlanMode("/gauges/alarm.plan.json", "chart", 0);
					setState((s) => void (s.groups[0]!.mode = "blocks"));
					expect(others()).toEqual(["chart", "blocks", "blocks"]);
					answers([conflict("/gauges/alarm.plan.json"), conflict("/gauges/Levels.ssl")]);
					await refreshGit();
					expect(others()).toEqual(["source", "text", "blocks"]);
					setPlanMode("/gauges/alarm.plan.json", "chart", 0);
					expect(others()).toEqual(["chart", "text", "blocks"]);
					answers([]);
					await refreshGit();
					expect(others()).toEqual(["chart", "blocks", "blocks"]);
					setState((s) => void (s.groups[0]!.mode = "text"));
				} finally {
					stop();
					listening();
					(document as any).activeElement = has;
					setConflictedPaths([]);
					setMarkdownMode("/gauges/readings.md", "live", 0);
					closeTab("/gauges/readings.md");
					setState((s) => {
						s.workspace = null;
					});
					flush();
				}
			},
		);
	});

	test("[REQ-25], [REQ-26] a merge that stops at a conflict opens it, keeps it as text, and its last side leads to staging and the commit", async () => {
		const both = "head\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> pipettes\n";
		let disk = "head\nours\n";
		let merging: string | undefined;
		let staged = false;
		const calls: any[] = [];
		const ws: Workspace = { id: "ws-merge", root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] };
		const file = () => ({ path: "/ws/settings.csv", staged: staged ? ("modified" as const) : null, unstaged: staged ? null : ("conflict" as const), twoTexts: true, settled: !disk.includes("<<<<<<<") });
		const status = () => ({ branch: "main", detached: false, initial: false, files: merging ? [file()] : [], ...(merging ? { merging } : {}) });
		await withMockBackendWs(
			async (method, args) => {
				calls.push([method, ...args]);
				if (method === "read") return { text: disk, encoding: "utf8", binary: false, size: disk.length, mtime: 1 };
				if (method === "write") return (disk = String(args[1])), { mtime: 2 };
				if (method === "sizes") return { "/ws/settings.csv": disk.length };
				if (method === "gitStatus") return status();
				if (method === "gitStage") return (staged = true), null;
				if (method === "gitBranches") return { current: "main", branches: [{ name: "main", current: true, lastSubject: "" }, { name: "pipettes", current: false, lastSubject: "Tips" }], remote: [], further: [] };
				if (method === "gitMerge") return (disk = both), (merging = "Merge branch 'pipettes'"), { ok: false, conflict: true, message: "Settle those files, then commit." };
				if (method === "gitCreateBranch") return { ok: true, message: "made" };
				return null;
			},
			async () => {
				const { gitCreateBranchForRepo } = await import("../src/view/commands");
				const { refreshGit, savedForCommit, stageSettled } = await import("../src/view/git");
				const { afterLastConflict } = await import("../src/view/editor/conflictMarks");
				const { markdownMode, setTableTextMode, tableTextMode } = await import("../src/view/state");
				setState((s) => {
					s.workspace = ws;
				});
				flush();
				await refreshGit();
				flush();
				setTableTextMode("/ws/settings.csv", false);
				flush();

				// The branch pill leads to the merge, and that asks which branch.
				let offered: any[] = [];
				const picks = ["merge a branch", { ref: "pipettes", name: "pipettes" }];
				quickPickHandler = async (opts) => ((offered = opts.items), picks.shift() ?? null);
				await gitSwitchBranchForRepo("/ws");
				flush();
				expect(offered.map((i) => i.value.ref)).toEqual(["pipettes"]);
				expect(calls.find((c) => c[0] === "gitMerge")?.[1]).toBe("pipettes");
				const doc = documents.get("/ws/settings.csv")!;
				expect(doc.model.getValue()).toBe(both);
				// A table is shown as its text while both sides are in it; another table is not.
				expect(tableTextMode("/ws/settings.csv")).toBe(true);
				expect(tableTextMode("/ws/other.csv")).toBe(false);
				expect(markdownMode("/ws/readme.md")).not.toBe("source");

				// A commit has nothing to ask about while the marks are in it, though it is not saved.
				setState((s) => {
					s.dirty["/ws/settings.csv"] = true;
				});
				flush();
				let asked: string[] = [];
				chooseHandler = async (text) => (asked.push(text), "Save and commit");
				expect(await savedForCommit("/ws")).toBe(true);
				expect(asked).toEqual([]);
				// Nor is a file staged that still has them.
				await stageSettled("/ws/settings.csv");
				expect(staged).toBe(false);

				doc.model.setValue("head\ntheirs\n");
				setState((s) => {
					s.dirty["/ws/settings.csv"] = true;
				});
				flush();
				expect(await savedForCommit("/ws")).toBe(true);
				expect(asked).toEqual(["settings.csv has changes that are not saved."]);
				expect(disk).toBe("head\ntheirs\n");
				expect(staged).toBe(true);
				flush();
				// Said of the file in front, and gone with it: of a merge of six files six such words stood over the work.
				staged = false;
				await refreshGit();
				flush();
				await afterLastConflict("/ws/settings.csv");
				flush();
				const notice = snapshot(state).messages.at(-1)!;
				expect([notice.text, notice.now!()]).toEqual(["No conflict is left in settings.csv.", "No conflict is left in settings.csv."]);
				await openFile("/ws/next.ssl", { keep: true });
				flush();
				expect(notice.now!()).toBeNull();
				closeTab("/ws/next.ssl");
				flush();
				expect(notice.now!()).not.toBeNull();
				// Staged as the last one, it leads to the message that stands ready, not to nowhere.
				const query = document.querySelectorAll;
				const reached: string[] = [];
				(document as any).querySelectorAll = (selector: string) => (selector.includes("data-message-for") ? [{ dataset: { messageFor: "/ws" }, value: "Merge", focus: () => reached.push("message"), setSelectionRange: () => {} }] : []);
				try {
					await stageSettled("/ws/settings.csv");
					await rest(60);
				} finally {
					document.querySelectorAll = query;
				}
				flush();
				expect([staged, reached.at(-1)]).toEqual([true, "message"]);
				expect(notice.now!()).toBeNull();
				// Settled and staged, it is a table again, as it was before the merge.
				expect(tableTextMode("/ws/settings.csv")).toBe(false);

				// A branch named in words gets hyphens.
				askHandler = async () => "MET-103 reminders";
				await gitCreateBranchForRepo("/ws");
				expect(calls.find((c) => c[0] === "gitCreateBranch")?.[1]).toBe("MET-103-reminders");

				closeTab("/ws/settings.csv");
				merging = undefined;
				await refreshGit();
				setState((s) => {
					s.workspace = null;
				});
				flush();
			},
		);
	});

	test("[REQ-10] git-blame-line warns on dirty buffer and distinguishes past-EOF lines from untracked files (Q7a)", async () => {
		const ws: Workspace = {
			id: "ws-blame",
			root: "/ws",
			name: "ws",
			folders: [{ path: "/ws", name: "ws", primary: true }],
		};
		let blameResult: any = null;
		let seenBlameTitle = "";
		await withMockBackendWs(
			async (method) => {
				if (method === "read") return { text: "line1\nline2\n", encoding: "utf8", binary: false, size: 12, mtime: 100 };
				if (method === "gitBase") return "line1\nline2\n";
				if (method === "gitBlameLine") return blameResult;
				if (method === "gitStatus") return { branch: "main", detached: false, initial: false, files: [] };
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = ws;
					s.messages = [];
				});
				flush();
				await refreshGit();
				await openFile("/ws/code.ssl");
				documents.get("/ws/code.ssl")?.model.setValue("line1\nline2\nline3\nline4\n");
				setState((s) => {
					s.dirty["/ws/code.ssl"] = true;
					s.cursor = { line: 4, column: 1 };
				});
				flush();
				expect(activePath()).toBe("/ws/code.ssl");

				// Cursor at line 4 while saved disk file only has 2 lines -> warns about past saved disk EOF
				blameResult = null;
				runCommand("git-blame-line");
				await rest(40);
				flush();
				expect(snapshot(state).messages.some((m) => /past the end of the saved file|unsaved/i.test(m.text))).toBe(true);

				// Valid blame on dirty buffer surfaces dirty-buffer warning in QuickPick title
				setState((s) => {
					s.messages = [];
					s.cursor = { line: 1, column: 1 };
				});
				flush();
				blameResult = { sha: "1234567890abcdef1234567890abcdef12345678", shortSha: "1234567", author: "Dev", date: "2026-12-03", summary: "DEMO-5: fix" };
				quickPickHandler = async (opts) => {
					seenBlameTitle = String(opts?.title ?? "");
					return null;
				};
				runCommand("git-blame-line");
				await rest(40);
				flush();
				expect(seenBlameTitle).toMatch(/unsaved edits.*saved disk line/i);

				closeTab("/ws/code.ssl");
				setState((s) => {
					s.workspace = null;
				});
				flush();
			},
		);
	});

	test("[REQ-17][ERR-10] useGitMarks never inherits Primary repo for non-Git secondary folder and guards model swap/disposal (B5)", async () => {
		const baseCalls: string[] = [];
		const multiWs: Workspace = {
			id: "ws-marks",
			root: "/repoA",
			name: "marks",
			folders: [
				{ path: "/repoA", name: "RepoA", primary: true },
				{ path: "/plainB", name: "PlainB", primary: false },
			],
		};
		await withMockBackendWs(
			async (method, args) => {
				if (method === "gitRepos") {
					return [
						{ root: "/repoA", name: "RepoA", primary: true, readOnly: false, status: { branch: "main", detached: false, initial: false, files: [] } },
						{ root: "/plainB", name: "PlainB", primary: false, readOnly: false, status: null },
					];
				}
				if (method === "gitBase") {
					baseCalls.push(String(args[0]));
					return "orig\n";
				}
				if (method === "read") return { text: "changed\n", encoding: "utf8", binary: false, size: 8, mtime: 100 };
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = multiWs;
				});
				flush();
				await refreshGit();
				await openFile("/plainB/note.ssl");
				await openFile("/repoA/tracked.ssl");
				const plainModel = documents.get("/plainB/note.ssl")!.model;
				const repoModel = documents.get("/repoA/tracked.ssl")!.model;
				let currentEditorModel: any = plainModel;
				const applied: any[] = [];
				let modelChangeCb: (() => void) | null = null;
				const fakeEditor: any = {
					getModel: () => currentEditorModel,
					createDecorationsCollection: () => ({
						set: (d: any[]) => applied.push(d),
						clear: () => applied.push([]),
					}),
					onDidChangeModel: (cb: () => void) => {
						modelChangeCb = cb;
						return { dispose: () => {} };
					},
					onDidChangeModelContent: () => ({ dispose: () => {} }),
				};
				const [activeMarkPath, setActiveMarkPath] = (await import("solid-js")).createSignal<string | null>("/plainB/note.ssl");
				const dispose = createRoot((d) => {
					useGitMarks(fakeEditor, activeMarkPath);
					return d;
				});
				flush();
				await rest(20);
				// Non-Git secondary folder must NOT call gitBase by falling back to Primary!
				expect(baseCalls).toEqual([]);
				expect(modelChangeCb).not.toBeNull();

				// Switch to a tracked file in RepoA while editor still holds plainModel (mismatched model!) -> marks MUST clear, not draw onto wrong model!
				setActiveMarkPath("/repoA/tracked.ssl");
				flush();
				await rest(20);
				expect(baseCalls).toContain("/repoA/tracked.ssl");
				expect(applied.at(-1)).toEqual([]);

				// Now editor swaps to matching repoModel and fires onDidChangeModel -> marks draw cleanly!
				currentEditorModel = repoModel;
				modelChangeCb!();
				expect(applied.at(-1)?.length).toBeGreaterThan(0);

				// Disposing model + firing model change clears marks cleanly without throwing (ERR-10)
				repoModel.dispose();
				modelChangeCb!();
				expect(applied.at(-1)).toEqual([]);

				dispose();
				closeTab("/plainB/note.ssl");
				closeTab("/repoA/tracked.ssl");
				setState((s) => {
					s.workspace = null;
				});
				flush();
			},
		);
	});
});

// =============================================================================
// 3. 27-Theme WCAG AA Contrast Sweep & View Wiring Contracts (B2, B4, B6, Q4, Q6, Q8)
// =============================================================================
describe("27-theme WCAG AA contrast sweep, XSS guard & panel/StatusBar contracts", () => {
	function blendHex(fgHex: string, bgHex: string, alpha: number): string {
		const parse = (h: string) => [
			Number.parseInt(h.slice(1, 3), 16),
			Number.parseInt(h.slice(3, 5), 16),
			Number.parseInt(h.slice(5, 7), 16),
		];
		const [fr, fg, fb] = parse(fgHex);
		const [br, bg, bb] = parse(bgHex);
		const mix = (a: number, b: number) => Math.round(a * alpha + b * (1 - alpha)).toString(16).padStart(2, "0");
		return `#${mix(fr!, br!)}${mix(fg!, bg!)}${mix(fb!, bb!)}`;
	}

	test("[CTR-10][REQ-15] Markdown & CSV Review diff surfaces and Source Control badges pass WCAG AA (>= 4.5:1) across all 27 built-in themes (B4)", () => {
		const allThemes = [
			...allOklchThemes().map((t) => ({
				name: t.name,
				s: {
					bg: t.studio.editorBg,
					panelBg: t.studio.panelBg,
					fg: t.studio.editorFg,
					strongFg: t.studio.editorStrong,
					ok: t.studio.editorOk,
					error: t.studio.editorError,
					warning: t.studio.editorWarning,
					chromeOk: t.studio.ok,
					chromeError: t.studio.error,
					chromeWarning: t.studio.warning,
				},
			})),
			...(
				[
					["Classic Dark", dark],
					["Classic Light", light],
				] as const
			).map(([name, t]) => ({
				name,
				s: {
					bg: t.colors["editor.background"]!,
					panelBg: t.colors["panel.background"] ?? t.colors["sideBar.background"]!,
					fg: t.colors["editor.foreground"]!,
					strongFg: t.colors["tab.activeForeground"]!,
					ok: t.colors["testing.iconPassed"]!,
					error: t.colors["editorError.foreground"]!,
					warning: t.colors["editorWarning.foreground"]!,
					chromeOk: t.colors["testing.iconPassed"]!,
					chromeError: t.colors["editorError.foreground"]!,
					chromeWarning: t.colors["editorWarning.foreground"]!,
				},
			})),
		];
		expect(allThemes.length).toBe(27);

		const failures: string[] = [];
		for (const { name, s } of allThemes) {
			const mdModBg = blendHex(s.warning, s.bg, 0.08);
			const pairs: [string, string, string][] = [
				["md-diff-del", s.strongFg, blendHex(s.error, s.bg, 0.12)],
				["md-diff-ins", s.strongFg, blendHex(s.ok, s.bg, 0.12)],
				["md-diff-del-on-modified", s.strongFg, blendHex(s.error, mdModBg, 0.12)],
				["md-diff-ins-on-modified", s.strongFg, blendHex(s.ok, mdModBg, 0.12)],
				["csv-diff-old", s.strongFg, blendHex(s.error, s.bg, 0.12)],
				["csv-diff-new", s.strongFg, blendHex(s.ok, s.bg, 0.12)],
				["csv-row-added", s.fg, blendHex(s.ok, s.bg, 0.12)],
				["csv-row-removed", s.fg, blendHex(s.error, s.bg, 0.12)],
				["csv-cell-changed", s.fg, blendHex(s.warning, s.bg, 0.14)],
				["csv-stat.added", s.chromeOk, s.panelBg],
				["csv-stat.removed", s.chromeError, s.panelBg],
				["csv-stat.modified", s.chromeWarning, s.panelBg],
				["review-rendered-pane-label", s.strongFg, s.bg],
			];
			for (const [label, fg, bg] of pairs) {
				const ratio = contrast(fg, bg);
				if (ratio < TEXT) failures.push(`${name} ${label}: ${ratio.toFixed(2)} < ${TEXT}`);
			}
		}
		expect(failures).toEqual([]);
	});

	test("[CTR-07][CTR-10][REQ-14][REQ-15] Review.tsx has no inline <style> override, enforces strict DOMPurify config & wires shell Escape", () => {
		const revSrc = readSrc("src/view/editor/Review.tsx");
		expect(revSrc).not.toContain("<style>");
		expect(revSrc).toContain("FORBID_TAGS");
		expect(revSrc).toContain("FORBID_ATTR");
		expect(revSrc).toContain("shouldCloseComparisonOnEscape");
		expect(revSrc).toContain('s.centerView = "editors"');
		const cssSrc = readSrc("src/view/style.css");
		expect(cssSrc).toMatch(/\.review-csv-table \.csv-row-removed\s*\{[^}]*color:\s*var\(--fg\)/);
		expect(cssSrc).toMatch(/\.md-diff-del\s*\{[^}]*color:\s*var\(--strong-fg\)/);
		expect(cssSrc).toMatch(/\.md-diff-ins\s*\{[^}]*color:\s*var\(--strong-fg\)/);
	});

	test("[REQ-11][REQ-12][REQ-13][REQ-18][REQ-19][CTR-10] Git.tsx & StatusBar.tsx wire multi-repo overflow, Primary banners, Graph a11y & count tooltip", () => {
		const gitSrc = readSrc("src/view/panels/Git.tsx");
		expect(gitSrc).toContain("makeForRepo(activeRepo)");
		expect(gitSrc).toContain("draftMessageForRepo(activeRepo)");
		expect(gitSrc).toContain("<Show when={isPrim()}>\n\t\t\t\t\t\t\t\t\t<BranchMismatchBanner />\n");
		// What may have to change along with it stands under the commit, not over its message (ADR 0108).
		expect(gitSrc.match(/<\/form>\s*<\/Show>\s*(<Show when=\{isPrim\(\)\}>\s*)?<DocDriftAdvisory \/>/g)).toHaveLength(2);
		expect(gitSrc.match(/<DocDriftAdvisory \/>/g)).toHaveLength(2);
		expect(gitSrc).toContain("props.repo.error");
		expect(gitSrc).toContain('aria-expanded={c.files.length > 0 ? (expanded() ? "true" : "false") : undefined}');
		expect(gitSrc).toContain("folderMenu(");

		const statusSrc = readSrc("src/view/StatusBar.tsx");
		expect(statusSrc).toContain("if (hit?.status) return hit;");
		expect(statusSrc).toContain("total changed");
		// What is said aloud: that a merge is not finished, and how many files a button of a chosen row works on.
		expect(statusSrc).toContain("behind` : \"\"}${stepUnderWay(activeSt())}, ");
		expect(gitSrc).toContain('aria-label={`${props.staged ? "Unstage" : "Stage"} ${chosenSaid(name(), many())}`}');
		expect(gitSrc).toContain('"Discard the changes to"} ${chosenSaid(name(), many())}`}');
	});

	test("[REQ-15][CTR-10][REQ-06][ERR-08][REQ-03][ERR-01][REQ-07][REQ-19] Pass 1 QA D1/D2/D5/D6 ratchets: narrow Rendered MD stacking, unfiltered discardMany, staged submodule showChange & error-gated Init CTA", async () => {
		// D1: narrow (<=720px) Rendered Markdown split stacks as flex-column with min-height: auto & flex: none (zero pane overlap)
		const cssSrc = readSrc("src/view/style.css");
		const narrowBlock = cssSrc.slice(cssSrc.indexOf("@media (max-width: 720px)"), cssSrc.indexOf(".review-csv-wrap"));
		expect(narrowBlock).toMatch(/\.review-rendered-split\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column/);
		expect(narrowBlock).toMatch(/\.review-rendered-pane\s*\{[^}]*min-height:\s*auto/);
		expect(narrowBlock).toMatch(/\.review-rendered-pane\s*\{[^}]*flex:\s*none/);

		// D2: Git.tsx passes unfiltered lists (ordinaryChanges/rOrdinary/folder.files) to discardMany so browser-host untracked skip notice fires
		const gitSrc = readSrc("src/view/panels/Git.tsx");
		expect(gitSrc).not.toContain("discardMany(discardableChanges()");
		expect(gitSrc).not.toContain("discardMany(rDiscardable()");
		expect(gitSrc).not.toContain("discardMany(folderDiscardable()");
		expect(gitSrc).not.toContain("discardMany(discardable,");
		expect(gitSrc).toContain("discardMany(ordinaryChanges()");
		expect(gitSrc).toContain("discardMany(rOrdinary()");
		expect(gitSrc).toContain("discardMany(folderNode().files");

		// D5: showChange in src/view/git.ts guards staged tracked submodules with ownRepositoryNote too (verified behaviorally below)
		const viewGitSrc = readSrc("src/view/git.ts");
		expect(viewGitSrc).toContain('if (staged && isOwnRepository(file)) return notify(ownRepositoryNote(file, "There is no change of it to show here."));');

		// D6/D8: single-root Initialize CTA is gated by !gitFailure() and overflow menu gates via canOfferGitInit
		expect(gitSrc).toContain("!multiRepo() && currentStatus() === null && !gitFailure()");
		expect(gitSrc).toContain("canOfferGitInit(");
	});

	test("[REQ-10][REQ-06][ERR-08] Pass 1 QA D2 & D3 behavioral ratchets: 1-tracked+1-untracked browser skip notice & git-blame-line trailing-newline line 3 EOF + non-Git secondary folder", async () => {
		// D2 behavioral: 1 tracked + 1 untracked in browser host must show desktop-only skip notice in choose()
		const ws: Workspace = {
			id: "ws-qa-d2d3",
			root: "/repoA",
			name: "qa",
			folders: [
				{ path: "/repoA", name: "RepoA", primary: true },
				{ path: "/plainB", name: "PlainB", primary: false },
			],
		};
		const baseCalls: string[] = [];
		await withMockBackendWs(
			async (method, args) => {
				if (method === "read") return { text: "line1\nline2\n", encoding: "utf8", binary: false, size: 12, mtime: 100 };
				if (method === "gitBase") {
					baseCalls.push(String(args[0]));
					return "line1\nline2\n";
				}
				if (method === "gitBlameLine") return null;
				if (method === "gitRepos") {
					return [
						{ root: "/repoA", name: "RepoA", readOnly: false, status: { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [] } },
						{ root: "/plainB", name: "PlainB", readOnly: false, status: null },
					];
				}
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = ws;
					s.info = { host: "browser", platform: "linux", app: "test" } as any;
					s.messages = [];
				});
				flush();
				await refreshGit();

				// D2: 1 tracked + 1 untracked -> choose() prompt MUST mention 1 untracked file skipped!
				let promptSeen = "";
				chooseHandler = async (p) => {
					promptSeen = p;
					return null;
				};
				await discardMany([
					{ path: "/repoA/a.ssl", staged: null, unstaged: "modified" },
					{ path: "/repoA/new.ssl", staged: null, unstaged: "untracked" },
				]);
				expect(promptSeen).toMatch(/1 untracked file is skipped.*desktop app/i);

				// D3 (1): "line1\nline2\n" has 2 lines on disk; cursor on line 3 MUST report past EOF (2 lines)!
				await openFile("/repoA/twoLines.ssl");
				setState((s) => {
					s.cursor = { line: 3, column: 1 };
					s.messages = [];
				});
				flush();
				runCommand("git-blame-line");
				await rest(40);
				flush();
				const msgs = snapshot(state).messages.map((m) => m.text);
				expect(msgs.some((t) => /past the end of the saved file on disk \(2 lines\)/i.test(t))).toBe(true);
				closeTab("/repoA/twoLines.ssl");

				// D3 (2): file in non-Git secondary folder (/plainB) MUST NOT fall back to Primary or call gitBase
				baseCalls.length = 0;
				await openFile("/plainB/plain.ssl");
				setState((s) => {
					s.cursor = { line: 3, column: 1 };
					s.messages = [];
				});
				flush();
				runCommand("git-blame-line");
				await rest(40);
				flush();
				expect(baseCalls).toEqual([]);
				expect(snapshot(state).messages.some((m) => /outside Git or untracked/i.test(m.text))).toBe(true);
				closeTab("/plainB/plain.ssl");

				// D5 behavioral: showChange on a STAGED tracked submodule notifies ownRepositoryNote without calling gitBase
				baseCalls.length = 0;
				setState((s) => {
					s.messages = [];
				});
				flush();
				await showChange({ path: "/repoA/libs/submod", staged: "modified", unstaged: null, repository: true }, true);
				flush();
				expect(baseCalls).toEqual([]);
				expect(snapshot(state).messages.some((m) => /repository of its own/i.test(m.text))).toBe(true);

				setState((s) => {
					s.workspace = null;
				});
				flush();
			},
		);
	});

	test("[REQ-15][CTR-10][ERR-01][REQ-07][REQ-19] Pass 2 QA D7 & D8 ratchets: .diff-sides wraps cleanly at narrow width & multi-repo Init CTA isolates sibling repo errors", async () => {
		// D7: .diff-sides & .diff-size allow wrapping cleanly without right-edge clipping, and narrow <=720px hides duplicate .diff-sides.rendered
		const cssSrc = readSrc("src/view/style.css");
		expect(cssSrc).toMatch(/\.diff-sides\s*>\s*span\s*\{[^}]*min-width:\s*0/);
		expect(cssSrc).toMatch(/\.diff-sides\.inline\s*\{[^}]*flex-wrap:\s*wrap/);
		const diffSizeRule = /\.diff-sides\s+\.diff-size\s*\{[^}]*\}/.exec(cssSrc)?.[0] ?? "";
		expect(diffSizeRule).not.toContain("white-space: nowrap");
		expect(diffSizeRule).toMatch(/overflow-wrap:\s*break-word/);
		const lastChildRule = /\.diff-sides:not\(\.inline\)\s*>\s*span:last-child\s*\{[^}]*\}/.exec(cssSrc)?.[0] ?? "";
		expect(lastChildRule).not.toContain("white-space: nowrap");
		const narrowBlock = cssSrc.slice(cssSrc.indexOf("@media (max-width: 720px)"), cssSrc.indexOf(".review-csv-wrap"));
		expect(narrowBlock).toMatch(/\.diff-sides\.rendered\s*\{[^}]*display:\s*none/);

		// D8: canOfferGitInit isolates sibling repo errors in multi-root mode while still blocking single-root gitFailure
		const gitTreeMod = await import("../src/view/panels/gitTree");
		const canOfferGitInit = (gitTreeMod as any).canOfferGitInit as (o: { multiRepo: boolean; gitFailure: string; repoError?: string }) => boolean;
		expect(typeof canOfferGitInit).toBe("function");
		expect(canOfferGitInit({ multiRepo: false, gitFailure: "", repoError: undefined })).toBe(true);
		expect(canOfferGitInit({ multiRepo: false, gitFailure: "git missing", repoError: undefined })).toBe(false);
		expect(canOfferGitInit({ multiRepo: true, gitFailure: "RepoB: corrupt index", repoError: "corrupt index" })).toBe(false);
		expect(canOfferGitInit({ multiRepo: true, gitFailure: "RepoB: corrupt index", repoError: undefined })).toBe(true);
		expect(readSrc("src/view/panels/Git.tsx")).toContain("canOfferGitInit(");
	});
});

// =============================================================================
// 4. Cycle 2 Adversarial Hardening: RO/Multi-Root, ReviewView Focus, Async Staleness,
//    Solid 2.0.3 Live Mounts, Shared-Repo Seams & Untitled Review Paths
// =============================================================================
describe("Cycle 2 Adversarial Hardening: RO/multi-root, ReviewView focus, async staleness & Solid 2.0.3 live mounts", () => {
	test("[ERR-06][REQ-08][REQ-09][REQ-19] Cycle 2 D2: resolveGitCommandRepo matches folderRoots for merged shared RO repos before prompts/saves", async () => {
		const calls: string[] = [];
		let promptCalls = 0;
		const ws: Workspace = {
			id: "ws-c2-d2",
			root: "/mono/pkgB",
			name: "Mono",
			folders: [
				{ path: "/mono/pkgA", name: "PkgA", primary: false, readOnly: true },
				{ path: "/mono/pkgB", name: "PkgB", primary: true, readOnly: false },
			],
		};
		const mergedRepo: WorkspaceGitRepo = {
			root: "/mono/pkgA",
			repoTop: "/mono",
			name: "PkgA",
			folderRoots: ["/mono/pkgA", "/mono/pkgB"],
			readOnly: true,
			status: { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [] },
		};
		await withMockBackendWs(
			async (method, args) => {
				calls.push(`${method}:${String(args[0] ?? "")}`);
				if (method === "gitRepos") return [mergedRepo];
				if (method === "gitBranches") {
					return { current: "main", branches: [{ name: "main", current: true }, { name: "feat", current: false }], remote: [], further: [] };
				}
				if (method === "gitStash" && args[0] === "list") {
					return { ok: true, message: "1 stash", entries: [{ ref: "stash@{0}", message: "WIP" }] };
				}
				if (method === "read") return { text: "old\n", encoding: "utf8", binary: false, size: 4, mtime: 100 };
				return { ok: true, message: "ok" };
			},
			async () => {
				setState((s) => {
					s.workspace = ws;
					s.messages = [];
				});
				flush();
				await refreshGit();
				await openFile("/mono/pkgB/dirty.ssl");
				setState((s) => {
					s.dirty["/mono/pkgB/dirty.ssl"] = true;
				});
				flush();

				quickPickHandler = async () => {
					promptCalls++;
					return "feat";
				};
				const askedOf: string[] = [];
				chooseHandler = async (prompt: string) => {
					promptCalls++;
					askedOf.push(prompt);
					return "Save all & continue";
				};
				calls.length = 0;
				await gitSwitchBranchForRepo("/mono/pkgB");
				flush();
				// Which branch, and whether the locked folder may be switched: without that nothing is saved for it (ADR 0117).
				expect(promptCalls).toBe(2);
				expect(askedOf[0]).toContain("is marked read-only. Switch it to feat?");
				expect(calls.some((c) => c.startsWith("write:") || c.startsWith("gitCheckout:"))).toBe(false);

				// Stash on /mono/pkgB must omit push/pop in top QuickPick and apply/pop in follow-up
				const topItems: string[] = [];
				const followupItems: string[] = [];
				let step = 0;
				quickPickHandler = async (opts) => {
					step++;
					if (step === 1) {
						topItems.push(...(opts?.items ?? []).map((i: any) => i.value));
						return "list";
					}
					if (step === 2) return "stash@{0}";
					followupItems.push(...(opts?.items ?? []).map((i: any) => i.value));
					return null;
				};
				await gitStashForRepo("/mono/pkgB");
				expect(topItems).toEqual(["list"]);
				expect(followupItems).toEqual(["copy"]);
			},
		);
	});

	test("[REQ-14][REQ-16][CTR-10] Cycle 2 D3: ReviewView restores focus on inner close, keeps sidebar focus on sidebar Esc, guards IME Esc, and focusCenterSurface targets .diff", async () => {
		const focusEvents: string[] = [];
		const stopFocus = focusRequest.listen((target) => focusEvents.push(target));
		try {
			// 1. focusCenterSurface must find focusable controls inside `.diff` (not nonexistent `.review-view` or an earlier tab-strip button)
			const center = new MockElement("main", "center");
			const editors = center.appendChild(new MockElement("div", "editors"));
			const tabsRow = editors.appendChild(new MockElement("div", "tabs-row"));
			const tabCloseBtn = tabsRow.appendChild(new MockElement("button", "close"));
			const diff = editors.appendChild(new MockElement("div", "diff"));
			const closeBtn = diff.appendChild(new MockElement("button", "primary"));
			const focused = focusCenterSurface(center as any, "editors", true, true);
			expect(focused).toBe(true);
			expect(closeBtn.focused).toBe(true);
			expect(tabCloseBtn.focused).toBe(false);

			// 2. Closing ReviewView when focus dropped to document.body fires focusEditor()
			await openComparison({
				title: "Diff Focus",
				path: "/ws/a.ssl",
				before: "a\n",
				after: "b\n",
				beforeLabel: "HEAD",
				afterLabel: "Working",
				language: "ssl",
			});
			flush();
			(globalThis as any).document.activeElement = mockBody;
			const dispose1 = createRoot((d) => {
				ReviewView();
				return d;
			});
			flush();
			closeReview();
			flush();
			dispose1();
			await Promise.resolve();
			expect(focusEvents).toContain("editor");

			// 3. Closing comparison via sidebar Escape keeps connected sidebar focus intact (zero focusEditor steal)
			focusEvents.length = 0;
			await openComparison({
				title: "Diff Sidebar Esc",
				path: "/ws/a.ssl",
				before: "a\n",
				after: "b\n",
				beforeLabel: "HEAD",
				afterLabel: "Working",
				language: "ssl",
			});
			flush();
			const sidebarRow = new MockElement("button", "tree-row git-row");
			(globalThis as any).document.activeElement = sidebarRow;
			const dispose2 = createRoot((d) => {
				ReviewView();
				return d;
			});
			flush();
			dispatchWindowEvent("keydown", {
				key: "Escape",
				defaultPrevented: false,
				isComposing: false,
				keyCode: 27,
				target: sidebarRow,
				preventDefault() {},
			});
			await Promise.resolve();
			flush();
			expect(review()).toBeNull();
			dispose2();
			await Promise.resolve();
			expect(focusEvents).toEqual([]);
			expect((globalThis as any).document.activeElement).toBe(sidebarRow);

			// 4. Review.tsx onKey guards IME composition (e.isComposing || e.keyCode === 229)
			const revSrc = readSrc("src/view/editor/Review.tsx");
			const onKeyBlock = revSrc.slice(revSrc.indexOf("const onKey ="), revSrc.indexOf("return (\n\t\t<CenterTabStrip"));
			expect(onKeyBlock).toContain("e.isComposing");
			expect(onKeyBlock).toContain("e.keyCode === 229");
		} finally {
			stopFocus();
		}
	});

	test("[STATE-08][REQ-06][REQ-08][REQ-09][REQ-10][ERR-06] Cycle 2 D4: async continuation staleness & mid-dialog RO guards across branch, stash, blame, discard & reconcile", async () => {
		const calls: string[] = [];
		const wsAB: Workspace = {
			id: "ws-ab",
			root: "/wsA",
			name: "AB",
			folders: [
				{ path: "/wsA", name: "A", primary: true },
				{ path: "/wsB", name: "B", primary: false },
			],
		};
		const wsAC: Workspace = {
			id: "ws-ac",
			root: "/wsA",
			name: "AC",
			folders: [
				{ path: "/wsA", name: "A", primary: true },
				{ path: "/wsC", name: "C", primary: false },
			],
		};
		const wsOther: Workspace = {
			id: "ws-other",
			root: "/wsOther",
			name: "Other",
			folders: [{ path: "/wsOther", name: "Other", primary: true }],
		};
		let releaseSizes: (() => void) | null = null;
		/** Another project is opened in the place of this one, as from another browser tab: what the app does of it at once. */
		const opensInstead = (ws: Workspace) => {
			void handleRemoteWorkspaceChange(structuredClone(ws), "reset");
			flush();
		};

		await withMockBackendWs(
			async (method, args) => {
				calls.push(`${method}:${String(args[0] ?? "")}`);
				if (method === "gitRepos") {
					return (snapshot(state).workspace?.folders ?? []).map((f) => ({
						root: f.path,
						name: f.name,
						folderRoots: [f.path],
						readOnly: Boolean(f.readOnly),
						status: { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [] },
					}));
				}
				if (method === "gitStatus") return { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [] };
				if (method === "gitBranches") {
					return { current: "main", branches: [{ name: "main", current: true }, { name: "feat", current: false }], remote: [], further: [] };
				}
				if (method === "gitStash" && args[0] === "list") {
					return { ok: true, message: "1 stash", entries: [{ ref: "stash@{0}", message: "WIP" }] };
				}
				if (method === "gitBlameLine") {
					return { sha: "abcdef1234567890abcdef1234567890abcdef12", shortSha: "abcdef1", author: "Dev", date: "2026-12-06", summary: "fix" };
				}
				if (method === "gitCommitFile") return { before: "a\n", after: "b\n" };
				if (method === "read") return { text: "v1\n", encoding: "utf8", binary: false, size: 3, mtime: 100 };
				// What a project that is opened asks for first.
				if (method === "settings") return { settings: structuredClone(origStateSettings), effective: structuredClone(origStateSettings) };
				if (/^(?:project|lspState|unsavedKept|recentFolders|docs|files)$/.test(method)) return method === "project" || method === "lspState" ? null : [];
				if (method === "sizes") {
					if (releaseSizes) {
						await new Promise<void>((r) => {
							const prev = releaseSizes;
							releaseSizes = () => {
								r();
								prev?.();
							};
						});
					}
					return {};
				}
				return { ok: true, message: "ok" };
			},
			async () => {
				// 1. gitSwitchBranchForRepo: workspace switches during branch QuickPick -> zero gitCheckout!
				setState((s) => {
					s.workspace = structuredClone(wsAB);
				});
				flush();
				await refreshGit();
				calls.length = 0;
				quickPickHandler = async () => {
					opensInstead(wsOther);
					return "feat";
				};
				await gitSwitchBranchForRepo("/wsA");
				expect(calls.some((c) => c.startsWith("gitCheckout:"))).toBe(false);

				// 2. gitSwitchBranchForRepo: mid-dialog RO lock toggled during branch QuickPick -> zero gitCheckout!
				setState((s) => {
					s.workspace = structuredClone(wsAB);
					s.messages = [];
				});
				flush();
				await refreshGit();
				calls.length = 0;
				quickPickHandler = async () => {
					setState((s) => {
						s.workspace = {
							...structuredClone(wsAB),
							folders: [
								{ path: "/wsA", name: "A", primary: true, readOnly: true },
								{ path: "/wsB", name: "B", primary: false },
							],
						};
					});
					flush();
					return "feat";
				};
				await gitSwitchBranchForRepo("/wsA");
				expect(calls.some((c) => c.startsWith("gitCheckout:"))).toBe(false);

				// 3. gitStashForRepo: workspace switches during ask() -> zero gitStash("push")!
				setState((s) => {
					s.workspace = structuredClone(wsAB);
				});
				flush();
				await refreshGit();
				calls.length = 0;
				quickPickHandler = async () => "push";
				askHandler = async () => {
					opensInstead(wsAC);
					return "my wip";
				};
				await gitStashForRepo("/wsA");
				expect(calls.some((c) => c === "gitStash:push")).toBe(false);

				// 4. gitStashForRepo: mid-dialog RO lock toggled during ask() -> zero gitStash("push")!
				setState((s) => {
					s.workspace = structuredClone(wsAB);
				});
				flush();
				await refreshGit();
				calls.length = 0;
				quickPickHandler = async () => "push";
				askHandler = async () => {
					setState((s) => {
						s.workspace = {
							...structuredClone(wsAB),
							folders: [
								{ path: "/wsA", name: "A", primary: true, readOnly: true },
								{ path: "/wsB", name: "B", primary: false },
							],
						};
					});
					flush();
					return "my wip";
				};
				await gitStashForRepo("/wsA");
				expect(calls.some((c) => c === "gitStash:push")).toBe(false);

				// 5. gitBlameLineCommand: workspace switches during QuickPick -> zero gitCommitFile / openComparison!
				setState((s) => {
					s.workspace = structuredClone(wsAB);
					s.cursor = { line: 1, column: 1 };
				});
				flush();
				await openFile("/wsA/calc.ssl");
				calls.length = 0;
				quickPickHandler = async () => {
					opensInstead(wsOther);
					return "diff";
				};
				runCommand("git-blame-line");
				await rest(40);
				flush();
				expect(calls.some((c) => c.startsWith("gitCommitFile:"))).toBe(false);
				expect(review()).toBeNull();

				// 6. discard & discardMany: same-Primary switch ([A, B] -> [A, C]) AND mid-dialog RO lock during choose() -> zero gitDiscard!
				setState((s) => {
					s.workspace = structuredClone(wsAB);
				});
				flush();
				await refreshGit();
				calls.length = 0;
				chooseHandler = async (_p, opts) => {
					opensInstead(wsAC);
					return opts?.[0] ?? null;
				};
				await discard({ path: "/wsB/item.ssl", staged: null, unstaged: "modified" });
				expect(calls.some((c) => c.startsWith("gitDiscard:"))).toBe(false);

				setState((s) => {
					s.workspace = structuredClone(wsAB);
				});
				flush();
				await refreshGit();
				calls.length = 0;
				chooseHandler = async (_p, opts) => {
					setState((s) => {
						s.workspace = {
							...structuredClone(wsAB),
							folders: [
								{ path: "/wsA", name: "A", primary: true, readOnly: true },
								{ path: "/wsB", name: "B", primary: false },
							],
						};
					});
					flush();
					return opts?.[0] ?? null;
				};
				await discardMany([
					{ path: "/wsA/one.ssl", staged: null, unstaged: "modified" },
					{ path: "/wsA/two.ssl", staged: null, unstaged: "modified" },
				]);
				expect(calls.some((c) => c.startsWith("gitDiscard:"))).toBe(false);

				// 7. reconcileOpenTabsForRepo: the project is opened anew during backend.sizes() -> does NOT remove its open tabs!
				setState((s) => {
					s.workspace = structuredClone(wsAB);
				});
				flush();
				await refreshGit();
				await openFile("/wsA/keep.ssl");
				expect(documents.has("/wsA/keep.ssl")).toBe(true);
				releaseSizes = () => {};
				const recPromise = reconcileOpenTabsForRepo("/wsA");
				await rest(15);
				const finish = releaseSizes;
				releaseSizes = null;
				// Opened anew, with the file open again: what was asked before is about files of then.
				opensInstead(wsAB);
				await openFile("/wsA/keep.ssl");
				finish?.();
				await recPromise;
				expect(documents.has("/wsA/keep.ssl")).toBe(true);
			},
		);
	});

	test("[REQ-09] what a stash or a branch changes on the disk is one change of the tree, however many files are open", async () => {
		// Each version of the tree has the documents read through for their links: with 57 files open a stash took nine seconds.
		const ws: Workspace = { id: "ws-many", root: "/many", name: "Many", folders: [{ path: "/many", name: "Many", primary: true }] };
		const names = ["a.ssl", "b.ssl", "c.md", "d.sql"].map((name) => `/many/${name}`);
		let text = ":RETURN 1;\n";
		let mtime = 1;
		await withMockBackendWs(
			async (method, args) => {
				if (method === "gitRepos") return [{ root: "/many", name: "Many", folderRoots: ["/many"], readOnly: false, status: { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [] } }];
				if (method === "gitStatus") return { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [] };
				if (method === "sizes") return Object.fromEntries((args[0] as string[]).map((path) => [path, text.length]));
				if (method === "read") return { text, encoding: "utf-8", binary: undefined, size: text.length, mtime };
				return { ok: true, message: "ok" };
			},
			async () => {
				setState((s) => {
					s.workspace = structuredClone(ws);
				});
				flush();
				await refreshGit();
				for (const path of names) await openFile(path);
				text = ":RETURN 2;\n";
				mtime = 2;
				const before = snapshot(state).treeVersion;
				await reconcileOpenTabsForRepo("/many");
				flush();
				expect(names.map((path) => documents.get(path)?.model.getValue())).toEqual(names.map(() => text));
				expect(snapshot(state).treeVersion).toBe(before);
			},
		);
	});

	test("[STATE-01][STATE-02][STATE-08][REQ-15][REQ-18][REQ-19][ERR-01] Cycle 2 D5 & D10: live Solid 2.0.3 createRoot mounts of useGit, GitPanel, ReviewView (all 4 modes), StatusBar & unmounted full-reset cleanup emit 0 diagnostics", async () => {
		const wsA: Workspace = {
			id: "ws-live-a",
			root: "/liveA",
			name: "LiveA",
			folders: [
				{ path: "/liveA", name: "LiveA", primary: true },
				{ path: "/liveB", name: "LiveB", primary: false },
			],
		};
		let repoCallCount = 0;
		const warnings = await captureSolidDiagnostics(async () => {
			await withMockBackendWs(
				async (method) => {
					if (method === "gitRepos") {
						repoCallCount++;
						return [
							{
								root: "/liveA",
								repoTop: "/liveA",
								name: "LiveA",
								folderRoots: ["/liveA"],
								readOnly: false,
								status: {
									branch: "main",
									detached: false,
									initial: false,
									ahead: 0,
									behind: 0,
									files: [{ path: "/liveA/a.ssl", staged: "modified", unstaged: "modified" }],
								},
							},
							{
								root: "/liveB",
								repoTop: "/liveB",
								name: "LiveB",
								folderRoots: ["/liveB"],
								readOnly: true,
								status: null,
							},
						];
					}
					if (method === "gitRecentLog" || method === "gitTicketLog" || method === "listDocs" || method === "files") return [];
					if (method === "settings") return { settings: structuredClone(origStateSettings), effective: structuredClone(origStateSettings) };
					if (method === "project") return null;
					if (method === "docAudit") return { issues: [], unusedAttachments: [] };
					return null;
				},
				async () => {
					// 1. Mount useGit, GitPanel, StatusBar from workspace=null -> multi-root -> full reset
					let disposeShell: (() => void) | undefined;
					let disposeGit1: (() => void) | undefined;
					try {
						createRoot((d) => {
							disposeShell = d;
							useGit();
							StatusBar();
						});
						createRoot((d) => {
							disposeGit1 = d;
							GitPanel();
						});
						flush();
						setState((s) => {
							s.workspace = structuredClone(wsA);
						});
						flush();
						await rest(25);
						await refreshGit();
						flush();

						// Set draft/filter/focus via GitPanel test seam, unmount GitPanel, fire full reset to SAME workspace A, remount -> must be wiped!
						const panelTest = (gitPanelMod as any).gitPanelStateForTest as
							| (() => {
									drafts: () => Record<string, string>;
									selectedRepos: () => Set<string>;
									focusedRepo: () => string | null;
									seedForTest: (drafts: Record<string, string>, selected: string[], focused: string | null) => void;
							  })
							| undefined;
						expect(typeof panelTest).toBe("function");
						const ps = panelTest!();
						ps.seedForTest({ "/liveA": "Stale draft" }, ["/liveA"], "/liveA");
						flush();
						expect(ps.drafts()["/liveA"]).toBe("Stale draft");
						expect(ps.selectedRepos().size).toBe(1);
						expect(ps.focusedRepo()).toBe("/liveA");

						// Unmount GitPanel BEFORE full workspace reset!
						disposeGit1?.();
						disposeGit1 = undefined;
						const callsBeforeReset = repoCallCount;
						await handleRemoteWorkspaceChange(structuredClone(wsA), "reset");
						flush();
						await rest(25);

						// Even while GitPanel was unmounted, full reset wiped module-level drafts/filter/focus AND re-polled useGit!
						expect(ps.drafts()).toEqual({});
						expect(ps.selectedRepos().size).toBe(0);
						expect(ps.focusedRepo()).toBeNull();
						expect(repoCallCount).toBeGreaterThan(callsBeforeReset);

						// Remount GitPanel cleanly after reset
						let disposeGit2: (() => void) | undefined;
						try {
							createRoot((d) => {
								disposeGit2 = d;
								GitPanel();
							});
							flush();
						} finally {
							disposeGit2?.();
						}

						// 2. Mount ReviewView across all 4 formats: Code Split, Rendered Markdown, CSV Table, and Actionable
						const reviewCases = [
							{ title: "Code Split", path: "/liveA/a.ssl", original: "a\n", proposed: "b\n", language: "ssl", compare: { left: "HEAD", right: "Now" }, onAccept: () => {} },
							{ title: "MD Rendered", path: "/liveA/README.md", original: "# Old\n\nHi\n", proposed: "# New\n\nHi\n", language: "markdown", compare: { left: "HEAD", right: "Now" }, onAccept: () => {} },
							{ title: "CSV Table", path: "/liveA/data.csv", original: "id,v\n1,a\n", proposed: "id,v\n1,b\n2,c\n", language: "plaintext", compare: { left: "HEAD", right: "Now" }, onAccept: () => {} },
							{ title: "Actionable", path: "/liveA/a.ssl", original: "x\n", proposed: "y\n", language: "ssl", onAccept: async () => {} },
						];
						for (const rc of reviewCases) {
							await openReview(rc);
							flush();
							let disposeRev: (() => void) | undefined;
							try {
								createRoot((d) => {
									disposeRev = d;
									ReviewView();
								});
								flush();
								// Verify Review codeFont reset reacts cleanly when setting returns to default
								setState((s) => {
									s.settings.codeFont = "JetBrains Mono";
								});
								flush();
								setState((s) => {
									s.settings.codeFont = "";
								});
								flush();
								closeReview();
								flush();
							} finally {
								disposeRev?.();
							}
						}
					} finally {
						disposeGit1?.();
						disposeShell?.();
					}
				},
			);
		});
		expect(warnings).toEqual([]);

		// Zero unguarded `st()!` or `currentStatus()!` non-null assertions in Git.tsx
		const gitSrc = readSrc("src/view/panels/Git.tsx");
		expect(gitSrc).not.toMatch(/\bst\(\)!/);
		expect(gitSrc).not.toMatch(/\bcurrentStatus\(\)!/);
	});

	test("[REQ-12][REQ-13][REQ-19] Cycle 2 D8: shared-repo multi-root commit draft paths and Graph/Ticket commit file open resolve sibling folders cleanly", async () => {
		const gitTreeMod = await import("../src/view/panels/gitTree");
		const resolveCommitFileTarget = (gitTreeMod as any).resolveCommitFileTarget as
			| ((
					file: { path: string; repoPath?: string; inWorkspace?: boolean },
					repo: { root: string; repoTop?: string | null; folderRoots?: readonly string[] } | null | undefined,
					workspaceRoot?: string | null,
					workspaceFolderRoots?: readonly string[],
			  ) => { fullPath: string | null; repoPath: string | undefined; inWorkspace: boolean; gitTarget: string; displayPath: string } | null)
			| undefined;
		const buildRepoCommitDraft = (gitTreeMod as any).buildRepoCommitDraft as
			| ((opts: {
					staged: readonly { path: string; staged: string | null }[];
					repo?: { root: string; repoTop?: string | null; folderRoots?: readonly string[] } | null;
					fallbackRoot?: string;
					ticketKey?: string;
					ticketTitle?: string;
			  }) => string)
			| undefined;

		expect(typeof resolveCommitFileTarget).toBe("function");
		expect(typeof buildRepoCommitDraft).toBe("function");

		const sharedRepo = {
			root: "/home/specs/mono/pkgA",
			repoTop: "/home/specs/mono",
			folderRoots: ["/home/specs/mono/pkgA", "/home/specs/mono/pkgB"],
		};

		// 1. Draft commit message for sibling pkgB file must NOT leak parent `/home/specs/` path into classification!
		const draft = buildRepoCommitDraft!({
			staged: [{ path: "/home/specs/mono/pkgB/notes.txt", staged: "modified" }],
			repo: sharedRepo,
		});
		expect(draft).toBe("Update notes.txt");
		expect(draft).not.toContain("/home/specs");
		expect(draft).not.toContain("spec");

		// 2. Graph/Ticket commit file inside sibling pkgB (marked inWorkspace: false by pkgA's git log) resolves to openable workspace path!
		const siblingTarget = resolveCommitFileTarget!(
			{ path: "pkgB/src/Calc.ssl", repoPath: "pkgB/src/Calc.ssl", inWorkspace: false },
			sharedRepo,
			"/home/specs/mono/pkgB", // even when pkgB is Primary at index 1!
			["/home/specs/mono/pkgA", "/home/specs/mono/pkgB"],
		);
		expect(siblingTarget).not.toBeNull();
		expect(siblingTarget!.inWorkspace).toBe(true);
		expect(siblingTarget!.fullPath).toBe("/home/specs/mono/pkgB/src/Calc.ssl");

		// 3. File truly outside ALL open folders in the monorepo remains inWorkspace: false
		const outsideTarget = resolveCommitFileTarget!(
			{ path: "pkgC/secret.ssl", repoPath: "pkgC/secret.ssl", inWorkspace: false },
			sharedRepo,
			"/home/specs/mono/pkgA",
			["/home/specs/mono/pkgA", "/home/specs/mono/pkgB"],
		);
		expect(outsideTarget).not.toBeNull();
		expect(outsideTarget!.inWorkspace).toBe(false);
		expect(outsideTarget!.fullPath).toBeNull();
	});

	test("[REQ-16][STATE-09][CTR-08] Cycle 2 D9: openReview preserves untitled:* paths intact and only calls keepTab after replacement confirmation", async () => {
		const ws: Workspace = {
			id: "ws-d9",
			root: "/ws",
			name: "ws",
			folders: [{ path: "/ws", name: "ws", primary: true }],
		};
		setState((s) => {
			s.workspace = ws;
			s.groups = [{ tabs: ["untitled:1", "/ws/preview.ssl"], active: "untitled:1", pinned: [], preview: "untitled:1" }];
			s.activeGroup = 0;
		});
		flush();

		// 1. Opening actionable review for untitled:1 keeps "untitled:1" intact (clearing preview = null)
		const opened1 = await openReview({
			title: "Tidy untitled",
			path: "untitled:1",
			original: "a\n",
			proposed: "b\n",
			language: "ssl",
			onAccept: async () => {},
		});
		flush();
		expect(opened1).toBe(true);
		expect(snapshot(state).groups[0]!.preview).toBeNull();

		// 2. While actionable review #1 is open, opening review #2 for preview tab "/ws/preview.ssl" and cancelling replacement MUST NOT promote preview tab!
		setState((s) => {
			s.groups[0]!.preview = "/ws/preview.ssl";
		});
		flush();
		chooseHandler = async (_prompt, opts) => opts?.[0] ?? null; // "Keep reviewing" (cancel replacement)
		const opened2 = await openReview({
			title: "Second review",
			path: "/ws/preview.ssl",
			original: "x\n",
			proposed: "y\n",
			language: "ssl",
			onAccept: async () => {},
		});
		flush();
		expect(opened2).toBe(false);
		expect(snapshot(state).groups[0]!.preview).toBe("/ws/preview.ssl");

		// 3. Accepting replacement DOES promote "/ws/preview.ssl" out of preview
		chooseHandler = async (_prompt, opts) => opts?.[1] ?? null; // "Replace"
		const opened3 = await openReview({
			title: "Second review confirmed",
			path: "/ws/preview.ssl",
			original: "x\n",
			proposed: "y\n",
			language: "ssl",
			onAccept: async () => {},
		});
		flush();
		expect(opened3).toBe(true);
		expect(snapshot(state).groups[0]!.preview).toBeNull();
	});

	test("[REQ-14][REQ-16][CTR-10][ERR-06][REQ-19] Cycle 2 Pass 2 D3-A, D3-B & P3: Start screen focus restoration, EditorGroup remount sidebar-focus preservation & consistent Git isRepoReadOnly", async () => {
		const shellEffectsMod = await import("../src/view/shellEffects");
		const shouldPreserve = (shellEffectsMod as any).shouldPreserveExternalFocusOnMount as
			| ((section: any, active: any, body: any) => boolean)
			| undefined;
		expect(typeof shouldPreserve).toBe("function");

		// 1. D3-A: focusCenterSurface focuses `.start[tabindex]` fallback even when Start buttons haven't rendered yet,
		//    and prefers `.start button:not([disabled])` once buttons are present.
		const centerCold = new MockElement("main", "center");
		const editorsCold = centerCold.appendChild(new MockElement("div", "editors"));
		const startCold = editorsCold.appendChild(new MockElement("div", "start", { tabindex: "-1" }));
		expect(focusCenterSurface(centerCold as any, "editors", true, false)).toBe(true);
		expect(startCold.focused).toBe(true);

		const centerWarm = new MockElement("main", "center");
		const editorsWarm = centerWarm.appendChild(new MockElement("div", "editors"));
		const startWarm = editorsWarm.appendChild(new MockElement("div", "start", { tabindex: "-1" }));
		const startBtn = startWarm.appendChild(new MockElement("button"));
		expect(focusCenterSurface(centerWarm as any, "editors", true, false)).toBe(true);
		expect(startBtn.focused).toBe(true);

		// D3-A live Start mount: caches ./commands across remounts & renders synchronously on remount (0 Solid warnings)
		const { Start } = await import("../src/view/Start");
		const startWarnings = await captureSolidDiagnostics(async () => {
			let d1: (() => void) | undefined;
			let d2: (() => void) | undefined;
			try {
				createRoot((d) => {
					d1 = d;
					Start();
				});
				flush();
				await rest(25);
				d1?.();
				d1 = undefined;
				createRoot((d) => {
					d2 = d;
					Start();
				});
				flush();
			} finally {
				d1?.();
				d2?.();
			}
		});
		expect(startWarnings).toEqual([]);
		const startSrc = readSrc("src/view/Start.tsx");
		expect(startSrc).toContain("cachedCommands");
		expect(startSrc).toContain("tabindex={-1}");

		// 2. D3-B: shouldPreserveExternalFocusOnMount protects connected sidebar focus while allowing body/disconnected/inner focus
		const editorSection = new MockElement("section", "group active");
		const innerInput = editorSection.appendChild(new MockElement("textarea"));
		const sidebarRow = new MockElement("button", "tree-row git-row");
		const detachedRow = new MockElement("button", "tree-row git-row");
		detachedRow.isConnected = false;

		expect(shouldPreserve!(editorSection, sidebarRow, mockBody)).toBe(true);
		expect(shouldPreserve!(editorSection, mockBody, mockBody)).toBe(false);
		expect(shouldPreserve!(editorSection, null, mockBody)).toBe(false);
		expect(shouldPreserve!(editorSection, detachedRow, mockBody)).toBe(false);
		expect(shouldPreserve!(editorSection, innerInput, mockBody)).toBe(false);

		// D3-B live EditorGroup mount: mounting EditorGroup with a kept .ssl tab while focus is on `.tree-row.git-row`
		// MUST NOT steal focus into Monaco, whereas mounting when focus dropped to `document.body` DOES focus Monaco!
		const { EditorGroup } = await import("../src/view/editor/EditorGroup");
		const ws: Workspace = {
			id: "ws-d3b",
			root: "/ws",
			name: "ws",
			folders: [{ path: "/ws", name: "ws", primary: true }],
		};
		await withMockBackendWs(
			async (method) => {
				if (method === "read") return { text: ":RETURN 1;\n", encoding: "utf8", binary: false, size: 11, mtime: 100 };
				if (method === "gitStatus") return { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [] };
				if (method === "gitBase") return ":RETURN 0;\n";
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = ws;
				});
				flush();
				await openFile("/ws/sample.ssl", { keep: true });
				flush();

				// Case A: sidebar `.tree-row.git-row` is focused -> remounting EditorGroup does NOT call ed.focus()!
				codeEditorFocusCalls.length = 0;
				(globalThis as any).document.activeElement = sidebarRow;
				let disposeEg1: (() => void) | undefined;
				try {
					createRoot((d) => {
						disposeEg1 = d;
						EditorGroup({ index: 0 });
					});
					flush();
				} finally {
					disposeEg1?.();
				}
				expect(codeEditorFocusCalls.length).toBe(0);

				// Case B: inner ReviewView closed and focus dropped to document.body -> remounting EditorGroup DOES call ed.focus()!
				codeEditorFocusCalls.length = 0;
				(globalThis as any).document.activeElement = mockBody;
				let disposeEg2: (() => void) | undefined;
				try {
					createRoot((d) => {
						disposeEg2 = d;
						EditorGroup({ index: 0 });
					});
					flush();
				} finally {
					disposeEg2?.();
				}
				expect(codeEditorFocusCalls.length).toBeGreaterThan(0);
			},
		);

		// 3. P3: Git.tsx uses isRepoReadOnly consistently for primaryReadOnly, file row menu, and .git-repo-hdr lock badge
		const gitSrc = readSrc("src/view/panels/Git.tsx");
		expect(gitSrc).toContain("const primaryReadOnly = () => Boolean(isRepoReadOnly(primaryRepo()) || isPrimaryReadOnly());");
		expect(gitSrc).toContain("const isRo = Boolean(isRepoReadOnly(fileRepo) || isPathReadOnly(file.path) || (!multiRepo() && repoReadOnly()));");
		expect(gitSrc).toContain("<Show when={isRepoReadOnly(repo)}>");
	});

	test("[REQ-14][REQ-16][CTR-10] Cycle 2 Pass 4 D3-B-MD & D3-B-Plan: MarkdownLiveEditor & PlanView preserve connected sidebar focus on remount while explicit open still focuses", async () => {
		const { shouldPreserveExternalFocusOnMount } = await import("../src/view/shellEffects");

		// 1. Behavioral ancestor check: `.group` container containing `.cm-md-host` or `.plan-canvas`
		const group = new MockElement("section", "group active");
		const mdHost = group.appendChild(new MockElement("div", "cm-md-host"));
		const cmContent = mdHost.appendChild(new MockElement("div", "cm-content"));
		const planCanvas = group.appendChild(new MockElement("div", "plan-canvas", { tabindex: "0" }));
		const sidebarRow = new MockElement("div", "tree-row git-row");

		// External connected sidebar focus must be preserved; body or inner focus must allow editor focus
		expect(shouldPreserveExternalFocusOnMount(mdHost.closest(".group") ?? mdHost, sidebarRow, mockBody)).toBe(true);
		expect(shouldPreserveExternalFocusOnMount(planCanvas.closest(".group") ?? planCanvas, sidebarRow, mockBody)).toBe(true);
		expect(shouldPreserveExternalFocusOnMount(mdHost.closest(".group") ?? mdHost, mockBody, mockBody)).toBe(false);
		expect(shouldPreserveExternalFocusOnMount(mdHost.closest(".group") ?? mdHost, cmContent, mockBody)).toBe(false);
		expect(shouldPreserveExternalFocusOnMount(planCanvas.closest(".group") ?? planCanvas, mockBody, mockBody)).toBe(false);
		expect(shouldPreserveExternalFocusOnMount(planCanvas.closest(".group") ?? planCanvas, planCanvas, mockBody)).toBe(false);

		// 2. D3-B-MD wiring: MarkdownLiveEditor guards mount cmView.focus() before & inside microtask with shouldPreserveExternalFocusOnMount
		const mdSrc = readSrc("src/view/editor/MarkdownLiveEditor.tsx");
		const mdMountBlock = mdSrc.slice(mdSrc.indexOf("syncCursorState(cmView, false);"), mdSrc.indexOf("cancelHover();"));
		expect(mdMountBlock).toContain("shouldPreserveExternalFocusOnMount(");
		expect(mdMountBlock.match(/shouldPreserveExternalFocusOnMount\(/g)?.length ?? 0).toBeGreaterThanOrEqual(2);

		// 3. D3-B-Plan wiring: PlanView guards mount canvas.focus() before & inside microtask with shouldPreserveExternalFocusOnMount
		const planSrc = readSrc("src/view/plan/PlanView.tsx");
		const planMountBlock = planSrc.slice(planSrc.indexOf("recheckPlan(model.uri.toString());"), planSrc.indexOf("const layoutInput = createMemo("));
		expect(planMountBlock).toContain("shouldPreserveExternalFocusOnMount(");
		expect(planMountBlock.match(/shouldPreserveExternalFocusOnMount\(/g)?.length ?? 0).toBeGreaterThanOrEqual(2);

		// 4. EditorGroup focusRequest listener retries liveEditorAt on microtask when explicit openFile({ keep: true }) races fresh CM6 registration
		const egSrc = readSrc("src/view/editor/EditorGroup.tsx");
		const stopFocusBlock = egSrc.slice(egSrc.indexOf("const stopFocus = focusRequest.listen("), egSrc.indexOf("setMountedEditor(editor);"));
		expect(stopFocusBlock).toContain("queueMicrotask(");
		expect(stopFocusBlock).toContain("liveEditorAt(props.index)");
	});
});

// =============================================================================
// 6. Cycle 3 Adversarial QA Ratchets (C3-3, C3-5, C3-6, C3-7, C3-8, C3-10)
// =============================================================================
describe("Cycle 3 adversarial QA view ratchets (peer sync, review lifecycle, UNC, platform shortcuts, GitPanel & gitMarks)", () => {
	test("[REQ-01][REQ-04][REQ-08][REQ-17][REQ-18] C3-3: useGit refreshes status, gitVersion, and open tabs immediately when peer gitChanged event arrives over WebSocket", async () => {
		const ws: Workspace = {
			id: "ws-peer-git",
			root: "/peer",
			name: "Peer",
			folders: [{ path: "/peer", name: "Peer", primary: true }],
		};
		let stagedNow = false;
		let diskText = ":RETURN 1;\n";
		let sizesCalls = 0;
		await withMockBackendWs(
			async (method, args) => {
				if (method === "gitStatus") {
					return {
						branch: stagedNow ? "feat/peer" : "main",
						detached: false,
						initial: false,
						ahead: 0,
						behind: 0,
						files: stagedNow
							? [{ path: "/peer/a.ssl", staged: "modified", unstaged: null }]
							: [{ path: "/peer/a.ssl", staged: null, unstaged: "modified" }],
					} satisfies GitStatus;
				}
				if (method === "read") {
					return { text: diskText, encoding: "utf8", binary: false, size: diskText.length, mtime: diskText === ":RETURN 1;\n" ? 100 : 200 };
				}
				if (method === "sizes") {
					sizesCalls++;
					return { [String((args[0] as string[])[0])]: diskText.length };
				}
				if (method === "settings") return { settings: structuredClone(DEFAULT_SETTINGS), effective: structuredClone(DEFAULT_SETTINGS) };
				return null;
			},
			async ({ push }) => {
				let disposeGit: (() => void) | undefined;
				try {
					createRoot((d) => {
						disposeGit = d;
						useGit();
					});
					setState((s) => {
						s.workspace = structuredClone(ws);
					});
					flush();
					await rest(25);
					await openFile("/peer/a.ssl", { keep: true });
					expect(gitStatus()?.files[0]?.staged).toBeNull();
					const verBefore = gitVersion();

					// 1. Peer stage notification updates gitStatus and bumps gitVersion (for gitMarks / Graph)
					stagedNow = true;
					push("gitChanged", { repoRoot: "/peer" });
					await rest(30);
					expect(gitStatus()?.files[0]?.staged).toBe("modified");
					expect(gitVersion()).toBeGreaterThan(verBefore);

					// 2. Peer checkout/stash notification with diskChanged: true reconciles clean open buffer from disk
					diskText = ":RETURN 99;\n";
					const sizesBefore = sizesCalls;
					push("gitChanged", { repoRoot: "/peer", diskChanged: true });
					await rest(40);
					expect(sizesCalls).toBeGreaterThan(sizesBefore);
					expect(documents.get("/peer/a.ssl")?.model.getValue()).toBe(":RETURN 99;\n");
				} finally {
					disposeGit?.();
				}
			},
		);
	});

	test("[REQ-14][REQ-16][CTR-08][STATE-09] C3-5: openReview drops stale workspace reviews across same-Primary full resets and closes reviews targeting removed Secondary folders", async () => {
		const wsAB: Workspace = {
			id: "ws-ab",
			root: "/wsA",
			name: "AB",
			folders: [
				{ path: "/wsA", name: "A", primary: true },
				{ path: "/wsB", name: "B", primary: false },
			],
		};
		const wsAC: Workspace = {
			id: "ws-ac",
			root: "/wsA",
			name: "AC",
			folders: [
				{ path: "/wsA", name: "A", primary: true },
				{ path: "/wsC", name: "C", primary: false },
			],
		};
		const wsOnlyA: Workspace = {
			id: "ws-ab",
			root: "/wsA",
			name: "A",
			folders: [{ path: "/wsA", name: "A", primary: true }],
		};

		await withMockBackendWs(
			async (method) => {
				if (method === "settings") return { settings: structuredClone(DEFAULT_SETTINGS), effective: structuredClone(DEFAULT_SETTINGS) };
				if (method === "gitRepos" || method === "gitRecentLog" || method === "gitTicketLog" || method === "listDocs" || method === "files") return [];
				if (method === "docAudit") return { issues: [], unusedAttachments: [] };
				if (method === "project") return null;
				if (method === "unsavedKept") return [];
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = structuredClone(wsAB);
				});
				flush();

				// Part 1: Actionable R1 open, R2 paused in Replace prompt -> same-Primary full reset [A, B] -> [A, C]
				let resolveChoose!: (v: string | null) => void;
				chooseHandler = () =>
					new Promise<string | null>((res) => {
						resolveChoose = res;
					});

				expect(
					await openReview({
						title: "R1",
						path: "/wsA/a.ssl",
						original: "a",
						proposed: "b",
						language: "ssl",
						onAccept: () => {},
					}),
				).toBe(true);
				expect(review()?.title).toBe("R1");

				const pendingR2 = openReview({
					title: "R2 stale",
					path: "/wsB/b.ssl",
					original: "x",
					proposed: "y",
					language: "ssl",
					onAccept: () => {},
				});
				await rest(10);

				await handleRemoteWorkspaceChange(structuredClone(wsAC), "reset");
				flush();
				expect(review()).toBeNull();

				// Resolve the stale modal with Replace -> R2 MUST NOT resurface on workspace [A, C]
				resolveChoose("Replace");
				expect(await pendingR2).toBe(false);
				expect(review()).toBeNull();

				// Part 2: Review targeting removed Secondary folder /wsB closes automatically on live folder removal
				chooseHandler = () => null;
				setState((s) => {
					s.workspace = structuredClone(wsAB);
				});
				flush();
				let rejectedSecondary = false;
				expect(
					await openComparison({
						title: "Secondary diff",
						path: "/wsB/sub.ssl",
						before: "old",
						after: "new",
						beforeLabel: "HEAD",
						afterLabel: "Now",
					}),
				).toBe(true);
				// Also test actionable review on removed secondary so onReject fires
				expect(
					await openReview({
						title: "Secondary actionable",
						path: "/wsB/sub.ssl",
						original: "old",
						proposed: "new",
						language: "ssl",
						onAccept: () => {},
						onReject: () => {
							rejectedSecondary = true;
						},
					}),
				).toBe(true);
				expect(review()?.path).toBe("/wsB/sub.ssl");

				await handleRemoteWorkspaceChange(structuredClone(wsOnlyA), "mutation");
				flush();
				expect(review()).toBeNull();
				expect(rejectedSecondary).toBe(true);
			},
		);
	});

	test("[REQ-16][CTR-03][STATE-09] C3-6: resolveReviewTargetPath preserves Windows UNC and leading-backslash paths without prefixing wsRoot", () => {
		const neverInside = () => false;
		const identity = (p: string) => p;
		expect(resolveReviewTargetPath("\\\\server\\share\\file.ssl", "C:\\ws", neverInside, identity)).toBe("\\\\server\\share\\file.ssl");
		expect(resolveReviewTargetPath("\\dir\\file.ssl", "C:\\ws", neverInside, identity)).toBe("\\dir\\file.ssl");
		expect(resolveReviewTargetPath("C:\\other\\file.ssl", "C:\\ws", neverInside, identity)).toBe("C:\\other\\file.ssl");
		expect(resolveReviewTargetPath("/abs/file.ssl", "/ws", neverInside, identity)).toBe("/abs/file.ssl");
		expect(resolveReviewTargetPath("untitled:1", "/ws", neverInside, identity)).toBe("untitled:1");
		expect(resolveReviewTargetPath("src/a.ssl", "/ws", neverInside, identity)).toBe("/ws/src/a.ssl");
	});

	test("[REQ-05][CTR-10] C3-7: GitPanel shortcut hints adapt to macOS (Cmd+Enter / Cmd+Click) vs non-macOS (Ctrl+Enter / Ctrl+Click)", async () => {
		expect(commitShortcutLabel(true)).toBe("Cmd+Enter");
		expect(commitShortcutLabel(false)).toBe("Ctrl+Enter");
		expect(repoMultiSelectLabel(true)).toBe("Cmd+Click");
		expect(repoMultiSelectLabel(false)).toBe("Ctrl+Click");

		const gitSrc = readSrc("src/view/panels/Git.tsx");
		expect(gitSrc).not.toContain('"Ctrl+Enter"');
		expect(gitSrc).not.toContain("(Ctrl+Enter");
		expect(gitSrc).not.toContain("Ctrl/Cmd+Click");

		const origNavDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
		const setPlatform = (platform: string) => {
			Object.defineProperty(globalThis, "navigator", { value: { platform }, configurable: true });
		};
		const ws: Workspace = {
			id: "ws-mac-keys",
			root: "/macws",
			name: "MacWs",
			folders: [{ path: "/macws", name: "MacWs", primary: true }],
		};
		try {
			await withMockBackendWs(
				async (method) => {
					if (method === "gitStatus") {
						return { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [{ path: "/macws/a.ssl", staged: "modified", unstaged: null }] };
					}
					if (method === "gitRecentLog" || method === "gitTicketLog" || method === "listDocs" || method === "files") return [];
					if (method === "settings") return { settings: structuredClone(DEFAULT_SETTINGS), effective: structuredClone(DEFAULT_SETTINGS) };
					return null;
				},
				async () => {
					setState((s) => {
						s.workspace = structuredClone(ws);
					});
					flush();
					await refreshGit();
					let disposePanel: (() => void) | undefined;
					try {
						createRoot((d) => {
							disposePanel = d;
							GitPanel();
						});
						flush();
						const mounted = gitPanelStateForTest().mounted()!;
						setPlatform("MacIntel");
						const macCommit = mounted.moreMenuItems().find((i) => typeof i === "object" && i.label === "Commit");
						expect(typeof macCommit === "object" && macCommit.keys).toBe("Cmd+Enter");

						setPlatform("Linux x86_64");
						const linuxCommit = mounted.moreMenuItems().find((i) => typeof i === "object" && i.label === "Commit");
						expect(typeof linuxCommit === "object" && linuxCommit.keys).toBe("Ctrl+Enter");
					} finally {
						disposePanel?.();
					}
				},
			);
		} finally {
			if (origNavDescriptor) Object.defineProperty(globalThis, "navigator", origNavDescriptor);
			else delete (globalThis as any).navigator;
		}
	});

	test("[REQ-05][REQ-07][REQ-11][STATE-08] C3-8: mounted GitPanel clears local disclosure state on same-Primary reset and guards stale initRepoFor/make/stageAll across switches", async () => {
		const wsA: Workspace = {
			id: "ws-c3-8",
			root: "/c38",
			name: "C38",
			folders: [
				{ path: "/c38", name: "C38", primary: true },
				{ path: "/c38-b", name: "B", primary: false },
			],
		};
		const wsA2: Workspace = {
			id: "ws-c3-8-alt",
			root: "/c38",
			name: "C38",
			folders: [
				{ path: "/c38", name: "C38", primary: true },
				{ path: "/c38-c", name: "C", primary: false },
			],
		};
		let resolveInit!: (v: { ok: boolean; message: string }) => void;
		let resolveInit2!: (v: { ok: boolean; message: string }) => void;
		let initCall = 0;
		let resolveStage!: () => void;
		let useNonRepo = false;

		await withMockBackendWs(
			async (method) => {
				if (method === "gitRepos") {
					if (useNonRepo) {
						return [
							{ root: "/c38", repoTop: null, name: "C38", folderRoots: ["/c38"], readOnly: false, status: null },
							{ root: "/c38-b", repoTop: null, name: "B", folderRoots: ["/c38-b"], readOnly: false, status: null },
						];
					}
					return [
						{
							root: "/c38",
							repoTop: "/c38",
							name: "C38",
							folderRoots: ["/c38"],
							readOnly: false,
							status: {
								branch: "main",
								detached: false,
								initial: false,
								ahead: 0,
								behind: 0,
								files: [
									{ path: "/c38/a.ssl", staged: null, unstaged: "modified" },
									{ path: "/c38/subrepo", staged: null, unstaged: "untracked", repository: true },
									{ path: "/c38/conflict.ssl", staged: null, unstaged: "conflict" },
								],
							},
						},
						{ root: "/c38-b", repoTop: null, name: "B", folderRoots: ["/c38-b"], readOnly: false, status: null },
					];
				}
				if (method === "gitInit") {
					initCall++;
					return new Promise((res) => {
						if (initCall === 1) resolveInit = res;
						else resolveInit2 = res;
					});
				}
				if (method === "gitStage") {
					return new Promise<void>((res) => {
						resolveStage = res;
					});
				}
				if (method === "gitRecentLog" || method === "gitTicketLog" || method === "listDocs" || method === "files" || method === "unsavedKept") return [];
				if (method === "docAudit") return { issues: [], unusedAttachments: [] };
				if (method === "project") return null;
				if (method === "settings") return { settings: structuredClone(DEFAULT_SETTINGS), effective: structuredClone(DEFAULT_SETTINGS) };
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = structuredClone(wsA);
				});
				flush();
				await refreshGit();

				let disposePanel: (() => void) | undefined;
				try {
					createRoot((d) => {
						disposePanel = d;
						GitPanel();
					});
					flush();
					const ps = gitPanelStateForTest();
					const mounted = ps.mounted()!;

					// 1. Mounted GitPanel local disclosure state resets on same-Primary full workspace reset!
					mounted.setCollapsed(new Set(["sec:changes"]));
					mounted.setExpandedCommit("abcdef123456");
					mounted.setDriftOpen(true);
					mounted.setCommitsOpen(true);
					mounted.setCommitScope("file");
					flush();

					await handleRemoteWorkspaceChange(structuredClone(wsA2), "reset");
					flush();
					expect(mounted.collapsed().size).toBe(0);
					expect(mounted.expandedCommit()).toBeNull();
					expect(mounted.driftOpen()).toBe(false);
					expect(mounted.commitsOpen()).toBe(false);
					expect(mounted.commitScope()).toBe("active");

					// 2. Stale initRepoFor resolving after reset fires zero toast & does NOT wipe a new init's busy state
					useNonRepo = true;
					await refreshGit();
					setState((s) => {
						s.messages = [];
					});
					const staleInit = mounted.initRepoFor("/c38", false);
					await rest(10);
					expect(ps.initializing()).toBe(true);

					// Reset workspace and start a brand-new init in the new workspace
					await handleRemoteWorkspaceChange(structuredClone(wsA), "reset");
					flush();
					expect(ps.initializing()).toBe(false);
					const freshInit = mounted.initRepoFor("/c38", false);
					await rest(10);
					expect(ps.initializing()).toBe(true);

					// Now resolve the STALE first init -> must NOT notify or clear freshInit's initializing() flag!
					setState((s) => {
						s.messages = [];
					});
					resolveInit({ ok: true, message: "Stale init toast" });
					await staleInit;
					expect(snapshot(state).messages.some((m) => m.text.includes("Stale init toast"))).toBe(false);
					expect(ps.initializing()).toBe(true);

					// Cleanly finish freshInit
					resolveInit2({ ok: true, message: "Fresh init ok" });
					await freshInit;
					expect(ps.initializing()).toBe(false);

					// 3. Stale stageAll across workspace switch must NOT fire skipped own-repo / conflict toasts into new workspace
					useNonRepo = false;
					await refreshGit();
					setState((s) => {
						s.messages = [];
					});
					const staleStageAll = mounted.stageAll();
					await rest(10);
					await handleRemoteWorkspaceChange(structuredClone(wsA2), "reset");
					flush();
					setState((s) => {
						s.messages = [];
					});
					resolveStage();
					await staleStageAll;
					expect(snapshot(state).messages.some((m) => /Left out|Skipped 1 conflicted/i.test(m.text))).toBe(false);
				} finally {
					disposePanel?.();
				}
			},
		);
	});

	test("[REQ-17][ERR-10] C3-10: useGitMarks clears decorations when active path leaves documents and avoids Primary gitStatus fallback for newly added non-Git Secondary folders", async () => {
		const baseCalls: string[] = [];
		const wsInitial: Workspace = {
			id: "ws-c3-10",
			root: "/repoA",
			name: "RepoA",
			folders: [{ path: "/repoA", name: "RepoA", primary: true }],
		};
		const wsWithNewSecondary: Workspace = {
			id: "ws-c3-10",
			root: "/repoA",
			name: "RepoA",
			folders: [
				{ path: "/repoA", name: "RepoA", primary: true },
				{ path: "/newPlainC", name: "PlainC", primary: false },
			],
		};

		await withMockBackendWs(
			async (method, args) => {
				if (method === "gitStatus") {
					return { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [] };
				}
				if (method === "gitBase") {
					baseCalls.push(String(args[0]));
					return "orig\n";
				}
				if (method === "read") return { text: "changed\n", encoding: "utf8", binary: false, size: 8, mtime: 100 };
				if (method === "settings") return { settings: structuredClone(DEFAULT_SETTINGS), effective: structuredClone(DEFAULT_SETTINGS) };
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = structuredClone(wsInitial);
				});
				flush();
				await refreshGit();
				await openFile("/repoA/tracked.ssl", { keep: true });
				const repoModel = documents.get("/repoA/tracked.ssl")!.model;
				let currentEditorModel: any = repoModel;
				const applied: any[] = [];
				let modelChangeCb: (() => void) | null = null;
				const fakeEditor: any = {
					getModel: () => currentEditorModel,
					createDecorationsCollection: () => ({
						set: (d: any[]) => applied.push(d),
						clear: () => applied.push([]),
					}),
					onDidChangeModel: (cb: () => void) => {
						modelChangeCb = cb;
						return { dispose: () => {} };
					},
					onDidChangeModelContent: () => ({ dispose: () => {} }),
				};

				const [activeMarkPath, setActiveMarkPath] = createSignal<string | null>("/repoA/tracked.ssl");
				const dispose = createRoot((d) => {
					useGitMarks(fakeEditor, activeMarkPath);
					return d;
				});
				try {
					flush();
					await rest(25);
					expect(baseCalls).toEqual(["/repoA/tracked.ssl"]);
					expect(applied.at(-1)?.length).toBeGreaterThan(0);

					// 1. Remove active path from `documents` while editor still transiently holds undisposed repoModel -> marks MUST clear!
					documents.delete("/repoA/tracked.ssl");
					modelChangeCb!();
					expect(applied.at(-1)).toEqual([]);

					// 2. Add a new non-Git Secondary folder /newPlainC BEFORE gitRepos() refreshes -> MUST NOT inherit Primary's gitStatus()!
					setState((s) => {
						s.workspace = structuredClone(wsWithNewSecondary);
					});
					await openFile("/newPlainC/plain.ssl", { keep: true });
					currentEditorModel = documents.get("/newPlainC/plain.ssl")!.model;
					baseCalls.length = 0;
					setActiveMarkPath("/newPlainC/plain.ssl");
					flush();
					await rest(25);
					expect(baseCalls).toEqual([]);
				} finally {
					dispose();
					repoModel.dispose();
				}
			},
		);
	});
});

describe("a change that is shown follows what git has of the file", () => {
	/** A folder of one file, with git's texts of it as the test sets them. */
	async function withFile(at: { head: string; index: string; disk: string; staged: GitStatus["files"][number]["staged"]; unstaged: GitStatus["files"][number]["unstaged"]; also?: (method: string, args: any[]) => unknown }, run: (calls: unknown[][]) => Promise<void>) {
		const calls: unknown[][] = [];
		await withMockBackendWs(
			async (method, args) => {
				const other = at.also?.(method, args);
				if (other !== undefined) return other;
				if (method === "gitStatus") return { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: at.staged || at.unstaged ? [{ path: "/follow/a.ssl", staged: at.staged, unstaged: at.unstaged }] : [] } satisfies GitStatus;
				if (method === "gitBase") return args[1] === "head" ? at.head : at.index;
				if (method === "read") return { text: at.disk, encoding: "utf-8", binary: false, size: at.disk.length, mtime: 1 };
				if (method === "settings") return { settings: structuredClone(DEFAULT_SETTINGS), effective: structuredClone(DEFAULT_SETTINGS) };
				if (method === "gitStageParts") {
					calls.push(args);
					at.index = at.disk;
					at.staged = "modified";
					at.unstaged = null;
				}
				return null;
			},
			async () => {
				resetViewTestState();
				setState((s) => {
					s.workspace = { id: "ws-follow", root: "/follow", name: "Follow", folders: [{ path: "/follow", name: "Follow", primary: true }] };
				});
				flush();
				await refreshGit();
				flush();
				try {
					await run(calls);
				} finally {
					closeReview();
					flush();
				}
			},
		);
	}

	test("[REQ-28] after a commit it says that nothing differs any more, and after staging what it is then compared with", async () => {
		const at = { head: "a\n", index: "a\n", disk: "b\n", staged: null, unstaged: "modified" } as Parameters<typeof withFile>[0];
		await withFile(at, async () => {
			await showChange(gitStatus()!.files[0]!, false);
			flush();
			expect(reviewNow()).toMatchObject({ original: "a\n", proposed: "b\n", compare: { left: "The last commit" } });
			// A part of it is staged elsewhere: the left side is what is staged.
			Object.assign(at, { index: "a2\n", staged: "modified" });
			await refreshGit();
			await rest(20);
			flush();
			expect(reviewNow()).toMatchObject({ original: "a2\n", proposed: "b\n", compare: { left: "As it is staged" } });
			Object.assign(at, { head: "b\n", index: "b\n", staged: null, unstaged: null });
			await refreshGit();
			await rest(20);
			flush();
			expect(reviewNow()).toMatchObject({ original: "b\n", proposed: "b\n", same: "Nothing differs any more: a.ssl is as the last commit has it." });
		});
	});

	test("[REQ-14] while the change of another file is in front, the open file's outline and properties are not beside it", async () => {
		const at = { head: "a\n", index: "a\n", disk: "b\n", staged: null, unstaged: "modified" } as Parameters<typeof withFile>[0];
		await withFile(at, async () => {
			await openFile("/follow/ticket.md", { keep: true });
			flush();
			expect(otherFileInFront()).toBeNull();
			await showChange(gitStatus()!.files[0]!, false);
			flush();
			expect(activePath()).toBe("/follow/ticket.md");
			expect(otherFileInFront()).toBe("/follow/a.ssl");
			closeReview();
			flush();
			expect(otherFileInFront()).toBeNull();
			// Its own file open behind it: what stands beside it is its own.
			await openFile("/follow/a.ssl", { keep: true });
			flush();
			await showChange(gitStatus()!.files[0]!, false);
			flush();
			expect(otherFileInFront()).toBeNull();
			closeTab("/follow/ticket.md");
			closeTab("/follow/a.ssl");
		});
	});

	test("[REQ-27] a second change is staged only once the comparison has been worked out anew after the first", async () => {
		const line = (n: number) => ({ originalStartLineNumber: n, originalEndLineNumber: n, modifiedStartLineNumber: n, modifiedEndLineNumber: n });
		const at = { head: "a\nb\nc\n", index: "a\nb\nc\n", disk: "A\nb\nC\nD\n", staged: null, unstaged: "modified" } as Parameters<typeof withFile>[0];
		await withFile(at, async (calls) => {
			// The second of them adds a line: in the text after the first was staged its numbers would mean others.
			shownDiff.changes = [line(1), { ...line(3), modifiedEndLineNumber: 4 }];
			shownDiff.line = 3;
			await showChange(gitStatus()!.files[0]!, false);
			flush();
			let dispose = () => {};
			try {
				createRoot((end) => {
					dispose = end;
					ReviewView();
				});
				flush();
				for (const told of shownDiff.told) told();
				shownDiff.line = 3;
				partStep()!.take();
				await rest(20);
				flush();
				expect(calls).toHaveLength(1);
				expect(calls[0]![1]).toMatchObject({ original: "a\nb\nc\n", changes: [{ from: 3, fromEnd: 4, to: 3, toEnd: 5 }] });
				// The texts are new and the changes are still those of before: pressing again does nothing.
				expect(reviewNow()!.original).toBe(at.disk);
				partStep()!.take();
				await rest(20);
				expect(calls).toHaveLength(1);
				shownDiff.changes = [];
				for (const told of shownDiff.told) told();
				await rest(5);
				flush();
				// The next comparison has its own changes again, and they are staged.
				Object.assign(at, { index: "a\nb\nC\nD\n", unstaged: "modified" });
				await refreshGit();
				await rest(20);
				flush();
				// Still those of a text before: refused with a word.
				shownDiff.changes = [line(3)];
				shownDiff.line = 3;
				partStep()!.take();
				await rest(20);
				expect(calls).toHaveLength(1);
				shownDiff.changes = [line(1)];
				shownDiff.line = 1;
				for (const told of shownDiff.told) told();
				partStep()!.take();
				await rest(20);
				expect(calls).toHaveLength(2);
				expect(calls[1]![1]).toMatchObject({ original: "a\nb\nC\nD\n", changes: [{ from: 1, fromEnd: 2, to: 1, toEnd: 2 }] });
			} finally {
				dispose();
				shownDiff.changes = [];
			}
		});
	});

	test("[REQ-27] after a change is staged a second press waits for the texts that git has then, however late they come", async () => {
		const line = (n: number) => ({ originalStartLineNumber: n, originalEndLineNumber: n, modifiedStartLineNumber: n, modifiedEndLineNumber: n });
		let late: Promise<void> | undefined;
		const at = { head: "a\nb\nc\n", index: "a\nb\nc\n", disk: "A\nb\nC\n", staged: null, unstaged: "modified", also: (method: string) => (late && method === "gitBase" ? late.then(() => at.index) : undefined) } as Parameters<typeof withFile>[0];
		await withFile(at, async (calls) => {
			shownDiff.changes = [line(1), line(3)];
			await showChange(gitStatus()!.files[0]!, false);
			flush();
			let dispose = () => {};
			try {
				createRoot((end) => ((dispose = end), ReviewView()));
				flush();
				for (const told of shownDiff.told) told();
				let come = () => {};
				late = new Promise((yes) => (come = yes));
				partStep()!.take();
				await rest(20);
				flush();
				// git has staged it, and the comparison still shows it as one to stage.
				expect([calls.length, reviewNow()!.original]).toEqual([1, "a\nb\nc\n"]);
				partStep()!.take();
				await rest(20);
				expect(calls).toHaveLength(1);
				come();
				await rest(20);
				expect(reviewNow()!.original).toBe(at.index);
				// The changes of these texts are there, and the next one is taken from them.
				Object.assign(at, { index: "A\nb\nc\n", unstaged: "modified" });
				await refreshGit();
				await rest(20);
				flush();
				shownDiff.changes = [line(3)];
				for (const told of shownDiff.told) told();
				await rest(5);
				partStep()!.take();
				await rest(20);
				expect(calls.map(([, asked]) => (asked as { original: string }).original)).toEqual(["a\nb\nc\n", "A\nb\nc\n"]);
			} finally {
				dispose();
				shownDiff.changes = [];
			}
		});
	});

	test("[REQ-33] a step to the next change that is asked for before the changes are worked out is made once they are", async () => {
		const line = (n: number) => ({ originalStartLineNumber: n, originalEndLineNumber: n, modifiedStartLineNumber: n, modifiedEndLineNumber: n });
		const at = { head: "a\nb\nc\nd\n", index: "a\nb\nc\nd\n", disk: "A\nb\nC\nD\n", staged: null, unstaged: "modified" } as Parameters<typeof withFile>[0];
		await withFile(at, async () => {
			shownDiff.changes = null as any;
			shownDiff.line = 1;
			await showChange(gitStatus()!.files[0]!, false);
			flush();
			let dispose = () => {};
			try {
				createRoot((end) => ((dispose = end), ReviewView()));
				flush();
				const said = snapshot(state).messages.length;
				for (const id of ["next-change", "next-change", "previous-change"]) runCommand(id);
				expect(shownDiff.line).toBe(1);
				shownDiff.changes = [line(1), line(3), line(4)];
				for (const told of shownDiff.told) told();
				// From the first one, which it opens at: to the second, to the third and back.
				expect([shownDiff.line, snapshot(state).messages.length]).toEqual([3, said]);
			} finally {
				dispose();
				shownDiff.changes = [];
			}
		});
	});

	test("[REQ-33] one goes from change to change, in a comparison and in the open file, and round again behind the last", async () => {
		const lines = (changed: number[]) => Array.from({ length: 30 }, (_, i) => (changed.includes(i + 1) ? `changed ${i + 1}` : `line ${i + 1}`)).join("\n");
		const at = { head: lines([]), index: lines([]), disk: lines([3, 7, 8, 20]), staged: null, unstaged: "modified" } as Parameters<typeof withFile>[0];
		await withFile(at, async () => {
			const change = (from: number, to: number) => ({ originalStartLineNumber: from, originalEndLineNumber: to, modifiedStartLineNumber: from, modifiedEndLineNumber: to });
			shownDiff.changes = [change(3, 3), change(7, 8), change(20, 20)];
			shownDiff.line = 1;
			await showChange(gitStatus()!.files[0]!, false);
			flush();
			let dispose = () => {};
			try {
				createRoot((end) => ((dispose = end), ReviewView()));
				flush();
				for (const told of shownDiff.told) told();
				const went = [shownDiff.line];
				for (const id of ["next-change", "next-change", "next-change", "previous-change", "previous-change"]) went.push((runCommand(id), shownDiff.line));
				expect(went).toEqual([3, 7, 20, 3, 20, 7]);
			} finally {
				dispose();
				shownDiff.changes = [];
				closeReview();
				flush();
			}
			// No comparison in front: the lines of the file itself that differ from what git has.
			const { takeReveal } = await import("../src/view/state");
			await openFile("/follow/a.ssl", { keep: true });
			const from = async (line: number, id: string) => {
				setState((s) => void (s.cursor = { line, column: 1 }));
				flush();
				runCommand(id);
				await rest(30);
				flush();
				return takeReveal("/follow/a.ssl")?.line;
			};
			expect([await from(1, "next-change"), await from(3, "next-change"), await from(8, "next-change"), await from(20, "next-change"), await from(3, "previous-change")]).toEqual([3, 7, 20, 3, 20]);
			// A table and a document that is read do not move the editor's cursor: they say where they are. One that has no
			// place for a line stays where it was, and the next change is the next one all the same.
			const { whileShown } = await import("../src/view/editor/places");
			let there = 1;
			const gone = whileShown(() => "/follow/a.ssl", () => 0, () => {}, () => ({ line: there, column: 1, top: 1 }));
			const steps: (number | undefined)[] = [];
			for (const lands of [3, 3, 15, 20]) {
				steps.push(await from(1, "next-change"));
				there = lands;
				await rest(5);
			}
			gone();
			// Then somebody went to line 15.
			expect(steps).toEqual([3, 7, 20, 20]);
			at.index = at.disk;
			const said = state.messages.length;
			expect(await from(1, "next-change")).toBeUndefined();
			expect(snapshot(state).messages.slice(said).map((one) => one.text)).toEqual(["Nothing in this file differs from what git has."]);
			closeTab("/follow/a.ssl");
		});
	});

	test("[REQ-28] a repository that does not answer has not said that nothing differs", async () => {
		const at = { head: "a\n", index: "a\n", disk: "b\n", staged: null, unstaged: "modified" } as Parameters<typeof withFile>[0];
		let failing = false;
		await withFile(at, async () => {
			at.also = (method) => (method === "gitRepos" ? ["/follow", "/other"].map((root) => ({ root, name: root, folderRoots: [root], ...(failing && root === "/follow" ? { status: null, error: "timed out" } : { status: root === "/follow" ? { branch: "main", detached: false, files: [{ path: "/follow/a.ssl", staged: null, unstaged: "modified" }] } : { branch: "main", detached: false, files: [] } }) })) : undefined);
			setState((s) => {
				s.workspace!.folders = [{ path: "/follow", name: "Follow", primary: true }, { path: "/other", name: "Other" }];
			});
			flush();
			await refreshGit();
			flush();
			await showChange({ path: "/follow/a.ssl", staged: null, unstaged: "modified" }, false);
			flush();
			failing = true;
			await refreshGit();
			await rest(20);
			flush();
			expect(reviewNow()).toMatchObject({ original: "a\n", proposed: "b\n" });
			expect(reviewNow()!.same).toBeUndefined();
		});
	});

	test("[REQ-26] a workbook that was put together by hand is not replaced by one side without a question", async () => {
		const at = { head: "", index: "", disk: "", staged: null, unstaged: "modified" } as Parameters<typeof withFile>[0];
		await withFile(at, async () => {
			const taken: unknown[][] = [];
			let folder = "neither";
			at.also = (method, args) => (method === "gitSides" ? { current: 9, incoming: 9, folder } : method === "read" ? { text: "", encoding: "utf-8", binary: true, size: 9, mtime: 1 } : method === "gitTakeSide" ? (taken.push(args), null) : undefined);
			const asked: string[] = [];
			chooseHandler = (prompt) => (asked.push(prompt), null);
			const file = { path: "/follow/map.xlsx", staged: null, unstaged: "conflict" } as const;
			await takeSide(file, "incoming");
			expect(asked[0]).toContain("no copy of it is kept");
			expect(taken).toEqual([]);
			folder = "current";
			await takeSide(file, "incoming");
			expect(asked).toHaveLength(1);
			expect(taken).toEqual([["/follow/map.xlsx", "incoming"]]);
			chooseHandler = () => null;
		});
	});

	test("[REQ-27] in the editor the selected lines are staged, of the texts they were chosen in; unsaved ones are not", async () => {
		const at = { head: "a\nb\nc\n", index: "a\nb\nc\n", disk: "A\nb\nC\n", staged: null, unstaged: "modified" } as Parameters<typeof withFile>[0];
		await withFile(at, async (calls) => {
			await openFile("/follow/a.ssl", { keep: true });
			flush();
			await stageSelection(false, { first: 2, last: 2, empty: true });
			expect(calls).toEqual([]);
			setState((s) => {
				s.dirty["/follow/a.ssl"] = true;
			});
			flush();
			await stageSelection(false, { first: 3, last: 3, empty: true });
			expect(calls).toEqual([]);
			setState((s) => {
				s.dirty = {};
			});
			flush();
			await stageSelection(false, { first: 2, last: 3, empty: false });
			expect(calls).toEqual([["/follow/a.ssl", { original: at.head, proposed: at.disk, changes: [{ from: 3, fromEnd: 4, to: 3, toEnd: 4 }] }]]);
		});
	});
});

describe("the files changed since a tag", () => {
	test("[REQ-29] are saved where the user says, without those that differ in line ends alone when that is chosen, and nothing is written over", async () => {
		const written: unknown[][] = [];
		const asked: string[] = [];
		const commit = (sha: string, subject: string, path: string) => ({ sha, shortSha: sha, time: 1, author: "T", subject, files: [{ status: "M", path, inWorkspace: true }] });
		await withMockBackendWs(
			async (method, args) => {
				if (method === "gitStatus") return { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [] };
				if (method === "gitTags") return [{ name: "v4.2", sha: "aaaaaaa", time: 1 }];
				if (method === "gitBranches") return { current: "main", branches: [{ name: "main", current: true }], remote: [], further: [] };
				if (method === "gitRecentLog") return [{ ...commit("bbbbbbb", "last", "a"), refs: [], parents: [] }];
				if (method === "gitFilesSince") return { files: [{ path: "src/Due.ssl", change: "changed" }, { path: "src/Ends.ssl", change: "changed" }], endsOnly: ["src/Ends.ssl"], commits: [commit("ccccccc", "MET-1: Due", "src/Due.ssl"), commit("ddddddd", "Tidy", "src/Ends.ssl")], notHere: 0 };
				if (method === "create" && String(args[0]).endsWith("there.csv")) throw new Error("there.csv is there already.");
				if (method === "write") return written.push(args.slice(0, 2)), { mtime: 2 };
				if (method === "read") return { text: "File,Change,Tickets\n", encoding: "utf-8", binary: false, size: 20, mtime: 1 };
				if (method === "settings") return { settings: structuredClone(DEFAULT_SETTINGS), effective: structuredClone(DEFAULT_SETTINGS) };
				return null;
			},
			async () => {
				resetViewTestState();
				setState((s) => {
					s.workspace = { id: "ws-since", root: "/since", name: "Since", folders: [{ path: "/since", name: "Since", primary: true }] };
				});
				flush();
				await refreshGit();
				flush();
				let offered: any;
				quickPickHandler = async (opts) => ((offered = opts.items), opts.items[0].value);
				chooseHandler = async (text) => (asked.push(text), "Leave out");
				const names = ["there.csv", "turnover"];
				askHandler = async () => names.shift() ?? null;
				await gitFilesSinceCommand("/since");
				flush();
				expect(offered.map((item: any) => item.value.ref)).toEqual(["refs/tags/v4.2"]);
				expect(asked).toEqual(["2 files have changed since v4.2. One of them differs only in line ends or blanks at line ends."]);
				expect(written).toEqual([["/since/turnover.csv", "File,Change,Tickets\nsrc/Due.ssl,CHANGED,MET-1\n"]]);
				expect(activePath()).toBe("/since/turnover.csv");
				expect(snapshot(state).messages.at(-1)!.text).toBe("1 file changed since v4.2, in 1 commit.");
				closeTab("/since/turnover.csv");
			},
		);
	});
});

describe("a rendered comparison of a document", () => {
	test("a point that was ticked shows its box, empty on one side and ticked on the other", () => {
		const before = renderMarkdownBlockHtml("- [ ] The price is right");
		const after = renderMarkdownBlockHtml("- [x] The price is right");
		expect(before).toContain('aria-label="Not done"');
		expect(after).toContain('aria-label="Done"');
		// Drawn, never a field: a comparison is not a form.
		expect(before + after).not.toContain("<input");
	});
});

describe("tags, single commits and the graph", () => {
	const workspace: Workspace = { id: "ws-tags", root: "/tags", name: "Tags", folders: [{ path: "/tags", name: "Tags", primary: true }] };
	const commit = (n: number) => ({ sha: `${n}`.padStart(7, "a"), shortSha: `${n}`.padStart(7, "a"), time: 1, author: "T", subject: `n${n}`, files: [], refs: [], parents: [] });

	test("[REQ-30], [REQ-31] a commit of the only other branch is offered at once, a tag can be pushed from its notice, and a branch begins at a tag", async () => {
		const calls: unknown[][] = [];
		let remotes: string[] = ["origin"];
		await withMockBackendWs(
			async (method, args) => {
				if (/^git(CherryPick|Revert|CreateTag|DeleteTag|PushTag|CreateBranch)$/.test(method)) calls.push([method, ...args]);
				if (method === "gitStatus") return { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [] };
				if (method === "gitBranches") return { current: "main", branches: [{ name: "main", current: true }, { name: "maint-5.1", current: false }], remote: [], further: [] };
				if (method === "gitCommitsToPick") return [commit(7)];
				if (method === "gitCherryPick") return { ok: true, message: "Brought it over." };
				if (method === "gitTags") return [{ name: "release-5.1", sha: "bbbbbbb", time: 1 }];
				if (method === "gitRemotes") return remotes;
				if (method === "gitPushTag") return args[1] ? { ok: true, message: `Pushed to ${args[1]}.` } : { ok: false, stop: "choose", message: "Which?", remotes: ["origin", "office"] };
				if (method.startsWith("git") && method !== "gitRecentLog") return { ok: true, message: `${method} done` };
				if (method === "gitRecentLog") return [commit(9)];
				return null;
			},
			async () => {
				resetViewTestState();
				setState((s) => {
					s.workspace = workspace;
				});
				flush();
				await refreshGit();
				flush();
				const titles: string[] = [];
				quickPickHandler = async (opts) => (titles.push(opts.title), opts.items.at(-1)!.value);
				await gitCherryPickForRepo("/tags");
				expect(titles).toEqual(["Tags — Bring a commit of maint-5.1 over to main"]);
				expect(calls.splice(0)).toEqual([["gitCherryPick", "aaaaaa7", "/tags"]]);

				// A commit of the graph is reverted without a question which one; from the palette it is chosen.
				await gitRevertForRepo("/tags", "aaaaaa3");
				expect(titles.length).toBe(1);
				await gitRevertForRepo("/tags");
				expect(titles.splice(1)).toEqual(["Tags — Revert a commit"]);
				expect(calls.splice(0)).toEqual([["gitRevert", "aaaaaa3", "/tags"], ["gitRevert", "aaaaaa9", "/tags"]]);

				// Its name, then what it stands for. The second box closed, nothing is made.
				const wanted: string[] = [];
				askHandler = async (question: string) => (wanted.push(question), wanted.length % 2 ? "release 5.1.1" : null);
				await gitCreateTagForRepo("/tags", { ref: "aaaaaa7", name: "aaaaaa7" });
				expect(calls.splice(0)).toEqual([]);
				expect(wanted).toEqual(["Name of the new tag at aaaaaa7", "What does release-5.1.1 stand for? Its message; it may be left empty."]);
				askHandler = async (question: string) => (question.startsWith("Name") ? "release 5.1.1" : " The first one ");
				await gitCreateTagForRepo("/tags", { ref: "aaaaaa7", name: "aaaaaa7" });
				flush();
				expect(calls.splice(0)).toEqual([["gitCreateTag", "release-5.1.1", "aaaaaa7", "/tags", "The first one"]]);
				const said = snapshot(state).messages.at(-1)!;
				expect([said.text, said.action?.label]).toEqual(["gitCreateTag done", "Push tag"]);
				await gitPushTagForRepo("/tags", "release-5.1.1");
				flush();
				expect(calls.splice(0).map((call) => call[2] ?? null)).toEqual([null, "office"]);
				expect(snapshot(state).messages.at(-1)!.text).toBe("Pushed to office.");
				remotes = [];
				await gitCreateTagForRepo("/tags");
				flush();
				expect(snapshot(state).messages.at(-1)!.action).toBeUndefined();
				calls.length = 0;

				// Nothing is taken away for a question that was closed.
				quickPickHandler = async (opts) => opts.items[0]!.value;
				chooseHandler = async () => null;
				await gitDeleteTagForRepo("/tags");
				expect(calls).toEqual([]);
				chooseHandler = async () => "Delete tag";
				await gitDeleteTagForRepo("/tags");
				expect(calls.splice(0)).toEqual([["gitDeleteTag", "release-5.1", "/tags"]]);

				askHandler = async () => "maint-5.1.1";
				await gitCreateBranchFromForRepo("/tags");
				expect(calls.splice(0)).toEqual([["gitCreateBranch", "maint-5.1.1", "/tags", "refs/tags/release-5.1"]]);
				chooseHandler = () => null;
			},
		);
	});

	test("[REQ-12], [REQ-25] a branch that is only on the remote, or has gone on there, is merged and read as a whole from here", async () => {
		const calls: any[] = [];
		const own = (branch: string, commits: number) => ({ branch, base: "main", since: "a".repeat(40), sha: "b".repeat(40), commits, files: [{ status: "M", path: "src/Due.ssl" }] });
		await withMockBackendWs(
			async (method, args) => {
				if (method === "gitBranches") return { current: "main", branches: [{ name: "main", current: true, upstream: "origin/main" }, { name: "labels", current: false, upstream: "origin/labels", lastSubject: "Labels" }, { name: "old", current: false, upstream: "origin/labels" }, { name: "sheets", current: false, upstream: "origin/sheets" }], remote: [{ name: "PLR-760", remote: "origin", lastSubject: "Confirm" }], further: [{ name: "origin/main", of: "main", behind: 4 }, { name: "origin/labels", of: "old", behind: 9 }, { name: "origin/labels", of: "labels", behind: 1 }] };
				if (method === "gitOwnChanges") return args[1] === undefined ? own("main", 2) : args[1] === "sheets" ? { ...own("sheets", 0), base: "develop" } : args[1] === "old" ? Promise.reject(new Error("old and main have no commit in common, so there is nothing to compare.")) : own(String(args[1]).replace("refs/remotes/", ""), 6);
				if (method === "gitStatus") return { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [] };
				if (method === "gitRecentLog") return [commit(1)];
				if (method === "gitTicketLog" || method === "files" || method === "unsavedKept" || method === "docs") return [];
				if (method === "docAudit") return { issues: [], unusedAttachments: [] };
				if (method === "settings") return { settings: structuredClone(DEFAULT_SETTINGS), effective: structuredClone(DEFAULT_SETTINGS) };
				if (method === "gitMerge") return calls.push(args), { ok: true, message: "merged" };
				return null;
			},
			async () => {
				resetViewTestState();
				setState((s) => void (s.workspace = workspace));
				flush();
				await refreshGit();
				let offered: string[] = [];
				const pick = (name: string) => {
					quickPickHandler = async (opts) => ((offered = opts.items.map((item: any) => `${item.label}${item.description ? ` (${item.description})` : ""}`)), opts.items.find((item: any) => item.label === name)?.value ?? null);
				};
				pick("origin/PLR-760");
				runCommand("git-merge-branch");
				await rest(30);
				// What the branch one is on has not from its remote is a pull, and not among them.
				expect(offered).toEqual(["labels (Labels)", "old", "sheets", "origin/labels (1 commit that labels here does not have)", "origin/PLR-760 (Confirm)"]);
				expect(calls).toEqual([["refs/remotes/origin/PLR-760", "/tags"]]);
				let dispose = () => {};
				try {
					createRoot((end) => {
						dispose = end;
						useProject();
						GitPanel();
					});
					flush();
					const panel = gitPanelStateForTest().mounted()!;
					const brought = async () => {
						await rest(40);
						flush();
						return panel.graph().brought;
					};
					expect(await brought()).toEqual(["main against main: 2, 1"]);
					runCommand("git-review-branch");
					expect(await brought()).toEqual(["origin/PLR-760 against main: 6, 1", "main against main: 2, 1"]);
					expect(panel.expandedCommit()).toBe("reviewed");
					// One that brings nothing leaves what is shown, and says so.
					pick("sheets");
					const said = state.messages.length;
					runCommand("git-review-branch");
					expect((await brought())[0]).toBe("origin/PLR-760 against main: 6, 1");
					expect(snapshot(state).messages.slice(said).map((one) => one.text)).toEqual(["sheets brings nothing that develop does not have."]);
					pick("old");
					runCommand("git-review-branch");
					await brought();
					expect(state.messages.at(-1)!.text).toBe("old and main have no commit in common, so there is nothing to compare.");
					// The row is open or closed as it was left, whatever git is asked again; and open when it is asked for anew.
					panel.setExpandedCommit("");
					await refreshGit();
					await brought();
					expect(panel.expandedCommit()).toBe("");
					pick("origin/PLR-760");
					runCommand("git-review-branch");
					await brought();
					expect(panel.expandedCommit()).toBe("reviewed");
					// Drawn again later it is open or closed as it was left, and the panel does not open it by itself.
					const drawnAgain = async () => {
						dispose();
						createRoot((end) => {
							dispose = end;
							useProject();
							GitPanel();
						});
						flush();
						await rest(40);
						flush();
						const again = gitPanelStateForTest().mounted()!;
						return [again.graph().brought[0], again.expandedCommit()];
					};
					expect(await drawnAgain()).toEqual(["origin/PLR-760 against main: 6, 1", "reviewed"]);
					gitPanelStateForTest().mounted()!.setExpandedCommit(null);
					flush();
					expect(await drawnAgain()).toEqual(["origin/PLR-760 against main: 6, 1", null]);
				} finally {
					dispose();
					quickPickHandler = () => null;
				}
			},
		);
	});

	test("[REQ-12] what the remote has of the branch that is checked out is offered where the branch follows none, for there is no pull", async () => {
		let upstream: string | undefined;
		let offered: string[] = [];
		await withMockBackendWs(
			async (method) => {
				if (method === "gitBranches") return { current: "pear", branches: [{ name: "main", current: false }, { name: "pear", current: true, ...(upstream ? { upstream } : {}) }], remote: [], further: [{ name: "origin/pear", of: "pear", behind: 1 }] };
				if (method === "gitStatus") return { branch: "pear", detached: false, initial: false, ahead: 0, behind: 0, files: [] };
				if (method === "settings") return { settings: structuredClone(DEFAULT_SETTINGS), effective: structuredClone(DEFAULT_SETTINGS) };
				return method === "files" || method === "docs" ? [] : null;
			},
			async () => {
				resetViewTestState();
				setState((s) => void (s.workspace = workspace));
				flush();
				await refreshGit();
				quickPickHandler = async (opts) => ((offered = opts.items.map((item: any) => item.label)), null);
				try {
					for (const [follows, there] of [[undefined, ["main", "origin/pear"]], ["origin/pear", ["main"]]] as const) {
						upstream = follows;
						runCommand("git-merge-branch");
						await rest(30);
						expect(offered).toEqual([...there]);
					}
				} finally {
					quickPickHandler = () => null;
				}
			},
		);
	});

	test("[REQ-12] a repository that is read-only is not offered for what cannot be done in it", async () => {
		const at = { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [] };
		const repo = (name: string, readOnly = false) => ({ root: `/${name}`, name, readOnly, status: at });
		let repos = [repo("tags"), repo("lib"), repo("old", true)];
		const calls: any[][] = [];
		await withMockBackendWs(
			async (method, args) => {
				if (method === "gitRepos") return repos;
				if (method === "gitRemote") return calls.push([method, ...args]), { ok: true, message: "Fetched." };
				if (method === "gitRecentLog" || method === "gitTicketLog" || method === "files" || method === "unsavedKept" || method === "docs") return [];
				if (method === "settings") return { settings: structuredClone(DEFAULT_SETTINGS), effective: structuredClone(DEFAULT_SETTINGS) };
				return null;
			},
			async () => {
				resetViewTestState();
				const offered: string[][] = [];
				quickPickHandler = async (opts) => (offered.push(opts.items.map((item: any) => item.label)), null);
				/** Runs it, and waits until it asks for a repository, or for something of git, as it is expected to. */
				const run = async (command: string, comes: unknown[]) => {
					setState((s) => void (s.workspace = { id: "ws-old", root: "/tags", name: "two", folders: repos.map((r, i) => ({ path: r.root, name: r.name, primary: !i })) } as any));
					flush();
					await refreshGit();
					const many = comes.length;
					runCommand(command);
					for (const until = Date.now() + 5000; comes.length === many && Date.now() < until; ) await Bun.sleep(1), flush();
					await rest(0);
				};
				await run("git-push", offered);
				expect(offered).toEqual([["tags", "lib"]]);
				expect(calls).toHaveLength(0);
				// With one left there is nothing to ask.
				repos = [repo("tags"), repo("old", true)];
				await run("git-push", calls);
				expect(offered).toHaveLength(1);
				expect(calls.map((c) => c.includes("/tags"))).toEqual([true]);
				// What others have made can be asked for there too (ADR 0117).
				await run("git-fetch", offered);
				expect(offered.slice(1)).toEqual([["tags", "old"]]);
			},
		);
	});

	test("[REQ-12] a locked folder takes in what others have made once that is said, and the repository is named that was chosen", async () => {
		const at = (more = {}) => ({ branch: "main", detached: false, initial: false, ahead: 0, behind: 2, upstream: "origin/main", files: [], ...more });
		const repos = [{ root: "/ours", name: "ours", readOnly: false, status: at({ behind: 0 }) }, { root: "/base", name: "base", readOnly: true, status: at() }];
		const calls: any[][] = [];
		const asked: string[] = [];
		await withMockBackendWs(
			async (method, args) => {
				if (method === "gitRepos") return repos;
				if (method === "gitBranches") return { current: "main", branches: [{ name: "main", current: true }, { name: "side", current: false }], remote: [], further: [] };
				if (method === "gitRemote" || method === "gitCheckout" || method === "gitCheckoutAt") return calls.push([method, ...args]), { ok: true, message: method === "gitRemote" ? "Pulled 2 commits." : "Switched." };
				if (method === "settings") return { settings: structuredClone(DEFAULT_SETTINGS), effective: structuredClone(DEFAULT_SETTINGS) };
				return ["gitRecentLog", "gitTicketLog", "files", "unsavedKept", "docs", "gitTags"].includes(method) ? [] : null;
			},
			async () => {
				resetViewTestState();
				setState((s) => void (s.workspace = { id: "ws-base", root: "/ours", name: "two", folders: repos.map((r, i) => ({ path: r.root, name: r.name, primary: !i, readOnly: r.readOnly })) } as any));
				flush();
				await refreshGit();
				let yes: string | null = null;
				chooseHandler = async (prompt: string) => (asked.push(prompt), yes);
				try {
					await gitRemoteForRepo("pull", "/base");
					expect(asked).toEqual(["“base” is marked read-only. Pull what is new from its remote? The folder stays locked, and nothing of yours is written to it."]);
					expect(calls).toEqual([]);
					yes = "Pull";
					await gitRemoteForRepo("pull", "/base");
					expect(calls).toEqual([["gitRemote", "pull", { locked: true }, "/base"]]);
					flush();
					expect(snapshot(state).mentioned).toBe("base: Pulled 2 commits.");
					// Of one that is not locked nothing is asked; a push goes nowhere from a locked one, asked or not.
					calls.length = asked.length = 0;
					await gitRemoteForRepo("pull", "/ours");
					expect([asked, calls[0]!.slice(0, 3)]).toEqual([[], ["gitRemote", "pull", {}]]);
					await gitRemoteForRepo("push", "/base");
					expect(calls).toHaveLength(1);
					// Which repository is asked with the one first that was chosen in the panel, whatever file is in front.
					let offered: string[] = [];
					const first = async () => ((quickPickHandler = async (opts) => ((offered = opts.items.map((item: any) => item.label)), null)), await gitRemoteForRepo("pull"), offered[0]);
					expect(await first()).toBe("ours");
					const { chosenGitRepo, reviewBranch } = await import("../src/view/panels/Git");
					reviewBranch("/base", "refs/heads/side");
					flush();
					expect(chosenGitRepo()?.name).toBe("base");
					expect(await first()).toBe("base");
					// A branch is gone to; none is made there, and none merged.
					calls.length = 0;
					yes = "Switch";
					quickPickHandler = async (opts) => ((offered = opts.items.map((item: any) => item.label)), "side");
					await gitSwitchBranchForRepo("/base");
					expect(offered).toEqual(["main", "side", "Switch to a tag or commit…"]);
					expect(calls).toEqual([["gitCheckout", "side", "/base", null, true]]);
					const said = () => (flush(), snapshot(state).mentioned);
					expect(said()).toBe("base: Switched.");
					setState((s) => void (s.mentioned = ""));
					calls.length = 0;
					await gitCheckoutAtForRepo("/base", { ref: "refs/tags/v2", name: "v2" } as any);
					expect(calls).toEqual([["gitCheckoutAt", "refs/tags/v2", "/base", true]]);
					expect(said()).toBe("base: Switched.");
				} finally {
					chooseHandler = null as any;
					quickPickHandler = () => null;
				}
			},
		);
	});

	test("[REQ-12], [REQ-04] a branch of the second repository is shown there, and all is staged of the one that was asked for", async () => {
		const two: Workspace = { id: "ws-two", root: "/tags", name: "two", folders: [{ path: "/tags", name: "tags", primary: true }, { path: "/lib", name: "lib", primary: false }] };
		const at = (files: any[]) => ({ branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files });
		const staged = { path: "/lib/b.ssl", staged: "modified", unstaged: null };
		await withMockBackendWs(
			async (method, args) => {
				if (method === "gitRepos") return [{ root: "/tags", name: "tags", readOnly: false, status: at([]) }, { root: "/lib", name: "lib", readOnly: false, status: at([staged]) }];
				if (method === "gitBranches") return { current: "main", branches: [{ name: "main", current: true }, { name: "labels", current: false }], remote: [], further: [] };
				if (method === "gitOwnChanges") return args[1] === undefined ? null : { branch: `${args[1]} of ${args[0]}`, base: "main", since: "a".repeat(40), sha: "b".repeat(40), commits: 1, files: [] };
				if (method === "gitRecentLog" || method === "gitTicketLog" || method === "files" || method === "unsavedKept" || method === "docs") return [];
				if (method === "docAudit") return { issues: [], unusedAttachments: [] };
				if (method === "settings") return { settings: structuredClone(DEFAULT_SETTINGS), effective: structuredClone(DEFAULT_SETTINGS) };
				return null;
			},
			async () => {
				resetViewTestState();
				setState((s) => void (s.workspace = two));
				flush();
				await refreshGit();
				const titles: string[] = [];
				quickPickHandler = async (opts) => (titles.push(opts.title), opts.items.at(-1)!.value);
				let dispose = () => {};
				try {
					createRoot((end) => {
						dispose = end;
						useProject();
						GitPanel();
					});
					flush();
					runCommand("git-review-branch");
					await rest(60);
					flush();
					await rest(20);
					flush();
					expect(titles).toEqual(["Select repository — Review Branch", "lib — Review a branch"]);
					expect(gitPanelStateForTest().focusedRepo()).toBe("/lib");
					expect(gitPanelStateForTest().mounted()!.graph().brought).toEqual(["labels of /lib against main: 1, 0"]);
					gitPanelStateForTest().seedForTest({}, [], "/tags");
					flush();
					const said = state.messages.length;
					runCommand("git-stage-all");
					await rest(60);
					expect(snapshot(state).messages.slice(said).map((one) => one.text)).toEqual(["Everything that is changed is staged already."]);
				} finally {
					dispose();
					quickPickHandler = () => null;
					gitPanelStateForTest().seedForTest({}, [], null);
				}
			},
		);
	});

	test("[REQ-04], [REQ-05], [REQ-26] all is staged and committed from the keyboard, with the words of that moment, and in a merge what was changed after git staged it is asked about", async () => {
		const calls: any[] = [];
		let files: any[] = [{ path: "/tags/a.ssl", staged: null, unstaged: "modified" }];
		let merging: string | undefined;
		let refuses = false;
		let typed: (() => void) | undefined;
		await withMockBackendWs(
			async (method, args) => {
				if (method === "gitStatus") return { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files, ...(merging ? { merging } : {}) };
				if (method === "gitStage") {
					calls.push(["stage", ...(args[0] as string[]).map((path) => path.split("/").at(-1))]);
					if (refuses) throw new Error("Unable to create index.lock");
					files = files.map((file) => ((args[0] as string[]).includes(file.path) ? { ...file, staged: "modified", unstaged: null } : file));
					// Somebody types on while git is at work.
					typed?.();
					return null;
				}
				if (method === "gitCommit") return calls.push(["commit", args[0]]), (files = []), { shortSha: "1234567" };
				if (method === "gitRecentLog" || method === "gitTicketLog" || method === "files" || method === "unsavedKept" || method === "docs") return [];
				if (method === "docAudit") return { issues: [], unusedAttachments: [] };
				if (method === "settings") return { settings: structuredClone(DEFAULT_SETTINGS), effective: structuredClone(DEFAULT_SETTINGS) };
				return null;
			},
			async () => {
				resetViewTestState();
				setState((s) => void (s.workspace = workspace));
				flush();
				await refreshGit();
				const drafts = gitPanelStateForTest();
				const write = (text: string) => (drafts.seedForTest({ "/tags": text }, [], null), flush());
				let dispose = () => {};
				const run = async (id: string) => {
					runCommand(id);
					await rest(80);
					flush();
					return calls.splice(0);
				};
				const asked: string[] = [];
				let answer: string | null = null;
				chooseHandler = async (text) => (asked.push(text), answer);
				try {
					createRoot((end) => {
						dispose = end;
						useProject();
						GitPanel();
					});
					flush();
					expect(await run("git-stage-all")).toEqual([["stage", "a.ssl"]]);
					const said = state.messages.length;
					expect(await run("git-stage-all")).toEqual([]);
					expect(snapshot(state).messages.slice(said).map((one) => one.text)).toEqual(["Everything that is changed is staged already."]);
					// Without a message there is no commit yet: the box is gone to.
					expect(await run("git-commit")).toEqual([]);
					write("DEMO-1 Done");
					expect(await run("git-commit")).toEqual([["commit", "DEMO-1 Done"]]);

					files = [{ path: "/tags/a.ssl", staged: null, unstaged: "modified" }];
					await refreshGit();
					write("DEMO-2 Done");
					typed = () => write("DEMO-2 Donexyz");
					answer = "Stage it and commit";
					expect(await run("git-commit")).toEqual([["stage", "a.ssl"], ["commit", "DEMO-2 Done"]]);
					typed = undefined;

					merging = "Merge branch 'labels'";
					const merged = () => [{ path: "/tags/Number.ssl", staged: "modified", unstaged: "modified" }, { path: "/tags/Desk.ssl", staged: null, unstaged: "conflict", settled: true, twoTexts: true }];
					files = merged();
					await refreshGit();
					write("Merge labels");
					asked.length = 0;
					answer = "Stage and commit";
					expect(await run("git-commit")).toEqual([["stage", "Desk.ssl", "Number.ssl"], ["commit", "Merge labels"]]);
					expect(asked.at(-1)).not.toContain("out:");
					// A folder with a repository of its own is not staged from here: there is nothing to say about it.
					const library = { path: "/tags/library", staged: null, unstaged: "modified", repository: true };
					files = [...merged(), library];
					await refreshGit();
					write("Merge labels");
					expect(await run("git-commit")).toEqual([["stage", "Desk.ssl", "Number.ssl"], ["commit", "Merge labels"]]);
					expect(asked.at(-1)).not.toContain("out:");
					// What else is changed is not in it, and that is said with its name.
					files = [...merged(), { path: "/tags/Notes.ssl", staged: null, unstaged: "modified" }, library, { path: "/tags/More.ssl", staged: null, unstaged: "untracked" }];
					await refreshGit();
					write("Merge labels");
					expect(await run("git-commit")).toEqual([["stage", "Desk.ssl", "Number.ssl"], ["commit", "Merge labels"]]);
					expect(asked.at(-1)).toContain("commit? 2 other changed files stay out: Notes.ssl and More.ssl.");
					asked.length = 1;
					files = merged().slice(0, 1);
					await refreshGit();
					write("Merge labels");
					answer = "Commit without the change";
					expect(await run("git-commit")).toEqual([["commit", "Merge labels"]]);
					files = merged().slice(0, 1);
					await refreshGit();
					write("Merge labels");
					answer = null;
					expect(await run("git-commit")).toEqual([]);
					// Where git does not take the change, there is no commit without it.
					const refused = async (now: any[], choice: string) => {
						files = now;
						await refreshGit();
						write("Merge labels");
						answer = choice;
						refuses = true;
						const did = await run("git-commit");
						refuses = false;
						return [did, state.messages.at(-1)!.text];
					};
					const notStaged = "Not staged: Unable to create index.lock";
					expect(await refused(merged().slice(0, 1), "Stage it and commit")).toEqual([[["stage", "Number.ssl"]], notStaged]);
					expect(await refused(merged(), "Stage and commit")).toEqual([[["stage", "Desk.ssl", "Number.ssl"]], notStaged]);
					asked.splice(3);
					// Changed a moment ago, and the panel does not know of it yet.
					files = [{ path: "/tags/Number.ssl", staged: "modified", unstaged: null }];
					await refreshGit();
					write("Merge labels");
					files = merged().slice(0, 1);
					answer = null;
					expect(await run("git-commit")).toEqual([]);
					expect(asked.splice(3)).toEqual(["Number.ssl was changed after git had staged it. What was changed since is not in the commit."]);
					const again = "Number.ssl was changed after git had staged it. What was changed since is not in the commit.";
					expect(asked).toEqual(["Desk.ssl has no conflict left, and Number.ssl was changed after git had staged it. Stage them and commit?", again, again]);
				} finally {
					dispose();
					chooseHandler = () => null;
					write("");
				}
			},
		);
	});

	test("[REQ-12], [REQ-13] the graph says when there are older commits and brings them, and the active ticket is offered first", async () => {
		const asked: number[] = [];
		let staged = true;
		await withMockBackendWs(
			async (method, args) => {
				if (method === "gitStatus") return { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [{ path: "/tags/docs/tickets/DEMO-1/notes.txt", staged: staged ? "modified" : null, unstaged: staged ? null : "modified" }] };
				if (method === "gitRecentLog") return asked.push(args[0] as number), Array.from({ length: Math.min(args[0] as number, 40) }, (_, n) => commit(n));
				if (method === "docs") return [{ path: "/tags/docs/tickets/DEMO-1.md", name: "docs/tickets/DEMO-1.md", group: "tickets", exists: true, title: "One", ticket: "DEMO-1", ticketFolder: "/tags/docs/tickets/DEMO-1" }];
				if (method === "gitTicketLog" || method === "files" || method === "unsavedKept") return [];
				if (method === "docAudit") return { issues: [], unusedAttachments: [] };
				if (method === "settings") return { settings: structuredClone(DEFAULT_SETTINGS), effective: structuredClone(DEFAULT_SETTINGS) };
				return null;
			},
			async () => {
				resetViewTestState();
				setState((s) => {
					s.workspace = workspace;
					s.settings = { ...structuredClone(DEFAULT_SETTINGS), activeTicket: "DEMO-9" };
				});
				flush();
				await refreshGit();
				let dispose: (() => void) | undefined;
				try {
					createRoot((d) => {
						dispose = d;
						useProject();
						GitPanel();
					});
					flush();
					const panel = gitPanelStateForTest().mounted()!;
					const settled = async (done: () => boolean) => {
						for (let n = 0; n < 100 && !done(); n++) {
							await rest(5);
							flush();
						}
					};
					await settled(() => panel.graph().commits.length > 0);
					expect([panel.graph().commits.length, panel.graph().older]).toEqual([25, true]);
					panel.showOlderCommits();
					flush();
					await settled(() => panel.graph().commits.length > 25);
					expect([panel.graph().commits.length, panel.graph().older]).toEqual([40, false]);
					expect(asked.at(-1)).toBe(76);
					await settled(() => panel.ticketChips().length > 1);
					expect(panel.ticketChips()).toEqual(["DEMO-9", "DEMO-1"]);
					staged = false;
					await refreshGit();
					flush();
					// What is only changed counts as well where nothing is staged, with a ticket at work too.
					expect(panel.ticketChips()).toEqual(["DEMO-9", "DEMO-1"]);
					expect(panel.moreMenuItems().flatMap((item) => (typeof item === "object" && "label" in item ? [item.label] : []))).toEqual(expect.arrayContaining(["Cherry-Pick…", "Revert Commit…", "Create Tag…", "Merge Branch…"]));
				} finally {
					dispose?.();
				}
			},
		);
	});
});
