// Deterministic view store, Tidy, Markdown, multi-root/RO, pairwise, seeded FSM,
// and 27-theme WCAG AA contrast assurance tests for Agent Integration & Tidy
// (docs/features/agent-integration-and-tidy.md).
// Never invokes live paid providers or reads ~/.config/opencode/service.json (AGENTS.md).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRoot, flush, snapshot } from "solid-js";
import { contrast, TEXT } from "../src/shared/contrast";
import { allOklchThemes } from "../src/shared/oklchTheme";
import { DEFAULT_SETTINGS, type AgentReply, type Workspace } from "../src/shared/protocol";
import darkTheme from "../src/view/themes/studio-dark.json";
import lightTheme from "../src/view/themes/studio-light.json";

// --- Capture full globalThis descriptors so afterAll restores 3-OS CI cleanliness (C2-10) ---
const SAVED_GLOBAL_KEYS = ["window", "document", "self", "localStorage", "WebSocket", "location"] as const;
const savedGlobalDescriptors = new Map<string, PropertyDescriptor | undefined>(
	SAVED_GLOBAL_KEYS.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]),
);
function restoreGlobalDescriptors() {
	for (const [k, desc] of savedGlobalDescriptors) {
		if (desc) Object.defineProperty(globalThis, k, desc);
		else delete (globalThis as any)[k];
	}
}

const storage = new Map<string, string>();
let storageQuotaBytes: number | null = null;
(globalThis as any).localStorage = {
	getItem: (k: string) => storage.get(k) ?? null,
	setItem: (k: string, v: string) => {
		const str = String(v);
		if (storageQuotaBytes !== null && str.length > storageQuotaBytes) {
			throw new Error("QuotaExceededError");
		}
		storage.set(k, str);
	},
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
	open: () => null,
	location: { href: "http://localhost/", protocol: "http:", host: "127.0.0.1:5195" },
	matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
};
(globalThis as any).document = {
	documentElement: { dataset: {}, style: {} },
	activeElement: null,
	createElement: () => ({ style: {} }),
	querySelector: () => null,
	querySelectorAll: () => [],
};
(globalThis as any).self = globalThis;

// --- Minimal Monaco shim (disposed & cleared cleanly) ---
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
	getLineContent(line: number): string;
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
	if (raw.startsWith("file://")) return makeUri("file", decodeURI(raw.slice("file://".length)));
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
		detectIndentation() {},
		getAlternativeVersionId() {
			return this._altVersion;
		},
		getLineCount() {
			return this._value.split(/\r?\n/).length;
		},
		getLineContent(line: number) {
			const lines = this._value.split(/\r?\n/);
			return lines[Math.max(0, Math.min(line - 1, lines.length - 1))] ?? "";
		},
		getLineMaxColumn(line: number) {
			return this.getLineContent(line).length + 1;
		},
		getLineFirstNonWhitespaceColumn(line: number) {
			const idx = this.getLineContent(line).search(/\S/);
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
mock.module(`${resolve(import.meta.dir, "../src/view/editor/markdownLive.worker.ts")}?worker`, () => ({ default: class {} }));

type PickOptions = { title: string; placeholder?: string; items: { label: string; value: unknown; detail?: string; description?: string; divide?: boolean }[] };
let askHandler: (prompt: string, initial?: string) => string | null = () => null;
let chooseHandler: (prompt: string, buttons: string[]) => string | null = (_p, buttons) => buttons[0] ?? null;
let quickPickHandler: (options: PickOptions) => unknown = (opts) => opts.items[0]?.value ?? null;
let browseHandler: (options: { title?: string; root: string }) => { path: string; rel: string } | null = () => null;

mock.module(resolve(import.meta.dir, "../src/view/dialogs.tsx"), () => ({
	Dialogs: () => null,
	ask: async (prompt: string, initial?: string) => askHandler(prompt, initial),
	choose: async (prompt: string, buttons: string[]) => chooseHandler(prompt, buttons),
	quickPick: async (options: PickOptions) => quickPickHandler(options),
	quickPickMany: async () => null,
	browseWorkspaceFile: async (options: { title?: string; root: string }) => browseHandler(options),
}));

const { connect, disconnectForTest } = await import("../src/view/backend");
const { closeReview, currentReviewSync, openReview, review } = await import("../src/view/editor/Review");
const { session } = await import("../src/view/lsp/session");
const { canonical, documents, forgetKeptRecord, historyChanged, openFolder, setState, state, workspaceResetEpoch } = await import("../src/view/state");
const { runCommand } = await import("../src/view/commands");
const {
	activeThreadWorkspaceKey,
	agent,
	ask,
	chooseModel,
	clearEntries,
	clearSavedThreads,
	deleteThread,
	effectiveAgentModels,
	migrateWorkspaceThreadsKey,
	persistCurrentThread,
	pinThread,
	resetChatSession,
	SESSION_BREAK,
	setAgent,
	startNewThread,
	switchThread,
	syncWorkspaceThreads,
	trimThreadsForStorage,
	writeSavedThreads,
} = await import("../src/view/agent/store");
const {
	callersSaid,
	evaluateTidyChecks,
	fenced,
	isExplicitUnchanged,
	notePath,
	pickPrimarySslBlock,
	proposalOf,
	reconcileTidyWorkspace,
	resetTidy,
	runStep,
	sameNote,
	startTidy,
	STEPS,
	tidy,
	tidyNoteReadOnly,
} = await import("../src/view/agent/tidy");
const {
	buildReplyLinkIndex,
	followReplyKeyDown,
	followReplyLink,
	REPLY_PURIFY_CONFIG,
	replyKeepsAttribute,
	replyMarkup,
	rewriteFileLinksBeforeParse,
} = await import("../src/view/agent/markdown");
const { stepAction } = await import("../src/view/agent/logic");
const {
	AgentPanel,
	aggregateReleaseNotesCommits,
	answeredQuestion,
	askAbout,
	attachFileToAgent,
	buildExportThreadItems,
	buildGitDiffSlice,
	collectGoverningDocsForContext,
	configuredPaidModelFor,
	currentAgentContext,
	isDocAreaReadOnly,
	openAgentWithDraft,
	primaryDocTargetDir,
	pruneAttachedFilesForWorkspace,
	resolveGitDiffRepo,
	reviewProposedEdit,
	reviewTargetRefusal,
	shouldSendOnComposerKeyDown,
} = await import("../src/view/agent/Agent");

const initialStateWorkspace = structuredClone(snapshot(state).workspace);
const initialStateSettings = structuredClone(snapshot(state).settings);

const readSrc = (rel: string) => readFileSync(resolve(import.meta.dir, "..", rel), "utf8").replace(/\r\n/g, "\n");

// --- In-memory RPC WebSocket connecting real backend.ts client ---
type RpcHandler = (method: string, args: unknown[]) => unknown | Promise<unknown>;
let rpcHandler: RpcHandler = () => null;
let failNextConnect = false;
let activeSocket: TestRpcSocket | null = null;

class TestRpcSocket extends EventTarget {
	static CONNECTING = 0;
	static OPEN = 1;
	static CLOSING = 2;
	static CLOSED = 3;
	readyState = 0;
	constructor(_url: string) {
		super();
		activeSocket = this;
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
	push(event: string, payload: unknown) {
		if (this.readyState !== 1) return;
		this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ event, payload }) }));
	}
	close() {
		this.readyState = 3;
	}
}

async function connectTestRpc() {
	(globalThis as any).WebSocket = TestRpcSocket;
	(globalThis as any).location = { protocol: "http:", host: "127.0.0.1:5195" };
	failNextConnect = false;
	await connect();
}

function makeWorkspace(overrides: Partial<Workspace> = {}): Workspace {
	const root = overrides.root ?? "/ws-primary";
	return {
		root,
		name: "Primary",
		id: overrides.id ?? overrides.workspaceFile ?? root,
		folders: overrides.folders ?? [{ path: root, name: "Primary", primary: true }],
		...(overrides.workspaceFile ? { workspaceFile: overrides.workspaceFile } : {}),
	};
}

function mulberry32(seed: number) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function resetViewStores() {
	resetTidy();
	closeReview();
	forgetKeptRecord();
	syncWorkspaceThreads(null);
	setAgent((s) => {
		s.status = { state: "off" };
		s.models = [];
		s.busy = false;
		s.stopping = false;
		s.chatSession = null;
		s.entries = [];
		s.threads = [];
		s.activeThreadId = null;
	});
	for (const doc of documents.values()) doc.model.dispose();
	documents.clear();
	fakeModels.clear();
	setState((s) => {
		s.workspace = null;
		s.settings = structuredClone(DEFAULT_SETTINGS);
		s.project = null;
		s.groups = [{ tabs: [], active: null, preview: null }];
		s.activeGroup = 0;
		s.dirty = {};
		s.messages = [];
		s.output = [];
		s.outputEntries = [];
		s.lsp = { state: "stopped" };
	});
	storage.clear();
	storageQuotaBytes = null;
	chooseHandler = (_p, buttons) => buttons[0] ?? null;
	quickPickHandler = (opts) => opts.items[0]?.value ?? null;
	askHandler = () => null;
	browseHandler = () => null;
	rpcHandler = () => null;
	flush();
}

beforeAll(async () => {
	await connectTestRpc();
});

beforeEach(() => {
	resetViewStores();
});

afterEach(() => {
	resetViewStores();
});

afterAll(() => {
	try {
		resetViewStores();
		setState((s) => {
			s.workspace = structuredClone(initialStateWorkspace);
			s.settings = structuredClone(initialStateSettings);
		});
		flush();
		disconnectForTest();
		activeSocket = null;
	} finally {
		restoreGlobalDescriptors();
	}
});

