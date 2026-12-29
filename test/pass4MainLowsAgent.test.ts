// Three low findings of audit pass 4 that were on main before the branch: what the tidy steps write into the
// context note, the boxes of a task list in a reply, and "Import Mermaid flowchart as Plan…".
//
// The tidy steps and the command run as they do in the app: the real state module, the real agent store and the
// real command, against a backend that is a function here, with Monaco and the dialogs replaced (the set-up of
// pass4LowsViewCore.test.ts, copied). The agent's reply is a text the test hands back from the backend's `agent`
// call: no opencode and no model is started, here or by anything this file imports.
//
// A reply's Markdown is run through the real renderer. What DOMPurify then does with it needs a DOM, which bun
// has not: the lists and the rule it is given are tested here, and the whole of it (the 22 probes of the audit
// and the ones below) was run in a browser when the fix was made; see the test that says so.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { withBrowse } from "./browseStandIn";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { flush, snapshot } from "solid-js";
import { DEFAULT_SETTINGS } from "../src/shared/protocol";
import { growth, LINEAR, longestWait } from "./growth";
import { allAnswered } from "./late";

// --- Headless browser & Monaco shims (compatible superset of r2cEditorTabsState.test.ts / r8cStateKeysQuickPick.test.ts) ---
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
		location: { href: "http://localhost/", protocol: "http:", host: "127.0.0.1:5194" },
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
		activeElement: null,
		createElement: () => ({ style: {} }),
		querySelector: () => null,
	};
} else if (typeof (globalThis as any).document.querySelector !== "function") {
	(globalThis as any).document.querySelector = () => null;
}
if (typeof (globalThis as any).self === "undefined") {
	(globalThis as any).self = globalThis;
}

type FakeModel = {
	uri: { scheme: string; fsPath: string; path: string; toString(): string };
	_value: string;
	_lang: string;
	_eol: "\n" | "\r\n";
	_version: number;
	_altVersion: number;
	_disposed: boolean;
	_changeListeners: Set<(e: any) => void>;
	_disposeListeners: Set<() => void>;
	getValue(): string;
	setValue(v: string): void;
	getEOL(): "\n" | "\r\n";
	setEOL(seq: number): void;
	getLanguageId(): string;
	getVersionId(): number;
	getAlternativeVersionId(): number;
	detectIndentation(insertSpaces: boolean, tabSize: number): void;
	getLineCount(): number;
	getLineMaxColumn(line: number): number;
	getLineFirstNonWhitespaceColumn(line: number): number;
	getPositionAt(offset: number): { lineNumber: number; column: number };
	getFullModelRange(): any;
	getOptions(): { tabSize: number; insertSpaces: boolean };
	isDisposed(): boolean;
	pushStackElement(): void;
	pushEditOperations(_before: any[], edits: { range: any; text: string }[], _cursor: any): any;
	onDidChangeContent(cb: (e: any) => void): { dispose(): void };
	onWillDispose(cb: () => void): { dispose(): void };
	dispose(): void;
};

const fakeModels = new Map<string, FakeModel>();

const makeUri = (scheme: string, fsPath: string) => {
	const normalized = fsPath.replace(/\\/g, "/");
	const raw = scheme === "file" ? `file://${normalized.startsWith("/") ? "" : "/"}${normalized}` : `${scheme}:${fsPath}`;
	return { scheme, fsPath, path: normalized, toString: () => raw };
};

const parseUri = (raw: string) => {
	if (raw.startsWith("file://")) return makeUri("file", raw.slice("file://".length));
	const colon = raw.indexOf(":");
	return colon >= 0 ? makeUri(raw.slice(0, colon), raw.slice(colon + 1)) : makeUri("file", raw);
};

class FakeRange {
	constructor(
		public startLineNumber: number,
		public startColumn: number,
		public endLineNumber: number,
		public endColumn: number,
	) {}
	static fromPositions(a: { lineNumber: number; column: number }, b: { lineNumber: number; column: number }) {
		return new FakeRange(a.lineNumber, a.column, b.lineNumber, b.column);
	}
}

function createFakeModel(text: string, lang: string, uri: ReturnType<typeof makeUri>): FakeModel {
	const key = uri.toString();
	const model: FakeModel = {
		uri,
		_value: text,
		_lang: lang,
		_eol: text.includes("\r\n") ? "\r\n" : "\n",
		_version: 1,
		_altVersion: 1,
		_disposed: false,
		_changeListeners: new Set(),
		_disposeListeners: new Set(),
		getValue() {
			return this._value;
		},
		setValue(v: string) {
			this._value = v;
			this._version++;
			this._altVersion++;
			for (const cb of [...this._changeListeners]) cb({ changes: [{ range: this.getFullModelRange(), rangeLength: 0, text: v }] });
		},
		getEOL() {
			return this._eol;
		},
		setEOL(seq: number) {
			const next = seq === 1 ? "\r\n" : "\n";
			if (this._eol !== next) {
				this._eol = next;
				this._value = this._value.replace(/\r?\n/g, next);
				this._version++;
				this._altVersion++;
			}
		},
		getLanguageId() {
			return this._lang;
		},
		getVersionId() {
			return this._version;
		},
		// What Tab writes is the real editor's to work out: asked here, nothing follows from it.
		detectIndentation() {},
		getAlternativeVersionId() {
			return this._altVersion;
		},
		getLineCount() {
			return this._value.split(/\r?\n/).length;
		},
		getLineMaxColumn(line: number) {
			const lines = this._value.split(/\r?\n/);
			return (lines[Math.max(0, Math.min(line - 1, lines.length - 1))]?.length ?? 0) + 1;
		},
		getLineFirstNonWhitespaceColumn(line: number) {
			const lines = this._value.split(/\r?\n/);
			const content = lines[Math.max(0, Math.min(line - 1, lines.length - 1))] ?? "";
			const idx = content.search(/\S/);
			return idx >= 0 ? idx + 1 : 0;
		},
		getPositionAt(offset: number) {
			const before = this._value.slice(0, Math.max(0, offset));
			const lines = before.split(/\r?\n/);
			return { lineNumber: lines.length, column: (lines[lines.length - 1]?.length ?? 0) + 1 };
		},
		getFullModelRange() {
			const lines = this._value.split(/\r?\n/);
			return new FakeRange(1, 1, lines.length, (lines[lines.length - 1]?.length ?? 0) + 1);
		},
		getOptions() {
			return { tabSize: 4, insertSpaces: false };
		},
		isDisposed() {
			return this._disposed;
		},
		pushStackElement() {},
		pushEditOperations(_before, edits) {
			const offsetOf = (line: number, col: number) => {
				const lines = this._value.split(this._eol);
				let off = 0;
				for (let i = 0; i < line - 1; i++) off += (lines[i]?.length ?? 0) + this._eol.length;
				return off + (col - 1);
			};
			for (const edit of edits) {
				const from = offsetOf(edit.range.startLineNumber, edit.range.startColumn);
				const to = offsetOf(edit.range.endLineNumber, edit.range.endColumn);
				this._value = this._value.slice(0, from) + edit.text + this._value.slice(to);
			}
			this._version++;
			this._altVersion++;
			for (const cb of [...this._changeListeners]) cb({ changes: edits.map((e) => ({ range: e.range, rangeLength: 0, text: e.text })) });
			return null;
		},
		onDidChangeContent(cb) {
			this._changeListeners.add(cb);
			return { dispose: () => void this._changeListeners.delete(cb) };
		},
		onWillDispose(cb) {
			this._disposeListeners.add(cb);
			return { dispose: () => void this._disposeListeners.delete(cb) };
		},
		dispose() {
			if (this._disposed) return;
			for (const cb of [...this._disposeListeners]) cb();
			this._disposed = true;
			fakeModels.delete(key);
		},
	};
	fakeModels.set(key, model);
	return model;
}

const noopProxy = (extra: Record<string, any> = {}) =>
	new Proxy(extra, { get: (target, prop) => (prop in target ? target[prop as any] : () => ({ dispose() {} })) });