describe("Store & Streaming Ratchets (B2, B3, Q1, Q4, Q5, REQ-04/05/13/18)", () => {
	test("[B3][REQ-04][STATE-03] session.tool.called with undefined/null/empty input never throws and splits streaming bubbles chronologically", async () => {
		const ws = makeWorkspace({ root: "/ws-b3" });
		setState((s) => {
			s.workspace = ws;
		});
		syncWorkspaceThreads(canonical(ws.root), ws.root);
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.1" };
		});

		rpcHandler = (method, args) => {
			if (method === "agent" && args[0] === "ask") {
				queueMicrotask(() => {
					activeSocket?.push("agent", { type: "session", data: { sessionID: "s-b3" } });
					activeSocket?.push("agent", { type: "session.text.delta", data: { sessionID: "s-b3", delta: "Before tool. " } });
					// B3 hostile payloads: undefined input, null input, and object with code.
					activeSocket?.push("agent", { type: "session.tool.called", data: { sessionID: "s-b3" } });
					activeSocket?.push("agent", { type: "session.tool.called", data: { sessionID: "s-b3", input: null } });
					activeSocket?.push("agent", { type: "session.tool.called", data: { sessionID: "s-b3", input: { code: "run()" } } });
					activeSocket?.push("agent", { type: "session.text.delta", data: { sessionID: "s-b3", delta: "After tool." } });
					activeSocket?.push("agent", { type: "session.execution.succeeded", data: { sessionID: "s-b3" } });
				});
				return new Promise<AgentReply>((res) =>
					setTimeout(() => res({ sessionID: "s-b3", text: "Before tool. After tool.", outcome: "succeeded" }), 15),
				);
			}
			if (method === "agentThreadsList") return [];
			if (method === "agentThreadSave") return undefined;
			return null;
		};

		const reply = await ask("Run check", { keep: true });
		expect(reply?.outcome).toBe("succeeded");
		const entries = snapshot(agent).entries;
		const toolNotes = entries.filter((e) => e.role === "note" && e.text.startsWith("tool:"));
		expect(toolNotes.length).toBe(3);
		expect(toolNotes[0]?.text).toBe("tool: ");
		expect(toolNotes[1]?.text).toBe("tool: null");
		expect(toolNotes[2]?.text).toBe("tool: execute (code)");
		// Pre-tool and post-tool text rendered in separate chronological agent bubbles!
		const agentBubbles = entries.filter((e) => e.role === "agent");
		expect(agentBubbles.map((b) => b.text)).toEqual(["Before tool. ", "After tool."]);
	});

	test("[B2][REQ-13][REQ-19] deleteThread succeeds on saved .ssl-workspace fallback threads while rejecting mismatched workspaces", async () => {
		const savedWs = makeWorkspace({
			root: "/ws-primary",
			workspaceFile: "/ws-primary/lab.ssl-workspace",
			id: "/ws-primary/lab.ssl-workspace",
		});
		setState((s) => {
			s.workspace = savedWs;
		});
		const wsKey = savedWs.workspaceFile!;
		syncWorkspaceThreads(canonical(wsKey), wsKey);
		setAgent((s) => {
			s.threads = [{ id: "thr-fallback", title: "Saved in fallback", updatedAt: 1000, entries: [{ role: "user", text: "Hi" }] }];
			s.activeThreadId = "thr-fallback";
			s.entries = [{ id: 1, role: "user", text: "Hi" }];
		});

		// Simulate thread absent from SQLite (returns false), backend reports SAME saved .ssl-workspace -> MUST succeed (B2)!
		rpcHandler = (method) => {
			if (method === "agentThreadDelete") return false;
			if (method === "workspace") return savedWs;
			return null;
		};
		expect(await deleteThread("thr-fallback")).toBe(true);
		expect(snapshot(agent).threads.length).toBe(0);

		// Now simulate multi-tab mismatch: backend reports a DIFFERENT workspace -> MUST fail closed!
		setAgent((s) => {
			s.threads = [{ id: "thr-other", title: "Keep me", updatedAt: 2000, entries: [{ role: "user", text: "Hi" }] }];
		});
		rpcHandler = (method) => {
			if (method === "agentThreadDelete") return false;
			if (method === "workspace") return makeWorkspace({ root: "/ws-other" });
			return null;
		};
		expect(await deleteThread("thr-other")).toBe(false);
		expect(snapshot(agent).threads.length).toBe(1);
	});

	test("[Q1][REQ-13][STATE-10] migrateWorkspaceThreadsKey updates workspace identity in-place preserving active conversation & chatSession", () => {
		const ws1 = makeWorkspace({ root: "/ws-migrate" });
		setState((s) => {
			s.workspace = ws1;
		});
		rpcHandler = (method) => (method === "agentThreadsList" ? [] : null);
		syncWorkspaceThreads(canonical(ws1.root), ws1.root);
		setAgent((s) => {
			s.chatSession = "sess-live-1";
			s.activeThreadId = "thr-live";
			s.entries = [
				{ id: 1, role: "user", text: "Check Bench Unit 01" },
				{ id: 2, role: "agent", text: "Checked." },
			];
			s.threads = [{ id: "thr-live", title: "Bench Unit 01", updatedAt: 1000, pinned: true, entries: [{ role: "user", text: "Check Bench Unit 01" }] }];
		});

		const newFile = "/ws-migrate/lab.ssl-workspace";
		migrateWorkspaceThreadsKey(canonical(newFile), newFile);
		expect(activeThreadWorkspaceKey()).toBe(canonical(newFile));
		expect(snapshot(agent).chatSession).toBe("sess-live-1");
		expect(snapshot(agent).activeThreadId).toBe("thr-live");
		expect(snapshot(agent).entries.length).toBe(2);
		expect(snapshot(agent).threads[0]?.pinned).toBe(true);
	});

	test("[REQ-18] automation channel isolates Tidy/Plan turns from chat transcript and logs guard events to Output -> Agent", async () => {
		const ws = makeWorkspace({ root: "/ws-auto" });
		setState((s) => {
			s.workspace = ws;
		});
		syncWorkspaceThreads(canonical(ws.root), ws.root);
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.1" };
			s.entries = [{ id: 1, role: "user", text: "Existing chat" }];
		});

		rpcHandler = (method, args) => {
			if (method === "agent" && args[0] === "ask") {
				queueMicrotask(() => {
					activeSocket?.push("agent", { type: "session", data: { sessionID: "s-auto" } });
					activeSocket?.push("agent", { type: "session.text.delta", data: { sessionID: "s-auto", delta: "Automated output" } });
					activeSocket?.push("agent", { type: "guard", data: { sessionID: "s-auto", tool: "worktree_create" } });
					activeSocket?.push("agent", { type: "session.execution.interrupted", data: { sessionID: "s-auto" } });
				});
				return new Promise<AgentReply>((res) =>
					setTimeout(() => res({ sessionID: "s-auto", text: "", outcome: "interrupted", blocked: "worktree_create" }), 10),
				);
			}
			return null;
		};

		const reply = await ask("Run tidy step", { channel: "automation" });
		expect(reply?.blocked).toBe("worktree_create");
		// Interactive chat transcript must remain untouched (1 entry)!
		expect(snapshot(agent).entries.map((e) => e.text)).toEqual(["Existing chat"]);
		// Guard logged to Output -> Agent channel!
		expect(snapshot(state).outputEntries.some((l) => l.channel === "agent" && l.text.includes("worktree_create"))).toBe(true);
	});

	test("[REQ-05][STATE-02][STATE-05][STATE-06][KNOB-07][KNOB-11][ERR-09] seeded Turn/Thread FSM verifies Clear non-destruction (Q4), SESSION_BREAK, epoch isolation & localStorage quota trim", async () => {
		const ws = makeWorkspace({ root: "/ws-fsm-view" });
		setState((s) => {
			s.workspace = ws;
		});
		const savedBackendThreads = new Map<string, any>();
		rpcHandler = (method, args) => {
			if (method === "agentThreadsList") return [...savedBackendThreads.values()];
			if (method === "agentThreadSave") {
				savedBackendThreads.set((args[0] as any).id, args[0]);
				return undefined;
			}
			if (method === "agentThreadLoad") return savedBackendThreads.get(args[0] as string) ?? null;
			if (method === "agentThreadPin") {
				const t = savedBackendThreads.get(args[0] as string);
				if (t) t.pinned = Boolean(args[1]);
				return Boolean(t);
			}
			if (method === "agentThreadDelete") return savedBackendThreads.delete(args[0] as string);
			if (method === "agentThreadsClear") {
				const keepPinned = Boolean(args[0]);
				let n = 0;
				for (const [k, v] of [...savedBackendThreads]) {
					if (!keepPinned || !v.pinned) {
						savedBackendThreads.delete(k);
						n++;
					}
				}
				return n;
			}
			if (method === "workspace") return ws;
			if (method === "agent" && args[0] === "closeSession") return undefined;
			return null;
		};

		syncWorkspaceThreads(canonical(ws.root), ws.root);
		const rng = mulberry32(4242);
		for (let i = 0; i < 30; i++) {
			const r = rng();
			if (r < 0.35) {
				setAgent((s) => {
					s.entries = [
						...s.entries,
						{ id: 100 + i * 2, role: "user", text: `Question ${i}` },
						{ id: 101 + i * 2, role: "agent", text: `Answer ${i}` },
					];
					s.chatSession = `sess-${i}`;
				});
				await persistCurrentThread();
			} else if (r < 0.5) {
				startNewThread();
				expect(snapshot(agent).entries).toEqual([]);
				expect(snapshot(agent).chatSession).toBeNull();
			} else if (r < 0.65) {
				// Q4: Composer clearEntries clears active view WITHOUT deleting saved SQLite History threads!
				const beforeCount = snapshot(agent).threads.length;
				clearEntries();
				expect(snapshot(agent).entries).toEqual([]);
				expect(snapshot(agent).threads.length).toBe(beforeCount);
			} else if (r < 0.8 && snapshot(agent).threads.length > 0) {
				const pick = snapshot(agent).threads[Math.floor(rng() * snapshot(agent).threads.length)]!;
				await pinThread(pick.id, !pick.pinned);
				switchThread(pick.id);
			} else if (snapshot(agent).threads.length > 0) {
				const pinnedBefore = snapshot(agent).threads.filter((t) => t.pinned).map((t) => t.id);
				clearSavedThreads(true);
				const afterIds = snapshot(agent).threads.map((t) => t.id);
				for (const pid of pinnedBefore) expect(afterIds).toContain(pid);
			}
		}

		// Late SSE events after workspace switch are dropped cleanly (STATE-06).
		syncWorkspaceThreads(canonical("/ws-other-epoch"), "/ws-other-epoch");
		activeSocket?.push("agent", { type: "session.text.delta", data: { sessionID: "sess-old", delta: "STALE LEAK" } });
		expect(snapshot(agent).entries.some((e) => e.text.includes("STALE LEAK"))).toBe(false);

		// localStorage quota trimming trims oversized payloads safely (KNOB-11, ERR-09).
		const hugeThreads = Array.from({ length: 8 }, (_, idx) => ({
			id: `h-${idx}`,
			title: `Huge ${idx}`,
			updatedAt: 1000 + idx,
			entries: Array.from({ length: 50 }, (_, j) => ({ role: "agent" as const, text: `Chunk ${j} ` + "A".repeat(4000) })),
		}));
		const trimmed = trimThreadsForStorage(hugeThreads, 2000, 12_000);
		expect(JSON.stringify(trimmed).length).toBeLessThanOrEqual(12_000);
		storageQuotaBytes = 8000;
		expect(() => writeSavedThreads(canonical("/ws-quota"), hugeThreads)).not.toThrow();
		expect(SESSION_BREAK).toContain("new session");
	});
});

describe("Markdown Sanitization & Multi-Root Reply Links (B1, REQ-10, REQ-19, CTR-09)", () => {
	test("[B1][REQ-10][REQ-19][CTR-08][CTR-09] followReplyLink opens secondary-root files via <folder>/<rel> and basename while blocking traversal & XSS", async () => {
		const multiWs = makeWorkspace({
			root: "/ws-a",
			folders: [
				{ path: "/ws-a", name: "Primary", primary: true },
				{ path: "/ws-b", name: "SharedLib" },
			],
		});
		setState((s) => {
			s.workspace = multiWs;
		});
		const openedFiles: string[] = [];
		rpcHandler = (method, args) => {
			if (method === "files") return ["/ws-a/src/Main.ssl", "/ws-b/src/Helper.ssl"];
			if (method === "read") {
				openedFiles.push(String(args[0]));
				return { text: ":PROCEDURE Help;\n:ENDPROC;\n", mtime: 1, binary: false };
			}
			return null;
		};

		const clickLink = async (href: string) => {
			let prevented = false;
			const fakeAnchor = {
				getAttribute: (name: string) => (name === "href" ? href : null),
				closest: (sel: string) => (sel === "a" ? fakeAnchor : null),
			};
			await followReplyLink({
				target: fakeAnchor,
				preventDefault: () => {
					prevented = true;
				},
			} as any);
			expect(prevented).toBe(true);
		};

		// 1. Multi-root `<folderName>/<subpath>:line` resolves into secondary root `/ws-b/src/Helper.ssl`!
		await clickLink("file-ref://SharedLib%2Fsrc%2FHelper.ssl%3A2");
		await new Promise((r) => setTimeout(r, 15));
		expect(openedFiles.some((p) => p.replace(/\\/g, "/") === "/ws-b/src/Helper.ssl")).toBe(true);

		// 2. Bare basename in secondary root resolves via `backend.files()` across ALL open folders!
		for (const doc of documents.values()) doc.model.dispose();
		documents.clear();
		openedFiles.length = 0;
		await clickLink("file-ref://Helper.ssl%23L1");
		await new Promise((r) => setTimeout(r, 15));
		expect(openedFiles.some((p) => p.replace(/\\/g, "/") === "/ws-b/src/Helper.ssl")).toBe(true);

		// 3. Path traversal outside all roots is strictly blocked!
		openedFiles.length = 0;
		await clickLink("../../etc/passwd");
		await new Promise((r) => setTimeout(r, 15));
		expect(openedFiles).toEqual([]);

		// 4. XSS & attribute allowlist checks (CTR-09).
		expect(REPLY_PURIFY_CONFIG.FORBID_TAGS).toContain("img");
		expect(REPLY_PURIFY_CONFIG.FORBID_TAGS).toContain("svg");
		expect(REPLY_PURIFY_CONFIG.FORBID_TAGS).toContain("input");
		expect(REPLY_PURIFY_CONFIG.FORBID_ATTR).toContain("style");
		expect(REPLY_PURIFY_CONFIG.FORBID_ATTR).toContain("id");
		expect(REPLY_PURIFY_CONFIG.ALLOW_DATA_ATTR).toBe(false);
		expect(replyKeepsAttribute("span", "class", "task-box checked")).toBe(true);
		expect(replyKeepsAttribute("div", "class", "overlay")).toBe(false);
		expect(replyKeepsAttribute("code", "class", "language-ssl")).toBe(true);
		expect(replyKeepsAttribute("a", "id", "hijack")).toBe(false);
		const markup = replyMarkup("- [x] Verified `Helper.ssl:10`\n```ssl\n`Helper.ssl:99`\n```");
		expect(markup).toContain('<span class="task-box checked"');
		expect(markup).not.toContain("<input");
		expect(markup).toContain("file-ref://Helper.ssl%3A10");
		expect(rewriteFileLinksBeforeParse("```\n`Helper.ssl:99`\n```")).not.toContain("file-ref://");
		const idx = buildReplyLinkIndex(
			[{ path: "/ws-a/docs/tickets/DEMO-103.md", name: "DEMO-103.md", group: "tickets", exists: true, ticket: "DEMO-103", title: "EQ-01" }],
			"/ws-a",
		);
		expect(idx.tickets[0]?.key).toBe("DEMO-103");
	});
});

// Pairwise Matrix #3 generated via pairwise.py --seed 42 (16 rows, 52/52 pairs covered).
const TIDY_GUARD_MATRIX = [
	{ stepKind: "code", lspTimedOut: true, grammarLoaded: false, workspaceMode: "multi_secondary_rw" },
	{ stepKind: "report", lspTimedOut: false, grammarLoaded: true, workspaceMode: "single_rw" },
	{ stepKind: "commentsOnly", lspTimedOut: true, grammarLoaded: true, workspaceMode: "primary_ro" },
	{ stepKind: "note", lspTimedOut: false, grammarLoaded: false, workspaceMode: "secondary_ro" },
	{ stepKind: "commentsOnly", lspTimedOut: false, grammarLoaded: false, workspaceMode: "multi_secondary_rw" },
	{ stepKind: "report", lspTimedOut: true, grammarLoaded: true, workspaceMode: "secondary_ro" },
	{ stepKind: "code", lspTimedOut: true, grammarLoaded: false, workspaceMode: "single_rw" },
	{ stepKind: "note", lspTimedOut: false, grammarLoaded: true, workspaceMode: "primary_ro" },
	{ stepKind: "code", lspTimedOut: false, grammarLoaded: true, workspaceMode: "primary_ro" },
	{ stepKind: "report", lspTimedOut: true, grammarLoaded: false, workspaceMode: "multi_secondary_rw" },
	{ stepKind: "note", lspTimedOut: true, grammarLoaded: true, workspaceMode: "multi_secondary_rw" },
	{ stepKind: "commentsOnly", lspTimedOut: true, grammarLoaded: false, workspaceMode: "single_rw" },
	{ stepKind: "commentsOnly", lspTimedOut: false, grammarLoaded: false, workspaceMode: "secondary_ro" },
	{ stepKind: "report", lspTimedOut: true, grammarLoaded: false, workspaceMode: "primary_ro" },
	{ stepKind: "code", lspTimedOut: false, grammarLoaded: false, workspaceMode: "secondary_ro" },
	{ stepKind: "note", lspTimedOut: true, grammarLoaded: true, workspaceMode: "single_rw" },
] as const;

describe("Tidy Multi-Root, Read-Only & Pairwise Matrix #3 (B4, B5, REQ-14..17, REQ-19, KNOB-12)", () => {
	test("[B4][REQ-14][REQ-15][REQ-19] multi-root notePath disambiguates colliding folder paths while preserving 2-arg single-root compatibility", () => {
		const multiWs = makeWorkspace({
			root: "/ws-a",
			folders: [
				{ path: "/ws-a", name: "Primary", primary: true },
				{ path: "/ws-b", name: "SharedLib" },
			],
		});
		const p1 = notePath("/ws-a/src/Util.ssl", "/ws-a", multiWs);
		const p2 = notePath("/ws-b/src/Util.ssl", "/ws-a", multiWs);
		expect(p1).not.toBe(p2);
		expect(p1.replace(/\\/g, "/")).toBe("/ws-a/design/Primary/src/Util.tidy.md");
		expect(p2.replace(/\\/g, "/")).toBe("/ws-a/design/SharedLib/src/Util.tidy.md");
		// Single-root 2-arg compatibility preserved.
		expect(notePath("/ws/src/A/Util.ssl", "/ws").replace(/\\/g, "/")).toBe("/ws/design/src/A/Util.tidy.md");
		expect(callersSaid([], "Util", true)).toContain("ran out of time");
		expect(callersSaid([], "Util", false)).toBe("(none found in the workspace)");
	});

	test("[B5][REQ-14][REQ-16][REQ-17][REQ-19][STATE-07][ERR-07][ERR-10] code-step onAccept refuses generation drift, RO lock mid-review, and startVersion drift", async () => {
		const ws = makeWorkspace({
			root: "/ws-tidy",
			folders: [
				{ path: "/ws-tidy", name: "Primary", primary: true },
				{ path: "/ws-lib", name: "SharedLib", readOnly: false },
			],
		});
		const targetPath = "/ws-lib/src/Sample.ssl";
		const noteFile = notePath(targetPath, ws.root, ws);
		const model = createFakeModel(":PROCEDURE Check;\n:RETURN 1;\n:ENDPROC;\n", "ssl", makeUri("file", targetPath));
		documents.set(canonical(targetPath), {
			path: targetPath,
			model: model as any,
			savedVersion: model.getAlternativeVersionId(),
			savedText: model.getValue(),
			mtime: 1,
		});
		setState((s) => {
			s.workspace = ws;
			s.groups = [{ tabs: [canonical(targetPath)], active: canonical(targetPath), preview: null }];
			s.activeGroup = 0;
		});
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.1" };
		});
		flush();

		rpcHandler = (method, args) => {
			if (method === "read" && canonical(String(args[0])) === canonical(noteFile)) {
				return { text: "# Context\nNo callers.", mtime: 1, binary: false };
			}
			if (method === "agent" && args[0] === "ask") {
				return {
					sessionID: "s-tidy",
					outcome: "succeeded",
					text: "```ssl\n:PROCEDURE Check;\n/* guard;\n:RETURN 1;\n:ENDPROC;\n```\n\n```markdown\nAdded guard.\n```",
				};
			}
			return null;
		};

		startTidy();
		expect(snapshot(tidy).path).toBe(canonical(targetPath));

		const origAnalyze = session.analyze;
		(session as any).analyze = async () => ({ diagnostics: [], symbols: [], timedOut: false });
		try {
			// Run Step 2 (Guards, index 1).
			await runStep(1);
			expect(snapshot(tidy).steps[1]).toBe("review");
			const rev = proposalOf(1)!;
			expect(rev).toBeDefined();

			// Case 1 (B5): Folder becomes Read-Only while review is open -> onAccept MUST reject!
			setState((s) => {
				s.workspace = makeWorkspace({
					root: "/ws-tidy",
					folders: [
						{ path: "/ws-tidy", name: "Primary", primary: true },
						{ path: "/ws-lib", name: "SharedLib", readOnly: true },
					],
				});
			});
			flush();
			await expect(rev.onAccept(rev.proposed)).rejects.toThrow(/read-only/i);

			// Case 2 (ERR-07): Restore writable, mutate document (startVersion drift) -> onAccept MUST reject!
			setState((s) => {
				s.workspace = ws;
			});
			flush();
			model.setValue(":PROCEDURE Check;\n/* user edit;\n:RETURN 1;\n:ENDPROC;\n");
			await expect(rev.onAccept(rev.proposed)).rejects.toThrow(/edited after this tidy step started/i);

			// Case 3 (B5): Trigger generation drift via resetTidy() -> stale onAccept MUST reject!
			resetTidy();
			await expect(rev.onAccept(rev.proposed)).rejects.toThrow(/workspace or tidy session changed/i);
		} finally {
			(session as any).analyze = origAnalyze;
		}
	});

	test("[KNOB-12][REQ-16][REQ-17][STATE-07][ERR-06][ERR-08][ERR-10] Pairwise Matrix #3 (16 rows, 52/52 pairs) covers Tidy checks, RO guards, blocks & stepAction FSM", () => {
		expect(STEPS.length).toBe(6);
		for (const row of TIDY_GUARD_MATRIX) {
			const checks = evaluateTidyChecks(
				{ diagnostics: [], symbols: [], timedOut: row.lspTimedOut },
				{ diagnostics: [{ code: "SSL001" }], symbols: [], timedOut: false },
				":RETURN 1;",
				"/* note;\n:RETURN 1;",
				row.stepKind === "commentsOnly",
				() => (row.grammarLoaded ? ":RETURN 1;" : null),
			);
			const findingsCheck = checks[0]!;
			const shapeCheck = checks[1]!;
			if (row.lspTimedOut) {
				expect(findingsCheck.ok).toBeNull();
				expect(shapeCheck.ok).toBeNull();
			} else {
				expect(findingsCheck.ok).toBe(false);
				expect(shapeCheck.ok).toBe(true);
			}
			if (row.stepKind === "commentsOnly") {
				const commentCheck = checks[2]!;
				expect(commentCheck.ok).toBe(row.grammarLoaded ? true : null);
			}

			// Verify startTidy() fail-closed RO gating across workspace modes.
			resetTidy();
			const isMulti = row.workspaceMode !== "single_rw";
			const target = isMulti ? "/ws-sec/src/Rule.ssl" : "/ws-pri/src/Rule.ssl";
			const ws = makeWorkspace({
				root: "/ws-pri",
				folders: isMulti
					? [
							{ path: "/ws-pri", name: "Primary", primary: true, readOnly: row.workspaceMode === "primary_ro" },
							{ path: "/ws-sec", name: "Sec", readOnly: row.workspaceMode === "secondary_ro" },
						]
					: [{ path: "/ws-pri", name: "Primary", primary: true }],
			});
			const m = createFakeModel(":RETURN 1;\n", "ssl", makeUri("file", target));
			documents.set(canonical(target), { path: target, model: m as any, savedVersion: m.getAlternativeVersionId(), savedText: ":RETURN 1;\n", mtime: 1 });
			setState((s) => {
				s.workspace = ws;
				s.groups = [{ tabs: [canonical(target)], active: canonical(target), preview: null }];
				s.activeGroup = 0;
			});
			startTidy();
			const shouldBlock = row.workspaceMode === "primary_ro" || row.workspaceMode === "secondary_ro";
			expect(snapshot(tidy).path).toBe(shouldBlock ? null : canonical(target));
			m.dispose();
			documents.clear();
		}

		// Verify all 7 step states in stepAction + pickPrimarySslBlock / isExplicitUnchanged / sameNote / fenced.
		expect(stepAction("pending", { busy: false, reviewOpen: false })).toEqual({ label: "Run", disabled: false });
		expect(stepAction("running", { busy: true, reviewOpen: false }).disabled).toBe(true);
		expect(stepAction("review", { busy: false, reviewOpen: true }).label).toBe("In review");
		expect(stepAction("review", { busy: false, reviewOpen: false }).label).toBe("Show review");
		expect(stepAction("failed", { busy: false, reviewOpen: false }).label).toBe("Try again");
		expect(stepAction("accepted", { busy: false, reviewOpen: false }).label).toBe("Run again");
		expect(stepAction("unchanged", { busy: true, reviewOpen: false }).disabled).toBe(true);
		expect(isExplicitUnchanged("UNCHANGED")).toBe(true);
		expect(isExplicitUnchanged("```ssl\nUNCHANGED\n```")).toBe(false);
		expect(sameNote("a\r\nb\r\n\r\n", "a\nb\n")).toBe(true);
		expect(fenced("```md\n# Note\n```", "markdown")).toEqual(["# Note"]);
		expect(pickPrimarySslBlock(["x := 1;", ":PROCEDURE Full;\n:RETURN 1;\n:ENDPROC;"], ":PROCEDURE Full;\n:ENDPROC;")).toContain("Full");
	});
});