mock.module("monaco-editor/editor/editor.api", () => ({
	Range: FakeRange,
	Position: class {
		constructor(
			public lineNumber: number,
			public column: number,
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
		parse: (s: string) => parseUri(s),
	},
	MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
	KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512 },
	KeyCode: {},
	languages: noopProxy({
		CompletionItemKind: { File: 1, Keyword: 2, Text: 3, Snippet: 4, Field: 5, Struct: 6 },
		SymbolKind: { Function: 11, Method: 5, Constructor: 8, Namespace: 2 },
		FoldingRangeKind: { Comment: "comment", Imports: "imports", Region: "region" },
		CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
	}),
	editor: noopProxy({
		EndOfLineSequence: { LF: 0, CRLF: 1 },
		ScrollType: { Immediate: 1 },
		getEditors: () => [],
		getModel: (uri: { toString(): string }) => fakeModels.get(uri.toString()) ?? null,
		getModels: () => [...fakeModels.values()],
		createModel: (text: string, lang: string, uri: ReturnType<typeof makeUri>) => createFakeModel(text, lang, uri),
		setModelLanguage: (model: FakeModel, lang: string) => {
			model._lang = lang;
		},
		setModelMarkers: () => {},
		onDidCreateModel: () => ({ dispose() {} }),
		registerEditorOpener: () => ({ dispose() {} }),
	}),
}));
mock.module("monaco-editor/features/register.all", () => ({}));
mock.module("monaco-editor/editor/contrib/semanticTokens/browser/documentSemanticTokens", () => ({}));
mock.module("monaco-editor/editor/editor.worker?worker", () => ({ default: class {} }));
mock.module(`${resolve(import.meta.dir, "../src/view/editor/markdownLive.worker.ts")}?worker`, () => ({
	default: class {},
}));
for (const lang of [
	"markdown",
	"sql",
	"yaml",
	"xml",
	"ini",
	"shell",
	"powershell",
	"bat",
	"javascript",
	"typescript",
	"html",
	"css",
	"scss",
	"less",
	"csharp",
	"vb",
	"razor",
	"pgsql",
	"mysql",
	"python",
	"java",
	"cpp",
	"php",
	"dockerfile",
	"graphql",
	"r",
	"perl",
	"ruby",
	"go",
	"rust",
	"fsharp",
]) {
	mock.module(`monaco-editor/languages/definitions/${lang}/register`, () => ({}));
}


/** What the dialogs were asked, in order, and what the test answers. */
type PickOptions = { title: string; placeholder?: string; items: { label: string; value: unknown; detail?: string; description?: string; divide?: boolean }[] };
let asked: string[] = [];
let picks: PickOptions[] = [];
let askHandler: (prompt: string, initial?: string) => string | null = () => null;
let chooseHandler: (prompt: string, buttons: string[]) => string | null = () => null;
let quickPickHandler: (options: PickOptions) => unknown = () => null;
let browseHandler: (options: { title?: string; root: string; pinned?: { path: string; rel: string }[] }) => { path: string; rel: string } | null = () => null;
mock.module(resolve(import.meta.dir, "../src/view/dialogs.tsx"), () => withBrowse({
	ask: async (prompt: string, initial?: string) => {
		asked.push(`ask: ${prompt}`);
		return askHandler(prompt, initial);
	},
	choose: async (prompt: string, buttons: string[]) => {
		asked.push(`choose: ${prompt}`);
		return chooseHandler(prompt, buttons);
	},
	quickPick: async (options: PickOptions) => {
		asked.push(`pick: ${options.title}`);
		picks.push(options);
		return quickPickHandler(options);
	},
	quickPickMany: async () => null,
	browseWorkspaceFile: async (options: { title?: string; root: string; pinned?: { path: string; rel: string }[] }) => {
		asked.push(`browse: ${options.title}`);
		return browseHandler(options);
	},
}));

const { connect } = await import("../src/view/backend");
const { closeReview, review } = await import("../src/view/editor/Review");
const { documents, openFile, setState, state } = await import("../src/view/state");
const { resetRecentTabs } = await import("../src/view/recentTabs");
const { registerLiveEditor } = await import("../src/view/editor/liveBridge");
const { resetTidy, runStep, sameNote, startTidy, tidy } = await import("../src/view/agent/tidy");
const { agent, setAgent } = await import("../src/view/agent/store");
const { nameBreaks, REPLY_PURIFY_CONFIG, replyKeepsAttribute, replyMarkup } = await import("../src/view/agent/markdown");
const { flowchartSourceRows, runCommand } = await import("../src/view/commands");
const { readMermaid } = await import("../src/view/plan/assist");

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const until = async (ok: () => boolean) => {
	for (let i = 0; i < 5000 && !ok(); i++) await sleep(1);
	expect(ok()).toBe(true);
};
const readSrc = (rel: string) => readFileSync(join(import.meta.dir, rel), "utf8").replace(/\r\n/g, "\n");

// --- The view's backend: a function here, reached through the socket the view opens ---
type RpcHandler = (method: string, args: unknown[]) => unknown | Promise<unknown>;
let rpcHandler: RpcHandler = () => null;
let failNextConnect = false;

class TestRpcSocket extends EventTarget {
	static CONNECTING = 0;
	static OPEN = 1;
	static CLOSING = 2;
	static CLOSED = 3;
	readyState = 0;
	constructor(_url: string) {
		super();
		queueMicrotask(() => {
			if (this.readyState === 3) return;
			if (failNextConnect) {
				this.readyState = 3;
				this.dispatchEvent(Object.assign(new Event("close"), { code: 1006 }));
			} else {
				this.readyState = 1;
				this.dispatchEvent(new Event("open"));
			}
		});
	}
	send(raw: string) {
		const { id, method, args } = JSON.parse(raw) as { id: number; method: string; args: unknown[] };
		Promise.resolve()
			.then(() => rpcHandler(method, args))
			.then(
				(result) => {
					if (this.readyState !== 1) return;
					this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id, result }) }));
				},
				(err: any) => {
					if (this.readyState !== 1) return;
					this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id, error: String(err?.message ?? err) }) }));
				},
			);
	}
	close() {
		this.readyState = 3;
	}
}

let savedWebSocket: typeof globalThis.WebSocket;
let savedLocation: unknown;

async function connectTestRpc() {
	savedWebSocket = globalThis.WebSocket;
	savedLocation = (globalThis as any).location;
	(globalThis as any).WebSocket = TestRpcSocket;
	(globalThis as any).location = { protocol: "http:", host: "127.0.0.1:5194" };
	failNextConnect = false;
	await connect();
}

async function disconnectTestRpc() {
	failNextConnect = true;
	await connect().catch(() => {});
	failNextConnect = false;
	(globalThis as any).WebSocket = savedWebSocket;
	(globalThis as any).location = savedLocation;
}


function resetAll() {
	const r = review();
	if (r) {
		r.onReject = undefined;
		closeReview();
	}
	registerLiveEditor(0, undefined);
	for (const doc of [...documents.values()]) doc.model?.dispose?.();
	documents.clear();
	fakeModels.clear();
	storage.clear();
	resetRecentTabs();
	resetTidy();
	asked = [];
	picks = [];
	askHandler = () => null;
	chooseHandler = () => null;
	quickPickHandler = () => null;
	browseHandler = () => null;
	rpcHandler = () => null;
	setState((s) => {
		s.workspace = { root: "/ws", name: "ws" };
		s.project = { root: "/ws", path: "/ws/.ssl-studio/project.toml", configured: true, docs: "docs", plans: "design", schema: "schema" } as any;
		s.groups = [{ tabs: [], active: null }];
		s.activeGroup = 0;
		s.dirty = {};
		s.conflicts = {};
		s.messages = [];
		s.output = [];
		s.outputEntries = [];
		s.cursor = { line: 1, column: 1 };
		s.lsp = { state: "stopped" };
		s.settings = structuredClone(DEFAULT_SETTINGS);
		s.bottomMaximized = false;
		s.centerView = "editors";
		s.info = null;
	});
	setAgent((s) => {
		s.status = { state: "ready" } as any;
		s.entries = [];
		s.busy = false;
	});
	flush();
}

const notices = () => snapshot(state).messages.map((m) => m.text);
const typeInto = (path: string, text: string) => (documents.get(path)!.model as any).pushEditOperations([], [{ range: new FakeRange(1, 1, 1, 1), text }], () => null);

/** A folder of files held here, as the backend would give and take them. What is written, and what is kept in history first, is listed. */
function workspaceOf(files: Record<string, string>, agentReply?: string | string[]) {
	const disk: Record<string, string> = { ...files };
	const writes: [string, string][] = [];
	const kept: string[] = [];
	const prompts: string[] = [];
	rpcHandler = (method, args) => {
		const path = String(args[0]);
		if (method === "read") {
			if (!(path in disk)) throw new Error(`ENOENT: no such file, open '${path}'`);
			return { text: disk[path], mtime: 1, encoding: "utf-8" };
		}
		if (method === "sizes") return Object.fromEntries((args[0] as string[]).filter((p) => p in disk).map((p) => [p, disk[p]!.length]));
		if (method === "files") return Object.keys(disk);
		if (method === "historyKeep") return void kept.push(path);
		if (method === "write") {
			writes.push([path, String(args[1])]);
			disk[path] = String(args[1]);
			return { mtime: 2 };
		}
		if (method === "agent" && args[0] === "ask" && agentReply !== undefined) {
			prompts.push((args[1] as { text: string }[])[0]!.text);
			return { sessionID: "session", text: [agentReply].flat()[prompts.length - 1] ?? [agentReply].flat().at(-1), outcome: "succeeded", tokens: { input: 4000, output: 40 } };
		}
		return null;
	};
	return { disk, writes, kept, prompts };
}