describe("Agent Panel Multi-Root, RO, Paid Pre-Start, Review & Q1-Q5 Contracts (B1, B2, B6-B8, Q2-Q5)", () => {
	test("[B1][B7][REQ-09][REQ-11][REQ-19][ERR-07][ERR-10] attachFileToAgent & reviewProposedEdit handle secondary roots, CRLF normalization, aliased diffs & RO blocks", async () => {
		const multiWs = makeWorkspace({
			root: "/ws-pri",
			folders: [
				{ path: "/ws-pri", name: "Primary", primary: true },
				{ path: "/ws-sec", name: "SharedLib", readOnly: false },
			],
		});
		setState((s) => {
			s.workspace = multiWs;
		});
		flush();

		// Multi-root attachment succeeds for secondary root and rejects dotfiles!
		attachFileToAgent("/ws-sec/src/Eq01.ssl");
		attachFileToAgent("/ws-sec/.env");
		const ctx = currentAgentContext();
		expect(ctx.workOptions.ticketFiles?.map((f) => f.path)).toEqual(["/ws-sec/src/Eq01.ssl"]);

		// B7: Closed CRLF file in secondary root receives normalized CRLF full-file block AND matches aliased diff!
		const crlfPath = "/ws-sec/src/Eq01.ssl";
		let writtenText = "";
		rpcHandler = (method, args) => {
			if (method === "read" && canonical(String(args[0])) === canonical(crlfPath)) {
				return { text: ":PROCEDURE Eq01;\r\n:RETURN 1;\r\n:ENDPROC;\r\n", mtime: 1, binary: false };
			}
			if (method === "historyKeep") return undefined;
			if (method === "write") {
				writtenText = String(args[1]);
				return { mtime: 2 };
			}
			return null;
		};

		await reviewProposedEdit("```ssl\n:PROCEDURE Eq01;\n:RETURN 2;\n:ENDPROC;\n```", crlfPath);
		flush();
		const rev1 = review();
		expect(rev1).not.toBeNull();
		expect(rev1!.proposed).toBe(":PROCEDURE Eq01;\r\n:RETURN 2;\r\n:ENDPROC;\r\n");
		await rev1!.onAccept(rev1!.proposed);
		expect(writtenText).toBe(":PROCEDURE Eq01;\r\n:RETURN 2;\r\n:ENDPROC;\r\n");
		closeReview();
		flush();

		// Aliased multi-root unified diff succeeds cleanly!
		await reviewProposedEdit(
			"```diff\n--- a/SharedLib/src/Eq01.ssl\n+++ b/SharedLib/src/Eq01.ssl\n@@ -1,3 +1,3 @@\n :PROCEDURE Eq01;\n-:RETURN 1;\n+:RETURN 3;\n :ENDPROC;\n```",
			crlfPath,
		);
		flush();
		const rev2 = review();
		expect(rev2?.blocked).toBeUndefined();
		expect(rev2?.proposed).toBe(":PROCEDURE Eq01;\r\n:RETURN 3;\r\n:ENDPROC;\r\n");
		closeReview();
		flush();

		// Read-only secondary file allows inspecting diff, but sets `blocked` so Accept is disabled (Q4, B7)!
		setState((s) => {
			s.workspace = makeWorkspace({
				root: "/ws-pri",
				folders: [
					{ path: "/ws-pri", name: "Primary", primary: true },
					{ path: "/ws-sec", name: "SharedLib", readOnly: true },
				],
			});
		});
		flush();
		await reviewProposedEdit("```ssl\n:RETURN 9;\n```", crlfPath);
		flush();
		expect(review()?.blocked).toMatch(/read-only/i);
		closeReview();
		flush();

		// reviewTargetRefusal & answeredQuestion
		expect(reviewTargetRefusal("a.ssl", { refused: "binary" })).toMatch(/not text/);
		expect(reviewTargetRefusal("a.ssl", { text: "new" }, "old")).toMatch(/changed after/);
		expect(answeredQuestion("---\nstatus: open\n---\n# Q\n", "Use EQ-01.", true).text).toContain("status: answered");
	});

	test("[B2][B5][B6][B8][Q2][Q3][Q4][Q5][REQ-03][REQ-07][REQ-08][REQ-12][CTR-11] Behavioral verification of Q3 multi-root Git/docs/release-notes, B6 RO export filtering, and B8 pre/post-start paid warnings", async () => {
		// 1. B8 + Defect 2: configuredPaidModelFor & effectiveAgentModels work pre-start AND reactively after live agentOwnModels edits!
		const listedModels = [
			{ providerID: "ollama", id: "qwen3:14b", name: "Qwen3", local: true, tools: true, variants: [] },
			{ providerID: "openrouter", id: "paid-model", name: "Paid", local: false, tools: true, variants: [] },
		];
		// Pre-start (empty models list): paid model warns immediately; local model & own-allowlisted model do NOT warn.
		expect(configuredPaidModelFor("openrouter/paid-model", [], [])).toBe(true);
		expect(configuredPaidModelFor("ollama/qwen3:14b", [], [])).toBe(false);
		expect(configuredPaidModelFor("openrouter/paid-model", [], ["openrouter/paid-model"])).toBe(false);
		// Post-start live Settings add/remove of agentOwnModels flips classification & grouping immediately (case-insensitive)!
		expect(configuredPaidModelFor("OpenRouter/PAID-MODEL", listedModels, ["openrouter/paid-model"])).toBe(false);
		const afterAdd = effectiveAgentModels(listedModels, ["openrouter/paid-model"]);
		expect(afterAdd.find((m) => m.id === "paid-model")?.local).toBe(true);
		const staleListedAsLocal = [{ ...listedModels[1]!, local: true }];
		expect(configuredPaidModelFor("openrouter/paid-model", staleListedAsLocal, [])).toBe(true);
		expect(effectiveAgentModels(staleListedAsLocal, []).find((m) => m.id === "paid-model")?.local).toBe(false);

		// 2. B6 / Q4: buildExportThreadItems disables/omits Primary-mutating options when Primary is RO while keeping Copy formatted thread!
		const rwItems = buildExportThreadItems("DEMO-103", false).map((i) => i.value);
		expect(rwItems).toEqual(["question", "decision", "ticket", "copy"]);
		const roItems = buildExportThreadItems("DEMO-103", true).map((i) => i.value);
		expect(roItems).toEqual(["copy"]);

		// 3. Q3: Multi-root resolveGitDiffRepo, buildGitDiffSlice, collectGoverningDocsForContext, and aggregateReleaseNotesCommits!
		const multiWs = makeWorkspace({
			root: "/ws-q3-pri",
			folders: [
				{ path: "/ws-q3-pri", name: "Primary", primary: true },
				{ path: "/ws-q3-sec", name: "SharedLib" },
			],
		});
		const repos = [
			{
				root: "/ws-q3-pri",
				name: "Primary",
				folderRoots: ["/ws-q3-pri"],
				status: { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [{ path: "/ws-q3-pri/src/Main.ssl", staged: null, unstaged: "modified" as const }] },
			},
			{
				root: "/ws-q3-sec",
				name: "SharedLib",
				folderRoots: ["/ws-q3-sec"],
				status: { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [{ path: "/ws-q3-sec/src/Helper.ssl", staged: null, unstaged: "modified" as const }] },
			},
		];
		// Active file in SharedLib selects SharedLib repo; active file outside repos falls back to Primary.
		expect(resolveGitDiffRepo("/ws-q3-sec/src/Helper.ssl", multiWs, repos)?.name).toBe("SharedLib");
		expect(resolveGitDiffRepo("/unrelated/file.ssl", multiWs, repos)?.name).toBe("Primary");

		const diffCalls: any[] = [];
		rpcHandler = (method, args) => {
			if (method === "gitDiff") {
				diffCalls.push(args[0]);
				return (args[0] as any)?.staged ? "" : "diff --git a/src/Helper.ssl b/src/Helper.ssl\n-a\n+b";
			}
			return null;
		};
		const diffSlice = await buildGitDiffSlice("/ws-q3-sec/src/Helper.ssl", multiWs, repos);
		expect(diffSlice).toContain("UNSTAGED GIT DIFF (SharedLib):");
		expect(diffCalls.every((c) => c?.repoRoot === "/ws-q3-sec")).toBe(true);

		// Governing docs spans modified secondary-root code files!
		const govDocs = collectGoverningDocsForContext(
			[
				{
					path: "/ws-q3-pri/docs/specs/helper-spec.md",
					name: "helper-spec.md",
					group: "specs",
					exists: true,
					title: "Helper Spec",
					codeRefs: ["src/Helper.ssl"],
				},
			],
			"/ws-q3-pri",
			null,
			undefined,
			multiWs,
			repos,
		);
		expect(govDocs.length).toBe(1);
		expect(govDocs[0]?.file.name).toBe("helper-spec.md");
		expect(govDocs[0]?.forFiles).toContain("SharedLib/src/Helper.ssl");

		// Release notes aggregates across both repos, dedupes by SHA, and sorts newest-first!
		const agg = await aggregateReleaseNotesCommits("DEMO-103", repos, async (_key, _limit, repoRoot) => {
			if (repoRoot === "/ws-q3-pri") {
				return [
					{ sha: "sha-shared", shortSha: "sha-sha", time: 100, author: "A", subject: "DEMO-103 shared", files: [] },
					{ sha: "sha-pri", shortSha: "sha-pri", time: 300, author: "A", subject: "DEMO-103 primary newest", files: [] },
				];
			}
			return [
				{ sha: "sha-shared", shortSha: "sha-sha", time: 100, author: "A", subject: "DEMO-103 shared", files: [] },
				{ sha: "sha-sec", shortSha: "sha-sec", time: 200, author: "B", subject: "DEMO-103 secondary mid", files: [] },
			];
		});
		expect(agg.map((c) => c.sha)).toEqual(["sha-pri", "sha-sec", "sha-shared"]);

		// Source-invariant guard: Q2 (no per-step Tidy paid modal) & CTR-11 key wiring.
		const agentSrc = readSrc("src/view/agent/Agent.tsx");
		expect(agentSrc).not.toContain("Paid model confirmation before Tidy step");
		expect(agentSrc).toContain("const primaryReadOnly = () => isPrimaryReadOnly(state.workspace);");
		expect(agentSrc).toContain("Saved conversations stay in History.");
	});
});

// --- 27-Theme WCAG AA Contrast Sweep & Narrow Layout / UI Standards (B10, B11, CTR-13) ---
function parseHex(h: string): [number, number, number] {
	const clean = h.replace("#", "").trim();
	const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean.slice(0, 6);
	return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)];
}
function mixHex(fgHex: string, bgHex: string, pctFg: number): string {
	const a = parseHex(fgHex);
	const b = parseHex(bgHex);
	const t = pctFg / 100;
	const ch = (i: number) => Math.round(a[i]! * t + b[i]! * (1 - t)).toString(16).padStart(2, "0");
	return `#${ch(0)}${ch(1)}${ch(2)}`;
}
function hexContrast(fg: string, bg: string): number {
	return contrast(fg, bg);
}

describe("27-Theme WCAG AA Contrast Sweep & Narrow Viewport Wrapping (B10, B11, CTR-13, C2-04, C2-10)", () => {
	test("[B10][C2-10][CTR-13] Agent panel & Tidy actual rendered foreground/background pairs meet WCAG AA >= 4.5:1 across ALL 27 built-in themes (including Split Warm)", () => {
		type ThemeVars = {
			id: string;
			sideBg: string;
			sideFg: string;
			panelBg: string;
			hover: string;
			fg: string;
			strongFg: string;
			muted: string;
			accent: string;
			warning: string;
			error: string;
			ok: string;
			selected: string;
			inputBg: string;
			inputFg: string;
		};
		const themes: ThemeVars[] = [];

		// Classic Dark & Classic Light (mapped identically to src/view/themes/themes.ts)
		for (const [id, raw] of [
			["studio-dark", darkTheme],
			["studio-light", lightTheme],
		] as const) {
			const c = (raw as any).colors as Record<string, string>;
			themes.push({
				id,
				sideBg: c["sideBar.background"],
				sideFg: c["sideBar.foreground"] ?? c["foreground"],
				panelBg: c["panel.background"] ?? c["sideBar.background"],
				hover: c["list.hoverBackground"],
				fg: c["foreground"],
				strongFg: c["tab.activeForeground"],
				muted: c["descriptionForeground"],
				accent: c["focusBorder"] ?? c["button.background"],
				warning: c["editorWarning.foreground"],
				error: c["editorError.foreground"],
				ok: c["testing.iconPassed"],
				selected: c["list.activeSelectionBackground"],
				inputBg: c["input.background"],
				inputFg: c["input.foreground"],
			});
		}

		// All 25 OKLCH themes (including Split Warm)
		for (const t of allOklchThemes()) {
			const s = t.studio;
			themes.push({
				id: t.id,
				sideBg: s.sideBg,
				sideFg: s.sideFg,
				panelBg: s.panelBg,
				hover: s.hover,
				fg: s.fg,
				strongFg: s.strongFg,
				muted: s.muted,
				accent: s.accent,
				warning: s.warning,
				error: s.error,
				ok: s.ok,
				selected: s.selected,
				inputBg: s.inputBg,
				inputFg: s.inputFg,
			});
		}
		expect(themes.length).toBe(27);
		expect(themes.some((t) => t.id.includes("split"))).toBe(true);

		const failures: string[] = [];
		for (const t of themes) {
			const activeChipBg = mixHex(t.accent, t.sideBg, 14);
			const pairs: [string, string, string][] = [
				[".agent-reply-actions (resting muted on side-bg)", t.muted, t.sideBg],
				[".agent-ctx-chip.active (strong-fg on 14% accent mix)", t.strongFg, activeChipBg],
				[".agent-note.warn / .tidy-problem / .tidy-step.review .icon (warning on side-bg)", t.warning, t.sideBg],
				[".tidy-step.accepted .icon (ok on side-bg)", t.ok, t.sideBg],
				[".tidy-step.failed .icon (error on side-bg)", t.error, t.sideBg],
				[".entry.agent (side-fg on side-bg)", t.sideFg, t.sideBg],
				[".entry.user (inherited side-fg on selected)", t.sideFg, t.selected],
				[".agent-starters button (fg on panel-bg)", t.fg, t.panelBg],
				[".agent-starters button:hover (fg on hover)", t.fg, t.hover],
				[".composer textarea (input-fg on input-bg)", t.inputFg, t.inputBg],
			];
			for (const [label, fg, bg] of pairs) {
				const ratio = hexContrast(fg, bg);
				if (ratio < TEXT) {
					failures.push(`${t.id} :: ${label} = ${ratio.toFixed(2)}:1 (${fg} on ${bg})`);
				}
			}
		}
		expect(failures).toEqual([]);
	});

	test("[B10][B11][C2-04][CTR-13] style.css preserves AA reply actions, narrow Agent header/vertical scroll bounds, and Codicons/ARIA cleanly", () => {
		const css = readSrc("src/view/style.css");
		// B10: .agent-reply-actions no longer dims below WCAG AA; .agent-ctx-chip.active uses --strong-fg on 14% mix.
		const replyActionsLine = css.split("\n").find((l) => l.startsWith(".agent-reply-actions {")) ?? "";
		expect(replyActionsLine).not.toContain("opacity:");
		const activeChipLine = css.split("\n").find((l) => l.startsWith(".agent-ctx-chip.active {")) ?? "";
		expect(activeChipLine).toContain("color: var(--strong-fg)");
		// B11 + C2-04: narrow layout wrapping & vertical scroll/min-height bounds prevent 0px conversation, clipped Send button, and "AG..." title crush.
		expect(css).toContain(".panel-body.agent { overflow-y: auto; overflow-x: hidden; }");
		expect(css).toContain(".agent .panel-title { flex-wrap: wrap;");
		expect(css).toContain(".agent .panel-title > span:first-child { flex: 1 0 auto; min-width: max-content; }");
		const tidyLine = css.split("\n").find((l) => l.startsWith(".tidy {")) ?? "";
		expect(tidyLine).toContain("flex: none;");
		expect(tidyLine).toContain("max-height:");
		expect(tidyLine).toContain("overflow-y: auto;");
		const convLine = css.split("\n").find((l) => l.startsWith(".conversation {")) ?? "";
		expect(convLine).toContain("min-height:");
		const composerLine = css.split("\n").find((l) => l.startsWith(".composer {")) ?? "";
		expect(composerLine).toContain("flex: none;");
		expect(css).toContain(".tidy-head { display: flex; flex-wrap: wrap;");
		const hdrBlock = css.slice(css.indexOf(".agent-header-actions {"), css.indexOf(".agent-hdr-btn {"));
		expect(hdrBlock).toContain("flex-wrap: wrap;");
		expect(hdrBlock).toContain("min-width: 0;");
		// CTR-13: ARIA landmarks & Codicons only (zero raw emoji icons in Agent.tsx JSX).
		const agentSrc = readSrc("src/view/agent/Agent.tsx");
		expect(agentSrc).toContain('role="log" aria-label="Conversation with the agent"');
		expect(agentSrc).toContain('role="group" aria-label="Capture reply"');
		expect(agentSrc).not.toMatch(/[🤖✨🔧📋🚀]/u);
	});
});