// =============================================================================
// B8-6. What a tidy step writes into the context note
// =============================================================================
describe("B8-6: nothing the agent wrote goes into the tidy note unseen, and a note that would not change is not written", () => {
	beforeAll(connectTestRpc);
	afterAll(disconnectTestRpc);
	beforeEach(resetAll);

	const SCRIPT = "/ws/Demo.ssl";
	const NOTE_FILE = "/ws/design/Demo.tidy.md";
	const NOTE = "# Tidy notes: Demo.ssl\n\nSets the due date of a sample.\n";
	const UNCHANGED_WITH_ENTRY = "UNCHANGED\n\n```markdown\n- Nothing to guard: the procedure takes no parameters.\n```\n";
	const step = (index: number) => snapshot(tidy).steps[index];
	// Tidy runs on the isolated "automation" channel and logs status notes to Output -> Agent without polluting interactive chat entries.
	const said = () => snapshot(state).outputEntries.filter((e) => e.channel === "agent").map((e) => e.text);

	async function tidying(reply: string | string[], files: Record<string, string> = { [NOTE_FILE]: NOTE }) {
		const ws = workspaceOf({ [SCRIPT]: ":PROCEDURE Demo;\n:ENDPROC;\n", ...files }, reply);
		await openFile(SCRIPT);
		flush();
		startTidy();
		return ws;
	}

	test("a step that changes no code: its entry for the note is put up for review, and nothing is written before it is accepted", async () => {
		const ws = await tidying(UNCHANGED_WITH_ENTRY);
		await runStep(1);
		flush();

		// The agent was told this, and it is now so (the entry used to be in the file by this point).
		expect(ws.prompts[0]).toContain("SSL Studio will save what you return after the user reviews it");
		expect(ws.writes).toEqual([]);
		expect(step(1)).toBe("review");
		const shown = review()!;
		expect(shown.title).toBe("Tidy 2/6 Guards: note");
		expect(shown.path).toBe(NOTE_FILE);
		// The left side is the note as it is, the right side the note with the entry after it.
		expect(shown.original).toBe(NOTE);
		expect(shown.proposed.startsWith(`${NOTE.trimEnd()}\n\n## Step 2: Guards (`)).toBe(true);
		expect(shown.proposed.endsWith(")\n\n- Nothing to guard: the procedure takes no parameters.\n")).toBe(true);
		expect(shown.effect).toBe("Demo.ssl stays as it is. Accepting saves the right side as the context note, design/Demo.tidy.md.");
		expect(said()).toContain("Guards: no changes proposed (UNCHANGED).");
		expect(snapshot(agent).entries).toEqual([]);

		// Accepted, with a word of the user's own added in the review: that is what is saved, once.
		const final = `${shown.proposed}- Checked by hand.\n`;
		await shown.onAccept(final);
		flush();
		expect(ws.writes).toEqual([[NOTE_FILE, final]]);
		expect(step(1)).toBe("unchanged");
	});

	test("rejected, the entry is not kept: nothing is written and the step is what its reply said, unchanged", async () => {
		const ws = await tidying(UNCHANGED_WITH_ENTRY);
		await runStep(2);
		flush();
		expect(review()!.title).toBe("Tidy 3/6 Structure: note");
		await review()!.onReject!();
		flush();
		expect(ws.writes).toEqual([]);
		expect(ws.disk[NOTE_FILE]).toBe(NOTE);
		expect(step(2)).toBe("unchanged");
	});

	test("a step that changes no code and has no entry puts nothing up and writes nothing, as before", async () => {
		const ws = await tidying("UNCHANGED\n");
		await runStep(1);
		flush();
		expect(review()).toBeNull();
		expect(ws.writes).toEqual([]);
		expect(step(1)).toBe("unchanged");
		expect(said()).toContain("Guards: no changes proposed (UNCHANGED).");
		expect(snapshot(agent).entries).toEqual([]);
	});

	test("a context note that comes back as it is, is not put up for review and not written", async () => {
		// The same note, in a fence, with the line ends of another system and no line end after its last line.
		const ws = await tidying("```markdown\n" + NOTE.trimEnd().replace(/\n/g, "\r\n") + "\n```\n");
		await runStep(0);
		flush();
		expect(review()).toBeNull();
		expect(ws.writes).toEqual([]);
		expect(step(0)).toBe("unchanged");
		expect(said()).toContain("Context: the note is as it was. There is nothing to review, and nothing was written.");
	});

	test("a context note that differs is reviewed as before, and saved when accepted", async () => {
		const ws = await tidying("```markdown\n# Tidy notes: Demo.ssl\n\nSets the due date of a sample from its order.\n```\n");
		await runStep(0);
		flush();
		expect(ws.writes).toEqual([]);
		const shown = review()!;
		expect(shown.title).toBe("Tidy 1/6 Context");
		expect(shown.original).toBe(NOTE);
		await shown.onAccept(shown.proposed);
		flush();
		expect(ws.writes).toEqual([[NOTE_FILE, "# Tidy notes: Demo.ssl\n\nSets the due date of a sample from its order.\n"]]);
		expect(step(0)).toBe("accepted");
	});

	test("accepting a text that is the note as it stands writes nothing", async () => {
		const ws = await tidying("```markdown\n# Tidy notes: Demo.ssl\n\nSomething else.\n```\n");
		await runStep(0);
		flush();
		// The user took the proposed lines out again in the review, and pressed Accept.
		await review()!.onAccept(NOTE);
		flush();
		expect(ws.writes).toEqual([]);
		expect(step(0)).toBe("unchanged");
	});

	test("a note that changed after the step read it is not written over: the review says so and stays", async () => {
		const ws = await tidying("```markdown\nAll six steps hold.\n```\n");
		typeInto(SCRIPT, "/* tidied;\n");
		await runStep(5);
		flush();
		const shown = review()!;
		expect(shown.title).toBe("Tidy 6/6 Verify");
		expect(shown.original).toBe(NOTE);
		// Meanwhile another step's entry was accepted into the note (or the user wrote in it).
		const newer = `${NOTE}\n## Step 2: Guards (today)\n\n- An entry accepted meanwhile.\n`;
		ws.disk[NOTE_FILE] = newer;
		let refused = "";
		await Promise.resolve(shown.onAccept(shown.proposed)).catch((e: Error) => (refused = e.message));
		flush();
		expect(refused).toBe("design/Demo.tidy.md was changed after this tidy step read it. Reject and run the step again so that change is not written over.");
		expect(ws.writes).toEqual([]);
		expect(ws.disk[NOTE_FILE]).toBe(newer);
		// Not accepted, so still under review.
		expect(step(5)).toBe("review");
	});

	test("a step on a long script asks for its changes only, and the review holds the whole script with them made", async () => {
		const long = Array.from({ length: 90 }, (_, n) => `n${n} := ${n};`).join("\n") + "\n";
		const edit = (search: string, put: string) => `<<<<<<< SEARCH\n${search}\n=======\n${put}\n>>>>>>> REPLACE\n`;
		const ws = await tidying(`\`\`\`ssl\n${edit("n7 := 7;", "n7 := 70;")}\`\`\`\n\`\`\`markdown\n## Step 3\n\nstructure: n7\n\`\`\`\n`, { [SCRIPT]: long, [NOTE_FILE]: NOTE });
		const { session } = await import("../src/view/lsp/session");
		const analyze = session.analyze;
		(session as any).analyze = async () => ({ diagnostics: [], symbols: [], timedOut: false });
		await runStep(2);
		(session as any).analyze = analyze;
		flush();
		expect(ws.prompts).toHaveLength(1);
		expect(ws.prompts[0]).toContain("Do not write out the file.");
		expect(review()!.original).toBe(long);
		expect(review()!.proposed).toBe(long.replace("n7 := 7;", "n7 := 70;"));
		await review()!.onAccept(review()!.proposed);
		flush();
		// The heading that the agent put over its entry is not said twice.
		expect(ws.disk[NOTE_FILE]).toMatch(/## Step 3: Structure \([^)]+\)\n\nstructure: n7\n$/);
	});

	test("edits that have no place in the script: the whole script is asked for, and one that comes back as it was is unchanged", async () => {
		const long = Array.from({ length: 90 }, (_, n) => `n${n} := ${n};`).join("\n") + "\n";
		const ws = await tidying(["<<<<<<< SEARCH\nnowhere;\n=======\n>>>>>>> REPLACE\n", `\`\`\`ssl\n${long}\`\`\`\n`], { [SCRIPT]: long, [NOTE_FILE]: NOTE });
		await runStep(2);
		flush();
		expect(ws.prompts).toHaveLength(2);
		expect(ws.prompts[1]).toContain("Reply with the whole file");
		expect(review()).toBeNull();
		expect(step(2)).toBe("unchanged");
	});

	test("a reply that says UNCHANGED after a quote of the script is not taken for a script", async () => {
		await tidying("Now it reads:\n\n```ssl\n:PROCEDURE Demo;\n```\n\nUNCHANGED\n");
		await runStep(3);
		flush();
		expect(review()).toBeNull();
		expect(step(3)).toBe("unchanged");
	});

	test("the last step is given what was changed since the tidy began, and asks nothing when that is nothing", async () => {
		const ws = await tidying("```markdown\nResult: holds\n```\n");
		await runStep(5);
		flush();
		expect(ws.prompts).toEqual([]);
		expect(step(5)).toBe("unchanged");
		expect(notices()).toContain("Nothing was changed since this tidy began, so there is nothing to verify.");
		typeInto(SCRIPT, "/* tidied;\n");
		await runStep(5);
		flush();
		expect(ws.prompts[0]).toContain("```diff\n@@ line 1 @@\n+ /* tidied;\n");
		expect(review()!.title).toBe("Tidy 6/6 Verify");
	});

	test("an empty reply is not a note: the step fails, with nothing put up and nothing written", async () => {
		const ws = await tidying("   \n");
		await runStep(0);
		flush();
		expect(review()).toBeNull();
		expect(ws.writes).toEqual([]);
		expect(step(0)).toBe("failed");
		expect(snapshot(tidy).problems[0]).toBe("The reply was empty: there is nothing to put in the note. Try again.");
	});

	test("the same note: line ends and the blank end of the file aside, and nothing else", () => {
		expect(sameNote("a\nb\n", "a\r\nb")).toBe(true);
		expect(sameNote("a\nb\n\n\n", "a\nb")).toBe(true);
		expect(sameNote("", "\n")).toBe(true);
		expect(sameNote("a\nb\n", "a\n\nb\n")).toBe(false);
		expect(sameNote("a\nb\n", "a\nb \nc\n")).toBe(false);
		expect(sameNote("a\nb\n", " a\nb\n")).toBe(false);
	});
});

// =============================================================================
// B8-8. The boxes of a task list in a reply
// =============================================================================
describe("B8-8: a reply's task list shows its boxes, drawn, and no input of any kind comes with them", () => {
	const OPEN = '<span class="task-box" role="img" aria-label="Not done"></span>';
	const DONE = '<span class="task-box checked" role="img" aria-label="Done"></span>';
	const count = (html: string, part: string) => html.split(part).length - 1;

	test("`- [ ] step` and `- [x] done` are drawn as boxes: a span each, not an input", () => {
		// These came out of the renderer as `<input disabled type="checkbox">`, which a reply may not hold: the
		// sanitiser took them out, and the list was three plain bullets.
		expect(replyMarkup("- [ ] step\n- [x] done\n- plain")).toBe(`<ul>\n<li>${OPEN} step</li>\n<li>${DONE} done</li>\n<li>plain</li>\n</ul>\n`);
	});

	test("so are the boxes of a numbered list, of items with paragraphs, and of a list inside a list", () => {
		const html = replyMarkup("1. [x] numbered\n2. [ ] two\n\n- [ ] loose\n\n- [X] loose and done\n\n  second paragraph\n\n- [x] **outer**\n  - [ ] inner\n");
		expect(html).toContain(`<ol>\n<li>${DONE} numbered</li>\n<li>${OPEN} two</li>\n</ol>`);
		expect(html).toContain(`<li><p>${OPEN} loose</p>`);
		expect(html).toContain(`<li><p>${DONE} loose and done</p>\n<p>second paragraph</p>`);
		expect(html).toContain(`${DONE} <strong>outer</strong>`);
		expect(html).toContain(`<li>${OPEN} inner</li>`);
		expect(count(html, "task-box")).toBe(6);
		expect(html).not.toContain("<input");
	});

	test("what is not a task is not given a box", () => {
		for (const text of ["- [x]no space", "- [x]\n- [ ] ", "[ ] not in a list", "- a [x] in the middle", "`- [ ] in code`", "```\n- [ ] in a fence\n```"]) {
			expect(replyMarkup(text), text).not.toContain("task-box");
		}
	});

	test("the renderer draws a box for a task and for nothing else: an input the reply writes itself is shown as the words it is", () => {
		// Every spelling here is words, and never the drawn box.
		const smuggled = [
			"<input type=checkbox checked disabled> a checkbox of the reply's own",
			'<input type="checkbox" disabled class="task-box checked">',
			'<input type=text class="task-box" name=q value=1 autofocus onclick=alert(1) formaction=https://example.invalid/>',
			'<input type=image class="task-box" src=https://example.invalid/i.png>',
			'<input type=submit class="task-box checked" formaction=https://example.invalid/ value=go>',
			"<input type=file class=task-box> <input type=hidden name=task-box value=1> <input type=password> <input type=radio>",
			'<form class="task-box" action=https://example.invalid/><input name=q><button formaction=https://example.invalid/>go</button></form>',
		];
		for (const text of smuggled) {
			const html = replyMarkup(text);
			expect(html, text).toContain(text.startsWith("<form") ? "&lt;form" : "&lt;input");
			expect(html, text).not.toMatch(/<(?:input|form|button)/);
			expect(html, text).not.toContain('role="img"');
		}
		// Beside a real task, the box is the renderer's and the input is still words.
		const mixed = replyMarkup("- [x] <input type=text name=q value=1 autofocus onclick=alert(1) formaction=https://example.invalid/>");
		expect(count(mixed, DONE)).toBe(1);
		expect(count(mixed, "&lt;input")).toBe(1);
		// And what the sanitiser is told to refuse is what it was told before: every form control, and the attributes
		// that name, send or style.
		for (const tag of ["input", "form", "button", "select", "textarea", "img", "iframe", "object", "embed", "style", "svg", "math"]) expect(REPLY_PURIFY_CONFIG.FORBID_TAGS, tag).toContain(tag);
		for (const attr of ["name", "id", "style", "action", "formaction", "src", "srcset", "ping", "background", "poster", "popover", "popovertarget", "command", "commandfor"]) expect(REPLY_PURIFY_CONFIG.FORBID_ATTR, attr).toContain(attr);
		expect(REPLY_PURIFY_CONFIG.ALLOW_DATA_ATTR).toBe(false);
	});

	test("what a reply writes in angle brackets is shown as the words it is, unless it is a whole element that lays words out", async () => {
		// What a page shows none of, by the sanitiser's own list: it takes these out with all that is in them.
		const purify = await Bun.file(Bun.resolveSync("dompurify", import.meta.dir)).text();
		const unshown = new Set(/DEFAULT_FORBID_CONTENTS = addToSet\(\{\}, \[([^\]]+)\]/.exec(purify)![1]!.match(/[a-z][a-z-]*/g)!);
		// The one of them that a reply may write: the head of a table stays, as it is not refused.
		expect(unshown.delete("thead")).toBe(true);
		expect(unshown).toContain("template");
		// Others that a page shows nothing of, or only while it cannot do better; and names that no page knows.
		for (const name of [...unshown, "canvas", "datalist", "frameset", "font", "gauge", "well_id", "meter", "object", "progress", "rp", "title"]) {
			for (const [text, html] of [
				[`The <${name}> reads **low**.\n\nThe next is dry.`, `<p>The &lt;${name}&gt; reads <strong>low</strong>.</p>\n<p>The next is dry.</p>\n`],
				[`<${name}>\n\n**Rain** fell.\n\n- one`, `<p>&lt;${name}&gt;</p>\n<p><strong>Rain</strong> fell.</p>\n<ul>\n<li>one</li>\n</ul>\n`],
				// Closed as well, on lines of its own or in an element that may stand there.
				[`<${name} x=y/>Depth</${name}>`, `<p>&lt;${name} x=y/&gt;Depth&lt;/${name}&gt;</p>\n`],
				[`<div>\n<${name}> level\n</div>`, `<div>\n&lt;${name}> level\n</div>`],
				[`<code><${name}> level</code>`, `<p><code>&lt;${name}> level</code></p>\n`],
				// ">" and "&gt;" are the same to a page.
			]) expect([text, replyMarkup(text!).replaceAll("&gt;", ">")]).toEqual([text, html!.replaceAll("&gt;", ">")]);
		}
		// Notes and tags that are cut short, each at the start of a line and within one.
		for (const [open, said] of [["<!-- to be read", "&lt;!-- to be read"], ["<![CDATA[ one", "&lt;![CDATA[ one"], ["<?xml", "&lt;?xml"], ["<!WELL", "&lt;!WELL"], ['<div title="gauge', "&lt;div title=&quot;gauge"], ["<b", "&lt;b"], ["</", "&lt;/"]]) {
			expect(replyMarkup(`${open}\n\n**Snow** lies.`)).toBe(`<p>${said}</p>\n<p><strong>Snow</strong> lies.</p>\n`);
			expect(replyMarkup(`A river ${open}\n\n**Snow** lies.`)).toBe(`<p>A river ${said}</p>\n<p><strong>Snow</strong> lies.</p>\n`);
		}
		for (const [text, html] of [
			// An element that nothing ends is a name: SQL is written so outside code.
			["SELECT * FROM <table> WHERE", "<p>SELECT * FROM &lt;table&gt; WHERE</p>\n"],
			["<details>\n\n# Wells", "<p>&lt;details&gt;</p>\n<h1>Wells</h1>\n"],
			// What lays words out is as it was written, and a comment is not shown.
			["Depth<br>in m<sup>2</sup> <B>low</B>", "<p>Depth<br>in m<sup>2</sup> <B>low</B></p>\n"],
			["<details><summary>Wells</summary>\n\n**Rain**\n\n</details>", "<details><summary>Wells</summary><p><strong>Rain</strong></p>\n</details>"],
			["<!-- a note --> level", " level"],
			["Snow <!-- a <!-- note --> lies", "<p>Snow &lt;!-- a  lies</p>\n"],
			// With the comment there the sanitiser took the whole paragraph out: it stands beside a "<" of the words.
			["The <gauge> reads <!-- by hand --> low", "<p>The &lt;gauge&gt; reads  low</p>\n"],
			// Addresses are links, and in code it was words all along.
			["<https://example.org/wells> <rain@example.org>", '<p><a href="https://example.org/wells">https://example.org/wells</a> <a href="mailto:rain@example.org">rain@example.org</a></p>\n'],
			["`<math>`\n\n```html\n<style>\n```", '<p><code>&lt;math&gt;</code></p>\n<pre><code class="language-html">&lt;style&gt;\n</code></pre>\n'],
			["a < b &amp; c", "<p>a &lt; b &amp; c</p>\n"],
		]) expect([text, replyMarkup(text!)]).toEqual([text, html]);
		// Nor may it hide what stands in an element by saying so.
		expect(REPLY_PURIFY_CONFIG.FORBID_ATTR).toContain("hidden");
		for (const many of ["<svg> level\n\n", "<!-- level\n\n", "<style>\n\nlevel\n\n", '<b title="level\n\n', "<b a\n\n"]) expect([many, growth((n) => many.repeat(n), replyMarkup) < LINEAR]).toEqual([many, true]);
	});

	test("a picture that a reply writes is a link to it with what the reply calls it, and in a link or without an address its words alone", () => {
		for (const [text, html] of [
			["The curve: ![Depth of \"G-7\" & co](docs/img/depth.png)", '<p>The curve: <a href="docs/img/depth.png">Picture: Depth of &quot;G-7&quot; &amp; co</a></p>\n'],
			// One that is called nothing goes by its file.
			["![](docs/img/depth.png)", '<p><a href="docs/img/depth.png">Picture: depth.png</a></p>\n'],
			["![ ][curve]\n\n[curve]: https://example.org/a/curve.png", '<p><a href="https://example.org/a/curve.png">Picture: curve.png</a></p>\n'],
			// In a link it is the words of that link.
			["[![Depth](depth.png)](docs/wells.md)", '<p><a href="docs/wells.md">Picture: Depth</a></p>\n'],
			["[**![Depth](depth.png)** and ~~*![](dry.png)*~~ of G-7](docs/wells.md)", '<p><a href="docs/wells.md"><strong>Picture: Depth</strong> and <del><em>Picture: dry.png</em></del> of G-7</a></p>\n'],
			['<a href="docs/wells.md">see **![Depth](depth.png)**</a> ![Rain](rain.png)', '<p><a href="docs/wells.md">see <strong>Picture: Depth</strong></a> <a href="rain.png">Picture: Rain</a></p>\n'],
			// A name is read as a person wrote it, and what is asked of a server is no part of it. An address stays as it is.
			["![](docs/depth%20of%20g7.png?v=2#top)", '<p><a href="docs/depth%20of%20g7.png?v=2#top">Picture: depth of g7.png</a></p>\n'],
			["![](<level 100%.png>)", '<p><a href="level 100%.png">Picture: level 100%.png</a></p>\n'],
			['![Snow](https://example.org/snow.png?at="G-7"&of=2)', '<p><a href="https://example.org/snow.png?at=&quot;G-7&quot;&amp;of=2">Picture: Snow</a></p>\n'],
			// Written into the reply as data, or without an address, it leads nowhere.
			["![](data:image/png;base64,iVBORw0KGgo=) ![Curve](data:image/png;base64,iVBORw0KGgo=)", "<p>Picture Picture: Curve</p>\n"],
			["![]() ![Depth]()", "<p>Picture Picture: Depth</p>\n"],
			["`![Depth](depth.png)`", "<p><code>![Depth](depth.png)</code></p>\n"],
		]) expect([text, replyMarkup(text!)]).toEqual([text, html]);
		expect(REPLY_PURIFY_CONFIG.FORBID_TAGS).toContain("img");
	});

	test("the one class a span keeps is the box's, spelled as the renderer writes it; nothing rides in on it", () => {
		expect(replyKeepsAttribute("span", "class", "task-box")).toBe(true);
		expect(replyKeepsAttribute("SPAN", "class", "task-box checked")).toBe(true);
		// Another class beside it, another spelling, or another element: refused as every class is.
		for (const value of ["task-box overlay", "overlay task-box", "task-box checked dialog", "task-box  checked", "task-box\tchecked", "task-box\nchecked", "task-box checked ", " task-box", "TASK-BOX", "Task-Box", "task-boxes", "checked", "checked task-box", "task-box task-box", "task-box,checked", ""]) {
			expect(replyKeepsAttribute("span", "class", value), JSON.stringify(value)).toBe(false);
		}
		for (const tag of ["input", "form", "button", "select", "textarea", "label", "a", "div", "p", "li", "ul", "code", "pre", "td", "details", "summary", "template"]) {
			expect(replyKeepsAttribute(tag, "class", "task-box"), tag).toBe(false);
			expect(replyKeepsAttribute(tag, "class", "task-box checked"), tag).toBe(false);
		}
		// The box's span is a span like any other for the rest: no name, no id.
		for (const attr of ["id", "ID", "name", "NAME"]) expect(replyKeepsAttribute("span", attr, "task-box"), attr).toBe(false);
		// What was kept before still is.
		expect(replyKeepsAttribute("code", "class", "language-ssl")).toBe(true);
		expect(replyKeepsAttribute("code", "class", "language-ssl task-box")).toBe(false);
	});

	test("a name in a cell of a table can go on to the next line after its marks, and one in the text or in a block of code cannot", () => {
		const html = '<p><code>src/Due.ssl</code></p><table><tr><td><a href="#"><code>src/Lots/Due_days.ssl</code></a></td><td>v<code>3.9</code></td></tr></table><pre><code>a.b</code></pre>';
		expect(nameBreaks(html)).toBe(html.replace("src/Lots/Due_days.ssl", "src/<wbr>Lots/<wbr>Due_<wbr>days.<wbr>ssl"));
		// What is written with & stays one letter.
		expect(nameBreaks("<td><code>a&amp;b/c</code></td>")).toBe("<td><code>a&amp;b/<wbr>c</code></td>");
		expect(readSrc("../src/view/agent/markdown.ts")).toContain("return nameBreaks(finishReplyHtml(clean, resolved));");
	});

	test("the reply goes through that renderer and that sanitiser, and the box is drawn by the stylesheet (read from the source: DOMPurify needs a DOM)", () => {
		// Not run here: bun has no DOM, and DOMPurify does nothing without one. When this was fixed the 22 probes of
		// the audit and 15 more (the spellings above among them) were put through this module's renderer, config and
		// hook with DOMPurify in a browser: no input, form, button, name, id, style or handler was left by any, the
		// only classes left were `language-…` on code and the box's two on a span, and 21 of the audit's 22 came out
		// byte for byte as before (the other is its task list, which now has its boxes).
		const src = readSrc("../src/view/agent/markdown.ts");
		expect(src).toContain("sanitizer().sanitize(replyMarkup(text), REPLY_PURIFY_CONFIG)");
		expect(src).toContain("if (!replyKeepsAttribute(node.nodeName, data.attrName, data.attrValue)) data.keepAttr = false;");
		// The other views' renderer is left as it is: a document's boxes are inputs, and can be ticked.
		expect(src).not.toContain("marked.use(");
		expect(src).not.toContain("marked.setOptions(");
		const css = readSrc("../src/view/style.css");
		expect(css).toContain(".md li > .task-box, .md li > p > .task-box {");
		expect(css).toContain(".md li > .task-box.checked::after, .md li > p > .task-box.checked::after {");
		// Drawn with the theme's own colours, so it is right in the light and the dark one.
		const box = css.slice(css.indexOf(".md li > .task-box, .md li > p > .task-box {"), css.indexOf(".md ul > li > .task-box, .md ul > li > p > .task-box {"));
		for (const colour of ["var(--input-border)", "var(--input-bg)", "var(--accent)", "var(--accent-fg)"]) expect(box).toContain(colour);
		expect(box).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(/i);
		expect(box).not.toContain("cursor: pointer");
	});
});

// =============================================================================
// B6-5. "Import Mermaid flowchart as Plan…"
// =============================================================================
describe("B6-5: a Mermaid flowchart is imported from where it is, not typed into a one-line prompt", () => {
	beforeAll(connectTestRpc);
	afterAll(() => {
		clipboardIs(undefined);
		return disconnectTestRpc();
	});
	beforeEach(() => {
		resetAll();
		clipboardIs(undefined);
		// The one-line box: it gives back the value it was handed without its line breaks, as an <input> does. The
		// name of the plan is typed.
		askHandler = (prompt, initial) => (prompt === "Name of the imported plan" ? "Sample check" : (initial ?? "").replace(/[\r\n]+/g, ""));
	});

	const FLOW = "flowchart TD\n  A([Start]) --> B[Check the sample]\n  B --> C([End])";
	const OTHER_FLOW = "graph LR\n  X[Read the order] --> Y[Set the due date]";
	// An import that a test left halfway writes its plan, and says so, in the next.
	afterEach(() => allAnswered());
	const SEQUENCE = "sequenceDiagram\n  Lab->>Store: sample";
	const PLAN_FILE = "/ws/design/Sample check.plan.json";

	let clipboardReads = 0;
	/** What `navigator.clipboard.readText` does: gives a text, refuses, or is not there at all. */
	function clipboardIs(read: (() => Promise<string>) | undefined) {
		clipboardReads = 0;
		if (typeof (globalThis as any).navigator === "undefined") (globalThis as any).navigator = {};
		// Not there at all is how bun has it, and how every other test file finds it again.
		delete (globalThis as any).navigator.clipboard;
		if (read) Object.defineProperty((globalThis as any).navigator, "clipboard", { configurable: true, value: { readText: () => (clipboardReads++, read()) } });
	}
	const pickRow = (label: string | RegExp) => {
		quickPickHandler = (options) => {
			const row = options.items.find((item) => (typeof label === "string" ? item.label === label : label.test(item.label)));
			if (!row) throw new Error(`no row ${label} among ${options.items.map((item) => item.label).join(" | ")}`);
			return row.value;
		};
	};
	const rowsShown = () => picks[0]!.items.map((item) => [item.label, item.description ?? item.detail ?? ""]);
	const texts = (json: string) => (JSON.parse(json) as { nodes: { text: string }[] }).nodes.map((n) => n.text);
	/** For what comes only after the short wait the command gives a clipboard that does not answer. */
	const eventually = async (ok: () => boolean) => {
		for (let i = 0; i < 300 && !ok(); i++) await sleep(10);
		expect(ok()).toBe(true);
	};
	const settled = async () => {
		await until(() => picks.length > 0);
		await allAnswered();
		flush();
	};

	test("from the clipboard: the flowchart is taken as it is, line breaks and all, and only the plan's name is asked for", async () => {
		const ws = workspaceOf({});
		clipboardIs(async () => FLOW);
		pickRow("Clipboard");
		runCommand("import-mermaid-plan");
		await until(() => ws.writes.length > 0 || notices().length > 0);
		await allAnswered();
		flush();

		// The prompt that could not hold a flowchart is gone: a list, then the one line that is a line.
		expect(asked).toEqual(["pick: Import Mermaid flowchart as Plan", "ask: Name of the imported plan"]);
		expect(picks[0]!.placeholder).toBe("Choose where the flowchart is…");
		expect(rowsShown()).toEqual([
			["Clipboard", "flowchart TD"],
			["Choose a file…", "A .mmd or .md file of the workspace"],
		]);
		expect(ws.writes.map(([path]) => path)).toEqual([PLAN_FILE]);
		expect(texts(ws.writes[0]![1])).toEqual(["Start", "Check the sample", "End"]);
		expect(notices()).toEqual(["Imported Mermaid flowchart to design/Sample check.plan.json (3 nodes)."]);
		// The new plan is opened.
		expect(snapshot(state).groups[0]!.active).toBe(PLAN_FILE);
	});

	test("from the open Markdown document: its flowcharts are listed, the one the cursor is in first; a diagram that is not a flowchart is not", async () => {
		const md = ["# Flow", "", "```mermaid", SEQUENCE, "```", "", "```mermaid", FLOW, "```", "", "```mermaid", OTHER_FLOW, "```", ""].join("\n");
		const ws = workspaceOf({ "/ws/docs/flow.md": md });
		await openFile("/ws/docs/flow.md");
		setState((s) => {
			s.cursor = { line: 15, column: 1 };
		});
		flush();
		let nameOffered = "";
		askHandler = (_prompt, initial) => ((nameOffered = initial ?? ""), "Sample check");
		pickRow("Flowchart in flow.md, lines 14–17");
		runCommand("import-mermaid-plan");
		await until(() => ws.writes.length > 0);
		await allAnswered();
		flush();
		expect(rowsShown()).toEqual([
			["Flowchart in flow.md, lines 14–17", "graph LR"],
			["Flowchart in flow.md, lines 8–12", "flowchart TD"],
			["Clipboard", "This window was not allowed to read the clipboard"],
			["Choose a file…", "A .mmd or .md file of the workspace"],
		]);
		// The name offered is the document's.
		expect(nameOffered).toBe("flow");
		expect(texts(ws.writes[0]![1])).toEqual(["Read the order", "Set the due date"]);
	});

	test("from the selected text of the editor", async () => {
		const ws = workspaceOf({ "/ws/docs/notes.md": `Some words.\n\n${FLOW}\n\nMore words.\n` });
		await openFile("/ws/docs/notes.md");
		flush();
		registerLiveEditor(0, { path: "/ws/docs/notes.md", getPosition: () => ({ lineNumber: 3, column: 1 }), getSelection: () => ({ startLineNumber: 3 }), getSelectedText: () => FLOW } as any);
		clipboardIs(async () => "not a flowchart");
		pickRow("Selected text in notes.md");
		runCommand("import-mermaid-plan");
		await until(() => ws.writes.length > 0);
		await allAnswered();
		flush();
		// The document has no fenced flowchart, and says so; the selection is one, and comes first.
		expect(rowsShown()).toEqual([
			["Selected text in notes.md", "flowchart TD"],
			["notes.md", "Holds no Mermaid flowchart block"],
			["Clipboard", "The clipboard holds no flowchart"],
			["Choose a file…", "A .mmd or .md file of the workspace"],
		]);
		expect(texts(ws.writes[0]![1])).toEqual(["Start", "Check the sample", "End"]);
	});

	test("the lines that were not understood are named by their place in the document, and are in the Output", async () => {
		const broken = "flowchart TD\n  a[Read the gauge] --> b{Dry?}\n  call --> c{Level above 3 m?}";
		const document = `# Wells\n\nFirst this.\n\n\`\`\`mermaid\n${FLOW}\n\`\`\`\n\n\`\`\`mermaid\n\n${broken}\n  b --> call a\n\`\`\`\n`;
		const line = (text: string) => document.split("\n").findIndex((each) => each.includes(text)) + 1;
		const output = () => snapshot(state).outputEntries.map((e) => [e.level, e.text]);
		const [first, second] = [line("call -->"), line("--> call a")];
		const both = [
			["info", `Imported Mermaid flowchart to design/Sample check.plan.json (2 nodes). Lines ${first} and ${second} were not understood.`],
			["warn", `Line ${first}: call --> c{Level above 3 m?}`],
			["warn", `Line ${second}: b --> call a`],
		];
		const files = { "/ws/docs/wells.md": document, "/ws/docs/gauge.mmd": `${broken}\n` };
		const imported = async (row: string | RegExp, before: () => void = () => {}) => {
			resetAll();
			const ws = workspaceOf(files);
			askHandler = () => "Sample check";
			await openFile("/ws/docs/wells.md");
			flush();
			before();
			pickRow(row);
			runCommand("import-mermaid-plan");
			await until(() => ws.writes.length > 0);
			await until(() => notices().length > 0);
			expect(texts(ws.writes[0]![1])).toEqual(["Read the gauge", "Dry?"]);
			return output();
		};
		// From the document at hand, by its block and by what is selected in it, and from a file that is chosen.
		expect(await imported(`Flowchart in wells.md, lines ${line(broken.split("\n")[1]!) - 3}–${second + 1}`)).toEqual(both);
		const selection = { startLineNumber: first - 2 };
		expect(await imported("Selected text in wells.md", () => registerLiveEditor(0, { path: "/ws/docs/wells.md", getPosition: () => ({ lineNumber: 3, column: 1 }), getSelection: () => selection, getSelectedText: () => broken } as any))).toEqual([
			["info", `Imported Mermaid flowchart to design/Sample check.plan.json (2 nodes). Line ${first} was not understood.`],
			both[1]!,
		]);
		expect(await imported(/^Choose a file|^Flowchart at lines 1\d/, () => (browseHandler = () => ({ path: "/ws/docs/wells.md", rel: "docs/wells.md" })))).toEqual(both);
		expect(await imported("Choose a file…", () => (browseHandler = () => ({ path: "/ws/docs/gauge.mmd", rel: "docs/gauge.mmd" })))).toEqual([
			["info", "Imported Mermaid flowchart to design/Sample check.plan.json (2 nodes). Line 3 was not understood."],
			["warn", "Line 3: call --> c{Level above 3 m?}"],
		]);
	});

	test("a clipboard this window may not read: the row says so, and picking it says so plainly; nothing is asked or written", async () => {
		const ws = workspaceOf({});
		clipboardIs(() => Promise.reject(new DOMException("Read permission denied.", "NotAllowedError")));
		pickRow("Clipboard");
		runCommand("import-mermaid-plan");
		await settled();
		expect(picks[0]!.placeholder).toBe("No flowchart open or copied: choose a file…");
		expect(rowsShown()[0]).toEqual(["Clipboard", "This window was not allowed to read the clipboard"]);
		// Asked again when the row was picked, which is the user's own act: refused again.
		expect(clipboardReads).toBe(2);
		expect(notices()).toEqual(["This window was not allowed to read the clipboard. Select the flowchart in an editor, or save it as a .mmd file, and import it from there."]);
		expect(asked).toEqual(["pick: Import Mermaid flowchart as Plan"]);
		expect(ws.writes).toEqual([]);
	});

	test("refused when the command starts and allowed when the row is picked: imported", async () => {
		const ws = workspaceOf({});
		let allowed = false;
		clipboardIs(() => (allowed ? Promise.resolve(FLOW) : Promise.reject(new Error("not allowed"))));
		quickPickHandler = (options) => ((allowed = true), options.items.find((item) => item.label === "Clipboard")!.value);
		runCommand("import-mermaid-plan");
		await until(() => ws.writes.length > 0);
		expect(texts(ws.writes[0]![1])).toEqual(["Start", "Check the sample", "End"]);
	});

	test("a web view with no clipboard to read at all is one that may not read it", async () => {
		const ws = workspaceOf({});
		clipboardIs(undefined);
		pickRow("Clipboard");
		runCommand("import-mermaid-plan");
		await settled();
		expect(notices()).toEqual(["This window was not allowed to read the clipboard. Select the flowchart in an editor, or save it as a .mmd file, and import it from there."]);
		expect(ws.writes).toEqual([]);
	});

	test("a web view that asks the user before it answers does not keep the list back: the row says the clipboard is not read yet", async () => {
		const ws = workspaceOf({ "/ws/design/check.mmd": `${FLOW}\n` });
		// The read stays open for as long as the web view's own question does: here, for ever.
		clipboardIs(() => new Promise<string>(() => {}));
		pickRow("Clipboard");
		// The list is there although the read never ends, and it was not waited for longer than one takes for at once.
		const waited = await longestWait(async () => {
			runCommand("import-mermaid-plan");
			await eventually(() => picks.length > 0);
		});
		expect(waited).toBeLessThanOrEqual(500);
		expect(rowsShown()).toEqual([
			["Clipboard", "Not read yet: waiting for permission"],
			["Choose a file…", "A .mmd or .md file of the workspace"],
		]);
		// Picked while it is still unanswered: said, with what to do, and the command ends.
		await eventually(() => notices().length > 0);
		expect(notices()).toEqual(["The clipboard was not read: this window is still waiting to be allowed to read it. Allow it and run the command again, or import the flowchart from a file."]);
		expect(ws.writes).toEqual([]);

		// And the other places are there to be picked meanwhile.
		resetAll();
		const again = workspaceOf({ "/ws/design/check.mmd": `${FLOW}\n` });
		askHandler = () => "Sample check";
		clipboardIs(() => new Promise<string>(() => {}));
		browseHandler = () => ({ path: "/ws/design/check.mmd", rel: "design/check.mmd" });
		pickRow("Choose a file…");
		runCommand("import-mermaid-plan");
		await eventually(() => again.writes.length > 0);
		expect(texts(again.writes[0]![1])).toEqual(["Start", "Check the sample", "End"]);
	});

	test("a clipboard that holds something else: the row says it holds no flowchart, and so does picking it", async () => {
		const ws = workspaceOf({});
		// One line, as the old prompt made of every flowchart: the parser wants the header on a line of its own.
		clipboardIs(async () => FLOW.replace(/\n/g, ""));
		pickRow("Clipboard");
		runCommand("import-mermaid-plan");
		await settled();
		expect(rowsShown()).toEqual([
			["Clipboard", "The clipboard holds no flowchart"],
			["Choose a file…", "A .mmd or .md file of the workspace"],
		]);
		expect(picks[0]!.placeholder).toBe("No flowchart open or copied: choose a file…");
		expect(notices()).toEqual(["The clipboard holds no Mermaid flowchart."]);
		expect(asked).toEqual(["pick: Import Mermaid flowchart as Plan"]);
		expect(ws.writes).toEqual([]);
	});

	test("from a file chosen in the workspace file browser: a .mmd file whole, a Markdown file's flowchart block", async () => {
		const files = { "/ws/design/check.mmd": `${FLOW}\n`, "/ws/docs/flow.md": `# Flow\n\n\`\`\`mermaid\n${OTHER_FLOW}\n\`\`\`\n`, "/ws/docs/plain.md": "# No diagram\n", "/ws/src/Demo.ssl": ":PROCEDURE Demo;\n:ENDPROC;\n" };
		let ws = workspaceOf(files);
		let offered: { title?: string; root: string; pinned?: { path: string; rel: string }[] } | undefined;
		browseHandler = (options) => ((offered = options), { path: "/ws/design/check.mmd", rel: "design/check.mmd" });
		let nameOffered = "";
		askHandler = (_prompt, initial) => ((nameOffered = initial ?? ""), "Sample check");
		pickRow("Choose a file…");
		runCommand("import-mermaid-plan");
		await until(() => ws.writes.length > 0);
		expect(asked).toEqual(["pick: Import Mermaid flowchart as Plan", "browse: Import Mermaid flowchart from a .mmd or .md file", "ask: Name of the imported plan"]);
		// The workspace's Mermaid files are offered first in the browser.
		expect(offered!.root).toBe("/ws");
		expect(offered!.pinned).toEqual([{ path: "/ws/design/check.mmd", rel: "design/check.mmd" }]);
		expect(nameOffered).toBe("check");
		expect(texts(ws.writes[0]![1])).toEqual(["Start", "Check the sample", "End"]);

		resetAll();
		ws = workspaceOf(files);
		askHandler = () => "Sample check";
		browseHandler = () => ({ path: "/ws/docs/flow.md", rel: "docs/flow.md" });
		pickRow("Choose a file…");
		runCommand("import-mermaid-plan");
		await until(() => ws.writes.length > 0);
		expect(texts(ws.writes[0]![1])).toEqual(["Read the order", "Set the due date"]);
	});

	test("a chosen file that holds no flowchart, or cannot be read, is said plainly, and nothing is written", async () => {
		const files = { "/ws/docs/plain.md": "# No diagram\n\n```mermaid\n" + SEQUENCE + "\n```\n", "/ws/src/Demo.ssl": ":PROCEDURE Demo;\n:ENDPROC;\n" };
		for (const [path, rel, notice] of [
			["/ws/docs/plain.md", "docs/plain.md", "docs/plain.md holds no Mermaid flowchart block."],
			["/ws/src/Demo.ssl", "src/Demo.ssl", "src/Demo.ssl holds no Mermaid flowchart."],
			["/ws/gone.mmd", "gone.mmd", "gone.mmd is not there."],
		] as const) {
			resetAll();
			const ws = workspaceOf(files);
			browseHandler = () => ({ path, rel });
			pickRow("Choose a file…");
			runCommand("import-mermaid-plan");
			await until(() => notices().length > 0);
			expect(notices()).toEqual([notice]);
			expect(asked.filter((a) => a.startsWith("ask:"))).toEqual([]);
			expect(ws.writes).toEqual([]);
		}
	});

	// The plan's own file. The flowchart comes from the open Markdown document in these, which is a place the
	// command could always import from: what is tested is what it then does to a plan that is already there.
	const FLOW_DOC = "/ws/docs/flow.md";
	const OLD_PLAN = '{"title":"old"}\n';
	async function importingOver(openPlan: "closed" | "open" | "unsaved") {
		const ws = workspaceOf({ [PLAN_FILE]: OLD_PLAN, [FLOW_DOC]: `# Flow\n\n\`\`\`mermaid\n${FLOW}\n\`\`\`\n` });
		if (openPlan !== "closed") {
			await openFile(PLAN_FILE);
			flush();
		}
		if (openPlan === "unsaved") {
			typeInto(PLAN_FILE, " ");
			flush();
			expect(snapshot(state).dirty[PLAN_FILE]).toBe(true);
		}
		await openFile(FLOW_DOC);
		flush();
		pickRow("Flowchart in flow.md, lines 3–7");
		return ws;
	}
	const questions = () => asked.filter((a) => a.startsWith("choose:"));

	test("a plan of that name on disk is asked about, kept in history and written over only on a yes", async () => {
		let ws = await importingOver("closed");
		runCommand("import-mermaid-plan");
		await until(() => questions().length > 0);
		await sleep(20);
		expect(questions()).toEqual(["choose: design/Sample check.plan.json already exists. Overwrite it?"]);
		expect(ws.writes).toEqual([]);
		expect(ws.kept).toEqual([]);

		resetAll();
		askHandler = () => "Sample check";
		ws = await importingOver("closed");
		chooseHandler = () => "Overwrite existing plan";
		runCommand("import-mermaid-plan");
		await until(() => ws.writes.length > 0);
		expect(ws.kept).toEqual([PLAN_FILE]);
		expect(ws.writes.map(([path]) => path)).toEqual([PLAN_FILE]);
		expect(texts(ws.writes[0]![1])).toEqual(["Start", "Check the sample", "End"]);
	});

	test("a plan that is open with unsaved changes is not written under: it is asked about as that, and a no leaves it alone", async () => {
		const ws = await importingOver("unsaved");
		const before = documents.get(PLAN_FILE)!.model.getValue();
		runCommand("import-mermaid-plan");
		await until(() => questions().length > 0);
		await allAnswered();
		flush();
		expect(questions()).toEqual(["choose: design/Sample check.plan.json is open with unsaved changes. Overwrite it with the imported plan?"]);
		// Answered no (Cancel): the file, its history and the unsaved text are as they were.
		expect(ws.writes).toEqual([]);
		expect(ws.kept).toEqual([]);
		expect(documents.get(PLAN_FILE)!.model.getValue()).toBe(before);
		expect(notices()).toEqual([]);
	});

	test("on a yes the open plan is given the import as an edit and stays unsaved: the file on disk is not touched", async () => {
		const ws = await importingOver("unsaved");
		chooseHandler = () => "Overwrite existing plan";
		runCommand("import-mermaid-plan");
		await until(() => notices().length > 0);
		flush();
		// The file was written under the tab here: the disk held the import, the tab the old plan with its unsaved
		// changes, and the next save put the one over the other.
		expect(ws.writes).toEqual([]);
		expect(ws.disk[PLAN_FILE]).toBe(OLD_PLAN);
		expect(texts(documents.get(PLAN_FILE)!.model.getValue())).toEqual(["Start", "Check the sample", "End"]);
		expect(snapshot(state).dirty[PLAN_FILE]).toBe(true);
		expect(notices()).toEqual(["Imported Mermaid flowchart to design/Sample check.plan.json (3 nodes). It is open with the plan in it, and not saved yet."]);
		expect(snapshot(state).groups[0]!.active).toBe(PLAN_FILE);
	});

	test("an open plan with unsaved changes whose file is gone from the disk is still asked about", async () => {
		const ws = await importingOver("unsaved");
		// Deleted outside the app while it was open: nothing by that name on disk, a tab with unsaved text in the app.
		delete ws.disk[PLAN_FILE];
		runCommand("import-mermaid-plan");
		await until(() => questions().length > 0 || ws.writes.length > 0);
		await sleep(20);
		expect(questions()).toEqual(["choose: design/Sample check.plan.json is open with unsaved changes. Overwrite it with the imported plan?"]);
		expect(ws.writes).toEqual([]);
	});

	test("an open plan with nothing unsaved is asked about as a file that is there, given the import and saved", async () => {
		const ws = await importingOver("open");
		chooseHandler = () => "Overwrite existing plan";
		runCommand("import-mermaid-plan");
		await until(() => notices().length > 0);
		flush();
		expect(questions()).toEqual(["choose: design/Sample check.plan.json already exists. Overwrite it?"]);
		// Saved through its document, once: what is on disk is what the tab shows.
		expect(ws.writes.map(([path]) => path)).toEqual([PLAN_FILE]);
		expect(texts(ws.writes[0]![1])).toEqual(["Start", "Check the sample", "End"]);
		expect(documents.get(PLAN_FILE)!.model.getValue()).toBe(ws.writes[0]![1]);
		expect(notices()).toEqual(["Imported Mermaid flowchart to design/Sample check.plan.json (3 nodes)."]);
	});

	test("the rows of the list: what holds a flowchart first, what holds none said as that, a file always", () => {
		const begins = (source: string) => readMermaid(source)?.begins ?? null;
		const rows = (at: Parameters<typeof flowchartSourceRows>[0]) => flowchartSourceRows(at, begins).map((row) => [row.label, row.value.from, row.description ?? ""]);
		// Nothing open, nothing copied.
		expect(rows({ clipboard: "" })).toEqual([
			["Clipboard", "clipboard", "The clipboard holds no flowchart"],
			["Choose a file…", "file", ""],
		]);
		// A read of the clipboard that has no answer yet is neither a refusal nor an empty clipboard.
		expect(rows({ clipboard: undefined })[0]).toEqual(["Clipboard", "clipboard", "Not read yet: waiting for permission"]);
		// A Mermaid file that is open is offered whole; an empty one says it holds none.
		expect(rows({ document: { name: "check.mmd", text: FLOW, selection: "", cursorLine: 1 }, clipboard: null })).toEqual([
			["The whole of check.mmd", "text", ""],
			["Clipboard", "clipboard", "This window was not allowed to read the clipboard"],
			["Choose a file…", "file", ""],
		]);
		expect(rows({ document: { name: "check.mmd", text: "%% to do\n", selection: "", cursorLine: 1 }, clipboard: FLOW })).toEqual([
			["Clipboard", "clipboard", ""],
			["check.mmd", "nothing", "Holds no flowchart"],
			["Choose a file…", "file", ""],
		]);
		// A file of another kind is no place to look, unless what is selected in it is a flowchart.
		expect(rows({ document: { name: "Demo.ssl", text: ":PROCEDURE Demo;\n:ENDPROC;\n", selection: ":PROCEDURE Demo;", cursorLine: 1 }, clipboard: "x" }).map((r) => r[0])).toEqual(["Clipboard", "Choose a file…"]);
		expect(rows({ document: { name: "Demo.ssl", text: `/* ${FLOW} */`, selection: FLOW, cursorLine: 1 }, clipboard: "x" }).map((r) => r[0])).toEqual(["Selected text in Demo.ssl", "Clipboard", "Choose a file…"]);
		// Only the last row is set apart, and it is the last whatever else there is.
		const all = flowchartSourceRows({ document: { name: "flow.md", text: "```mermaid\n" + FLOW + "\n```\n", selection: FLOW, cursorLine: 2 }, clipboard: FLOW }, begins);
		expect(all.map((row) => Boolean(row.divide))).toEqual([false, false, false, true]);
		expect(all.at(-1)!.label).toBe("Choose a file…");
		// Each is shown by the line that its chart begins with, not by the front matter above it.
		const curved = "---\nconfig:\n  flowchart:\n    curve: linear\n---\n%% by hand\n  flowchart LR\n  gauge --> mark\n";
		const beginnings = flowchartSourceRows({ document: { name: "flow.mmd", text: "---\ntitle: graph of the round\n---\ngraph TD; gauge --> mark\n", selection: curved, cursorLine: 2 }, clipboard: `\`\`\`mermaid\n${FLOW}\n\`\`\`\n` }, begins);
		expect(beginnings.map((row) => row.detail)).toEqual(["flowchart LR", "graph TD; gauge --> mark", FLOW.split("\n")[0]!, "A .mmd or .md file of the workspace"]);
		const inDocument = flowchartSourceRows({ document: { name: "flow.md", text: `\`\`\`mermaid\n${curved}\`\`\`\n`, selection: "", cursorLine: 1 }, clipboard: "" }, begins);
		expect([inDocument[0]!.label, inDocument[0]!.detail]).toEqual(["Flowchart in flow.md, lines 1–10", "flowchart LR"]);
	});
});