describe("Pass 1 QA Ratchets — Defects 1-4 (Red -> Green)", () => {
	test("[Defect-1][STATE-07][STATE-10][REQ-14][REQ-19] live Primary switch & rejecting a stale Tidy proposal never deadlock Tidy in review", async () => {
		const ws1 = makeWorkspace({
			root: "/ws-d1-a",
			workspaceFile: "/ws-d1-a/lab.ssl-workspace",
			id: "/ws-d1-a/lab.ssl-workspace",
			folders: [
				{ path: "/ws-d1-a", name: "Primary", primary: true },
				{ path: "/ws-d1-b", name: "SharedLib" },
			],
		});
		const targetPath = "/ws-d1-b/src/Helper.ssl";
		const model = createFakeModel(":PROCEDURE Help;\n:RETURN 1;\n:ENDPROC;\n", "ssl", makeUri("file", targetPath));
		documents.set(canonical(targetPath), {
			path: targetPath,
			model: model as any,
			savedVersion: model.getAlternativeVersionId(),
			savedText: model.getValue(),
			mtime: 1,
		});
		setState((s) => {
			s.workspace = ws1;
			s.groups = [{ tabs: [canonical(targetPath)], active: canonical(targetPath), preview: null }];
			s.activeGroup = 0;
		});
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.1" };
		});
		flush();

		rpcHandler = (method, args) => {
			if (method === "read") throw new Error("ENOENT");
			if (method === "searchScan") return { hits: [], timedOut: false };
			if (method === "agent" && args[0] === "ask") {
				return { sessionID: "s-d1", outcome: "succeeded", text: "```markdown\n# Context\nHelper note.\n```" };
			}
			return null;
		};

		startTidy();
		await runStep(0);
		flush();
		expect(snapshot(tidy).steps[0]).toBe("review");
		const staleRev = proposalOf(0)!;
		expect(staleRev).toBeDefined();
		expect(review()).toBe(staleRev);

		// Simulate live Primary switch (without closing/reopening workspace): Primary becomes /ws-d1-b.
		setState((s) => {
			s.workspace = makeWorkspace({
				root: "/ws-d1-b",
				workspaceFile: "/ws-d1-a/lab.ssl-workspace",
				id: "/ws-d1-a/lab.ssl-workspace",
				folders: [
					{ path: "/ws-d1-a", name: "Primary", primary: false },
					{ path: "/ws-d1-b", name: "SharedLib", primary: true },
				],
			});
		});
		flush();

		// Clicking Reject on the now-stale review MUST NOT leave tidy.steps[0] deadlocked in "review"!
		staleRev.onReject?.();
		flush();
		expect(snapshot(tidy).steps[0]).not.toBe("review");

		// Also verify resetTidy() and reconcileTidyWorkspace() close Tidy-owned ReviewView on Primary switch & folder removal!
		startTidy();
		await runStep(0);
		flush();
		expect(review()).not.toBeNull();
		reconcileTidyWorkspace(snapshot(state).workspace, true);
		flush();
		expect(snapshot(tidy).path).toBeNull();
		expect(review()).toBeNull();

		// Removing the folder enclosing tidy.path resets Tidy even when Primary stays the same!
		startTidy();
		await runStep(0);
		flush();
		expect(snapshot(tidy).path).toBe(canonical(targetPath));
		reconcileTidyWorkspace(makeWorkspace({ root: "/ws-d1-a", folders: [{ path: "/ws-d1-a", name: "Primary", primary: true }] }), false);
		flush();
		expect(snapshot(tidy).path).toBeNull();
		expect(review()).toBeNull();
	});

	test("[Defect-2][KNOB-06][REQ-03][CTR-04][ERR-05] live edits to state.settings.agentOwnModels immediately update chooseModel() confirmation gate", async () => {
		const ws = makeWorkspace({ root: "/ws-d2" });
		setState((s) => {
			s.workspace = ws;
			// Initially user had allowlisted openrouter/paid-model, then removed it in Settings while opencode stayed running!
			s.settings = { ...structuredClone(DEFAULT_SETTINGS), agentOwnModels: [] };
		});
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.1" };
			// Stale snapshot in agent.models still had local: true from before the Settings removal!
			s.models = [
				{ providerID: "ollama", id: "qwen3:14b", name: "Qwen3", local: true, tools: true, variants: [] },
				{ providerID: "openrouter", id: "paid-model", name: "Paid", local: true, tools: true, variants: [] },
			];
		});
		flush();

		let prompted = false;
		chooseHandler = () => {
			prompted = true;
			return null; // user declines paid model
		};
		rpcHandler = (method) => {
			if (method === "saveSettings") return structuredClone(DEFAULT_SETTINGS);
			return null;
		};

		// Removing openrouter/paid-model from agentOwnModels MUST cause chooseModel() to prompt and decline!
		const saved = await chooseModel("openrouter/paid-model");
		expect(prompted).toBe(true);
		expect(saved).toBe(false);
	});

	test("[Defect-3][Defect-4][REQ-05][STATE-02][STATE-10][REQ-11] askAbout enforces Q5 session drop, Save-As mid-turn retention, Turn-1 model-switch closeSession, and dot-folder Review diff", async () => {
		const ws = makeWorkspace({ root: "/ws-d3" });
		setState((s) => {
			s.workspace = ws;
		});
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.1" };
			s.chatSession = "sess-existing";
			s.entries = [
				{ id: 1, role: "user", text: "First turn" },
				{ id: 2, role: "agent", text: "First reply" },
			];
		});
		flush();
		syncWorkspaceThreads(canonical(ws.root), ws.root);
		setAgent((s) => {
			s.chatSession = "sess-existing";
			s.entries = [
				{ id: 1, role: "user", text: "First turn" },
				{ id: 2, role: "agent", text: "First reply" },
			];
		});

		const closedSessions: string[] = [];
		let nextReply: AgentReply = { sessionID: "sess-existing", text: "", outcome: "interrupted", blocked: "worktree_create", error: "blocked" };
		let onAskStart: (() => void) | null = null;
		rpcHandler = (method, args) => {
			if (method === "agent" && args[0] === "closeSession") {
				closedSessions.push(String((args[1] as any[])?.[0]));
				return undefined;
			}
			if (method === "agent" && args[0] === "ask") {
				onAskStart?.();
				return nextReply;
			}
			if (method === "agentThreadsList") return [];
			if (method === "agentThreadSave") return undefined;
			return null;
		};

		// 1. Q5: UNGUARDED_TOOLS (`reply.blocked`) MUST close session, drop chatSession, and append SESSION_BREAK!
		await askAbout("run bad helper", false, false);
		expect(closedSessions).toContain("sess-existing");
		expect(snapshot(agent).chatSession).toBeNull();
		expect(snapshot(agent).entries.some((e) => e.text === SESSION_BREAK)).toBe(true);

		// 2. Q5: Transient failure keeps chatSession (does NOT drop/close)!
		closedSessions.length = 0;
		nextReply = { sessionID: "sess-transient", text: "", outcome: "failed", error: "network blip" };
		await askAbout("transient err", false, false);
		expect(closedSessions).toEqual([]);
		expect(snapshot(agent).chatSession).toBe("sess-transient");

		// 3. Q5: Timeout drops & closes chatSession!
		closedSessions.length = 0;
		nextReply = { sessionID: "sess-transient", text: "", outcome: "timeout", error: "timed out" };
		await askAbout("slow turn", false, false);
		expect(closedSessions).toContain("sess-transient");
		expect(snapshot(agent).chatSession).toBeNull();

		// 4. Defect 4.1: Save Workspace As mid-turn MUST retain the new chatSession instead of discarding it!
		closedSessions.length = 0;
		nextReply = { sessionID: "sess-saveas-kept", text: "Saved cleanly", outcome: "succeeded" };
		onAskStart = () => {
			const savedFile = "/ws-d3/saved.ssl-workspace";
			setState((s) => {
				s.workspace = makeWorkspace({ root: "/ws-d3", workspaceFile: savedFile, id: savedFile });
			});
			migrateWorkspaceThreadsKey(canonical(savedFile), savedFile);
			flush();
		};
		await askAbout("question during save-as", false, false);
		onAskStart = null;
		expect(snapshot(agent).chatSession).toBe("sess-saveas-kept");

		// 5. Defect 4.4: Switching model mid-Turn-1 (when s.chatSession was null) MUST close the leaked brand-new session!
		closedSessions.length = 0;
		setAgent((s) => {
			s.chatSession = null;
		});
		nextReply = { sessionID: "sess-turn1-leaked", text: "Old model reply", outcome: "succeeded" };
		onAskStart = () => {
			// Simulate model switch mid-turn -> bumps chatSessionEpoch while s.chatSession is still null!
			resetChatSession(true);
		};
		await askAbout("turn 1 raced with model switch", false, false);
		onAskStart = null;
		expect(snapshot(agent).chatSession).toBeNull();
		expect(closedSessions).toContain("sess-turn1-leaked");

		// 6. Defect 4.3: Folder alias starting with "." does NOT falsely trigger dotfile rejection in reviewProposedEdit!
		const dotAliasWs = makeWorkspace({
			root: "/ws-dot-pri",
			folders: [
				{ path: "/ws-dot-pri", name: "Primary", primary: true },
				{ path: "/ws-dot-sec", name: ".shared" },
			],
		});
		setState((s) => {
			s.workspace = dotAliasWs;
		});
		flush();
		rpcHandler = (method, args) => {
			if (method === "read" && canonical(String(args[0])) === canonical("/ws-dot-sec/src/Rule.ssl")) {
				return { text: ":RETURN 1;\n", mtime: 1, binary: false };
			}
			return null;
		};
		await reviewProposedEdit("```ssl\n:RETURN 2;\n```", "/ws-dot-sec/src/Rule.ssl");
		flush();
		expect(review()).not.toBeNull();
		closeReview();
		flush();

		// 7. Defect 4.2: Removing a secondary folder prunes stale attached file chips from that folder while keeping Primary chips!
		attachFileToAgent("/ws-dot-pri/src/Primary.ssl");
		attachFileToAgent("/ws-dot-sec/src/Rule.ssl");
		expect(currentAgentContext().workOptions.ticketFiles?.length).toBe(2);
		const reducedWs = makeWorkspace({ root: "/ws-dot-pri", folders: [{ path: "/ws-dot-pri", name: "Primary", primary: true }] });
		setState((s) => {
			s.workspace = reducedWs;
		});
		pruneAttachedFilesForWorkspace(reducedWs);
		flush();
		expect(currentAgentContext().workOptions.ticketFiles?.map((f) => f.path)).toEqual(["/ws-dot-pri/src/Primary.ssl"]);
	});

	test("[P2-1][P0][C2-10][REQ-03][REQ-04][REQ-06][KNOB-06][CTR-13] AgentPanel mounts synchronously under Solid 2.0.3 dev runtime with zero reactive diagnostics or TDZ errors", () => {
		const ws = makeWorkspace({ root: "/ws-mount-smoke" });
		setState((s) => {
			s.info = null;
			s.workspace = ws;
			s.settings = { ...structuredClone(DEFAULT_SETTINGS), agentModel: "openrouter/paid-model", agentOwnModels: [] };
		});
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.1" };
			s.models = [
				{ providerID: "ollama", id: "qwen3:14b", name: "Qwen3", local: true, tools: true, variants: [] },
				{ providerID: "openrouter", id: "paid-model", name: "Paid", local: false, tools: true, variants: [] },
			];
		});
		flush();

		const warns: string[] = [];
		const errs: string[] = [];
		const origWarn = console.warn;
		const origErr = console.error;
		console.warn = (...a: unknown[]) => warns.push(a.map(String).join(" "));
		console.error = (...a: unknown[]) => errs.push(a.map(String).join(" "));
		let disposePanel: (() => void) | undefined;
		try {
			// Must NOT throw TDZ `ReferenceError: Cannot access 'modelOf' before initialization` or emit Solid 2.0.3 dev diagnostics!
			expect(() => {
				createRoot((dispose) => {
					disposePanel = dispose;
					AgentPanel();
				});
				flush();
			}).not.toThrow();
			// Live settings mutation, file attach, and draft handoff while mounted must emit zero Solid 2.0.3 dev warnings/errors.
			setState((s) => {
				s.settings = { ...structuredClone(DEFAULT_SETTINGS), agentModel: "openrouter/paid-model", agentOwnModels: ["openrouter/paid-model"] };
			});
			flush();
			attachFileToAgent("/ws-mount-smoke/src/Rule.ssl");
			openAgentWithDraft("Check EQ-01 routine");
			flush();
		} finally {
			disposePanel?.();
			console.warn = origWarn;
			console.error = origErr;
		}
		const diagPattern = /STRICT_READ_UNTRACKED|PRIMITIVE_IN_EFFECT_CALLBACK|REACTIVE_WRITE_IN_OWNED_SCOPE|ReferenceError/i;
		expect(warns.filter((w) => diagPattern.test(w))).toEqual([]);
		expect(errs.filter((e) => diagPattern.test(e))).toEqual([]);
		expect(errs).toEqual([]);
	});

	test("[P2-2][REQ-14][REQ-17][STATE-06][STATE-07][STATE-10] async openReview Replace dialog raced with reconcileTidyWorkspace never leaves an orphaned Tidy ReviewView", async () => {
		const ws1 = makeWorkspace({
			root: "/ws-p22-a",
			folders: [
				{ path: "/ws-p22-a", name: "Primary", primary: true },
				{ path: "/ws-p22-b", name: "SharedLib" },
			],
		});
		const targetPath = "/ws-p22-b/src/Helper.ssl";
		const model = createFakeModel(":PROCEDURE Help;\n:RETURN 1;\n:ENDPROC;\n", "ssl", makeUri("file", targetPath));
		documents.set(canonical(targetPath), {
			path: targetPath,
			model: model as any,
			savedVersion: model.getAlternativeVersionId(),
			savedText: model.getValue(),
			mtime: 1,
		});
		setState((s) => {
			s.workspace = ws1;
			s.groups = [{ tabs: [canonical(targetPath)], active: canonical(targetPath), preview: null }];
			s.activeGroup = 0;
		});
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.1" };
		});
		flush();

		// Open an unrelated non-Tidy review first so Tidy's openReview() triggers the async "Replace?" confirmation dialog.
		await openReview({
			title: "Unrelated review",
			path: "/ws-p22-a/README.md",
			original: "old",
			proposed: "new",
			language: "markdown",
			onAccept: async () => {},
		});
		flush();
		expect(currentReviewSync()?.title).toBe("Unrelated review");

		let resolveReplaceDialog!: (choice: string | null) => void;
		let replaceButtonLabel = "";
		chooseHandler = (_prompt, buttons) => {
			replaceButtonLabel = buttons.find((b) => /replace/i.test(b)) ?? buttons[1] ?? buttons[0] ?? "";
			return new Promise<string | null>((res) => {
				resolveReplaceDialog = res;
			}) as any;
		};
		rpcHandler = (method, args) => {
			if (method === "read") throw new Error("ENOENT");
			if (method === "searchScan") return { hits: [], timedOut: false };
			if (method === "agent" && args[0] === "ask") {
				return { sessionID: "s-p22", outcome: "succeeded", text: "```markdown\n# Context\nHelper note.\n```" };
			}
			return null;
		};

		startTidy();
		const stepPromise = runStep(0);
		// Wait until openReview() hits our deferred Replace confirmation dialog.
		for (let i = 0; i < 40 && !resolveReplaceDialog; i++) {
			await new Promise((r) => setTimeout(r, 5));
		}
		expect(typeof resolveReplaceDialog).toBe("function");

		// While the Replace dialog is awaiting, a Primary switch resets Tidy!
		reconcileTidyWorkspace(makeWorkspace({ root: "/ws-p22-b" }), true);
		expect(snapshot(tidy).path).toBeNull();

		// User now clicks Replace on the stale dialog -> present() MUST immediately close the orphaned Tidy review!
		resolveReplaceDialog(replaceButtonLabel);
		await stepPromise;
		flush();
		expect(currentReviewSync()).toBeNull();
		expect(review()).toBeNull();
	});
});

describe("Cycle 2 Pass 1 QA View Ratchets (C2-01, C2-02, C2-05, C2-07, C2-08, C2-09, C2-11)", () => {
	test("[C2-01][STATE-06][STATE-02][REQ-05][REQ-19] same-Primary [A, B] -> [A, C] full reset tears down Agent/store state and aborts mid-prep askAbout without recursive re-send", async () => {
		const wsAB = makeWorkspace({
			root: "/ws-c201-a",
			id: "/ws-c201-a",
			folders: [
				{ path: "/ws-c201-a", name: "PrimaryA", primary: true },
				{ path: "/ws-c201-b", name: "LibB" },
			],
		});
		const wsAC = makeWorkspace({
			root: "/ws-c201-a",
			id: "/ws-c201-a",
			folders: [
				{ path: "/ws-c201-a", name: "PrimaryA", primary: true },
				{ path: "/ws-c201-c", name: "LibC" },
			],
		});
		setState((s) => {
			s.workspace = wsAB;
		});
		syncWorkspaceThreads(canonical(wsAB.root), wsAB.root);
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.1" };
			s.chatSession = "sess-ab";
		});
		attachFileToAgent("/ws-c201-a/src/Shared.ssl");
		attachFileToAgent("/ws-c201-b/src/FromB.ssl");
		expect(currentAgentContext().workOptions.ticketFiles?.length).toBe(2);
		flush();

		let resolveRead!: (v: any) => void;
		let suspendedRead = false;
		let askCalls = 0;
		rpcHandler = (method, args) => {
			if (method === "read" && !suspendedRead) {
				suspendedRead = true;
				return new Promise((res) => {
					resolveRead = res;
				});
			}
			if (method === "read") return { text: ":RETURN 1;\n", mtime: 1, binary: false };
			if (method === "openFolder") return wsAC;
			if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), user: {}, workspace: {}, sources: {}, problems: [] };
			if (method === "project") return null;
			if (method === "info") return { version: "0.0.0-test", opencode: { ok: true, version: "2.3.1" } };
			if (method === "lspState") return { state: "stopped" };
			if (method === "recentFolders" || method === "agentThreadsList" || method === "unsavedKept" || method === "gitRepos") return [];
			if (method === "agent" && args[0] === "ask") {
				askCalls++;
				return { sessionID: "sess-leaked", outcome: "succeeded", text: "leaked" };
			}
			return null;
		};

		// Start askAbout while in [A, B]; it suspends inside prepareContextDelta reading attached files.
		const resetBefore = workspaceResetEpoch();
		const askPromise = askAbout("Audit Shared.ssl from [A, B]", false, false, {
			workOptions: { ticketFiles: currentAgentContext().workOptions.ticketFiles },
		});
		for (let i = 0; i < 40 && !resolveRead; i++) {
			await new Promise((r) => setTimeout(r, 5));
		}
		expect(typeof resolveRead).toBe("function");

		// Trigger a real same-Primary `[A, B] -> [A, C]` full workspace open (same workspaceKey `/ws-c201-a`!).
		await openFolder("/ws-c201-a");
		flush();
		expect(workspaceResetEpoch()).toBeGreaterThan(resetBefore);
		// Attached files & chatSession MUST be cleared even though Primary key stayed `/ws-c201-a`.
		expect(currentAgentContext().workOptions.ticketFiles ?? []).toEqual([]);
		expect(snapshot(agent).chatSession).toBeNull();

		// Release the suspended file read -> askAbout MUST return false without recursively sending into [A, C]!
		resolveRead({ text: ":RETURN 1;\n", mtime: 1, binary: false });
		const sent = await askPromise;
		expect(sent).toBe(false);
		expect(askCalls).toBe(0);
	});

	test("[C2-02][C2-P2-01][REQ-12][REQ-14][REQ-19][ERR-10] nested Read-Only subfolders inside writable Primary (incl. ADR 0005 design/, custom project dirs & Windows case) block Tidy and reply capture/export upfront", async () => {
		const nestedRoWs = makeWorkspace({
			root: "/ws-nested",
			folders: [
				{ path: "/ws-nested", name: "Primary", primary: true },
				{ path: "/ws-nested/design", name: "DesignRO", readOnly: true },
				{ path: "/ws-nested/docs/specs", name: "SpecsRO", readOnly: true },
				{ path: "/ws-nested/docs/knowledge/decisions", name: "DecisionsRO", readOnly: true },
				{ path: "/ws-nested/docs/knowledge/questions", name: "QuestionsRO", readOnly: true },
				{ path: "/ws-nested/docs/knowledge/snippets", name: "SnippetsRO", readOnly: true },
				{ path: "/ws-nested/docs/tickets", name: "TicketsRO", readOnly: true },
			],
		});
		const scriptPath = "/ws-nested/src/Calib.ssl";
		const model = createFakeModel(":PROCEDURE Run;\n:RETURN 1;\n:ENDPROC;\n", "ssl", makeUri("file", scriptPath));
		documents.set(canonical(scriptPath), {
			path: scriptPath,
			model: model as any,
			savedVersion: model.getAlternativeVersionId(),
			savedText: model.getValue(),
			mtime: 1,
		});
		setState((s) => {
			s.workspace = nestedRoWs;
			s.groups = [{ tabs: [canonical(scriptPath)], active: canonical(scriptPath), preview: null }];
			s.activeGroup = 0;
		});
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.1" };
		});
		flush();

		// 1. Tidy blocks upfront when nested `design/` is RO even though Primary and `src/Calib.ssl` are writable!
		expect(tidyNoteReadOnly(scriptPath, nestedRoWs)).toBe(true);
		startTidy();
		flush();
		expect(snapshot(tidy).path).toBeNull();
		expect(snapshot(state).messages.some((m) => /design\/.*read-only/i.test(m.text))).toBe(true);

		// Also verify runStep refuses upfront without burning an LLM call if `design/` is locked after startTidy.
		const writableDesignWs = makeWorkspace({
			root: "/ws-nested",
			folders: [{ path: "/ws-nested", name: "Primary", primary: true }],
		});
		setState((s) => {
			s.workspace = writableDesignWs;
		});
		flush();
		startTidy();
		expect(snapshot(tidy).path).toBe(canonical(scriptPath));
		// Now lock nested `design/` while Tidy is open.
		setState((s) => {
			s.workspace = nestedRoWs;
		});
		flush();
		let askCalls = 0;
		rpcHandler = (method, args) => {
			if (method === "agent" && args[0] === "ask") {
				askCalls++;
				return { sessionID: "s-ro", outcome: "succeeded", text: "```markdown\n# Note\n```" };
			}
			return null;
		};
		await runStep(0);
		expect(askCalls).toBe(0);
		resetTidy();

		// 2. Per-area nested RO checks with `state.project === null`: plans defaults to ADR 0005 `design/` (C2-P2-01),
		//    and locked areas are distinguished cleanly from writable `docs/knowledge/reference/`.
		expect(primaryDocTargetDir("plans", nestedRoWs)).toBe("/ws-nested/design");
		expect(isDocAreaReadOnly("specs", nestedRoWs)).toBe(true);
		expect(isDocAreaReadOnly("decisions", nestedRoWs)).toBe(true);
		expect(isDocAreaReadOnly("questions", nestedRoWs)).toBe(true);
		expect(isDocAreaReadOnly("snippets", nestedRoWs)).toBe(true);
		expect(isDocAreaReadOnly("tickets", nestedRoWs)).toBe(true);
		expect(isDocAreaReadOnly("plans", nestedRoWs)).toBe(true);
		expect(isDocAreaReadOnly("reference", nestedRoWs)).toBe(false);

		// 3. Custom `project.docs` (nested path & `.`) and custom `project.plans` are honored (C2-P2-01).
		const customProjWs = makeWorkspace({
			root: "/ws-custom",
			folders: [
				{ path: "/ws-custom", name: "Primary", primary: true },
				{ path: "/ws-custom/documentation/lims/specs", name: "CustomSpecsRO", readOnly: true },
				{ path: "/ws-custom/custom-design", name: "CustomPlansRO", readOnly: true },
			],
		});
		setState((s) => {
			s.workspace = customProjWs;
			s.project = {
				name: "Custom",
				docs: "documentation/lims",
				plans: "custom-design",
				schema: "schema",
				code: "src",
				tests: "tests",
				configured: true,
			} as any;
		});
		flush();
		expect(primaryDocTargetDir("specs", customProjWs)).toBe("/ws-custom/documentation/lims/specs");
		expect(primaryDocTargetDir("plans", customProjWs)).toBe("/ws-custom/custom-design");
		expect(isDocAreaReadOnly("specs", customProjWs)).toBe(true);
		expect(isDocAreaReadOnly("plans", customProjWs)).toBe(true);
		expect(isDocAreaReadOnly("decisions", customProjWs)).toBe(false);

		// `project.docs: "."` puts `specs/` directly under Primary root.
		const dotDocsWs = makeWorkspace({
			root: "/ws-dotdocs",
			folders: [
				{ path: "/ws-dotdocs", name: "Primary", primary: true },
				{ path: "/ws-dotdocs/specs", name: "RootSpecsRO", readOnly: true },
			],
		});
		setState((s) => {
			s.workspace = dotDocsWs;
			s.project = { ...snapshot(state).project!, docs: ".", plans: "design" } as any;
		});
		flush();
		expect(primaryDocTargetDir("specs", dotDocsWs)).toBe("/ws-dotdocs/specs");
		expect(isDocAreaReadOnly("specs", dotDocsWs)).toBe(true);
		expect(isDocAreaReadOnly("tickets", dotDocsWs)).toBe(false);

		// 4. Windows-style mixed-case nested RO paths match case-insensitively (C2-P2-01).
		const winWs = makeWorkspace({
			root: "C:\\Ws",
			folders: [
				{ path: "C:\\Ws", name: "Primary", primary: true },
				{ path: "c:\\ws\\DOCS\\SPECS", name: "WinSpecsRO", readOnly: true },
				{ path: "c:\\ws\\DESIGN", name: "WinDesignRO", readOnly: true },
			],
		});
		setState((s) => {
			s.workspace = winWs;
			s.project = null;
		});
		flush();
		expect(isDocAreaReadOnly("specs", winWs)).toBe(true);
		expect(isDocAreaReadOnly("plans", winWs)).toBe(true);
		expect(tidyNoteReadOnly("C:\\Ws\\src\\Rule.ssl", winWs)).toBe(true);
		expect(isDocAreaReadOnly("reference", winWs)).toBe(false);

		// 5. Export QuickPick omits nested-RO targets individually and keeps Copy available.
		expect(buildExportThreadItems("DEMO-103", false, { question: true, decision: true, ticket: true }).map((i) => i.value)).toEqual(["copy"]);
		expect(buildExportThreadItems("DEMO-103", false, { question: true, decision: false, ticket: false }).map((i) => i.value)).toEqual([
			"decision",
			"ticket",
			"copy",
		]);
	});

	test("[C2-05][REQ-13][REQ-19][CTR-06] view deleteThread refuses plain-folder root fallback when backend reports a saved .ssl-workspace", async () => {
		const folderA = "/ws-c205-a";
		const wsFile = "/ws-c205-a/lab.ssl-workspace";
		const plainWs = makeWorkspace({ root: folderA, id: folderA });
		setState((s) => {
			s.workspace = plainWs;
		});
		syncWorkspaceThreads(canonical(folderA), folderA);
		setAgent((s) => {
			s.threads = [
				{
					id: "thr-plain",
					title: "Plain thread",
					updatedAt: 1000,
					entries: [{ role: "user", text: "Keep me" }],
				},
			];
			s.activeThreadId = "thr-plain";
			s.entries = [{ id: 1, role: "user", text: "Keep me" }];
		});
		flush();

		// Backend switched in another tab to `lab.ssl-workspace` (same Primary root `folderA`, different SQLite DB!).
		rpcHandler = (method) => {
			if (method === "agentThreadDelete") return false;
			if (method === "workspace") {
				return makeWorkspace({
					root: folderA,
					id: wsFile,
					workspaceFile: wsFile,
					folders: [{ path: folderA, name: "Primary", primary: true }],
				});
			}
			return null;
		};

		const deleted = await deleteThread("thr-plain");
		expect(deleted).toBe(false);
		expect(snapshot(agent).threads.map((t) => t.id)).toEqual(["thr-plain"]);
	});

	test("[C2-07][REQ-14][REQ-17][CTR-10] accepting a closed-file Tidy note review calls historyKeep before write, fires historyChanged, and bumps treeVersion", async () => {
		const ws = makeWorkspace({ root: "/ws-c207" });
		const scriptPath = "/ws-c207/src/Calib.ssl";
		const expectedNote = notePath(scriptPath, ws.root, ws);
		const model = createFakeModel(":PROCEDURE Run;\n:RETURN 1;\n:ENDPROC;\n", "ssl", makeUri("file", scriptPath));
		documents.set(canonical(scriptPath), {
			path: scriptPath,
			model: model as any,
			savedVersion: model.getAlternativeVersionId(),
			savedText: model.getValue(),
			mtime: 1,
		});
		setState((s) => {
			s.workspace = ws;
			s.groups = [{ tabs: [canonical(scriptPath)], active: canonical(scriptPath), preview: null }];
			s.activeGroup = 0;
		});
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.1" };
		});
		flush();

		const callOrder: string[] = [];
		const firedHistory: string[] = [];
		const stopHistory = historyChanged.listen((key) => firedHistory.push(key));
		const treeBefore = snapshot(state).treeVersion;
		let noteOnDisk = "# Existing context note\nOld text.\n";
		rpcHandler = (method, args) => {
			if (method === "read" && canonical(String(args[0])) === canonical(expectedNote)) {
				return { text: noteOnDisk, mtime: 1, binary: false };
			}
			if (method === "searchScan") return { hits: [], timedOut: false };
			if (method === "agent" && args[0] === "ask") {
				return { sessionID: "s-c207", outcome: "succeeded", text: "```markdown\n# Updated context note\nFresh details.\n```" };
			}
			if (method === "historyKeep") {
				callOrder.push(`historyKeep:${canonical(String(args[0]))}`);
				return true;
			}
			if (method === "write") {
				callOrder.push(`write:${canonical(String(args[0]))}`);
				noteOnDisk = String(args[1]);
				return undefined;
			}
			return null;
		};
		try {
			startTidy();
			await runStep(0);
			flush();
			const rev = currentReviewSync();
			expect(rev).not.toBeNull();
			await rev!.onAccept(rev!.proposed);
			flush();
			expect(callOrder).toEqual([`historyKeep:${canonical(expectedNote)}`, `write:${canonical(expectedNote)}`]);
			expect(firedHistory).toEqual([canonical(expectedNote)]);
			expect(snapshot(state).treeVersion).toBe(treeBefore + 1);
		} finally {
			stopHistory();
		}
	});

	test("[C2-08][CTR-13] IME composition events (isComposing / keyCode 229) never trigger composer Ctrl+Enter send or reply tag search", () => {
		// Composer Ctrl/Cmd+Enter guard:
		expect(shouldSendOnComposerKeyDown({ key: "Enter", ctrlKey: true, isComposing: false, keyCode: 13 })).toBe(true);
		expect(shouldSendOnComposerKeyDown({ key: "Enter", metaKey: true, isComposing: false, keyCode: 13 })).toBe(true);
		expect(shouldSendOnComposerKeyDown({ key: "Enter", ctrlKey: true, isComposing: true, keyCode: 13 })).toBe(false);
		expect(shouldSendOnComposerKeyDown({ key: "Enter", ctrlKey: true, isComposing: false, keyCode: 229 })).toBe(false);
		expect(shouldSendOnComposerKeyDown({ key: "Enter", ctrlKey: false, metaKey: false })).toBe(false);

		// Reply inline tag keyboard guard:
		let prevented = 0;
		const makeTagKeyEvent = (overrides: Record<string, unknown>) =>
			({
				key: "Enter",
				isComposing: false,
				keyCode: 13,
				preventDefault: () => {
					prevented++;
				},
				target: {
					closest: (sel: string) => (sel === ".md-tag" ? { dataset: { tag: "#eq01" }, textContent: "#eq01" } : null),
				},
				...overrides,
			}) as unknown as KeyboardEvent;

		followReplyKeyDown(makeTagKeyEvent({ isComposing: true }));
		followReplyKeyDown(makeTagKeyEvent({ keyCode: 229 }));
		expect(prevented).toBe(0);
		followReplyKeyDown(makeTagKeyEvent({}));
		expect(prevented).toBe(1);
	});

	test("[C2-09][STATE-06][REQ-09][REQ-11][REQ-12] reviewProposedEdit and askCommand abort cleanly when workspace resets mid-dialog", async () => {
		const wsA = makeWorkspace({ root: "/ws-c209-a" });
		const wsB = makeWorkspace({ root: "/ws-c209-b" });
		const fileA = "/ws-c209-a/src/Check.ssl";
		const model = createFakeModel(":RETURN 1;\n", "ssl", makeUri("file", fileA));
		documents.set(canonical(fileA), {
			path: fileA,
			model: model as any,
			savedVersion: model.getAlternativeVersionId(),
			savedText: model.getValue(),
			mtime: 1,
		});
		setState((s) => {
			s.workspace = wsA;
			s.groups = [{ tabs: [canonical(fileA)], active: canonical(fileA), preview: null }];
			s.activeGroup = 0;
		});
		flush();

		let resolveChoose!: (choice: string | null) => void;
		chooseHandler = () =>
			new Promise<string | null>((res) => {
				resolveChoose = res;
			}) as any;
		rpcHandler = (method) => {
			if (method === "openFolder") return wsB;
			if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), user: {}, workspace: {}, sources: {}, problems: [] };
			if (method === "project") return null;
			if (method === "info") return { version: "0.0.0-test" };
			if (method === "lspState") return { state: "stopped" };
			if (method === "recentFolders" || method === "agentThreadsList" || method === "unsavedKept" || method === "gitRepos") return [];
			return null;
		};

		// 1. Workspace switches while reviewProposedEdit awaits its target-file choose() dialog -> must NOT open ReviewView!
		const revPromise = reviewProposedEdit("```ssl\n:RETURN 2;\n```", fileA);
		for (let i = 0; i < 40 && !resolveChoose; i++) await new Promise((r) => setTimeout(r, 5));
		expect(typeof resolveChoose).toBe("function");
		await openFolder(wsB.root);
		flush();
		resolveChoose("src/Check.ssl (from turn)");
		await revPromise;
		flush();
		expect(currentReviewSync()).toBeNull();

		// 2. Workspace switches while askCommand awaits its input dialog -> must NOT call agent ask!
		let resolveAsk!: (val: string | null) => void;
		let askCalls = 0;
		askHandler = () =>
			new Promise<string | null>((res) => {
				resolveAsk = res;
			}) as any;
		rpcHandler = (method, args) => {
			if (method === "openFolder") return wsA;
			if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), user: {}, workspace: {}, sources: {}, problems: [] };
			if (method === "project") return null;
			if (method === "info") return { version: "0.0.0-test" };
			if (method === "lspState") return { state: "stopped" };
			if (method === "recentFolders" || method === "agentThreadsList" || method === "unsavedKept" || method === "gitRepos") return [];
			if (method === "agent" && args[0] === "ask") {
				askCalls++;
				return { sessionID: "s-leaked", outcome: "succeeded", text: "leaked" };
			}
			return null;
		};
		const cmdPromise = runCommand("agent-ask");
		for (let i = 0; i < 40 && !resolveAsk; i++) await new Promise((r) => setTimeout(r, 5));
		expect(typeof resolveAsk).toBe("function");
		await openFolder(wsA.root);
		flush();
		resolveAsk("Explain old workspace");
		await cmdPromise;
		await new Promise((r) => setTimeout(r, 20));
		expect(askCalls).toBe(0);
	});

	test("[C2-11][REQ-14][REQ-19][STATE-10] reconcileTidyWorkspace resets Tidy when live 1->2 root addition or alias rename shifts notePath", () => {
		const singleWs = makeWorkspace({
			root: "/ws-c211-a",
			folders: [{ path: "/ws-c211-a", name: "Primary", primary: true }],
		});
		const scriptPath = "/ws-c211-a/src/Rule.ssl";
		const model = createFakeModel(":PROCEDURE Check;\n:RETURN 1;\n:ENDPROC;\n", "ssl", makeUri("file", scriptPath));
		documents.set(canonical(scriptPath), {
			path: scriptPath,
			model: model as any,
			savedVersion: model.getAlternativeVersionId(),
			savedText: model.getValue(),
			mtime: 1,
		});
		setState((s) => {
			s.workspace = singleWs;
			s.groups = [{ tabs: [canonical(scriptPath)], active: canonical(scriptPath), preview: null }];
			s.activeGroup = 0;
		});
		flush();

		// 1. Live 1 -> 2 root addition changes `design/src/Rule.tidy.md` to `design/Primary/src/Rule.tidy.md` -> resets Tidy cleanly!
		startTidy();
		expect(snapshot(tidy).path).toBe(canonical(scriptPath));
		const twoRootWs = makeWorkspace({
			root: "/ws-c211-a",
			folders: [
				{ path: "/ws-c211-a", name: "Primary", primary: true },
				{ path: "/ws-c211-b", name: "SharedLib" },
			],
		});
		reconcileTidyWorkspace(twoRootWs, false);
		expect(snapshot(tidy).path).toBeNull();

		// 2. Starting Tidy in 2-root workspace, then renaming folder alias `Primary` -> `Core` shifts notePath -> resets Tidy cleanly!
		setState((s) => {
			s.workspace = twoRootWs;
		});
		flush();
		startTidy();
		expect(snapshot(tidy).path).toBe(canonical(scriptPath));
		// Unrelated secondary folder RO flag change keeps notePath identical -> preserves Tidy!
		const secondaryRoWs = makeWorkspace({
			root: "/ws-c211-a",
			folders: [
				{ path: "/ws-c211-a", name: "Primary", primary: true },
				{ path: "/ws-c211-b", name: "SharedLib", readOnly: true },
			],
		});
		reconcileTidyWorkspace(secondaryRoWs, false);
		expect(snapshot(tidy).path).toBe(canonical(scriptPath));

		const renamedWs = makeWorkspace({
			root: "/ws-c211-a",
			folders: [
				{ path: "/ws-c211-a", name: "Core", primary: true },
				{ path: "/ws-c211-b", name: "SharedLib" },
			],
		});
		reconcileTidyWorkspace(renamedWs, false);
		expect(snapshot(tidy).path).toBeNull();
	});
});
