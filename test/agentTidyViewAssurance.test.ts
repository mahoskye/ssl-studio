// Deterministic view store, Tidy, Markdown, multi-root/RO, pairwise, seeded FSM,
// and 27-theme WCAG AA contrast assurance tests for Agent Integration & Tidy
// (docs/features/agent-integration-and-tidy.md).
// Never invokes live paid providers or reads ~/.config/opencode/service.json (AGENTS.md).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { withBrowse } from "./browseStandIn";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRoot, flush, snapshot } from "solid-js";
import { contrast, TEXT } from "../src/shared/contrast";
import { allOklchThemes } from "../src/shared/oklchTheme";
import { DEFAULT_SETTINGS, type AgentReply, type Workspace } from "../src/shared/protocol";
import darkTheme from "../src/view/themes/studio-dark.json";
import lightTheme from "../src/view/themes/studio-light.json";
import { draw, elementsOf } from "./drawnTree";
import { allDelivered } from "./late";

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
	getValueLength(): number;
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
	deltaDecorations(old: string[], marks: any[]): string[];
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
		getValueLength() {
			return this.getValue().length;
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
		deltaDecorations: (_old: string[], marks: any[]) => marks.map((_, n) => `mark-${n}`),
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

mock.module(resolve(import.meta.dir, "../src/view/dialogs.tsx"), () => withBrowse({
	Dialogs: () => null,
	ask: async (prompt: string, initial?: string) => askHandler(prompt, initial),
	choose: async (prompt: string, buttons: string[]) => chooseHandler(prompt, buttons),
	quickPick: async (options: PickOptions) => quickPickHandler(options),
	quickPickMany: async () => null,
	browseWorkspaceFile: async (options: { title?: string; root: string }) => browseHandler(options),
}));

const { connect, disconnectForTest } = await import("../src/view/backend");
const { canShowFixWithAgent, closeReview, currentReviewSync, openReview, review } = await import("../src/view/editor/Review");
const { clearUriDiagnostics, publishFindings, session } = await import("../src/view/lsp/session");
const { canonical, documents, forgetKeptRecord, historyChanged, openFolder, setState, state, workspaceResetEpoch } = await import("../src/view/state");
const { runCommand } = await import("../src/view/commands");
const {
	activeThreadWorkspaceKey,
	agent,
	ask,
	cancelForm,
	chooseModel,
	chooseReasoningVariant,
	clearEntries,
	clearSavedThreads,
	deleteThread,
	effectiveAgentModels,
	migrateWorkspaceThreadsKey,
	patience,
	persistCurrentThread,
	pinThread,
	replyForm,
	replyPermission,
	resetChatSession,
	SESSION_BREAK,
	setAgent,
	inOneJob,
	jobIsOut,
	startNewThread,
	switchThread,
	syncWorkspaceThreads,
	trimThreadsForStorage,
	writeSavedThreads,
	budgetNow,
	checkedTurnLevel,
	doingNow, endTurn, notMade,
	interrupt,
} = await import("../src/view/agent/store");
const { waitSaid } = await import("../src/view/agent/Waited");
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
	finishReplyHtml,
	followReplyKeyDown,
	followReplyLink,
	renderReply,
	REPLY_PURIFY_CONFIG,
	replyKeepsAttribute,
	replyMarkup,
	rewriteFileLinksBeforeParse,
} = await import("../src/view/agent/markdown");
const { loadKatex } = await import("../src/view/editor/markdownHtml");
/** Waits until something holds, for two seconds at most. */
const until = async (holds: () => boolean) => {
	for (let i = 0; i < 400 && !holds(); i++) await new Promise((done) => setTimeout(done, 5)), flush();
	expect(holds()).toBe(true);
};
const { askedNext, GO_ON, hasBegun } = await import("../src/view/agent/feed");
const { CLOSING_WORDS, composeQuestion, newFilesIn, NOT_SENT, stepAction } = await import("../src/view/agent/logic");
const {
	AgentPanel,
	aggregateReleaseNotesCommits,
	answeredQuestion,
	askAbout,
	askOn,
	askWhenDone,
	attachFileToAgent,
	buildExportThreadItems,
	buildGitDiffSlice,
	collectGoverningDocsForContext,
	composerNow,
	takeBack,
	waitingNow,
	configuredPaidModelFor,
	currentAgentContext,
	isDocAreaReadOnly,
	matchingInstructionsForFile,
	openAgentWithDraft,
	parseSlashDraft,
	primaryDocTargetDir,
	pruneAttachedFilesForWorkspace,
	resolveGitDiffRepo,
	reviewProposedEdit,
	offersReview,
	startersFor,
	reviewTargetRefusal,
	saveReplyAsSpec,
	shouldSendOnComposerKeyDown,
	writeCheckedDocUpdate,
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

	test("[REQ-04] while the model's server is away the panel says so, and offers to ask again what was never begun", async () => {
		const ws = makeWorkspace({ root: "/ws-away" });
		setState((s) => void (s.workspace = ws));
		syncWorkspaceThreads(canonical(ws.root), ws.root);
		setAgent((s) => void (s.status = { state: "ready", version: "2.6.7" }));
		const away = "litellm.InternalServerError: InternalServerError: Hosted_vllmException - Cannot connect to host models.example.test:8006";
		const seen: string[] = [];
		const push = (type: string, data = {}) => (activeSocket?.push("agent", { type, data: { sessionID: "s-away", ...data } }), flush(), seen.push(snapshot(agent).trouble));
		const turn = (then: () => void, error?: string) => {
			seen.length = 0;
			rpcHandler = (method, args) => {
				if (method !== "agent" || args[0] !== "ask") return method === "agentThreadsList" ? [] : null;
				queueMicrotask(() => {
					push("session");
					push("session.retry.scheduled", { attempt: 1, error: away });
					push("session.step.started");
					push("session.retry.scheduled", { attempt: 2, error: "" });
					then();
				});
				return new Promise<AgentReply>((res) => setTimeout(async () => (await until(over), res({ sessionID: "s-away", text: error ? "" : "There.", outcome: error ? "failed" : "succeeded", error })), 15));
			};
		};
		let over = () => true;
		turn(() => {}, away);
		await ask("Which stations lack a datum?", { keep: true });
		// It stands there while the next try is under way too, and is gone when the turn is over.
		expect(seen).toEqual(["", "The model's server cannot be reached. Trying again…", "The model's server cannot be reached. Trying again…", "The model's server did not answer. Trying again (2 times so far)…"]);
		expect(snapshot(agent).trouble).toBe("");
		// What was said is in Output for a plan's or a review's turn as well.
		await ask("Fill in the plan.", { title: "Plan", channel: "automation" });
		expect(snapshot(state).output.filter((line) => /The agent could not answer · .*Hosted_vllmException/.test(line)).length).toBe(1);
		const failed = snapshot(agent).entries;
		expect(failed.at(-1)!.text).toBe("The agent could not answer\nThe model's server cannot be reached. Start it, or choose another model; what was said is in Output.");
		expect(snapshot(state).output.some((line) => line.includes("Hosted_vllmException"))).toBe(true);
		// There is nothing to go on with: the same is asked again. After the first word or step there is.
		expect(hasBegun(failed)).toBe(false);
		turn(() => push("session.text.delta", { delta: "There." }));
		await ask("Which stations lack a datum?", { keep: true });
		expect(seen.at(-1)).toBe("");
		// One that is reached and reads the question for minutes says nothing either: it is not called away for that long.
		const wait = patience.reached;
		patience.reached = 2;
		let later = "not looked";
		over = () => later !== "not looked";
		turn(() => (push("session.step.started"), setTimeout(() => (flush(), (later = snapshot(agent).trouble)), 10)));
		await ask("Which stations lack a datum?", { keep: true });
		patience.reached = wait;
		expect([seen.at(-1), later]).toEqual(["The model's server did not answer. Trying again (2 times so far)…", ""]);
		expect(hasBegun(snapshot(agent).entries)).toBe(true);
		const each = (role: "user" | "agent" | "note", text = "", meta?: string) => ({ role, text, meta });
		expect([hasBegun([each("user"), each("note", "", "step:read")]), hasBegun([each("agent"), each("user"), each("note")]), hasBegun([])]).toEqual([true, false, false]);
		const [question, goOn, ended] = [each("user", "Write the list."), each("user", GO_ON), each("note", "The agent could not answer")];
		expect([askedNext([question, ended], true), askedNext([question, each("note", "", "step:edit"), ended], true), askedNext([question, each("agent", "Half."), ended], false)]).toEqual(["Write the list.", GO_ON, "Write the list."]);
		// Told to go on while the server was away: half of the list is there still, and is not asked for anew.
		expect([askedNext([question, each("agent", "Half."), ended, goOn, ended], true), askedNext([question, ended, goOn, ended], true)]).toEqual([GO_ON, "Write the list."]);
	});

	test("[REQ-04] a command that got no answer is asked again as the command, with the script", async () => {
		const ws = makeWorkspace({ root: "/ws-again" });
		setState((s) => {
			s.workspace = ws;
			s.settings = { ...structuredClone(DEFAULT_SETTINGS), agentModel: "ollama/qwen3:14b" };
		});
		syncWorkspaceThreads(canonical(ws.root), ws.root);
		setAgent((s) => {
			s.status = { state: "ready", version: "2.6.7" };
			s.models = [{ providerID: "ollama", id: "qwen3:14b", name: "Qwen3", local: true, tools: true, variants: [] }];
			s.chatSession = "s-again";
		});
		flush();
		const asked: string[] = [];
		rpcHandler = (method, args) => {
			if (method === "agent" && args[0] === "ask") return asked.push((args[1] as any)[0].text), { sessionID: "s-again", text: "There.", outcome: "succeeded" };
			return method === "agentThreadsList" || method === "agent" ? [] : null;
		};
		let dispose!: () => void;
		createRoot((done) => ((dispose = done), AgentPanel()));
		flush();
		try {
			askOn("/ssl-review the write of a dip");
			await until(() => asked.length === 1);
			await until(() => !snapshot(agent).busy);
			askOn(GO_ON);
			await until(() => asked.length === 2);
		} finally {
			dispose();
		}
		expect([asked[0]!.includes("/ssl-review"), asked[0]!.includes("the write of a dip"), asked[1]!.includes(GO_ON)]).toEqual([false, true, true]);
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
				const incoming = args[0] as any;
				const prev = savedBackendThreads.get(incoming.id);
				savedBackendThreads.set(incoming.id, {
					...incoming,
					...(incoming.pinned !== undefined ? { pinned: incoming.pinned } : prev?.pinned ? { pinned: true } : {}),
				});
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
		await allDelivered();
		expect(openedFiles.some((p) => p.replace(/\\/g, "/") === "/ws-b/src/Helper.ssl")).toBe(true);

		// 2. Bare basename in secondary root resolves via `backend.files()` across ALL open folders!
		for (const doc of documents.values()) doc.model.dispose();
		documents.clear();
		openedFiles.length = 0;
		await clickLink("file-ref://Helper.ssl%23L1");
		await allDelivered();
		expect(openedFiles.some((p) => p.replace(/\\/g, "/") === "/ws-b/src/Helper.ssl")).toBe(true);

		// 3. Path traversal outside all roots is strictly blocked!
		openedFiles.length = 0;
		await clickLink("../../etc/passwd");
		await allDelivered();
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

	test("[REQ-05][STATE-09] A question that waits is asked when the reply ends, and comes back to the box when it was stopped or failed", async () => {
		const ws = makeWorkspace({ root: "/ws-next" });
		setState((s) => {
			s.workspace = ws;
		});
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.1" };
		});
		flush();
		syncWorkspaceThreads(canonical(ws.root), ws.root);
		const asked: string[] = [];
		let during: (() => void) | null = null;
		let outcome: AgentReply["outcome"] = "succeeded";
		rpcHandler = (method, args) => {
			if (method === "agent" && args[0] === "ask") {
				asked.push((args[1] as any[])[0].text);
				const act = during;
				during = null;
				act?.();
				return { sessionID: "sess-next", text: "Done.", outcome };
			}
			if (method === "agentThreadsList") return [];
			return null;
		};
		const settled = async () => {
			await allDelivered();
			flush();
			await allDelivered();
		};
		// Two while it works go out as one, with the panel out of sight as well.
		during = () => (askWhenDone("And the tests?"), askWhenDone("Then the plan."), flush(), expect(composerNow().waiting).toBe("And the tests?\n\nThen the plan."));
		await askAbout("Change it", false, false);
		await settled();
		expect(asked).toHaveLength(2);
		expect(asked[1]).toContain("And the tests?\n\nThen the plan.");
		expect(composerNow()).toEqual({ draft: "", waiting: null, notSent: "" });
		// Not after a reply that failed: it was mostly about that.
		during = () => askWhenDone("Commit it");
		outcome = "failed";
		await askAbout("Change it back", false, false);
		await settled();
		expect(asked).toHaveLength(3);
		expect(composerNow()).toEqual({ draft: "Commit it", waiting: null, notSent: NOT_SENT });
	});

	test("[REQ-05][STATE-09] A question that waits is asked about the file it was written in, and what cannot be sent goes before what is being typed", async () => {
		const ws = makeWorkspace({ root: "/ws-about" });
		const at = (name: string) => canonical(`${ws.root}/${name}`);
		setState((s) => {
			s.workspace = ws;
			s.groups = [{ tabs: [at("One.ssl"), at("Two.ssl")], active: at("One.ssl") }] as any;
			s.activeGroup = 0;
		});
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.1" };
		});
		for (const name of ["One.ssl", "Two.ssl"]) documents.set(at(name), { path: at(name), model: createFakeModel(`/* ${name};\n`, "ssl", makeUri("file", at(name))), savedText: "", binary: false } as any);
		flush();
		syncWorkspaceThreads(canonical(ws.root), ws.root);
		const asked: string[] = [];
		let during: (() => void) | null = null;
		rpcHandler = (method, args) => {
			if (method === "agent" && args[0] === "ask") {
				asked.push((args[1] as any[])[0].text);
				during?.();
				during = null;
				return { sessionID: "sess-about", text: "Done.", outcome: "succeeded" };
			}
			if (method === "agentThreadsList") return [];
			return null;
		};
		const settled = async () => {
			await allDelivered();
			flush();
			await allDelivered();
		};
		try {
			// Written at the first script, and the second is in front by the time that it goes.
			during = () => {
				askWhenDone("Is this one right?");
				setState((s) => void (s.groups[0]!.active = at("Two.ssl")));
				flush();
			};
			await askAbout("Go", false, false);
			await settled();
			expect(asked).toHaveLength(2);
			expect(snapshot(agent).entries.filter((e) => e.role === "user").at(-1)!.turn?.codePath).toBe(at("One.ssl"));
			// In a job of several turns nothing goes between two of them, and nothing of what waits is lost.
			await inOneJob(async () => {
				askWhenDone("And now?");
				expect(await askAbout("Between", false, false)).toBe(false);
			});
			await settled();
			expect(asked).toHaveLength(3);
			expect(asked[2]).toContain("And now?");
			expect(jobIsOut() || snapshot(agent).job).toBe(false);
			// It cannot be sent, and the box holds another one: both are there to be sent again.
			const { model } = documents.get(at("One.ssl"))!;
			const { getValue } = model;
			await inOneJob(async () => {
				askWhenDone("Half a thought");
				flush();
				throw new Error("Stopped");
			}).catch(() => {});
			await settled();
			expect(composerNow()).toEqual({ draft: "Half a thought", waiting: null, notSent: NOT_SENT });
			await inOneJob(async () => {
				askWhenDone("Is it right?");
				flush();
				model.getValue = () => {
					throw new Error("The editor is gone");
				};
			});
			await settled();
			model.getValue = getValue;
			expect(asked).toHaveLength(3);
			expect(composerNow()).toEqual({ draft: "Is it right?\n\nHalf a thought", waiting: null, notSent: "" });
			// Each that waits has buttons of its own: one is taken away or put back in the box, and the others wait on.
			await inOneJob(async () => {
				for (const text of ["Why?", "/review", "How long?"]) askWhenDone(text);
				flush();
				const [why, review] = waitingNow();
				takeBack(why!);
				flush();
				expect(composerNow().waiting).toBe("/review\n\nHow long?");
				takeBack(review!, true);
				flush();
				expect(composerNow()).toEqual({ draft: "/review\n\nIs it right?\n\nHalf a thought", waiting: "How long?", notSent: "" });
				takeBack(waitingNow()[0]!);
			});
			flush();
			expect(composerNow().waiting).toBeNull();
		} finally {
			for (const name of ["One.ssl", "Two.ssl"]) documents.delete(at(name));
			setState((s) => { s.groups = [{ tabs: [], active: null }] as any; });
			flush();
		}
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
		// How it ended stands apart from the notes on what the agent looked at, as the last thing: it can be gone on from.
		expect(snapshot(agent).entries.at(-1)).toMatchObject({ meta: "end", text: "The agent could not answer\nnetwork blip" });
		expect(closedSessions).toEqual([]);
		expect(snapshot(agent).chatSession).toBe("sess-transient");

		// 3. Q5: Timeout drops & closes chatSession!
		closedSessions.length = 0;
		nextReply = { sessionID: "sess-transient", text: "", outcome: "timeout", error: "timed out" };
		await askAbout("slow turn", false, false);
		expect(closedSessions).toContain("sess-transient");
		expect(snapshot(agent).chatSession).toBeNull();

		// 3b. A turn the app ended because it went round in circles (ADR 0088) is asked for its closing words, in the same
		// conversation and without the tools; they are its answer, and nothing says "Stopped".
		const asked: any[] = [];
		const circling = (closing: AgentReply, during?: () => void) => {
			asked.length = 0;
			nextReply = { sessionID: "sess-circling", text: "", outcome: "interrupted", tokens: { input: 1_000_000, output: 10 }, error: "Step interrupted" };
			onAskStart = () => {
				asked.push(1);
				if (asked.length === 1) return endTurn("It went round in circles.");
				during?.();
				nextReply = closing;
			};
		};
		const heard = rpcHandler;
		const prompts: any[] = [];
		rpcHandler = (method, args) => {
			if (method === "agent" && args[0] === "ask") prompts.push((args[1] as any[])[0]);
			return heard!(method, args);
		};
		circling({ sessionID: "sess-circling", text: "Changed a.ssl. Nobody has run it.", outcome: "succeeded", tokens: { input: 5, output: 5 } });
		await askAbout("mend it", false, false);
		expect(prompts).toHaveLength(2);
		expect(prompts[1]).toEqual({ text: CLOSING_WORDS, keep: true, sessionID: "sess-circling", toolLimit: 2 });
		expect(snapshot(agent).entries.at(-1)).toMatchObject({ role: "agent", text: "Changed a.ssl. Nobody has run it." });
		expect(snapshot(agent).busy).toBe(false);
		// What the person was typing in is not changed, whatever the answer says. The app says so below it.
		let doing = "";
		onAskStart = () => {
			notMade("src/a.ssl");
			notMade("src/b.ssl");
			notMade("src/b.ssl", false);
			doingNow("Waiting until you leave the line or cell you are typing in (a.ssl)…");
			doing = snapshot(agent).doing;
			nextReply = { sessionID: "sess-circling", text: "Changed a.ssl.", outcome: "succeeded", tokens: { input: 5, output: 5 } };
		};
		await askAbout("mend it", false, false);
		expect(doing).toBe("Waiting until you leave the line or cell you are typing in (a.ssl)…");
		expect(snapshot(agent).entries.at(-1)).toMatchObject({ role: "note", text: "Not changed, as you were typing in it: src/a.ssl. Ask for it again when you are done there." });
		expect(snapshot(agent).entries.at(-1)!.meta).toBeUndefined();
		// The next turn has nothing of it.
		nextReply = { sessionID: "sess-circling", text: "Done.", outcome: "succeeded", tokens: { input: 5, output: 5 } };
		onAskStart = null;
		await askAbout("mend it", false, false);
		expect(snapshot(agent).entries.at(-1)!.text).toBe("Done.");
		// One that says nothing then either is stopped, with the reason.
		circling({ sessionID: "sess-circling", text: "", outcome: "interrupted" });
		await askAbout("mend it", false, false);
		expect(snapshot(agent).entries.at(-1)).toMatchObject({ meta: "end", text: "Stopped by the app\nIt went round in circles.\n1,000,000 tokens in, 10 out" });
		// Stop pressed while the app is ending it: nothing more is asked of the agent.
		prompts.length = 0;
		circling({ sessionID: "sess-circling", text: "never", outcome: "succeeded" });
		const ending = onAskStart!;
		onAskStart = () => (ending(), void interrupt());
		await askAbout("mend it", false, false);
		expect(prompts).toHaveLength(1);
		expect(snapshot(agent).entries.at(-1)!.text).toStartWith("Stopped by you");
		// Stop during the closing words is the person's own.
		circling({ sessionID: "sess-circling", text: "", outcome: "interrupted" }, () => void interrupt());
		await askAbout("mend it", false, false);
		expect(snapshot(agent).entries.at(-1)!.text).toStartWith("Stopped by you");
		rpcHandler = heard;
		onAskStart = null;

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
			await allDelivered();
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
			await allDelivered();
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

	test("[C2-08][CTR-13] IME composition events (isComposing / keyCode 229) never send the question or search a reply's tag", () => {
		// Enter sends, with Ctrl or Cmd as well, and Shift+Enter makes a line (ADR 0109).
		expect(shouldSendOnComposerKeyDown({ key: "Enter", isComposing: false, keyCode: 13 })).toBe(true);
		for (const other of [{ shiftKey: true }, { altKey: true }, { repeat: true }, { isComposing: true }, { keyCode: 229 }]) expect(shouldSendOnComposerKeyDown({ key: "Enter", ...other })).toBe(false);
		expect(shouldSendOnComposerKeyDown({ key: "Enter", ctrlKey: true, isComposing: false, keyCode: 13 })).toBe(true);
		expect(shouldSendOnComposerKeyDown({ key: "Enter", metaKey: true, isComposing: false, keyCode: 13 })).toBe(true);
		expect(shouldSendOnComposerKeyDown({ key: "Enter", ctrlKey: true, isComposing: true, keyCode: 13 })).toBe(false);
		expect(shouldSendOnComposerKeyDown({ key: "Enter", ctrlKey: true, isComposing: false, keyCode: 229 })).toBe(false);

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

		const { session } = await import("../src/view/lsp/session");
		const { scratchTree } = session;
		let treesRead!: (answer: any) => void;
		const trees = new Promise<any>((res) => { treesRead = res; });
		let reading = false;
		session.scratchTree = () => ((reading = true), trees);
		chooseHandler = () => {
			throw new Error("a review of a reply about a file asks nothing");
		};
		rpcHandler = (method) => {
			if (method === "openFolder") return wsB;
			if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), user: {}, workspace: {}, sources: {}, problems: [] };
			if (method === "project") return null;
			if (method === "info") return { version: "0.0.0-test" };
			if (method === "lspState") return { state: "stopped" };
			if (method === "recentFolders" || method === "agentThreadsList" || method === "unsavedKept" || method === "gitRepos") return [];
			return null;
		};

		// 1. Workspace switches while reviewProposedEdit reads the two sides -> must NOT open ReviewView!
		const revPromise = reviewProposedEdit("```ssl\n:RETURN 2;\n```", fileA);
		for (let i = 0; i < 1000 && !reading; i++) await new Promise((r) => setTimeout(r, 5));
		expect(reading).toBe(true);
		await openFolder(wsB.root);
		flush();
		treesRead([]);
		await revPromise;
		session.scratchTree = scratchTree;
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
		for (let i = 0; i < 1000 && !resolveAsk; i++) await new Promise((r) => setTimeout(r, 5));
		expect(typeof resolveAsk).toBe("function");
		await openFolder(wsA.root);
		flush();
		resolveAsk("Explain old workspace");
		await cmdPromise;
		await allDelivered();
		expect(askCalls).toBe(0);
	});

	test("[REQ-06] with nothing selected the procedure at the cursor goes with a question, and it is said when no code does", async () => {
		const { codeForQuestion, codeSaid } = await import("../src/view/agent/Agent");
		const { editors } = await import("../src/view/editor/EditorGroup");
		const { session } = await import("../src/view/lsp/session");
		const { documentSymbols } = session;
		const path = canonical("/ws-code/src/Lots.ssl");
		const text = "/* Lots;\n:PROCEDURE DaysLeft;\n:RETURN 1;\n:ENDPROC;\n\n:PROCEDURE IsUsable;\n:RETURN 2;\n:ENDPROC;\n";
		const model = Object.assign(createFakeModel(text, "ssl", makeUri("file", path)), {
			getLineMaxColumn: () => 99,
			getValueInRange: (range: { startLineNumber: number; endLineNumber: number }) => text.split("\n").slice(range.startLineNumber - 1, range.endLineNumber).join("\n"),
		});
		const lines = (startLineNumber: number, endLineNumber: number) => ({ startLineNumber, startColumn: 1, endLineNumber, endColumn: 99 });
		const Function = 11;
		session.documentSymbols = async () => [{ name: "DaysLeft", kind: Function, range: lines(2, 4) }, { name: "IsUsable", kind: Function, range: lines(6, 8) }] as any;
		let at = { lineNumber: 3, column: 1 };
		const asked: string[] = [];
		const group = snapshot(state).activeGroup;
		const { groups } = snapshot(state);
		const { models } = snapshot(agent);
		const { agentModel } = snapshot(state).settings;
		rpcHandler = (method, args) => {
			if (method === "agent" && args[0] === "ask") {
				asked.push(String((args[1] as any[])[0]?.text ?? JSON.stringify(args[1])));
				return { sessionID: "s-code", text: "ok", outcome: "succeeded" };
			}
			return method === "agentThreadsList" ? [] : null;
		};
		try {
			setState((s) => { s.workspace = makeWorkspace({ root: "/ws-code" }); s.groups = [{ tabs: [path], active: path } as any]; s.activeGroup = 0; });
			setAgent((s) => { s.status = { state: "ready", version: "2.3.1" }; s.chatSession = null; s.entries = []; });
			flush();
			documents.set(path, { path, model, savedVersion: 1 } as any);
			editors[0] = { getModel: () => model, getPosition: () => at, getSelection: () => ({ isEmpty: () => true }), onDidChangeCursorSelection: () => ({ dispose() {} }) } as any;
			expect(codeSaid(await codeForQuestion(), path)).toBe("procedure DaysLeft, lines 2-4, of Lots.ssl");
			await askAbout("What is this?", true, false);
			const question = (at: number) => asked[at]!.slice(asked[at]!.indexOf("THE QUESTION:"));
			expect(question(0)).toContain(":PROCEDURE DaysLeft;\n:RETURN 1;\n:ENDPROC;");
			expect(question(0)).not.toContain("IsUsable");
			// How the script begins goes along once, as what a new one is to look like, and the conversation says so.
			expect(asked[0]).toContain("src/Lots.ssl begins so:");
			expect(snapshot(agent).entries.find((e) => e.role === "user")!.text).toContain("how Lots.ssl begins");
			expect(snapshot(agent).entries.find((e) => e.role === "user")!.text).toContain("procedure DaysLeft, lines 2-4");
			// Kept with the turn: the reply is then known to be about a part of the file.
			expect(snapshot(agent).entries.find((e) => e.role === "user")!.turn?.codePart).toBe("procedure DaysLeft, lines 2-4");

			// Of a script it knows a procedure of, the agent has to read the rest before it writes it anew.
			const { runEditorTool } = await import("../src/view/agent/editorTools");
			const sameAgain = async () => (await runEditorTool({ name: "create", args: { path: "src/Lots.ssl", text } })).text;
			expect(await sameAgain()).toContain("you have not read it as it is now");

			at = { lineNumber: 5, column: 1 };
			// Outside any procedure: a script that does its work in its own lines goes whole, and is reviewed as a whole.
			expect(codeSaid(await codeForQuestion(), path)).toBe("the whole script, lines 1-9, of Lots.ssl");
			await askAbout("And this?", true, false);
			expect(asked[1]).toContain(":PROCEDURE IsUsable;");
			// It is told not to read what stands above, so that counts as read.
			expect(await sameAgain()).toBe("src/Lots.ssl has that text already.");
			expect(snapshot(agent).entries.filter((e) => e.role === "user").at(-1)!.turn?.codePart).toBeUndefined();

			// One too long for the model is not cut into something that reads as a whole.
			model.getValue = () => `${text}/* ${"long ".repeat(800)};\n`;
			expect(codeSaid(await codeForQuestion(), path)).toBe("No code goes with this question");
			await askAbout("And now?", true, false);
			expect(asked[2]).not.toContain(":PROCEDURE");
			expect(snapshot(agent).entries.filter((e) => e.role === "user").at(-1)!.text).toContain("(no code goes with this question)");

			// A model with room to spare is given what the procedure calls and what calls it, once in a conversation.
			setAgent((s) => {
				s.chatSession = null;
				s.models = [{ providerID: "ollama", id: "large", name: "Large", local: true, tools: true, variants: [], context: 512_000 } as any];
				s.status = { state: "ready", version: "2.3.1", model: "ollama/large" };
			});
			setState((s) => { s.settings.agentModel = "ollama/large"; });
			flush();
			model.getValue = () => text;
			at = { lineNumber: 3, column: 1 };
			expect(codeSaid(await codeForQuestion(), path)).toBe("procedure DaysLeft, lines 2-4, of Lots.ssl, and the rest of the script");
			await askAbout("Who calls this?", true, false);
			expect(asked[3]).toContain(":PROCEDURE IsUsable;");
			expect(snapshot(agent).entries.filter((e) => e.role === "user").at(-1)!.turn?.codePart).toBe("procedure DaysLeft, lines 2-4");
			await askAbout("And why?", true, false);
			expect(asked[4]).toContain(":PROCEDURE DaysLeft;");
			expect(asked[4]).not.toContain(":PROCEDURE IsUsable;");
			// What no SSL may do is said once in a conversation about an SSL file.
			expect(asked.map((q) => q.includes("SSL NON-NEGOTIABLES"))).toEqual([true, false, false, true, false]);
		} finally {
			documents.delete(path);
			session.documentSymbols = documentSymbols;
			delete editors[0];
			setAgent((s) => { s.models = models; });
			setState((s) => { s.settings.agentModel = agentModel; });
			setState((s) => { s.groups = groups; s.activeGroup = group; });
			flush();
		}
	});

	test("[REQ-06] a script of one procedure and an attached file go along whole, and count as read", async () => {
		const { attachFileToAgent, codeForQuestion, currentAgentContext } = await import("../src/view/agent/Agent");
		const { editors } = await import("../src/view/editor/EditorGroup");
		const { runEditorTool } = await import("../src/view/agent/editorTools");
		const [one, other, long] = ["One", "Other", "Long"].map((name) => canonical(`/ws-went/src/${name}.ssl`)) as [string, string, string];
		const texts = { [one]: ":PROCEDURE Run;\n:RETURN 1;\n:ENDPROC;\n", [other]: "nOther := 1;\n", [long]: `${"nLong := 1;\n".repeat(500)}` };
		const { groups, activeGroup } = snapshot(state);
		const { documentSymbols } = session;
		rpcHandler = (method, args) => (method === "agent" && args[0] === "ask" ? { sessionID: "s-went", text: "ok", outcome: "succeeded" } : method === "agentThreadsList" || method === "files" ? [] : null);
		setState((s) => { s.workspace = makeWorkspace({ root: "/ws-went" }); s.groups = [{ tabs: [one], active: one } as any]; s.activeGroup = 0; });
		setAgent((s) => { s.status = { state: "ready", version: "2.3.1" }; s.chatSession = null; s.entries = []; });
		flush();
		try {
			for (const [path, text] of Object.entries(texts)) {
				const model = Object.assign(createFakeModel(text, "ssl", makeUri("file", path)), { getLineMaxColumn: () => 99, getValueInRange: () => text.trimEnd() });
				documents.set(path, { path, model, savedVersion: 1 } as any);
			}
			const range = { startLineNumber: 1, startColumn: 1, endLineNumber: 3, endColumn: 99 };
			session.documentSymbols = async () => [{ name: "Run", kind: 11, range, selectionRange: range }] as any;
			editors[0] = { getModel: () => documents.get(one)!.model, getPosition: () => ({ lineNumber: 2, column: 1 }), getSelection: () => ({ isEmpty: () => true }), onDidChangeCursorSelection: () => ({ dispose() {} }) } as any;
			expect(await codeForQuestion()).toMatchObject({ label: "procedure Run, lines 1-3", whole: texts[one] });
			attachFileToAgent(other);
			attachFileToAgent(long);
			flush();
			await askAbout("What do these do?", true, false, { workOptions: currentAgentContext().workOptions });
			const again = async (path: string) => (await runEditorTool({ name: "create", args: { path, text: texts[path] } })).text;
			expect([await again(one), await again(other)]).toEqual(["src/One.ssl has that text already.", "src/Other.ssl has that text already."]);
			// One that went along cut short does not.
			expect(await again(long)).toContain("you have not read it as it is now");
		} finally {
			for (const path of Object.keys(texts)) documents.delete(path);
			session.documentSymbols = documentSymbols;
			delete editors[0];
			setState((s) => { s.groups = groups; s.activeGroup = activeGroup; });
			flush();
		}
	});

	test("[REQ-06] a question from a ticket, or with nothing open, says what SSL is: the agent wrote another language", async () => {
		const path = canonical("/ws-ask/docs/tickets/LOT-1.md");
		const asked: string[] = [];
		const { groups, activeGroup } = snapshot(state);
		rpcHandler = (method, args) => {
			if (method === "agent" && args[0] === "ask") {
				asked.push(String((args[1] as any[])[0]?.text ?? ""));
				return { sessionID: `s-ask-${asked.length}`, text: "ok", outcome: "succeeded" };
			}
			return method === "agentThreadsList" ? [] : null;
		};
		const front = (tab?: string) => {
			setState((s) => { s.workspace = makeWorkspace({ root: "/ws-ask" }); s.groups = [{ tabs: tab ? [tab] : [], active: tab ?? null } as any]; s.activeGroup = 0; });
			setAgent((s) => { s.status = { state: "ready", version: "2.3.1" }; s.chatSession = null; s.entries = []; });
			flush();
		};
		try {
			front();
			await askAbout("Write a script that returns the text pong.", true, false);
			documents.set(path, { path, model: createFakeModel("# LOT-1\n", "markdown", makeUri("file", path)), savedVersion: 1 } as any);
			front(path);
			await askAbout("Build this ticket.", true, false);
			await askAbout("And its test.", true, false);
			// Once in a conversation, as with a script in front.
			expect(asked.map((q) => [q.includes("SSL NON-NEGOTIABLES"), q.includes("HOW A SCRIPT IS LAID OUT")])).toEqual([[true, true], [true, true], [false, false]]);
		} finally {
			documents.delete(path);
			setState((s) => { s.groups = groups; s.activeGroup = activeGroup; });
			flush();
		}
	});

	test("[REQ-06] what is said to go with a question follows the cursor in the editor that is there after a review, not in the one before it", async () => {
		const { codeForQuestion, codeSaid, followCode } = await import("../src/view/agent/Agent");
		const { editors, setEditorsFiled } = await import("../src/view/editor/EditorGroup");
		const { createRoot } = await import("solid-js");
		const { session } = await import("../src/view/lsp/session");
		const { documentSymbols } = session;
		const path = canonical("/ws-code/src/Lots.ssl");
		const model = Object.assign(createFakeModel("1\n2\n3\n4\n5\n6\n", "ssl", makeUri("file", path)), { getLineMaxColumn: () => 9, getValueInRange: () => "code" });
		const lines = (startLineNumber: number, endLineNumber: number) => ({ startLineNumber, startColumn: 1, endLineNumber, endColumn: 9 });
		session.documentSymbols = async () => [{ name: "A", kind: 11, range: lines(1, 2) }, { name: "B", kind: 11, range: lines(4, 5) }] as any;
		const editorAt = (line: number) => {
			let told = () => {};
			let at = line;
			const move = (to: number) => ((at = to), told());
			return { move, getModel: () => model, getPosition: () => ({ lineNumber: at, column: 1 }), getSelection: () => ({ isEmpty: () => true }), onDidChangeCursorSelection: (fn: () => void) => ((told = fn), { dispose: () => (told = () => {}) }) };
		};
		const file = (editor: unknown) => {
			if (editor) editors[0] = editor as any;
			else delete editors[0];
			setEditorsFiled((n) => n + 1);
			flush();
		};
		const { groups, activeGroup } = snapshot(state);
		setState((s) => { s.groups = [{ tabs: [path], active: path } as any]; s.activeGroup = 0; });
		const [shown, stop] = createRoot((dispose) => [followCode(() => true).codeToSend, dispose] as const);
		const same = async (said: string) => {
			await new Promise((r) => setTimeout(r, 320));
			flush();
			expect(codeSaid(shown(), path)).toBe(said);
			expect(codeSaid(await codeForQuestion(), path)).toBe(said);
		};
		try {
			file(editorAt(1));
			await same("procedure A, lines 1-2, of Lots.ssl");
			file(null);
			await same("No code goes with this question");
			const back = editorAt(1);
			file(back);
			back.move(4);
			await same("procedure B, lines 4-5, of Lots.ssl");
			back.move(3);
			await same("the whole script, lines 1-7, of Lots.ssl");
		} finally {
			stop();
			session.documentSymbols = documentSymbols;
			file(null);
			setState((s) => { s.groups = groups; s.activeGroup = activeGroup; });
			flush();
		}
	});

	test("[REQ-11] a reply that is neither a whole procedure nor a whole file cannot be accepted over the file, and is not called free of errors", async () => {
		const { session } = await import("../src/view/lsp/session");
		const { scratchTree, analyze } = session;
		const at = (start: number, end: number) => ({ start: { line: start }, end: { line: end } });
		const script = ":PROCEDURE A;\n:RETURN 1;\n:ENDPROC;\n\n:PROCEDURE B;\n:RETURN 2;\n:ENDPROC;\n";
		const plain = "x := 1;\ny := 2;\nz := 3;\n";
		const tree = (text: string) => {
			const found: any[] = [];
			text.split("\n").forEach((line, n) => {
				const name = /^:PROCEDURE (\w+);/.exec(line)?.[1];
				if (name) found.push({ kind: "procedure", name, range: at(n, n + 2) });
				else if (line && !/^:(RETURN|ENDPROC)/.test(line)) found.push({ kind: "assignment", range: at(n, n) });
				else if (/^:RETURN/.test(line) && !/^:PROCEDURE/m.test(text)) found.push({ kind: "return", range: at(n, n) });
			});
			return found;
		};
		session.scratchTree = async (text) => tree(text);
		session.analyze = async () => ({ diagnostics: [], timedOut: false }) as any;
		rpcHandler = (method, args) => (method === "read" ? { text: String(args[0]).endsWith("Plain.ssl") ? plain : script, mtime: 1, binary: false } : null);
		const reviewOf = async (code: string, file: string, part?: string) => {
			await reviewProposedEdit(`Changed:\n\`\`\`ssl\n${code}\n\`\`\``, `/ws-piece/src/${file}`, part);
			flush();
			const { blocked, checks } = review()!;
			closeReview();
			return { blocked: blocked ?? "", green: (checks ?? []).some((c) => c.ok) };
		};
		try {
			setState((s) => { s.workspace = makeWorkspace({ root: "/ws-piece" }); });
			flush();
			const part = "procedure B, lines 5-7";
			const body = await reviewOf(":RETURN 3;", "Two.ssl", part);
			expect(body.blocked).toContain("only a piece of code");
			expect(body.blocked).toContain(part);
			expect(body.green).toBe(false);
			// The same without having been told what was sent, and a procedure that is not in the script.
			expect((await reviewOf(":RETURN 3;", "Two.ssl")).blocked).toContain("only a piece of code");
			expect((await reviewOf(":PROCEDURE C;\n:RETURN 3;\n:ENDPROC;", "Two.ssl", part)).blocked).toContain("only a piece of code");
			expect((await reviewOf("y := 5;", "Plain.ssl", "lines 2-2")).blocked).toContain("only a piece of code");
			// The lines around a change, which stand in one place: put there, and said so.
			await reviewProposedEdit("Changed:\n```ssl\n:PROCEDURE B;\nx := 1;\n:RETURN 2;\n```", "/ws-piece/src/Two.ssl", "the whole script, lines 1-7");
			flush();
			expect(review()!.proposed).toBe(script.replace(":RETURN 2;", "x := 1;\n:RETURN 2;"));
			expect(review()!.blocked).toBeUndefined();
			closeReview();
			// One of which only the beginning was sent, and that comes back without the rest.
			const steps = Array.from({ length: 400 }, (_, n) => `x${n} := ${n};`);
			const long = (lines: string[]) => `:PROCEDURE A;\n${lines.join("\n")}\n:ENDPROC;`;
			const other = "\n\n:PROCEDURE B;\n:RETURN 2;\n:ENDPROC;\n";
			const { scratchTree: small } = session;
			session.scratchTree = async (text) => {
				const last = text.split("\n").indexOf(":ENDPROC;");
				return [{ kind: "procedure", name: "A", range: at(0, last) }, ...(text.includes("PROCEDURE B") ? [{ kind: "procedure", name: "B", range: at(last + 2, last + 4) }] : [])] as any;
			};
			const answer = rpcHandler;
			rpcHandler = (method) => (method === "read" ? { text: long(steps) + other, mtime: 1, binary: false } : null);
			const sent = "procedure A, lines 1-402, first 3500 characters";
			expect((await reviewOf(long(steps.slice(0, 200)), "Long.ssl", sent)).blocked).toContain("Only the first 3,500 characters of A went with the question");
			expect((await reviewOf(long(["y := 1;", ...steps]), "Long.ssl", sent)).blocked).toBe("");
			rpcHandler = answer;
			session.scratchTree = small;
			// A whole procedure and a whole file can.
			for (const [code, file, sent] of [
				[":PROCEDURE B;\n:RETURN 3;\n:ENDPROC;", "Two.ssl", part],
				[script.replace("RETURN 2", "RETURN 3"), "Two.ssl", part],
				[plain.replace("y := 2", "y := 5"), "Plain.ssl", "lines 2-2"],
				["x := 9;", "Plain.ssl", undefined],
			] as const) expect((await reviewOf(code, file, sent)).blocked).toBe("");
		} finally {
			session.scratchTree = scratchTree;
			session.analyze = analyze;
			closeReview();
		}
	});

	test("[REQ-11] a message about the work is not offered as the new text of the ticket in front, and cannot be accepted as it", async () => {
		const ticket = "---\nticket: DEMO-7\nstatus: To Do\n---\n\n# DEMO-7: The due day\n\nText.\n\n## What is asked\n\nA due day.\n\n## What done looks like\n\n- [ ] It holds\n";
		const message = "Changed two scripts:\n\n- **DueDates.ssl**: goes by the calendar\n- **DueTests.ssl**: a test for it\n\n## What is left\n\nNothing.";
		const anew = ticket.replace("A due day.", "The same day of a later month.");
		const path = "/ws-doc/docs/tickets/DEMO-7/DEMO-7.md";
		rpcHandler = (method) => (method === "read" ? { text: ticket, mtime: 1, binary: false } : null);
		const reviewOf = async (reply: string) => {
			await reviewProposedEdit(reply, path);
			flush();
			const { blocked, proposed } = review()!;
			closeReview();
			return { blocked: blocked ?? "", proposed };
		};
		setState((s) => { s.workspace = makeWorkspace({ root: "/ws-doc" }); });
		flush();
		expect(offersReview(message, path, ticket)).toBe(false);
		expect(offersReview(`${message}\n\n\`\`\`ssl\n:RETURN 1;\n\`\`\``, path, ticket)).toBe(false);
		expect((await reviewOf(message)).blocked).toContain("is not docs/tickets/DEMO-7/DEMO-7.md written anew");
		// The document written anew, with its properties or without them, and one that comes in a block of its own.
		for (const reply of [anew, anew.slice(anew.indexOf("# DEMO")), `Here it is:\n\n\`\`\`markdown\n${anew}\`\`\``]) {
			expect(offersReview(reply, path, ticket)).toBe(true);
			expect((await reviewOf(reply)).blocked).toBe("");
		}
		// A script is held against code only.
		expect(offersReview(message, "/ws-doc/src/A.ssl", ":RETURN 1;")).toBe(false);
		expect(offersReview("\`\`\`ssl\n:RETURN 2;\n\`\`\`", "/ws-doc/src/A.ssl", ":RETURN 1;")).toBe(true);
	});

	test("[CTR-09] a reply in the conversation and a description in the Reference are drawn as they come from the sanitiser, and by no other way", async () => {
		const { Reference } = await import("../src/view/panels/Reference");
		const { buildReferenceEntries } = await import("../src/shared/referenceCatalog");
		const path = resolve(import.meta.dir, "../src/view/agent/markdown.ts");
		const real = { ...(await import("../src/view/agent/markdown")) };
		const words = "Level <img src=x onerror=alert(1)> of ![gauge](https://example.test/a.png)";
		const cleaned = (text: string) => `<p>Cleaned: ${text.length}</p>`;
		// What it makes of a reply is asked elsewhere (r6bAgentViewAndTidy, and the running app). Here, that it is asked.
		mock.module(path, () => ({ ...real, renderReply: cleaned }));
		const ends: (() => void)[] = [];
		const html = (elements: { props: any }[]) => elements.filter((each) => "innerHTML" in each.props).map((each) => each.props.innerHTML);
		try {
			setState((s) => { s.workspace = makeWorkspace({ root: "/ws-drawn" }); });
			setAgent((s) => {
				s.entries = [{ id: 1, role: "user", text: `Is this right: ${words}` }, { id: 2, role: "agent", text: words }, { id: 3, role: "agent", text: `${words}, still`, streaming: true }] as any;
			});
			flush();
			const [feed, endFeed] = draw(() => elementsOf(AgentPanel(), ["FeedLine", "EntryView", "Question"]));
			ends.push(endFeed);
			// The two replies, one of them still being written. What somebody asked is words, not HTML.
			expect(html(feed)).toEqual([cleaned(words), cleaned(`${words}, still`)]);
			expect(feed.some((each) => each.type === "pre" && String(each.props.children).includes(words))).toBe(true);

			// The panel as it is with an entry open: what shows only then is handed the entry, and what is in that its words.
			const entry = buildReferenceEntries([{ label: "ReadDepth", kind: 3, detail: "", doc: words }])[0]!;
			const all = (node: any, handed: unknown[]): { props: any }[] => {
				if (Array.isArray(node)) return node.flatMap((each) => all(each, handed));
				if (!node?.props) return [];
				const { children } = node.props;
				if ("each" in node.props) return [];
				if (typeof children !== "function") return [node, ...all(children, handed)];
				return handed.length ? all(children(() => handed[0]), handed.slice(1)) : [];
			};
			const [described, endReference] = draw(() => all(Reference(), [entry, words]));
			ends.push(endReference);
			expect(html(described)).toEqual([cleaned(words)]);
		} finally {
			mock.module(path, () => real);
			for (const end of ends) end();
			setAgent((s) => { s.entries = []; });
			flush();
		}
	});

	test("[REQ-06] the ticket a question names goes with it, over the one at hand, and stays for the conversation", async () => {
		const { useProject, docs } = await import("../src/view/project");
		const kept = snapshot(state).settings.activeTicket;
		const ticketDoc = (key: string) => ({ path: `/ws-named/docs/tickets/${key}.md`, name: `${key}.md`, group: "tickets", exists: true, ticket: key, title: `About ${key}` });
		const prompts: string[] = [];
		rpcHandler = (method, args) => {
			if (method === "docs") return [ticketDoc("DEMO-1"), ticketDoc("DEMO-2")];
			if (method === "read") return { text: `# Text of ${String(args[0]).split("/").at(-1)}`, mtime: 1, binary: false };
			if (method === "agent" && args[0] === "ask") {
				prompts.push(String(([args[1]].flat()[0] as { text?: string })?.text ?? ""));
				return { sessionID: "s-named", outcome: "succeeded", text: "Done." };
			}
			return null;
		};
		let dispose = () => {};
		try {
			setState((s) => { s.workspace = makeWorkspace({ root: "/ws-named" }); s.settings.activeTicket = "DEMO-1"; });
			setAgent((s) => { s.status = { state: "ready", version: "2.6.7" } as any; s.chatSession = null; });
			flush();
			createRoot((end) => { dispose = end; useProject(); });
			flush();
			for (let i = 0; i < 1000 && !docs().length; i++) await new Promise((r) => setTimeout(r, 5));
			expect(docs()).toHaveLength(2);
			expect(currentAgentContext().ticket).toBe("DEMO-1");
			await askAbout("Fix demo-2: it shows 155 minutes", false, true);
			expect(prompts[0]).toContain("Text of DEMO-2.md");
			expect(prompts[0]).not.toContain("Text of DEMO-1.md");
			expect(currentAgentContext().ticket).toBe("DEMO-2");
			// What follows is still about it. Its text went to this session already, and nothing of the one at hand goes in its place.
			await askAbout("And on a leap day?", false, true);
			expect([prompts[1], currentAgentContext().ticket]).toEqual(["And on a leap day?", "DEMO-2"]);
			// It ends with the conversation, whichever way that is ended: the next is about the one at hand again.
			for (const end of [startNewThread, clearEntries, resetChatSession]) {
				end();
				flush();
				expect(currentAgentContext().ticket).toBe("DEMO-1");
				await askAbout("Is it done?", false, true);
				expect(prompts.at(-1)).toContain("Text of DEMO-1.md");
				expect(prompts.at(-1)).not.toContain("DEMO-2");
				await askAbout("And DEMO-2?", false, true);
				expect(currentAgentContext().ticket).toBe("DEMO-2");
			}
		} finally {
			dispose();
			setState((s) => { s.settings.activeTicket = kept; });
			flush();
		}
	});

	test("[REQ-06] the ticket that is shown while a question is typed is the one that goes with it: the one it names, unless somebody chose one or took it off", async () => {
		const { useProject, docs } = await import("../src/view/project");
		const { goesWithTicket } = await import("../src/view/agent/Agent");
		const kept = snapshot(state).settings.activeTicket;
		const keys = ["WELL-1", "WELL-2", "WELL-3"];
		const prompts: string[] = [];
		rpcHandler = (method, args) => {
			if (method === "docs") return keys.map((key) => ({ path: `/ws-shown/docs/tickets/${key}.md`, name: `${key}.md`, group: "tickets", exists: true, ticket: key, title: `About ${key}` }));
			if (method === "read") return { text: `# Text of ${String(args[0]).split("/").at(-1)}`, mtime: 1, binary: false };
			if (method === "agent" && args[0] === "ask") return prompts.push(String((args[1] as any)[0].text)), { sessionID: `s-shown-${prompts.length}`, outcome: "succeeded", text: "Done." };
			return method === "agentThreadsList" || method === "agent" ? [] : null;
		};
		let dispose = () => {};
		/** The panel as it is drawn now. */
		const panel = <T>(look: (all: { type: string; props: any }[]) => T): T => {
			const [found, end] = draw(() => look(elementsOf(AgentPanel())));
			end();
			return found;
		};
		const ticketChips = (all: { props: any }[]) => all.filter((each) => /^Leave out WELL-/.test(each.props["aria-label"] ?? "")).map((each) => each.props);
		try {
			setState((s) => { s.workspace = makeWorkspace({ root: "/ws-shown" }); s.settings = { ...structuredClone(DEFAULT_SETTINGS), agentModel: "ollama/qwen3:14b", activeTicket: "WELL-1" }; });
			setAgent((s) => {
				s.status = { state: "ready", version: "2.6.7" } as any;
				s.models = [{ providerID: "ollama", id: "qwen3:14b", name: "Qwen3", local: true, tools: true, variants: [] }] as any;
				s.chatSession = null;
			});
			flush();
			createRoot((end) => { dispose = end; useProject(); });
			flush();
			await until(() => docs().length === 3);
			const takeOff = () => panel((all) => ticketChips(all)[0].onClick as () => void)();
			for (const [chosen, question, goes] of [
				[() => {}, "Is it done?", "WELL-1"],
				[() => {}, "Fix well-2: its depth is in feet", "WELL-2"],
				[() => goesWithTicket("WELL-3"), "Fix well-2: its depth is in feet", "WELL-3"],
				[takeOff, "Fix well-2: its depth is in feet", ""],
			] as const) {
				startNewThread();
				flush();
				chosen();
				flush();
				panel((all) => all.find((each) => each.type === "textarea")!.props.onInput as (e: unknown) => void)({ currentTarget: { value: question } });
				flush();
				expect([question, panel((all) => ticketChips(all).map((chip) => chip["aria-label"]))]).toEqual([question, goes ? [`Leave out ${goes}`] : []]);
				// The panel is there while it is asked: it is the panel that says what goes along.
				const [, away] = draw(AgentPanel);
				flush();
				const before = prompts.length;
				askOn(question);
				await until(() => prompts.length > before && !snapshot(agent).busy);
				away();
				expect([question, keys.filter((key) => prompts.at(-1)!.includes(`Text of ${key}.md`))]).toEqual([question, goes ? [goes] : []]);
			}
		} finally {
			dispose();
			setState((s) => { s.settings.activeTicket = kept; });
			flush();
		}
	});

	/** A project of three wells, WELL-1 in progress and nothing changed: a test says what changes, how far a ticket is and which is the active one. */
	type Wells = {
		root: string;
		/** What the chip of the ticket is called, and its tooltip; nothing where there is none. */
		chip: () => string[];
		/** What goes along, by the chip and by the question itself, and what is offered for a commit. */
		now: () => string[];
		/** New lines for these tickets in the list of changes, and so many changed scripts. */
		changed: (keys: string[], scripts?: number) => Promise<void>;
		set: (key: string, to: string) => Promise<void>;
		active: (key?: string) => void;
		type: (text: string) => void;
		/** The tickets whose own text went with each question. */
		sent: string[][];
	};
	let projects = 0;
	const inWells = (work: (wells: Wells) => Promise<void>) => async () => {
		// Of its own: what was chosen for a question in another project goes with none here.
		const root = `/wells-${++projects}`;
		const { useProject, docs } = await import("../src/view/project");
		const { goesWithTicket } = await import("../src/view/agent/Agent");
		const { ticketsAtWork } = await import("../src/view/ticketInWork");
		const { refreshGit } = await import("../src/view/git");
		const kept = snapshot(state).settings.activeTicket;
		const status: Record<string, string> = { "WELL-1": "In Progress", "WELL-2": "To Do", "WELL-3": "To Do" };
		let files: object[] = [];
		const sent: string[][] = [];
		rpcHandler = (method, args) => {
			if (method === "docs") return Object.keys(status).map((key) => ({ path: `${root}/docs/tickets/${key}.md`, name: `${key}.md`, group: "tickets", exists: true, ticket: key, title: `About ${key}`, status: status[key] }));
			if (method === "gitStatus") return { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files };
			if (method === "read") return { text: `# Text of ${String(args[0]).split("/").at(-1)}`, mtime: 1, binary: false };
			if (method === "agent" && args[0] === "ask") return sent.push(Object.keys(status).filter((key) => String((args[1] as any)[0].text).includes(`Text of ${key}.md`))), { sessionID: "s-one", outcome: "succeeded", text: "Done." };
			return method === "agentThreadsList" || method === "agent" ? [] : null;
		};
		let dispose = () => {};
		const chip = () => {
			flush();
			const [found, end] = draw(() => elementsOf(AgentPanel()).filter((each) => /^Leave out WELL-/.test(each.props["aria-label"] ?? "")).map((each) => [each.props["aria-label"], each.props.title]));
			end();
			return found[0] ?? [];
		};
		const now = () => [chip()[0]?.replace("Leave out ", "") ?? "", currentAgentContext().ticket, ticketsAtWork()[0]?.key ?? ""];
		const changed = async (keys: string[], scripts = 0) => {
			files = [
				...(keys.length ? [{ path: `${root}/CHANGES.md`, staged: null, unstaged: "modified", begins: { staged: [], unstaged: keys } }] : []),
				...Array.from({ length: scripts }, (_, at) => ({ path: `${root}/src/Depth${at}.ssl`, staged: null, unstaged: "modified" })),
			];
			await refreshGit();
			flush();
		};
		const set = async (key: string, to: string) => {
			status[key] = to;
			setState((s) => { s.treeVersion += 1; });
			flush();
			await until(() => docs().find((doc) => doc.ticket === key)?.status === to);
		};
		const active = (key?: string) => setState((s) => { s.settings.activeTicket = key; });
		const type = (text: string) => {
			const [typed, away] = draw(() => elementsOf(AgentPanel()).find((each) => each.type === "textarea")!.props.onInput as (e: unknown) => void);
			typed({ currentTarget: { value: text } });
			flush();
			away();
		};
		try {
			// Nothing is taken off, and nothing stands in the box.
			goesWithTicket("WELL-1");
			setState((s) => { s.workspace = makeWorkspace({ root }); s.settings = { ...structuredClone(DEFAULT_SETTINGS), agentModel: "ollama/qwen3:14b" }; });
			setAgent((s) => {
				s.status = { state: "ready", version: "2.6.7" } as any;
				s.models = [{ providerID: "ollama", id: "qwen3:14b", name: "Qwen3", local: true, tools: true, variants: [] }] as any;
				s.chatSession = null;
			});
			startNewThread();
			flush();
			type("");
			createRoot((end) => { dispose = end; useProject(); });
			flush();
			await until(() => docs().length === 3);
			await changed([]);
			await work({ root, chip, now, changed, set, active, type, sent });
		} finally {
			dispose();
			startNewThread();
			setState((s) => { s.settings.activeTicket = kept; });
			flush();
		}
	};

	test("[REQ-07] the ticket that goes along by itself is the one that is offered for a commit, in sight where another is the active one, and one that is closed meanwhile goes", inWells(async ({ chip, now, changed, set, active }) => {
		const { goesWithTicket } = await import("../src/view/agent/Agent");
		expect(now()).toEqual(["WELL-1", "WELL-1", "WELL-1"]);
		expect(chip()[1]).toContain(". It is the only one in progress. Click to");
		await changed(["WELL-2"]);
		expect(now()).toEqual(["WELL-2", "WELL-2", "WELL-2"]);
		// Another was made the active one: that is said where it is seen.
		active("WELL-3");
		expect(now()).toEqual(["WELL-2 (active: WELL-3)", "WELL-2", "WELL-2"]);
		expect(chip()[1]).toContain(". The changed files are for it. The active ticket is WELL-3. Click to");
		await changed([]);
		expect(now()).toEqual(["WELL-3", "WELL-3", "WELL-3"]);
		expect(chip()[1]).toContain(". It is the active ticket. Click to");
		// Asked about by its name, chosen for a question, made the active one: once it is closed it goes along no more.
		for (const choose of [() => askAbout("What does well-2 still need?", false, true), () => goesWithTicket("WELL-2"), () => active("WELL-2")]) {
			await set("WELL-2", "In Progress");
			active(undefined);
			flush();
			await choose();
			expect(chip()[0]).toBe("Leave out WELL-2");
			await set("WELL-2", "Done");
			expect(currentAgentContext().ticket).not.toBe("WELL-2");
			expect(chip()[0]).not.toBe("Leave out WELL-2");
		}
		// One that is closed already is asked about on purpose.
		active(undefined);
		flush();
		goesWithTicket("WELL-2");
		expect(now().slice(0, 2)).toEqual(["WELL-2", "WELL-2"]);
	}));

	test("[REQ-07] a ticket that is closed and not committed yet leaves the question to the next one that is open, the active one or that of the branch", inWells(async ({ chip, now, changed, set, active }) => {
		await changed(["WELL-2"]);
		await set("WELL-2", "Done");
		// Its commit is still to be made, and is offered it.
		expect(now()).toEqual(["", "", "WELL-2"]);
		active("WELL-3");
		expect(now()).toEqual(["WELL-3", "WELL-3", "WELL-2"]);
		expect(chip()[1]).toContain(". It is the active ticket. Click to");
		await set("WELL-3", "Done");
		expect(now()).toEqual(["", "", "WELL-2"]);
	}));

	test("[REQ-06] a question goes without the chosen ticket that was closed meanwhile, and one about a closed ticket is followed by the next", inWells(async ({ now, set, active, type, sent }) => {
		const { goesWithTicket } = await import("../src/view/agent/Agent");
		const ask = async (question: string) => {
			const [, away] = draw(AgentPanel);
			flush();
			const before = sent.length;
			askOn(question);
			await until(() => sent.length > before && !snapshot(agent).busy);
			away();
			type("");
			return sent.at(-1);
		};
		goesWithTicket("WELL-2");
		expect(await ask("How deep is it?")).toEqual(["WELL-2"]);
		await set("WELL-2", "Done");
		expect(await ask("Which one is next?")).toEqual(["WELL-1"]);
		// Another that a question names is the one that is talked about then, whatever was chosen before.
		await askAbout("What does well-3 need?", false, true);
		expect(now().slice(0, 2)).toEqual(["WELL-3", "WELL-3"]);
		// What was done already when it was asked about is still what is talked about.
		await askAbout("What was done for well-2?", false, true);
		expect(now().slice(0, 2)).toEqual(["WELL-2", "WELL-2"]);
		// What was set a moment ago counts for the question, before the window has shown it.
		active("WELL-3");
		expect(currentAgentContext().ticket).toBe("WELL-3");
	}));

	test("[REQ-07] what changed in a project that was just left says nothing for the next one", inWells(async ({ changed }) => {
		await changed(["WELL-2"]);
		expect(currentAgentContext().ticket).toBe("WELL-2");
		setState((s) => { s.workspace = makeWorkspace({ root: "/ws-next" }); });
		expect(currentAgentContext().ticket).toBe("");
	}));

	test("[REQ-07] the ticket at work is told once for what has changed, and not again for each key that is typed or each file that is opened", inWells(async ({ root, now, changed, set, active }) => {
		const { docs } = await import("../src/view/project");
		const { gitStatus } = await import("../src/view/git");
		const { ticketsAtWork } = await import("../src/view/ticketInWork");
		let read = 0;
		for (const doc of docs()) Object.defineProperty(doc, "codeRefs", { get: () => (read++, doc.ticket === "WELL-3" ? ["src/Depth0.ssl"] : []) });
		/** How often the documents are read for what is done, and the ticket after it. */
		const readFor = (work: () => void) => {
			const before = read;
			work();
			flush();
			return [read - before, ticketsAtWork()[0]?.key];
		};
		await changed([], 40);
		expect([now(), read > 40]).toEqual([["WELL-3", "WELL-3", "WELL-3"], true]);
		const [typed, away] = draw(() => elementsOf(AgentPanel()).find((each) => each.type === "textarea")!.props.onInput as (e: unknown) => void);
		flush();
		for (const value of ["H", "Ho", "How deep is it?"]) expect([value, readFor(() => typed({ currentTarget: { value } }))]).toEqual([value, [0, "WELL-3"]]);
		// The panel reads them for the documents of the open file; the ticket does not go by that file here.
		away();
		expect(readFor(() => setState((s) => { s.groups[0]!.active = `${root}/src/Depth7.ssl`; }))).toEqual([0, "WELL-3"]);
		// The active one is another word, and so is what git says next.
		expect(readFor(() => active("WELL-2"))[1]).toBe("WELL-2");
		await changed(["WELL-1"], 40);
		expect(ticketsAtWork()[0]?.key).toBe("WELL-1");
		// Where nothing has changed it goes by the open file, and by what the documents say now, though git says nothing new.
		await changed([]);
		active();
		const said = gitStatus();
		const opened = (path: string | null) => {
			setState((s) => { s.groups[0]!.active = path; });
			flush();
			return ticketsAtWork(said)[0]?.key;
		};
		expect(["WELL-2.md", "WELL-3.md"].map((name) => opened(`${root}/docs/tickets/${name}`))).toEqual(["WELL-2", "WELL-3"]);
		expect(opened(null)).toBe("WELL-1");
		await set("WELL-1", "Done");
		await set("WELL-2", "In Progress");
		expect(ticketsAtWork(said)[0]?.key).toBe("WELL-2");
	}));

	test("[REQ-06] the project's tables go with a question that names none of them", async () => {
		const { useProject, docs } = await import("../src/view/project");
		const table = (name: string) => ({ path: `/ws-tables/schema/database/${name}.md`, name: `database/${name}.md`, group: "schema", kind: "database", exists: true, title: name });
		const prompts: string[] = [];
		rpcHandler = (method, args) => {
			if (method === "docs") return [table("DEMO_STAYS"), table("DEMO_NOTES")];
			if (method === "read") return { text: String(args[0]).includes("NOTES") ? "# Notes\n\nNo columns here." : "# DEMO_STAYS\n\n| Column | Type | What it holds |\n| --- | --- | --- |\n| `PLACED_AT` | datetime2(0) | |\n", mtime: 1, binary: false };
			if (method === "agent" && args[0] === "ask") {
				prompts.push(String(([args[1]].flat()[0] as { text?: string })?.text ?? ""));
				return { sessionID: `s-tables-${prompts.length}`, outcome: "succeeded", text: "Done." };
			}
			return null;
		};
		let dispose = () => {};
		try {
			setState((s) => { s.workspace = makeWorkspace({ root: "/ws-tables" }); });
			setAgent((s) => { s.status = { state: "ready", version: "2.6.7" } as any; s.chatSession = null; });
			flush();
			createRoot((end) => { dispose = end; useProject(); });
			flush();
			for (let i = 0; i < 1000 && docs()[0]?.group !== "schema"; i++) await new Promise((r) => setTimeout(r, 5));
			await askAbout("Which boxes were in the unit?", false, false);
			expect(prompts[0]).toContain("Use these column names, and no others");
			expect(prompts[0]).toContain("PLACED_AT");
			expect(prompts[0]).not.toContain("DEMO_NOTES:");
		} finally {
			dispose();
			flush();
		}
	});

	test("[REQ-11] a new file in a reply is reviewed as one and created, and Fix with Agent puts its errors right in the review", async () => {
		const { analyze } = session;
		const root = "/ws-newfile";
		const files = new Map<string, string>();
		const asked: string[] = [];
		const replies = ["I see the fault.", "```ssl\n<<<<<<< SEARCH\nMadeUp(1);\n=======\nAbs(1);\n>>>>>>> REPLACE\n```"];
		session.analyze = (async (text: string) => ({ diagnostics: text.includes("MadeUp") ? [{ line: 2, severity: 2, code: "direct_procedure_call", message: "'MadeUp' is not a known built-in function" }] : [], symbols: [], timedOut: false })) as any;
		rpcHandler = (method, args) => {
			if (method === "sizes") return Object.fromEntries((args[0] as string[]).filter((path) => files.has(path)).map((path) => [path, files.get(path)!.length]));
			if (method === "read") {
				if (!files.has(String(args[0]))) throw new Error("ENOENT");
				return { text: files.get(String(args[0])), mtime: 1, binary: false };
			}
			if (method === "create") return void files.set(String(args[0]), "");
			if (method === "write") return (files.set(String(args[0]), String(args[1])), { mtime: 1 });
			if (method === "sslFunctions") return "Abs(nValue); ALen(aTarget)";
			if (method === "agent" && args[0] === "ask") {
				asked.push(String(([args[1]].flat()[0] as { text?: string })?.text ?? ""));
				return { sessionID: "s-mend", outcome: "succeeded", text: replies[asked.length - 1] };
			}
			return null;
		};
		const reply = "New file: `src/Demo/Fresh.ssl`\n\n```ssl\nx := 1;\nMadeUp(1);\n```\n";
		try {
			setState((s) => { s.workspace = makeWorkspace({ root }); });
			setAgent((s) => { s.status = { state: "ready", version: "2.6.7" } as any; s.models = [{ providerID: "ollama", id: "m", name: "M", local: true, tools: true, variants: [] }] as any; });
			flush();
			await reviewProposedEdit(reply, undefined, undefined, false, newFilesIn(reply).files[0]);
			const shown = currentReviewSync()!;
			expect([shown.title, shown.original, shown.acceptLabel, shown.blocked]).toEqual(["New file: src/Demo/Fresh.ssl", "", "Create file", undefined]);
			// A function nobody knows is only a warning of the server; in code that was just written it is an error.
			expect(shown.checks?.find((c) => c.label === "No SSL errors")?.ok).toBe(false);
			expect(shown.problems).toEqual([{ lines: [2], error: true, message: "'MadeUp' is not a known built-in function" }]);
			// The first answer had no edits, so it is asked once more.
			const mended = await shown.mend!(shown.proposed, () => true);
			expect(mended).toBe("x := 1;\nAbs(1);\n");
			expect(asked).toHaveLength(2);
			expect(asked[0]).toContain("the line: MadeUp(1);");
			// What there is to put in its place comes from the language server, and only when a name is not known.
			expect(asked[0]).toContain("Abs(nValue); ALen(aTarget)");
			expect((await shown.onRefreshChecks!(mended!))!.problems).toEqual([]);
			expect((await shown.onRefreshChecks!(mended!))!.checks.find((c) => c.label === "No SSL errors")?.ok).toBe(true);
			expect(await shown.mend!(shown.proposed, () => false)).toBeNull();
			expect(asked).toHaveLength(2);
			// Nothing came of it: said with the file, what was left as it was, and what can be done now.
			replies.push("No idea.", "No idea.");
			expect(await shown.mend!(shown.proposed, () => true)).toBeNull();
			flush();
			expect(snapshot(state).messages.at(-1)!.text).toBe("The agent's fixes did not remove the SSL errors in Fresh.ssl, so the proposed code was not changed. Choose Fix with Agent to try again, or correct the proposed code yourself.");
			await shown.onAccept(mended!);
			expect(files.get(`${root}/src/Demo/Fresh.ssl`)).toBe("x := 1;\nAbs(1);\n");
			// Made in the meantime: nothing is written over it.
			await expect(shown.onAccept("y := 2;\n") as Promise<void>).rejects.toThrow("has been made since");
			expect(files.get(`${root}/src/Demo/Fresh.ssl`)).toBe("x := 1;\nAbs(1);\n");
		} finally {
			session.analyze = analyze;
			closeReview();
		}
	});

	test("[REQ-06] a correction goes with the ticket its question was made for, until another ticket is made the active one", async () => {
		const { askAbout, lendContext, contextBack, goesWithTicket, currentAgentContext } = await import("../src/view/agent/Agent");
		const goes = () => (flush(), currentAgentContext().ticket);
		const active = (ticket?: string) => { setState((s) => { s.settings.activeTicket = ticket; }); flush(); };
		const before = rpcHandler;
		rpcHandler = (method, args) =>
			method === "agent" && args[0] === "ask" ? { sessionID: "s-made-for", text: "ok", outcome: "succeeded" } : method === "agentThreadsList" ? [] : null;
		try {
			setState((s) => { s.workspace = makeWorkspace({ root: "/ws-made-for" }); s.settings.activeTicket = "GN-108"; });
			setAgent((s) => { s.status = { state: "ready", version: "2.3.1" }; s.chatSession = "s-made-for"; s.entries = []; });
			flush();
			expect(goes()).toBe("GN-108");
			const build = async (ticket: string) => {
				lendContext(`Build ${ticket} as its chart says.`, () => goesWithTicket(ticket));
				await askAbout(`Build ${ticket} as its chart says.`, false, true, { ticket });
				contextBack();
			};
			// Built from the chart of GN-109: the correction after it is about GN-109, not about the ticket the list has in front.
			await build("GN-109");
			expect(goes()).toBe("GN-109");
			// Somebody goes on to the next ticket. That is a later word than a question asked before it.
			active("GN-110");
			expect(goes()).toBe("GN-110");
			await build("GN-109");
			expect(goes()).toBe("GN-109");
			// Nobody says which ticket is next: the old one is not taken for it.
			active(undefined);
			expect(goes()).toBe("");
		} finally {
			rpcHandler = before;
			active(undefined);
		}
	});

	test("[REQ-06] a draft of the app's own takes the ticket and the problems off for itself, not for what is asked next", async () => {
		const { lendContext, contextBack, currentAgentContext, attachFileToAgent } = await import("../src/view/agent/Agent");
		const goes = () => (flush(), currentAgentContext());
		setState((s) => { s.workspace = makeWorkspace({ root: "/ws-lent" }); s.settings.activeTicket = "LOT-1"; });
		flush();
		try {
			expect(goes()).toMatchObject({ includeWork: true, ticket: "LOT-1" });
			lendContext("Bring the indexes up to date.", () => {});
			expect(goes().includeWork).toBe(false);
			// Still that draft, with a word more; and an empty box says nothing yet.
			contextBack("Bring the indexes up to date. All of them.");
			contextBack("");
			expect(goes().includeWork).toBe(false);
			// Written over, as with Ctrl+A.
			contextBack("Build ticket LOT-1.");
			expect(goes()).toMatchObject({ includeWork: true, ticket: "LOT-1" });
			// A file added in between is the person's, and stays. The rest comes back all the same.
			lendContext("Bring the indexes up to date.", () => {});
			attachFileToAgent("/ws-lent/src/One.ssl");
			contextBack("Build ticket LOT-1.");
			expect(goes()).toMatchObject({ includeWork: true, ticket: "LOT-1" });
			expect(goes().workOptions.ticketFiles!.map((f) => f.rel)).toEqual(["src/One.ssl"]);
			// Sent.
			lendContext("Bring the indexes up to date.", () => {});
			contextBack();
			expect(goes().includeWork).toBe(true);
		} finally {
			setState((s) => { s.settings.activeTicket = undefined; });
			flush();
		}
	});

	test("[REQ-21] a chat that works in the files does not think for minutes unless it is told to", async () => {
		const asked: any[] = [];
		const { models, status } = snapshot(agent);
		const settings = snapshot(state).settings;
		let given = true;
		rpcHandler = (method, args) => {
			if (method === "agent" && args[0] === "editorTools") return given;
			if (method === "agent" && args[0] === "ask") return (asked.push((args[1] as any[])[0]), { sessionID: `s-think-${asked.length}`, text: "ok", outcome: "succeeded" });
			return method === "agentThreadsList" ? [] : null;
		};
		const ask = async (own?: string) => {
			setState((s) => { s.settings = { ...settings, agentModel: "ollama/thinks", agentReasoningVariant: own } as any; });
			setAgent((s) => { s.status = { state: "ready", version: "2.3.1" }; s.models = [{ providerID: "ollama", id: "thinks", name: "Thinks", local: true, tools: true, variants: ["off", "high"] }]; s.chatSession = null; s.entries = []; });
			flush();
			await askAbout("Build it.", false);
			return asked.at(-1).variant;
		};
		try {
			setState((s) => { s.workspace = makeWorkspace({ root: "/ws-think" }); });
			expect(await ask()).toBe("off");
			expect(await ask("high")).toBe("high");
			// Without the tools nothing checks what it says: the model's own level.
			given = false;
			expect(await ask()).toBeUndefined();
		} finally {
			setState((s) => { s.settings = settings; });
			setAgent((s) => { s.models = models; s.status = status; });
			flush();
		}
	});

	test("[REQ-21] a question asked before opencode has listed the chosen model waits for it, and has the tools", async () => {
		// After a cold start opencode lists its own models first. The question went out without the file tools and at the
		// model's own level: the two longest turns of the first working days, 13 minutes each, could not have made a file.
		const asked: any[] = [];
		const { models, status } = snapshot(agent);
		const settings = snapshot(state).settings;
		const late = { providerID: "gateway", id: "late", name: "Late", local: false, tools: true, variants: ["off", "high"] };
		let lists = 0;
		rpcHandler = (method, args) => {
			if (method === "agent" && args[0] === "editorTools") return true;
			if (method === "agent" && args[0] === "models") return ++lists < 3 ? [{ providerID: "own", id: "first", name: "First", local: false, tools: true, variants: [] }] : [late];
			if (method === "agent" && args[0] === "ask") return (asked.push((args[1] as any[])[0]), { sessionID: "s-late", text: "ok", outcome: "succeeded" });
			return method === "agentThreadsList" ? [] : null;
		};
		try {
			setState((s) => { s.workspace = makeWorkspace({ root: "/ws-late" }); s.settings = { ...settings, agentModel: "gateway/late", agentReasoningVariant: undefined } as any; });
			setAgent((s) => { s.status = { state: "ready", version: "2.3.1" }; s.models = [{ providerID: "own", id: "first", name: "First", local: false, tools: true, variants: [] }] as any; s.chatSession = null; s.entries = []; });
			flush();
			await askAbout("Build it.", false);
			expect([asked.at(-1).editorTools, asked.at(-1).variant, lists]).toEqual([true, "off", 3]);
		} finally {
			setState((s) => { s.settings = settings; });
			setAgent((s) => { s.models = models; s.status = status; });
			flush();
		}
	});

	test("[REQ-21] the agent looks SSL up in the language server's reference, by name or by what it is for", async () => {
		const { runEditorTool } = await import("../src/view/agent/editorTools");
		const { waitReady, request } = session;
		const { notify: tell } = session.client;
		const asked: string[] = [];
		let word = "";
		session.waitReady = (async () => {}) as any;
		session.client.notify = ((method: string, params: any) => void (method === "textDocument/didOpen" && (word = params.textDocument.text))) as any;
		session.request = (async (method: string) => {
			asked.push(method);
			if (method === "textDocument/hover") return { contents: { value: word === "ExecFunction" ? "ExecFunction(sName, aArgs)\n\nRuns another script." : "" } };
			return [
				{ label: "ExecFunction", kind: 3, detail: "ExecFunction(sName, aArgs)", documentation: "Runs another script." },
				{ label: "DoProc", kind: 3, detail: "DoProc(sName, aArgs)", documentation: "Runs a procedure of this script." },
				{ label: "Today", kind: 3, detail: "Today()", documentation: "The date of today." },
				{ label: "Round", kind: 3, detail: "Round(nValue, nDecimals)", documentation: "Rounds a number to so many decimals." },
			];
		}) as any;
		rpcHandler = (method) => (method === "searchScan" ? { hits: [], timedOut: false } : null);
		const look = (text?: unknown) => runEditorTool({ name: "reference", args: { text } });
		try {
			setState((s) => { s.workspace = makeWorkspace({ root: "/ws-ref" }); });
			flush();
			// A name gives all that the server says of it, however it is written.
			for (const name of ["ExecFunction", "execfunction()"]) expect((await look(name)).text).toContain("ExecFunction(sName, aArgs)\n\nRuns another script.");
			// Several at once, and one the server has only a line on.
			const two = (await look("DoProc, ExecFunction")).text;
			expect(two).toContain("Runs a procedure of this script.");
			expect(two).toContain("Runs another script.");
			// What it is for gives the names of what fits, a line each.
			const about = (await look("runs")).text;
			expect(about).toContain("- ExecFunction");
			expect(about).toContain("- DoProc");
			expect(about).not.toContain("Today");
			expect((await look("ValType")).text).toContain("SSL has nothing");
			// Of a list, what SSL has not is named: left out in silence it would be used all the same.
			const list = (await look("ExecFunction, ValType, DoProc, StrToNum")).text;
			expect(list).toContain("Runs a procedure of this script.");
			expect(list).toContain("SSL has no ValType, StrToNum");
			// A word of a sentence is no name for being spelled like one: "today" is, `Today` is.
			expect((await look("runs a script today")).text.split("\n")[0]).toContain("- ");
			expect((await look("what does Today give")).text).toContain("The date of today.");
			// The types have plain words for names: "number" by itself asks for the type, and a sentence with it does not.
			expect((await look("number")).text).toStartWith("number:");
			expect((await look("how do I round a number to two decimals")).text.split("\n")[0]).toContain("- Round");
			// Words that no entry has all of give the entries that come nearest, best first.
			expect((await look("script execute runs")).text.split("\n")[0]).toContain("ExecFunction");
			// A sentence that is about none of them is told so, with no list to ask on from.
			const lost = await look("a script that holds statements above its procedures, which part comes first in the file and runs when somebody calls the script");
			expect(lost.text).toContain("has nothing on that");
			expect(lost.text).not.toContain("- ");
			expect((await look("")).failed).toBe(true);
			// The list is asked for once, not at each question.
			expect(asked.filter((m) => m === "textDocument/completion")).toHaveLength(1);
			// Who searches the project for what is SSL's own is sent here.
			expect((await runEditorTool({ name: "search", args: { text: "DoProc" } })).text).toContain("editor_reference");
		} finally {
			Object.assign(session, { waitReady, request });
			session.client.notify = tell;
		}
	});

	test("[REQ-21] what is staged is kept, and an answer that came while the panel was covered is told of on its button", async () => {
		const { useAgentOutOfSight, answerUnseen } = await import("../src/view/agent/outOfSight");
		const { changes, setChanges } = await import("../src/view/agent/editorTools");
		const { refreshGit } = await import("../src/view/git");
		const at = (name: string) => canonical(`/ws-kept/${name}`);
		let files: unknown[] = [at("a.ssl"), at("b.ssl")].map((path) => ({ path, staged: null, unstaged: "modified" }));
		let inFile = "x\ny";
		let inGit = "x";
		rpcHandler = (method) => (method === "gitStatus" ? { branch: "main", detached: false, files } : method === "read" ? { text: inFile, mtime: 1, binary: false } : method === "gitBase" ? inGit : null);
		const layout = structuredClone(snapshot(state).settings.layout);
		const inFront = snapshot(state).rightView;
		const show = (shown: boolean) => {
			setState((s) => { s.settings.layout.right = shown; s.rightView = "agent"; });
			flush();
		};
		const busy = (is: boolean) => {
			setAgent((s) => { s.busy = is; s.elsewhere = false; });
			flush();
		};
		const answered = async () => {
			await refreshGit();
			flush();
			await allDelivered();
			flush();
		};
		let dispose = () => {};
		try {
			setState((s) => { s.workspace = makeWorkspace({ root: "/ws-kept" }); });
			show(true);
			busy(false);
			createRoot((end) => { dispose = end; useAgentOutOfSight(); });
			flush();
			await refreshGit();
			flush();
			setChanges((s) => { s.list = ["a.ssl", "b.ssl"].map((name) => ({ path: at(name), before: "x", after: "x\ny", added: 1, removed: 0 })); });
			flush();
			// Its turn is over, and git is asked again: nothing was decided.
			busy(true), busy(false);
			await answered();
			expect(changes.list).toHaveLength(2);
			files = [{ path: at("a.ssl"), staged: "modified", unstaged: null }, files[1]];
			inGit = "x\ny";
			await answered();
			expect(snapshot(changes).list.map((c) => c.path)).toEqual([at("b.ssl")]);
			// Staged while the agent's change is only in the editor: it was in nothing that was staged.
			setState((s) => { s.dirty[at("b.ssl")] = true; });
			files = [{ path: at("b.ssl"), staged: "modified", unstaged: null }];
			await answered();
			expect(changes.list).toHaveLength(1);
			// Stashed: the change is out of the file. Ignored: git has no text of it. Edited since git was asked: another one.
			// Committed, with a line of the person's: it is in both.
			setState((s) => { delete s.dirty[at("b.ssl")]; });
			files = [];
			for (const [text, git, left] of [["x", "x", 1], ["x\ny", null, 1], ["x\ny", "x", 1], ["x\r\ny\r\nmore", "x\ny\nmore", 0]] as const) {
				[inFile, inGit] = [text, git as string];
				await answered();
				expect(changes.list).toHaveLength(left);
			}

			// Every line of the agent's written anew by the person, and committed: that is decided too. Of another branch
			// git has another text without anybody having committed one.
			let branch = "main";
			const before = rpcHandler;
			rpcHandler = (method, args) => (method === "gitStatus" ? { branch, detached: false, files } : before(method, args));
			for (const [on, left, first] of [["side", 1, "x"], ["main", 0, "x"], ["main", 0, null]] as const) {
				[branch, inFile, inGit] = ["main", "x\ny", first as string];
				files = [{ path: at("c.ssl"), staged: null, unstaged: "modified" }];
				setChanges((s) => { s.list = [{ path: at("c.ssl"), before: "x", after: "x\ny", added: 1, removed: 0 }]; });
				busy(true), busy(false);
				await answered();
				expect(changes.list).toHaveLength(1);
				[branch, inFile, inGit, files] = [on, "x of theirs", "x of theirs", []];
				await answered();
				expect(changes.list).toHaveLength(left);
				setChanges((s) => { s.list = []; });
				await answered();
			}
			// Stashed, and another text pulled under it: the change is on the stash, and nobody has decided about it.
			[branch, inFile, inGit] = ["main", "x\ny", "x"];
			files = [{ path: at("c.ssl"), staged: null, unstaged: "modified" }];
			setChanges((s) => { s.list = [{ path: at("c.ssl"), before: "x", after: "x\ny", added: 1, removed: 0 }]; });
			busy(true), busy(false);
			await answered();
			for (const text of ["x", "x of theirs"]) {
				[inFile, inGit, files] = [text, text, []];
				await answered();
				expect(changes.list).toHaveLength(1);
			}
			setChanges((s) => { s.list = []; });
			await answered();
			rpcHandler = before;

			busy(true), busy(false);
			expect(answerUnseen()).toBe(false);
			show(false);
			busy(true);
			expect(answerUnseen()).toBe(false);
			busy(false);
			expect(answerUnseen()).toBe(true);
			show(true);
			expect(answerUnseen()).toBe(false);
		} finally {
			dispose();
			setChanges((s) => { s.list = []; });
			setState((s) => { s.settings.layout = layout; s.rightView = inFront; });
			flush();
		}
	});

	test("[REQ-21] a call to a procedure the script does not have is told to the agent and counted in the list of its changes, and one that was there before is not", async () => {
		const { runEditorTool, changes, newProblems, seeProblem, keepChanges, restoreChanges, setChanges } = await import("../src/view/agent/editorTools");
		const { activePath, closeTab } = await import("../src/view/state");
		const { analyze, findingsNow } = session;
		const path = canonical("/ws-calls/src/Label.ssl");
		const files = new Map([[path, "sOld := DoProc(\"Gone\");\nsPlace := DoProc(\"Place\");\n"]]);
		// Of a text by itself the server does not say which calls name nothing in the project; of the file it does.
		session.analyze = (async () => ({ diagnostics: [], symbols: [], timedOut: false })) as any;
		session.findingsNow = (async (model: any) => {
			const found = model.getValue().split("\n").flatMap((line: string, n: number) => ["Gone", "Join"].flatMap((name) => (line.includes(`"${name}"`) ? [{ line: n + 1, column: 1, endLine: n + 1, endColumn: 2, severity: 2 as const, code: "unknown_procedure", source: "starlims-lsp", message: `No procedure '${name}' in this script` }] : [])));
			publishFindings(model, "starlims-lsp", found);
			flush();
			return found;
		}) as any;
		rpcHandler = (method, args) => {
			if (method === "sizes") return Object.fromEntries((args[0] as string[]).filter((each) => files.has(canonical(each))).map((each) => [each, 1]));
			if (method === "read") return { text: files.get(canonical(String(args[0]))), mtime: 1, binary: false };
			if (method === "write") return (files.set(canonical(String(args[0])), String(args[1])), { mtime: 1 });
			if (method === "files") return [...files.keys()];
			return null;
		};
		const edit = (old_text: string, new_text: string) => runEditorTool({ name: "edit", args: { path: "src/Label.ssl", old_text, new_text } });
		const said = () => newProblems(changes.list[0]!).map((d) => `${d.line} ${d.message}`);
		try {
			setState((s) => { s.workspace = makeWorkspace({ root: "/ws-calls" }); });
			flush();
			const first = await edit("DoProc(\"Place\")", "DoProc(\"Join\")");
			flush();
			expect(first.text).toContain("No procedure 'Join' in this script");
			expect(first.text).not.toContain("Gone");
			expect(said()).toEqual(["2 No procedure 'Join' in this script"]);
			// A second edit is still measured by the file from before the agent, past a reload too.
			setChanges((s) => { s.list = []; });
			flush();
			restoreChanges();
			flush();
			expect((await edit("sPlace :=", "sWhere :=")).text).toContain("No procedure 'Join'");
			flush();
			expect(said()).toHaveLength(1);
			setState((s) => { s.groups[s.activeGroup]!.active = null; });
			flush();
			await seeProblem(snapshot(changes).list[0]!);
			flush();
			expect(activePath()).toBe(path);
			expect((await edit("DoProc(\"Join\")", "DoProc(\"Gone\")")).text).toContain("finds nothing new");
			flush();
			expect(said()).toEqual([]);
			expect((await runEditorTool({ name: "check", args: { path: "src/Label.ssl" } })).text).toContain("No procedure 'Gone'");
		} finally {
			keepChanges();
			session.analyze = analyze;
			session.findingsNow = findingsNow;
			await closeTab(path);
			setState((s) => { s.workspace = null; });
			flush();
		}
	});

	test("[REQ-21] what is kept or undone in another tab of the browser is so in this one too", async () => {
		const { changes, followStoredChanges, setChanges } = await import("../src/view/agent/editorTools");
		const { workspaceKey } = await import("../src/view/state");
		const { addEventListener, removeEventListener } = window;
		let told: ((e: any) => void) | null = null;
		Object.assign(window, { addEventListener: (type: string, hears: any) => void (type === "storage" && (told = hears)), removeEventListener: () => void (told = null) });
		const one = (name: string) => ({ path: `/ws-tabs/src/${name}.ssl`, before: "a := 1;\n", after: "a := 2;\n", by: "s-other", saved: true });
		const list = () => (flush(), changes.list.map((c) => c.path));
		let stop = () => {};
		try {
			setState((s) => { s.workspace = makeWorkspace({ root: "/ws-tabs" }); });
			flush();
			setChanges((s) => { s.list = [one("Levels"), one("Rain")].map((c) => ({ ...c, added: 1, removed: 1, saved: true as const })); });
			stop = followStoredChanges();
			const key = `agent.changes.v1:${workspaceKey(snapshot(state).workspace)}`;
			// The other tab has committed one of them, and kept it by that.
			told!({ key, newValue: JSON.stringify([one("Rain")]) });
			expect(list()).toEqual(["/ws-tabs/src/Rain.ssl"]);
			expect(snapshot(changes).list[0]).toMatchObject({ by: "s-other", added: 1, removed: 1 });
			told!({ key: `${key}-another`, newValue: null });
			expect(list()).toHaveLength(1);
			told!({ key, newValue: null });
			expect(list()).toEqual([]);
		} finally {
			stop();
			expect(told).toBeNull();
			Object.assign(window, { addEventListener, removeEventListener });
			setChanges((s) => { s.list = []; });
			setState((s) => { s.workspace = null; });
			flush();
		}
	});

	test("[REQ-21] the agent's tools change the text in the editor, say what the change broke, and leave it to be kept or undone", async () => {
		const { runEditorTool, changeSaid, changes, keepChanges, undoChanges, lineCounts, restoreChanges, setChanges, newTurn, agentDoneWith } = await import("../src/view/agent/editorTools");
		const { applyText, save } = await import("../src/view/state");
		const { analyze } = session;
		const root = "/ws-tools";
		const at = (rel: string) => canonical(`${root}/${rel}`);
		const text = "x := 1;\r\n\tOld();\r\ny := 2;\r\ny := 2;\r\n";
		const files = new Map([[at("src/One.ssl"), text], [at(".env"), "SECRET=1"], [at("locked/Two.ssl"), "z := 1;\n"]]);
		const strictBackend: string[] = [];
		const versions: string[] = [];
		let refuse = "";
		session.analyze = (async (code: string) => ({ diagnostics: [...(code.includes("Old()") ? [{ line: 2, severity: 2, code: "c", message: "Old is old" }] : []), ...(code.includes("MadeUp") ? [{ line: 1, severity: 1, code: "e", message: "MadeUp is not known" }] : [])], symbols: [], timedOut: false })) as any;
		rpcHandler = (method, args) => {
			if (method === "sizes") return Object.fromEntries((args[0] as string[]).filter((path) => files.has(canonical(path))).map((path) => [path, 1]));
			if (method === "read") {
				const found = files.get(canonical(String(args[0])));
				if (found === undefined) throw new Error("ENOENT");
				return { text: found, mtime: 1, binary: false };
			}
			if (method === "create") return void files.set(canonical(String(args[0])), "");
			if (method === "historyKeep") return void versions.push(files.get(canonical(String(args[0])))!);
			if (method === "write") {
				if (refuse) throw new Error(refuse);
				// An edit of the agent makes no version of its own: some eighty of one turn would push out the person's.
				if (!args[4]) versions.push(String(args[1]));
				return (files.set(canonical(String(args[0])), String(args[1])), { mtime: 1 });
			}
			if (method === "trash") return (strictBackend.push(String(args[0])), void files.delete(canonical(String(args[0]))));
			if (method === "files") return [...files.keys()];
			if (method === "searchScan") return { hits: [{ path: at("src/One.ssl"), line: 3, column: 1, length: 1, text: "y := 2;" }, { path: at("src/One.ssl"), line: 3, column: 4, length: 1, text: "y := 2;" }, { path: at(".env"), line: 1, column: 1, length: 1, text: "SECRET=1" }], timedOut: false };
			return null;
		};
		const edit = (old_text: string, new_text: string, path = "src/One.ssl") => runEditorTool({ name: "edit", args: { path, old_text, new_text } });
		const now = () => documents.get(at("src/One.ssl"))!.model.getValue();
		try {
			setState((s) => { s.workspace = makeWorkspace({ root }); });
			flush();
			expect((await runEditorTool({ name: "read", args: { path: "src/One.ssl", from: 2, to: 3 } })).text).toBe("2\t\tOld();\n3\ty := 2;");
			// What the agent may not see it is not shown, whichever way it asks.
			for (const path of [".env", "../other/File.ssl", "/etc/passwd"]) expect((await runEditorTool({ name: "read", args: { path } })).failed).toBe(true);
			// A line that has it twice is given once.
			expect((await runEditorTool({ name: "search", args: { text: "=" } })).text).toBe("src/One.ssl:3: y := 2;");
			// A file is found by its name as well, and one it may not see is not named.
			expect((await runEditorTool({ name: "search", args: { text: "one.ssl" } })).text).toContain("Files with that name: src/One.ssl");
			expect((await runEditorTool({ name: "search", args: { text: "env" } })).text).not.toContain(".env");
			expect((await runEditorTool({ name: "read", args: { path: "src" } })).text).toContain("src is a folder. It holds:\nsrc/One.ssl");

			expect((await edit("y := 2;", "y := 3;")).text).toContain("2 times");
			expect((await edit("nothing like it", "z")).failed).toBe(true);
			expect(changes.list).toHaveLength(0);
			// Copied without its margin, and only what is new is said to be wrong.
			const first = await edit("x := 1;\nOld();", "x := MadeUp();\nOld();");
			flush();
			expect(first.failed).toBeUndefined();
			expect(first.text).toContain("MadeUp is not known");
			expect(first.text).not.toContain("Old is old");
			expect(now()).toBe(text.replace("1;", "MadeUp();"));
			expect((await edit("x := MadeUp();", "x := 5;")).text).toContain("finds nothing new");
			flush();
			expect(snapshot(changes).list).toEqual([{ path: at("src/One.ssl"), before: text, after: text.replace("1;", "5;"), added: 1, removed: 1, saved: true }]);
			// A command in the terminal reads the file: it has what is on the screen, and nobody had to save it.
			expect(files.get(at("src/One.ssl"))).toBe(text.replace("1;", "5;"));
			expect(snapshot(state).dirty[at("src/One.ssl")]).toBeFalsy();
			expect(versions).toEqual([text]);
			// A reload keeps the edited text, so it keeps the way back as well.
			setChanges((s) => { s.list = []; });
			flush();
			restoreChanges();
			flush();
			expect(snapshot(changes).list).toHaveLength(1);
			await undoChanges();
			flush();
			expect(now()).toBe(text);
			expect(files.get(at("src/One.ssl"))).toBe(text);
			expect(changes.list).toHaveLength(0);

			// What the person puts right while the agent works stays so: it took its own line back over the correction (ADR 0094).
			newTurn();
			await edit("x := 1;", "x := 7;");
			applyText(at("src/One.ssl"), now().replace("x := 7;", "x := Right();"));
			await save(at("src/One.ssl"));
			const backAgain = await edit("x := Right();", "x := 7;");
			expect(backAgain.failed).toBe(true);
			expect(backAgain.text).toContain("x := Right();");
			expect(now()).toContain("x := Right();");
			expect((await runEditorTool({ name: "read", args: { path: "src/One.ssl" } })).text).toContain("Written by the user:\n  x := Right();");
			// Asked anew, it may.
			newTurn();
			expect((await edit("x := Right();", "x := 7;")).failed).toBeUndefined();
			// A commit of a file it is at work in asks first, and one of other files does not.
			let commitAsked = "";
			const chosen = chooseHandler;
			chooseHandler = (prompt: string) => ((commitAsked = prompt), null);
			expect(await agentDoneWith([at("src/One.ssl")])).toBe(true);
			setAgent((s) => void (s.busy = true));
			flush();
			expect(await agentDoneWith([at("src/Other.ssl")])).toBe(true);
			expect(commitAsked).toBe("");
			expect(await agentDoneWith([at("src/Other.ssl"), at("src/One.ssl")])).toBe(false);
			expect(commitAsked).toBe("The agent is still at work and may change One.ssl again. Commit it as it is?");
			setAgent((s) => void (s.busy = false));
			chooseHandler = (_p, buttons) => buttons[0] ?? null;
			await undoChanges();
			flush();
			chooseHandler = chosen;
			expect(now()).toBe(text);
			newTurn();

			versions.length = 0;
			await edit("x := 1;", "x := 6;");
			keepChanges();
			flush();
			expect(changes.list).toHaveLength(0);
			expect(files.get(at("src/One.ssl"))).toContain("x := 6;");
			// Both ends of the change can be gone back to.
			await Promise.resolve();
			expect(versions).toEqual([text, text.replace("1;", "6;")]);

			// What the person has not saved is not saved for them, and the agent does not take it for run.
			applyText(at("src/One.ssl"), `${now()}mine := 1;`);
			flush();
			const beside = await edit("x := 6;", "x := 7;");
			expect(beside.text).toContain("not saved");
			expect(beside.text).toContain("the user's");
			expect(files.get(at("src/One.ssl"))).not.toContain("x := 7;");
			await undoChanges();
			flush();
			expect(now()).toContain("x := 6;");
			expect(now()).toContain("mine := 1;");
			expect(files.get(at("src/One.ssl"))).not.toContain("mine");
			await save(at("src/One.ssl"));
			flush();

			newTurn();
			// A save that fails is told, and made up for by the next edit.
			refuse = "The disk is full.";
			expect((await edit("x := 6;", "x := 8;")).text).toContain("not saved");
			refuse = "";
			await edit("x := 8;", "x := 9;");
			expect(files.get(at("src/One.ssl"))).toContain("x := 9;");
			keepChanges();
			await edit("x := 9;", "x := 6;");
			keepChanges();
			flush();

			expect((await runEditorTool({ name: "create", args: { path: "src/One.ssl", text: "a" } })).text).toContain("is there already");
			expect((await runEditorTool({ name: "create", args: { path: "tests/OneTests.ssl", text: "t := 1;" } })).failed).toBeUndefined();
			// In a file of its own all that is wrong is the agent's, also what an earlier edit left: "nothing new" read as "all is well".
			expect((await edit("t := 1;", "t := MadeUp();", "tests/OneTests.ssl")).text).toContain("MadeUp is not known");
			expect((await edit("t := MadeUp();", "t := MadeUp();\nu := 2;", "tests/OneTests.ssl")).text).toContain("MadeUp is not known");
			await edit("t := MadeUp();\nu := 2;", "t := 1;", "tests/OneTests.ssl");
			flush();
			expect(files.get(at("tests/OneTests.ssl"))).toBe("t := 1;\n");
			// Changed three times and back again: the conversation and the list say the same of it.
			expect(changeSaid("tests/OneTests.ssl", null, "t := 1;\n")).toBe("Created tests/OneTests.ssl  +1");
			expect(changeSaid("src/One.ssl", "a := 1;\n", "a := 1;\r\n")).toBe("Changed src/One.ssl and changed it back");
			expect(changeSaid("src/One.ssl", "a := 1;\nb := 2;\n", "a := 1;\nb := 3;\nc := 4;\n")).toBe("Changed src/One.ssl  +2 −1");
			expect(snapshot(changes).list[0]).toMatchObject({ before: null, added: 1, removed: 0 });
			await undoChanges();
			expect(strictBackend).toHaveLength(1);

			// Its own draft it may write anew, in one go: whole scripts were written and thrown away here.
			const create = (text: string) => runEditorTool({ name: "create", args: { path: "tests/TwoTests.ssl", text } });
			await create("t := 1;");
			const again = await create("t := MadeUp();\nv := 3;");
			expect(again.failed).toBeUndefined();
			expect(again.text).toContain("MadeUp is not known");
			expect(files.get(at("tests/TwoTests.ssl"))).toBe("t := MadeUp();\nv := 3;\n");
			// Kept, it is still its own; typed in by the person, it is not.
			keepChanges();
			flush();
			expect((await create("t := 4;")).failed).toBeUndefined();
			flush();
			expect(snapshot(changes).list[0]!.before).toBe("t := MadeUp();\nv := 3;\n");
			await undoChanges();
			flush();
			expect(files.get(at("tests/TwoTests.ssl"))).toBe("t := MadeUp();\nv := 3;\n");
			applyText(at("tests/TwoTests.ssl"), "t := 5;\n");
			flush();
			expect((await create("t := 6;")).text).toContain("read the whole of it first: you have not read it as it is now");
			expect(documents.get(at("tests/TwoTests.ssl"))!.model.getValue()).toBe("t := 5;\n");
			keepChanges();
			// Somebody else's it writes anew when it has read every line of it as it is, and says what went (ADR 0107).
			const theirs = Array.from({ length: 6 }, (_, i) => `v${i} := ${i};`).join("\n");
			applyText(at("src/One.ssl"), `${theirs}\n`);
			newTurn();
			const rewrite = (text: string) => runEditorTool({ name: "create", args: { path: "src/One.ssl", text } });
			const part = (from: number, to: number) => runEditorTool({ name: "read", args: { path: "src/One.ssl", from, to } });
			await part(1, 4);
			expect((await rewrite("v0 := 0;\nv5 := 6;")).text).toContain("you have not read lines 5-6.");
			await part(5, 6);
			// A line that only moved is not lost.
			const anew = await rewrite("v4 := 4;\nv0 := 0;\nv5 := 6;");
			expect(anew.failed).toBeUndefined();
			expect(anew.text).toContain("Written anew. 4 lines it had are not in it any more:\n- v1 := 1;\n- v2 := 2;\n- v3 := 3;\n- v5 := 5;\nIf one");
			flush();
			// Changed by its own edit it knows it still; changed by the person it does not.
			expect((await runEditorTool({ name: "edit", args: { path: "src/One.ssl", old_text: "v5 := 6;", new_text: "v5 := 7;" } })).failed).toBeUndefined();
			const last = await rewrite("v5 := 8;\nv0 := 0;\nv4 := 4;\nv5 := 7;");
			expect(last.failed).toBeUndefined();
			expect(last.text).toContain("Written anew: every line it had is still in it.");
			await undoChanges();
			flush();
			expect(now().split("\r\n")).toEqual([...theirs.split("\n"), ""]);
			keepChanges();
			flush();
			setState((s) => { s.workspace = { ...makeWorkspace({ root }), readOnly: true, folders: [{ path: root, name: "ws-tools", primary: true, readOnly: true }] } as any; });
			flush();
			expect((await edit("x := 6;", "x := 7;")).text).toContain("read-only");
		} finally {
			session.analyze = analyze;
			documents.delete(at("src/One.ssl"));
			documents.delete(at("tests/OneTests.ssl"));
			documents.delete(at("tests/TwoTests.ssl"));
		}
		expect(lineCounts("a\nb\nc", "a\nc")).toEqual({ added: 0, removed: 1 });
		expect(lineCounts("", "a\nb\n")).toEqual({ added: 2, removed: 0 });
		expect(lineCounts("a\nb\nc\nd", "a\nB\nc\nD")).toEqual({ added: 2, removed: 2 });
	});

	test("[REQ-21] what the person changes while the agent works holds in every way that it can write a file", async () => {
		const { runEditorTool, keepChanges, newTurn } = await import("../src/view/agent/editorTools");
		const { applyText, openFile, pathChanges, save } = await import("../src/view/state");
		const { analyze } = session;
		const root = "/ws-theirs";
		const at = (rel: string) => canonical(`${root}/${rel}`);
		const files = new Map([[at("src/One.ssl"), "x := 1;\ny := 2;\n"]]);
		session.analyze = (async () => ({ diagnostics: [], symbols: [], timedOut: false })) as any;
		rpcHandler = (method, args) => {
			const path = canonical(String(args[0]));
			if (method === "files") return [...files.keys()];
			if (method === "sizes") return Object.fromEntries((args[0] as string[]).filter((p) => files.has(canonical(p))).map((p) => [p, 1]));
			if (method === "read") {
				if (!files.has(path)) throw new Error("ENOENT");
				return { text: files.get(path), mtime: 1, binary: false };
			}
			if (method === "create") return void files.set(path, "");
			if (method === "write") return (files.set(path, String(args[1])), { mtime: 1 });
			return null;
		};
		const run = (name: "create" | "edit" | "read", path: string, args: object) => runEditorTool({ name, args: { path, ...args } });
		const now = (rel: string) => documents.get(at(rel))!.model.getValue();
		const theirs = async (rel: string, from: string, to: string) => {
			applyText(at(rel), now(rel).replace(from, to));
			await save(at(rel));
			flush();
		};
		try {
			setState((s) => { s.workspace = makeWorkspace({ root }); s.groups = [{ tabs: [], active: null }] as any; s.activeGroup = 0; });
			flush();
			// Corrected before the agent has looked at the file at all: it went by what it was asked with.
			await openFile(at("src/One.ssl"), { keep: true });
			flush();
			newTurn();
			await theirs("src/One.ssl", "x := 1;", "x := Right();");
			expect((await run("edit", "src/One.ssl", { old_text: "x := Right();", new_text: "x := 1;" })).text).toContain("Your edit takes away what the user wrote");

			// Its own draft, which it changed again after the correction: written anew as a whole it lost that.
			await run("create", "src/New.ssl", { text: "a := 1;\nb := 2;" });
			await theirs("src/New.ssl", "a := 1;", "a := Right();");
			await run("edit", "src/New.ssl", { old_text: "b := 2;", new_text: "b := 3;" });
			expect((await run("create", "src/New.ssl", { text: "a := 1;\nb := 4;" })).text).toContain("a := Right();");
			expect(now("src/New.ssl")).toBe("a := Right();\nb := 3;\n");
			expect((await run("create", "src/New.ssl", { text: "a := Right();\nb := 4;" })).failed).toBeUndefined();

			// Under another name it is the same file, and the old name says so.
			const [doc, to] = [documents.get(at("src/New.ssl"))!, at("src/Named.ssl")];
			files.set(to, now("src/New.ssl"));
			files.delete(at("src/New.ssl"));
			documents.delete(at("src/New.ssl"));
			documents.set(to, Object.assign(doc, { path: to }));
			setState((s) => { for (const g of s.groups) g.tabs = g.tabs.map((path) => (path === at("src/New.ssl") ? to : path)); });
			pathChanges.renamed.forEach((told) => told((path) => (path === at("src/New.ssl") ? to : path)));
			flush();
			expect((await run("edit", "src/Named.ssl", { old_text: "a := Right();", new_text: "a := 1;" })).text).toContain("a := Right();");
			for (const answer of [await run("read", "src/New.ssl", {}), await run("create", "src/New.ssl", { text: "a := 1;" })]) expect(answer.text).toStartWith("The user has renamed src/New.ssl while you work: it is src/Named.ssl now.");

			// Taken away by the person, it is not made again.
			files.delete(to);
			documents.delete(to);
			expect((await run("create", "src/Named.ssl", { text: "a := 1;" })).text).toContain("The user has taken src/Named.ssl away");
			expect(files.has(to)).toBe(false);
			newTurn();
			expect((await run("create", "src/Named.ssl", { text: "a := 1;" })).failed).toBeUndefined();
		} finally {
			session.analyze = analyze;
			keepChanges();
			for (const path of [...documents.keys()]) if (path.startsWith(canonical(root))) documents.delete(path);
			setState((s) => { s.groups = [{ tabs: [], active: null }] as any; });
			newTurn();
		}
	});

	test("[REQ-21] what the person has in the editors comes to no harm from the agent's edits and their undo", async () => {
		const { runEditorTool, changes, keepChanges, undoChanges, newTurn, seeChange } = await import("../src/view/agent/editorTools");
		const { passageReplaced } = await import("../src/view/agent/logic");
		const { applyText, openFile, pathChanges } = await import("../src/view/state");
		const choosing = chooseHandler;
		const { analyze } = session;
		const root = "/ws-care";
		const at = (rel: string) => canonical(`${root}/${rel}`);
		const files = new Map([[at("src/One.ssl"), "x := 1;\ny := 2;\n"], [at("src/Two.ssl"), "z := 1;\n"], [at("src/Empty.ssl"), ""], [at("src/Long.json"), "a".repeat(200_000)], [at("U.md"), "Title  \n=====\n\nold words\n"]]);
		session.analyze = (async () => ({ diagnostics: [], symbols: [], timedOut: false })) as any;
		rpcHandler = (method, args) => {
			const path = canonical(String(args[0]));
			if (method === "files") return [...files.keys()];
			if (method === "sizes") return Object.fromEntries((args[0] as string[]).filter((p) => files.has(canonical(p))).map((p) => [p, 1]));
			if (method === "read") {
				if (!files.has(path)) throw new Error("ENOENT");
				return { text: files.get(path), mtime: 1, binary: false };
			}
			if (method === "create") return void files.set(path, "");
			if (method === "write") return (files.set(path, String(args[1])), { mtime: 1 });
			if (method === "trash") return void files.delete(path);
			return null;
		};
		const edit = (path: string, old_text: string, new_text: string, wanted?: () => boolean) => runEditorTool({ name: "edit", args: { path, old_text, new_text } }, wanted);
		const now = (rel: string) => documents.get(at(rel))?.model.getValue();
		const shown = () => snapshot(state).groups[snapshot(state).activeGroup]?.active;
		try {
			setState((s) => { s.workspace = makeWorkspace({ root }); s.groups = [{ tabs: [], active: null }] as any; s.activeGroup = 0; });
			flush();
			await openFile(at("src/One.ssl"), { keep: true });
			flush();
			// The file in front stays in front: what is typed next would go into the other one.
			await edit("src/Two.ssl", "z := 1;", "z := 2;");
			flush();
			expect(shown()).toBe(at("src/One.ssl"));
			expect(snapshot(state).groups[0]!.tabs).toContain(at("src/Two.ssl"));

			// Named in other letters it is the same file, not a second one.
			await edit("SRC/two.ssl", "z := 2;", "z := 3;");
			expect(now("src/Two.ssl")).toBe("z := 3;\n");
			expect([...documents.keys()].filter((path) => path.toLowerCase().endsWith("two.ssl"))).toHaveLength(1);

			// Typed beside the agent's lines, between two edits and after the last one: it is not counted as the agent's,
			// and Undo leaves it there without a question (ADR 0106).
			let asked = "";
			chooseHandler = (async (prompt: string) => ((asked = prompt), null)) as any;
			applyText(at("src/Two.ssl"), "z := 3;\nmine := 1;\nmine := 2;\n");
			await edit("src/Two.ssl", "z := 3;", "z := 4;");
			flush();
			const { added, removed, typed } = snapshot(changes).list[0]!;
			expect([added, removed, typed]).toEqual([1, 1, undefined]);
			applyText(at("src/Two.ssl"), "mine := 0;\nz := 4;\nmine := 1;\nmine := 2;\n");
			// The comparison has it on both sides.
			await seeChange(at("src/Two.ssl"));
			flush();
			expect([currentReviewSync()!.original, currentReviewSync()!.proposed]).toEqual(["mine := 0;\nz := 1;\nmine := 1;\nmine := 2;\n", "mine := 0;\nz := 4;\nmine := 1;\nmine := 2;\n"]);
			closeReview();
			await undoChanges();
			flush();
			expect(asked).toBe("");
			// Not "as before the agent": what was typed is still there, and that is said.
			expect(snapshot(state).notices.at(-1)?.text).toBe("The agent's change is out of Two.ssl, and what you typed there stays. Two.ssl is not saved: the file on the disk still has the agent's change.");
			expect(now("src/Two.ssl")).toBe("mine := 0;\nz := 1;\nmine := 1;\nmine := 2;\n");
			expect(snapshot(changes).list).toEqual([]);

			// Put back by other hands, as by a stash: there is nothing to undo, and nothing to ask.
			newTurn();
			expect((await edit("src/Two.ssl", "z := 1;", "z := 2;")).failed).toBeUndefined();
			flush();
			expect(snapshot(changes).list).toHaveLength(1);
			applyText(at("src/Two.ssl"), "mine := 0;\nz := 1;\nmine := 1;\nmine := 2;\n");
			await undoChanges();
			flush();
			expect(asked).toBe("");
			expect(snapshot(state).notices.at(-1)?.text).toBe("Two.ssl is as before the agent already, and is not saved: the file on the disk still has the agent's change.");
			expect(snapshot(changes).list).toEqual([]);

			// Typed in the agent's own line, the two cannot be told apart: Undo asks, though the text is as the agent left it.
			newTurn();
			expect((await edit("src/Two.ssl", "z := 1;", "z := 3;")).failed).toBeUndefined();
			applyText(at("src/Two.ssl"), "mine := 0;\nz := 30;\nmine := 1;\nmine := 2;\n");
			// In the same turn it may not touch that line at all (ADR 0094); the next question may ask for it.
			expect((await edit("src/Two.ssl", "z := 30;", "z := 4;")).failed).toBe(true);
			newTurn();
			expect((await edit("src/Two.ssl", "z := 30;", "z := 4;")).failed).toBeUndefined();
			flush();
			expect(snapshot(changes).list[0]!.typed).toBe(true);
			await undoChanges();
			expect(asked).toContain("takes those changes away too");
			expect(now("src/Two.ssl")).toContain("mine := 1;");

			// A file that gets another name keeps its way back.
			pathChanges.renamed.forEach((told) => told((path) => (path === at("src/Two.ssl") ? at("src/Three.ssl") : path)));
			flush();
			expect(snapshot(changes).list.map((c) => c.path)).toEqual([at("src/Three.ssl")]);
			keepChanges();
			flush();

			// Made, then mended: Undo leaves neither the file nor its tab.
			// It comes to the front where the agent is asked, and not where somebody writes: in a document, a table, the terminal.
			const front = () => snapshot(state).groups[0]!.active;
			const was = front();
			const at_ = (inAgent: boolean) => ({ closest: (what: string) => (what.includes('data-panel="agent"') ? inAgent : what.includes(".cm-editor")) });
			(document as any).activeElement = at_(false);
			await runEditorTool({ name: "create", args: { path: "src/Behind.ssl", text: "n := 1;" } });
			expect(front()).toBe(was);
			(document as any).activeElement = at_(true);
			await runEditorTool({ name: "create", args: { path: "src/New.ssl", text: "n := 1;" } });
			expect(front()).toBe(at("src/New.ssl"));
			(document as any).activeElement = null;
			await edit("src/New.ssl", "n := 1;", "n := 2;");
			flush();
			await undoChanges();
			flush();
			expect(files.has(at("src/New.ssl"))).toBe(false);
			expect(snapshot(state).groups.some((g) => g.tabs.includes(at("src/New.ssl")))).toBe(false);

			expect((await edit("src/Empty.ssl", "", "e := 1;")).failed).toBeUndefined();
			expect(now("src/Empty.ssl")).toBe("e := 1;");
			// Stopped while it was on its way.
			expect((await edit("src/One.ssl", "y := 2;", "y := 3;", () => false)).failed).toBe(true);
			expect(now("src/One.ssl")).toBe("x := 1;\ny := 2;\n");
			expect((await runEditorTool({ name: "read", args: { path: "src/One.ssl", from: 50 } })).text).toBe("src/One.ssl has 3 lines.");
			expect((await runEditorTool({ name: "read", args: { path: "src/Long.json" } })).text.length).toBeLessThan(100_000);
			// One line, and not shown to its end: that is not a file it has read.
			expect((await runEditorTool({ name: "create", args: { path: "src/Long.json", text: "{}" } })).text).toContain("line 1 is too long to be shown to you");
			// A line of `=` in the passage is text like any other.
			await edit("U.md", "Title\n=====\n\nold words", "Title\n=====\n\nnew words");
			expect(now("U.md")).toBe("Title  \n=====\n\nnew words\n");
		} finally {
			session.analyze = analyze;
			chooseHandler = choosing;
			keepChanges();
			for (const path of [...documents.keys()]) if (path.startsWith(canonical(root))) documents.delete(path);
			setState((s) => { s.groups = [{ tabs: [], active: null }] as any; });
		}
		expect(passageReplaced("a\n  b\nc", "b", "")).toBe("a\nc");
		expect(passageReplaced("a \nb\na", "a", "z")).toBe(2);
	});

	test("[REQ-21] with the tools the agent is asked to change the file and not to write code in the conversation", () => {
		const code = { file: "src/A.ssl", label: "the whole script", code: "x := 1;" };
		const asked = composeQuestion("Fix it.", code, undefined, { editorTools: true });
		expect(asked).toContain("editor_edit");
		expect(asked).not.toContain("```ssl block");
		expect(composeQuestion("Look.", code, undefined, { editorTools: true, permissionProfile: "read-only" })).not.toContain("editor_edit");
		expect(composeQuestion("Fix it.", code)).toContain("```ssl block");
		expect(composeQuestion("Test it.", { ...code, calledAs: 'Another script calls it as ExecFunction("Stock.A", {...}).' })).toContain('ExecFunction("Stock.A", {...})');
	});

	test("[REQ-03] what goes along, and the level of checked work, follow the model; one that costs money keeps the small limits", () => {
		const { models } = snapshot(agent);
		const { agentModel, agentOwnModels, agentReasoningVariant } = snapshot(state).settings;
		const of = (providerID: string, local: boolean, variants: string[]) => ({ providerID, id: "m", name: "M", local, tools: true, variants, context: 512_000 }) as any;
		const use = (ref: string, level = "") => {
			setState((s) => { s.settings.agentModel = ref; s.settings.agentOwnModels = []; s.settings.agentReasoningVariant = level; });
			flush();
			return { scale: budgetNow().scale, level: checkedTurnLevel() };
		};
		try {
			setAgent((s) => { s.models = [of("ollama", true, ["off", "high"]), of("lmstudio", true, []), of("openai", false, ["none", "high"])]; });
			flush();
			expect(use("ollama/m").scale).toBeGreaterThan(5);
			expect(use("ollama/m").level).toBe("off");
			expect(use("lmstudio/m").level).toBeUndefined();
			expect(use("ollama/m", "high").level).toBeUndefined();
			expect(use("openai/m").scale).toBe(1);
			expect(use("ollama/not-listed").scale).toBe(1);
		} finally {
			setAgent((s) => { s.models = models; });
			setState((s) => { s.settings.agentModel = agentModel; s.settings.agentOwnModels = agentOwnModels; s.settings.agentReasoningVariant = agentReasoningVariant; });
			flush();
		}
		expect([3, 59, 60, 125].map(waitSaid)).toEqual(["3 s", "59 s", "1 min", "2 min 5 s"]);
	});

	test("[REQ-11] Review diff of one procedure compares it with that procedure, not with the whole script", async () => {
		const { session } = await import("../src/view/lsp/session");
		const { scratchTree } = session;
		const at = (start: number, end: number) => ({ start: { line: start }, end: { line: end } });
		const script = ":PROCEDURE A;\n:RETURN 1;\n:ENDPROC;\n\n:PROCEDURE B;\n:RETURN 2;\n:ENDPROC;\n";
		session.scratchTree = async (text) =>
			text === script ? [{ kind: "procedure", name: "A", range: at(0, 2) }, { kind: "procedure", name: "B", range: at(4, 6) }] : [{ kind: "procedure", name: "B", range: at(0, 2) }];
		rpcHandler = (method) => (method === "read" ? { text: script, mtime: 1, binary: false } : null);
		try {
			setState((s) => { s.workspace = makeWorkspace({ root: "/ws-piece" }); });
			flush();
			await reviewProposedEdit("Changed:\n```ssl\n:PROCEDURE B;\n:RETURN 3;\n:ENDPROC;\n```", "/ws-piece/src/Two.ssl");
			flush();
			expect(review()!.proposed).toBe(script.replace("RETURN 2", "RETURN 3"));
		} finally {
			session.scratchTree = scratchTree;
			closeReview();
		}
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

describe("Cycle 3 Adversarial QA View Ratchets (C3-02, C3-05, C3-10..C3-14)", () => {
	test("[C3-02][CTR-08][ERR-10][REQ-10] followReplyLink refuses .git, .ssl-studio, hidden dotfiles, and control chars, and handles case-insensitive schemes", async () => {
		const ws = makeWorkspace({
			root: "/ws-c302",
			folders: [{ path: "/ws-c302", name: "Primary", primary: true }],
		});
		setState((s) => {
			s.workspace = ws;
			s.groups = [{ tabs: [], active: null, preview: null }];
			s.activeGroup = 0;
		});
		flush();

		const readCalls: string[] = [];
		rpcHandler = (method, args) => {
			if (method === "files") {
				return [
					"/ws-c302/src/Rule.ssl",
					"/ws-c302/.git/config",
					"/ws-c302/.ssl-studio/settings.json",
					"/ws-c302/.env",
				];
			}
			if (method === "read") {
				readCalls.push(String(args[0]));
				return { path: String(args[0]), text: "# Heading\n:RETURN 1;\n", mtime: 1 };
			}
			return null;
		};

		const clickHref = async (href: string) => {
			const link = { getAttribute: (k: string) => (k === "href" ? href : null) };
			await followReplyLink({
				target: { closest: (sel: string) => (sel === "a" ? link : null) },
				preventDefault() {},
			} as any);
			await allDelivered();
		};

		for (const badHref of [
			".git/config",
			".git/config#Heading",
			".ssl-studio/settings.json",
			".env",
			"file-ref://.git%2Fconfig",
			"FILE-REF://.env",
			"src/Rule\n.ssl",
		]) {
			await clickHref(badHref);
		}
		expect(readCalls).toEqual([]);
		expect(documents.size).toBe(0);

		// Case-insensitive FILE-REF:// on a legitimate workspace file must open cleanly.
		await clickHref("FILE-REF://src%2FRule.ssl%3A12");
		expect(readCalls).toContain("/ws-c302/src/Rule.ssl");

		// External HTTP(S) links validate via parseSafeHttpUrl (blocking creds/control-chars/malformed schemes) & pass noopener,noreferrer.
		const origOpen = (globalThis as any).window?.open;
		const openedExternal: { url: string; target?: string; features?: string }[] = [];
		(globalThis as any).window.open = (url: string, target?: string, features?: string) => {
			openedExternal.push({ url, target, features });
			return null;
		};
		try {
			for (const badExt of [
				"https:javascript:alert(1)",
				"http:evil.com",
				"https://user:pass@example.com/",
				"https://example.com/\r\nfoo",
				"\x01https://example.com/",
				"https://\\evil.com",
				"https://",
				"//evil.com",
				"/\\evil.com",
				"\\/evil.com",
				"/\\user:pass@evil.com/x",
			]) {
				await clickHref(badExt);
			}
			expect(openedExternal).toEqual([]);
			for (const badDomHref of ["//evil.com", "/\\evil.com", "\\/evil.com", " /\\evil.com", " \\/evil.com", "/\\user:pass@evil.com/x"]) {
				expect(replyKeepsAttribute("a", "href", badDomHref), badDomHref).toBe(false);
				expect(REPLY_PURIFY_CONFIG.ALLOWED_URI_REGEXP.test(badDomHref.trim()), badDomHref).toBe(false);
			}
			expect(replyKeepsAttribute("a", "href", "/docs/spec.md")).toBe(true);
			expect(REPLY_PURIFY_CONFIG.ALLOWED_URI_REGEXP.test("/docs/spec.md")).toBe(true);
			await clickHref("https://example.com/docs");
			expect(openedExternal).toEqual([{ url: "https://example.com/docs", target: "_blank", features: "noopener,noreferrer" }]);
		} finally {
			(globalThis as any).window.open = origOpen;
		}
	});

	test("[C3-05][REQ-03][REQ-05][KNOB-06][CTR-04][ERR-05] multi-tab settingsChanged resets chatSession & refreshes models; revoked kept session clears chatSession", async () => {
		const ws = makeWorkspace({ root: "/ws-c305" });
		setState((s) => {
			s.workspace = ws;
			s.settings = { ...structuredClone(DEFAULT_SETTINGS), agentModel: "ollama/model-a", agentOwnModels: [] };
		});
		syncWorkspaceThreads(canonical(ws.root), ws.root);
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.2" };
			s.chatSession = "ses-tab1";
			s.entries = [
				{ id: 1, role: "user", text: "Hi" },
				{ id: 2, role: "agent", text: "Hello from model-a" },
			];
		});
		flush();

		let modelListCalls = 0;
		let nextSettings = { ...structuredClone(DEFAULT_SETTINGS), agentModel: "ollama/model-b", agentOwnModels: ["custom/local-1"] };
		rpcHandler = (method, args) => {
			if (method === "settings") {
				return { effective: structuredClone(nextSettings), user: { agentModel: nextSettings.agentModel, agentOwnModels: nextSettings.agentOwnModels }, workspace: {}, sources: {}, problems: [] };
			}
			if (method === "agent" && args[0] === "models") {
				modelListCalls++;
				return [
					{ providerID: "ollama", id: "model-b", name: "Model B", local: true, tools: true, variants: [] },
					{ providerID: "custom", id: "local-1", name: "Local 1", local: true, tools: true, variants: [] },
				];
			}
			if (method === "agent" && args[0] === "ask") {
				throw new Error('Model "openai/gpt-5" is not a local model and has not been confirmed.');
			}
			return null;
		};

		activeSocket!.push("settingsChanged", { scope: "user", kind: "settings" });
		for (let i = 0; i < 40 && snapshot(agent).chatSession !== null; i++) {
			await allDelivered();
		}
		expect(snapshot(agent).chatSession).toBeNull();
		expect(snapshot(agent).entries.some((e) => e.text === SESSION_BREAK)).toBe(true);
		for (let i = 0; i < 40 && modelListCalls === 0; i++) {
			await allDelivered();
		}
		expect(modelListCalls).toBeGreaterThanOrEqual(1);

		// If a kept paid session is rejected by verifyModelAllowed, store clears chatSession instead of wedging Tab 1.
		setAgent((s) => {
			s.chatSession = "ses-revoked-paid";
		});
		flush();
		const res = await ask("Follow-up after revoke", { keep: true, sessionID: "ses-revoked-paid" });
		expect(res).toBeNull();
		expect(snapshot(agent).chatSession).toBeNull();
	});

	test("[C3-10][CTR-09][REQ-10] renderReply disables finishMarkdown renderMath so KaTeX never injects <math>/<svg>/style/data-math post-DOMPurify", async () => {
		// Load real KaTeX into module cache (matching the worst-case state after opening a Markdown doc).
		await loadKatex();

		// Install a minimal real-DOM template/TreeWalker harness to exercise real finishMarkdown() inside renderReply().
		const prevDoc = (globalThis as any).document;
		const prevNF = (globalThis as any).NodeFilter;
		class MiniText {
			nodeType = 3;
			parentNode: any = null;
			constructor(public data: string) {}
			get nodeValue() {
				return this.data;
			}
			get parentElement() {
				return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
			}
			replaceWith(...nodes: any[]) {
				if (!this.parentNode) return;
				const idx = this.parentNode.childNodes.indexOf(this);
				if (idx < 0) return;
				const flat: any[] = [];
				for (const n of nodes) {
					if (typeof n === "string") flat.push(new MiniText(n));
					else if (n.nodeType === 11) flat.push(...n.childNodes);
					else flat.push(n);
				}
				for (const n of flat) n.parentNode = this.parentNode;
				this.parentNode.childNodes.splice(idx, 1, ...flat);
			}
		}
		class MiniElem {
			nodeType = 1;
			parentNode: any = null;
			childNodes: any[] = [];
			dataset: Record<string, string> = {};
			className = "";
			private _rawHtml: string | null = null;
			constructor(public tagName: string) {}
			get textContent() {
				return this.childNodes.map((c) => c.data ?? c.textContent ?? "").join("");
			}
			set textContent(v: string) {
				this._rawHtml = null;
				const t = new MiniText(v);
				t.parentNode = this;
				this.childNodes = [t];
			}
			set innerHTML(v: string) {
				this._rawHtml = v;
				this.childNodes = [];
			}
			get innerHTML(): string {
				if (this._rawHtml !== null) return this._rawHtml;
				return this.childNodes
					.map((c) => {
						if (c.nodeType === 3) return c.data;
						const cls = c.className ? ` class="${c.className}"` : "";
						const data = Object.entries(c.dataset)
							.map(([k, val]) => ` data-${k}="${val}"`)
							.join("");
						return `<${c.tagName}${cls}${data}>${c.innerHTML}</${c.tagName}>`;
					})
					.join("");
			}
			closest() {
				return null;
			}
			querySelectorAll() {
				return [];
			}
		}
		class MiniFrag {
			nodeType = 11;
			childNodes: any[] = [];
			append(...nodes: any[]) {
				for (const n of nodes) {
					const node = typeof n === "string" ? new MiniText(n) : n;
					node.parentNode = this;
					this.childNodes.push(node);
				}
			}
			querySelectorAll() {
				return [];
			}
		}
		(globalThis as any).NodeFilter = { SHOW_TEXT: 4 };
		(globalThis as any).document = {
			...prevDoc,
			createDocumentFragment: () => new MiniFrag(),
			createTextNode: (s: string) => new MiniText(s),
			createTreeWalker: (root: any) => {
				const list: any[] = [];
				const walk = (n: any) => {
					for (const c of n.childNodes ?? []) {
						if (c.nodeType === 3) list.push(c);
						else walk(c);
					}
				};
				walk(root);
				let i = 0;
				return { nextNode: () => list[i++] ?? null };
			},
			createElement: (tag: string) => {
				if (tag === "template") {
					const content = new MiniFrag();
					return {
						content,
						set innerHTML(html: string) {
							content.childNodes = [];
							const p = new MiniElem("p");
							const textOnly = html.replace(/^<p>/, "").replace(/<\/p>\s*$/, "");
							p.textContent = textOnly;
							content.append(p);
						},
						get innerHTML() {
							return content.childNodes.map((c: any) => `<${c.tagName}>${c.innerHTML}</${c.tagName}>`).join("");
						},
					};
				}
				return new MiniElem(tag);
			},
		};
		try {
			const cleanMarkup = replyMarkup("Formula $a + b = c$ and display $$x^2$$ stay plain prose.");
			const html = finishReplyHtml(cleanMarkup, buildReplyLinkIndex([], "/ws"));
			expect(html).not.toContain("<math");
			expect(html).not.toContain("<svg");
			expect(html).not.toContain("data-math");
			expect(html).not.toContain("md-math");
			expect(html).not.toContain("style=");
			expect(html).toContain("$a + b = c$");
			expect(html).toContain("$$x^2$$");
			expect(typeof renderReply).toBe("function");
		} finally {
			(globalThis as any).document = prevDoc;
			if (prevNF === undefined) delete (globalThis as any).NodeFilter;
			else (globalThis as any).NodeFilter = prevNF;
		}
	});

	test("[C3-11][REQ-13][CTR-06][STATE-05] peer agentThreadsChanged event refreshes sibling threads, invalidates saved cache, and clears deleted active thread", async () => {
		const ws = makeWorkspace({ root: "/ws-c311" });
		setState((s) => {
			s.workspace = ws;
		});
		let listData: any[] = [
			{ id: "t1", title: "Thread 1", updatedAt: 2000, createdAt: 1000, entryCount: 1 },
			{ id: "t2", title: "Thread 2", updatedAt: 1500, createdAt: 1000, entryCount: 1 },
		];
		let t2Entries = [{ role: "user", text: "Fresh from Tab 2" }];
		let loadCalls = 0;
		rpcHandler = (method, args) => {
			if (method === "agentThreadsList") return listData;
			if (method === "agentThreadLoad") {
				loadCalls++;
				if (args[0] === "t1") return { id: "t1", title: "Thread 1", updatedAt: 2000, createdAt: 1000, entries: [{ role: "user", text: "T1" }] };
				if (args[0] === "t2") return { id: "t2", title: "Thread 2", updatedAt: 3000, createdAt: 1000, entries: t2Entries };
			}
			return null;
		};

		syncWorkspaceThreads(canonical(ws.root), ws.root);
		await allDelivered();
		// Seed cached stale entries on t2 in Tab 1.
		setAgent((s) => {
			s.activeThreadId = "t1";
			s.entries = [{ id: 10, role: "user", text: "T1" }];
			s.threads = [
				{ id: "t1", title: "Thread 1", updatedAt: 2000, entries: [{ role: "user", text: "T1" }] },
				{ id: "t2", title: "Thread 2", updatedAt: 1500, entries: [{ role: "user", text: "STALE IN TAB 1" }] },
			];
		});
		flush();

		// 1. Peer saves updated t2 -> Tab 1 refreshes list & invalidates cached t2.entries so switchThread reloads fresh SQLite entries!
		listData = [
			{ id: "t2", title: "Thread 2 Updated", updatedAt: 3000, createdAt: 1000, entryCount: 1 },
			{ id: "t1", title: "Thread 1", updatedAt: 2000, createdAt: 1000, entryCount: 1 },
		];
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "save", threadId: "t2" });
		for (let i = 0; i < 40 && snapshot(agent).threads[0]?.title !== "Thread 2 Updated"; i++) {
			await allDelivered();
		}
		expect(snapshot(agent).threads[0]?.title).toBe("Thread 2 Updated");
		const loadsBeforeSwitch = loadCalls;
		switchThread("t2");
		for (let i = 0; i < 40 && snapshot(agent).entries[0]?.text !== "Fresh from Tab 2"; i++) {
			await allDelivered();
		}
		expect(loadCalls).toBeGreaterThan(loadsBeforeSwitch);
		expect(snapshot(agent).entries[0]?.text).toBe("Fresh from Tab 2");

		// 2. Peer deletes active thread t2 -> Tab 1 removes t2 and clears active view cleanly.
		listData = [{ id: "t1", title: "Thread 1", updatedAt: 2000, createdAt: 1000, entryCount: 1 }];
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "delete", threadId: "t2" });
		for (let i = 0; i < 40 && snapshot(agent).activeThreadId !== null; i++) {
			await allDelivered();
		}
		expect(snapshot(agent).activeThreadId).toBeNull();
		expect(snapshot(agent).entries).toEqual([]);
		expect(snapshot(agent).threads.map((t) => t.id)).toEqual(["t1"]);
	});

	test("[C3-12][REQ-10][REQ-14][REQ-15][REQ-19][CTR-08] multi-root duplicate folder aliases disambiguate notePath & followReplyLink, and dot-alias is sanitized", async () => {
		const dupWs = makeWorkspace({
			root: "/a/repo-a",
			folders: [
				{ path: "/a/repo-a", name: "Shared", primary: true },
				{ path: "/b/repo-b", name: "Shared" },
			],
		});
		const noteA = notePath("/a/repo-a/src/Util.ssl", dupWs.root, dupWs);
		const noteB = notePath("/b/repo-b/src/Util.ssl", dupWs.root, dupWs);
		expect(noteA).not.toBe(noteB);
		expect(noteA).toMatch(/\.tidy\.md$/);
		expect(noteB).toMatch(/\.tidy\.md$/);

		// Folder alias named `.git` must not produce a `/.git/` path segment in notePath.
		const dotAliasWs = makeWorkspace({
			root: "/a/primary",
			folders: [
				{ path: "/a/primary", name: "Primary", primary: true },
				{ path: "/b/repo-dot", name: ".git" },
			],
		});
		const dotNote = notePath("/b/repo-dot/src/Util.ssl", dotAliasWs.root, dotAliasWs);
		expect(dotNote.replace(/\\/g, "/")).not.toContain("/.git/");

		// followReplyLink with duplicate custom aliases resolves file living in the second matching folder!
		setState((s) => {
			s.workspace = dupWs;
			s.groups = [{ tabs: [], active: null, preview: null }];
			s.activeGroup = 0;
		});
		flush();
		const openedPaths: string[] = [];
		rpcHandler = (method, args) => {
			if (method === "files") return ["/a/repo-a/src/OnlyInA.ssl", "/b/repo-b/src/OnlyInB.ssl"];
			if (method === "read") {
				openedPaths.push(String(args[0]));
				return { path: String(args[0]), text: ":RETURN 2;\n", mtime: 1 };
			}
			return null;
		};
		const link = { getAttribute: (k: string) => (k === "href" ? "file-ref://Shared%2Fsrc%2FOnlyInB.ssl" : null) };
		await followReplyLink({
			target: { closest: (sel: string) => (sel === "a" ? link : null) },
			preventDefault() {},
		} as any);
		await allDelivered();
		expect(openedPaths).toContain("/b/repo-b/src/OnlyInB.ssl");
	});

	test("[REQ-11] accepting a suggestion puts it in the open file or the one on disk, and never over a later change", async () => {
		const root = "/ws-accept";
		const openPath = `${root}/src/Open.ssl`;
		const closedPath = `${root}/src/Closed.ssl`;
		let onDisk = ":RETURN 1;\n";
		const calls: string[] = [];
		rpcHandler = (method, args) => {
			if (method === "read") return { path: String(args[0]), text: onDisk, mtime: 1 };
			if (method === "historyKeep") return void calls.push(`keep ${args[0]}`);
			if (method === "write") {
				calls.push(`write ${args[0]}`);
				onDisk = String(args[1]);
				return { mtime: 2 };
			}
			return null;
		};
		const model = createFakeModel(":RETURN 1;\n", "ssl", makeUri("file", openPath));
		documents.set(canonical(openPath), { path: openPath, model: model as any, savedVersion: model.getAlternativeVersionId(), savedText: ":RETURN 1;\n", mtime: 1 });
		setState((s) => {
			s.workspace = makeWorkspace({ root });
			s.groups = [{ tabs: [openPath], active: openPath }];
			s.activeGroup = 0;
		});
		flush();
		const propose = async (path: string, code: string) => {
			closeReview();
			await reviewProposedEdit(`\`\`\`ssl\n${code}\n\`\`\``, path);
			flush();
			return currentReviewSync()!;
		};
		try {
			const first = await propose(openPath, ":RETURN 2;");
			await first.onAccept(first.proposed);
			expect(model.getValue()).toBe(":RETURN 2;\n");
			expect(calls).toEqual([]);

			const late = await propose(openPath, ":RETURN 3;");
			model.setValue(":RETURN 2;\n/* typed since;\n");
			await expect(Promise.resolve(late.onAccept(late.proposed))).rejects.toThrow("was changed after this proposal was made");
			expect(model.getValue()).toBe(":RETURN 2;\n/* typed since;\n");

			// Not open: the file as it was goes into History before it is written.
			const closed = await propose(closedPath, ":RETURN 4;");
			await closed.onAccept(closed.proposed);
			expect(onDisk).toBe(":RETURN 4;\n");
			expect(calls).toEqual([`keep ${closedPath}`, `write ${closedPath}`]);
		} finally {
			documents.delete(canonical(openPath));
		}
	});

	test("[C3-13][REQ-11][REQ-12][STATE-06][CTR-10] reviewProposedEdit aborts closed-file write if workspace resets during historyKeep", async () => {
		const wsAB = makeWorkspace({
			root: "/ws-c313-a",
			id: "/ws-c313-a",
			folders: [
				{ path: "/ws-c313-a", name: "PrimaryA", primary: true },
				{ path: "/ws-c313-b", name: "LibB" },
			],
		});
		const wsAC = makeWorkspace({
			root: "/ws-c313-a",
			id: "/ws-c313-a",
			folders: [
				{ path: "/ws-c313-a", name: "PrimaryA", primary: true },
				{ path: "/ws-c313-c", name: "LibC" },
			],
		});
		const closedFile = "/ws-c313-a/src/Closed.ssl";
		setState((s) => {
			s.workspace = wsAB;
			s.groups = [{ tabs: [], active: null, preview: null }];
			s.activeGroup = 0;
		});
		flush();

		let resolveHistoryKeep!: () => void;
		const written: string[] = [];
		let historyFired = 0;
		const stopHistory = historyChanged.listen(() => {
			historyFired++;
		});
		chooseHandler = (_p, buttons) => buttons[0] ?? null;
		rpcHandler = (method, args) => {
			if (method === "read") return { path: closedFile, text: ":RETURN 1;\n", mtime: 1 };
			if (method === "historyKeep") {
				return new Promise<void>((res) => {
					resolveHistoryKeep = res;
				});
			}
			if (method === "write") {
				written.push(String(args[0]));
				return { mtime: 2 };
			}
			if (method === "openFolder") return wsAC;
			if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), user: {}, workspace: {}, sources: {}, problems: [] };
			if (method === "project") return null;
			if (method === "info") return { version: "0.0.0-test" };
			if (method === "lspState") return { state: "stopped" };
			if (method === "recentFolders" || method === "agentThreadsList" || method === "unsavedKept" || method === "gitRepos") return [];
			return null;
		};
		try {
			await reviewProposedEdit("```ssl\n:RETURN 2;\n```", closedFile);
			flush();
			const rev = currentReviewSync();
			expect(rev).not.toBeNull();
			const acceptPromise = Promise.resolve(rev!.onAccept(":RETURN 2;\n")).catch((e: unknown) => e);
			for (let i = 0; i < 1000 && !resolveHistoryKeep; i++) await new Promise((r) => setTimeout(r, 5));
			expect(typeof resolveHistoryKeep).toBe("function");

			// Same-Primary full workspace reset while historyKeep is awaiting!
			await openFolder(wsAC.root);
			flush();
			resolveHistoryKeep();
			const result = await acceptPromise;
			expect(result).toBeInstanceOf(Error);
			expect(written).toEqual([]);
			expect(historyFired).toBe(0);

			// 2. saveReplyAsSpec cleans up 0-byte file if backend.write throws (C3-13).
			setState((s) => {
				s.workspace = wsAB;
				s.project = { name: "Demo", docs: "docs", plans: "design" } as any;
			});
			flush();
			const trashed: string[] = [];
			let specCreated = false;
			askHandler = () => "Fail Write Spec";
			rpcHandler = (method, args) => {
				if (method === "sizes") {
					const p = String((args[0] as string[])[0]);
					return specCreated ? { [p]: 0 } : {};
				}
				if (method === "create") {
					specCreated = true;
					return null;
				}
				if (method === "write") throw new Error("disk full");
				if (method === "trash") {
					trashed.push(String(args[0]));
					return null;
				}
				return null;
			};
			const savedSpec = await saveReplyAsSpec("# Fail Write Spec\n\nBody", "EQ-01");
			expect(savedSpec).toBeNull();
			expect(trashed).toEqual(["/ws-c313-a/docs/specs/Fail-Write-Spec.md"]);
		} finally {
			stopHistory();
		}
	});

	test("[REQ-04][CTR-13] the box names no key, and the button's tip has both", () => {
		const agentSrc = readSrc("src/view/agent/Agent.tsx");
		expect(agentSrc).toContain('"Ask about this code or type / for commands"');
		expect(agentSrc).toContain('const SEND_KEYS = "Enter; Shift+Enter makes a new line";');
	});

	test("[C3-P2-01][REQ-13][CTR-06][STATE-05] peer save on active thread reloads fresh entries and never overwrites SQLite with stale sibling state", async () => {
		const ws = makeWorkspace({ root: "/ws-c3p201" });
		setState((s) => {
			s.workspace = ws;
		});
		const staleEntries = [
			{ role: "user" as const, text: "Turn 1" },
			{ role: "agent" as const, text: "Reply 1" },
		];
		const freshEntries = [
			...staleEntries,
			{ role: "user" as const, text: "Turn 2 from Tab 2" },
			{ role: "agent" as const, text: "Reply 2 from Tab 2" },
		];
		const savedPayloads: any[] = [];
		let holdLoad = true;
		let releaseLoad!: () => void;
		rpcHandler = (method, args) => {
			if (method === "agentThreadsList") {
				return [{ id: "t1", title: "Turn 1", updatedAt: 4000, createdAt: 1000, entryCount: 4 }];
			}
			if (method === "agentThreadLoad" && args[0] === "t1") {
				if (holdLoad) {
					return new Promise((res) => {
						releaseLoad = () =>
							res({ id: "t1", title: "Turn 1", updatedAt: 4000, createdAt: 1000, entries: freshEntries });
					});
				}
				return { id: "t1", title: "Turn 1", updatedAt: 4000, createdAt: 1000, entries: freshEntries };
			}
			if (method === "agentThreadSave") {
				savedPayloads.push(args[0]);
				return null;
			}
			return null;
		};

		// 1. Peer save arrives while Tab 1 holds active `t1` (2 stale entries).
		//    If Tab 1 immediately starts a new thread BEFORE reload settles, `agentThreadSave` must NOT overwrite Tab 2's 4 entries!
		syncWorkspaceThreads(canonical(ws.root), ws.root);
		await allDelivered();
		setAgent((s) => {
			s.activeThreadId = "t1";
			s.entries = staleEntries.map((e, i) => ({ ...e, id: i + 1 }));
			s.threads = [{ id: "t1", title: "Turn 1", updatedAt: 2000, entries: staleEntries }];
		});
		flush();

		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "save", threadId: "t1" });
		startNewThread();
		if (releaseLoad) releaseLoad();
		await allDelivered();
		expect(savedPayloads).toEqual([]);

		// 2. When Tab 1 stays idle on `t1` and peer saves `t1`, Tab 1 reloads the fresh 4 entries from SQLite,
		//    and a subsequent `startNewThread()` without local edits still does NOT bounce a stale/redundant save back!
		holdLoad = false;
		setAgent((s) => {
			s.activeThreadId = "t1";
			s.entries = staleEntries.map((e, i) => ({ ...e, id: i + 10 }));
			s.threads = [{ id: "t1", title: "Turn 1", updatedAt: 2000, entries: staleEntries }];
		});
		flush();

		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "save", threadId: "t1" });
		for (let i = 0; i < 40 && !snapshot(agent).entries.some((e) => e.text === "Reply 2 from Tab 2"); i++) {
			await allDelivered();
		}
		expect(snapshot(agent).entries.some((e) => e.text === "Turn 2 from Tab 2")).toBe(true);
		expect(snapshot(agent).entries.some((e) => e.text === "Reply 2 from Tab 2")).toBe(true);

		startNewThread();
		await allDelivered();
		expect(savedPayloads).toEqual([]);
	});

	test("[C3-P2-02][REQ-14][REQ-15][REQ-19] multi-root notePath never collides when duplicate aliases coexist with literal suffixed aliases", () => {
		const wsApp = makeWorkspace({
			root: "/ws/a",
			folders: [
				{ path: "/ws/a", name: "App", primary: true },
				{ path: "/ws/b", name: "App" },
				{ path: "/ws/c", name: "App-2" },
			],
		});
		const pA = notePath("/ws/a/Order.ssl", wsApp.root, wsApp);
		const pB = notePath("/ws/b/Order.ssl", wsApp.root, wsApp);
		const pC = notePath("/ws/c/Order.ssl", wsApp.root, wsApp);
		expect(new Set([pA, pB, pC]).size).toBe(3);

		const wsDots = makeWorkspace({
			root: "/ws/d1",
			folders: [
				{ path: "/ws/d1", name: ".", primary: true },
				{ path: "/ws/d2", name: ".." },
				{ path: "/ws/d3", name: "_-2" },
			],
		});
		const d1 = notePath("/ws/d1/Order.ssl", wsDots.root, wsDots);
		const d2 = notePath("/ws/d2/Order.ssl", wsDots.root, wsDots);
		const d3 = notePath("/ws/d3/Order.ssl", wsDots.root, wsDots);
		expect(new Set([d1, d2, d3]).size).toBe(3);
	});

	test("[C3-P2-04][REQ-12][ERR-07][CTR-10] writeCheckedDocUpdate refuses overwriting user tab edits made during read or historyKeep", async () => {
		const ws = makeWorkspace({ root: "/ws-c3p204" });
		const targetPath = "/ws-c3p204/docs/knowledge/questions/q-1.md";
		setState((s) => {
			s.workspace = ws;
			s.groups = [{ tabs: [], active: null, preview: null }];
			s.activeGroup = 0;
		});
		flush();

		let resolveKeep!: () => void;
		const diskWrites: string[] = [];
		rpcHandler = (method, args) => {
			if (method === "read") {
				return { path: targetPath, text: "# Question\n\nOriginal", mtime: 1 };
			}
			if (method === "historyKeep") {
				return new Promise<void>((res) => {
					resolveKeep = res;
				});
			}
			if (method === "write") {
				diskWrites.push(String(args[0]));
				return { mtime: 2 };
			}
			return null;
		};

		// 1. Target is closed when update begins; user opens and edits it while `historyKeep` awaits -> MUST refuse with "stale" and preserve user edits!
		const updatePromise = writeCheckedDocUpdate({
			path: targetPath,
			expectedText: "# Question\n\nOriginal",
			nextText: "# Question\n\nOriginal\n\n## Answer\n\nAgent answer",
			stillSameWs: () => true,
			readOnlyError: "ro",
			staleError: "stale",
			closedEditorError: "closed",
		});
		for (let i = 0; i < 1000 && !resolveKeep; i++) await new Promise((r) => setTimeout(r, 5));
		expect(typeof resolveKeep).toBe("function");

		const userModel = createFakeModel("# Question\n\nUser unsaved draft edit!", "markdown", makeUri("file", targetPath));
		documents.set(canonical(targetPath), {
			path: targetPath,
			model: userModel as any,
			savedVersion: userModel.getAlternativeVersionId(),
			savedText: "# Question\n\nOriginal",
			mtime: 1,
		});
		resolveKeep();
		const res1 = await updatePromise;
		expect(res1).toBe("stale");
		expect(userModel.getValue()).toBe("# Question\n\nUser unsaved draft edit!");
		expect(diskWrites).toEqual([]);

		// 2. Direct open-editor drift check (`openNow` branch) also refuses overwriting unsaved edits.
		const res2 = await writeCheckedDocUpdate({
			path: targetPath,
			expectedText: "# Question\n\nOriginal",
			nextText: "# Question\n\nClobbered",
			stillSameWs: () => true,
			readOnlyError: "ro",
			staleError: "stale",
			closedEditorError: "closed",
		});
		expect(res2).toBe("stale");
		expect(userModel.getValue()).toBe("# Question\n\nUser unsaved draft edit!");

		// 3. When open editor matches `expectedText`, update applies cleanly to the editor model.
		const res3 = await writeCheckedDocUpdate({
			path: targetPath,
			expectedText: "# Question\n\nUser unsaved draft edit!",
			nextText: "# Question\n\nUser unsaved draft edit!\n\n## Answer\n\nMerged",
			stillSameWs: () => true,
			readOnlyError: "ro",
			staleError: "stale",
			closedEditorError: "closed",
		});
		expect(res3).toBe("ok");
		expect(userModel.getValue()).toContain("## Answer\n\nMerged");
	});

	test("[C3-P3-01][REQ-13][STATE-05][CTR-06] peer reload during lazy switchThread clears loadingThreadId so follow-up ask updates t1 without forking a duplicate", async () => {
		const ws = makeWorkspace({ root: "/ws-c3p301" });
		setState((s) => {
			s.workspace = ws;
		});
		const freshFromTab2 = [
			{ role: "user" as const, text: "Turn 1" },
			{ role: "agent" as const, text: "Reply 1" },
			{ role: "user" as const, text: "Turn 2 from Tab 2" },
			{ role: "agent" as const, text: "Reply 2 from Tab 2" },
		];
		let loadCall = 0;
		let releaseFirstLoad!: () => void;
		const savedThreads: any[] = [];
		rpcHandler = (method, args) => {
			if (method === "agentThreadsList") {
				return [{ id: "t1", title: "Turn 1", updatedAt: 4000, createdAt: 1000, entryCount: 4 }];
			}
			if (method === "agentThreadLoad" && args[0] === "t1") {
				loadCall++;
				if (loadCall === 1) {
					return new Promise((res) => {
						releaseFirstLoad = () =>
							res({ id: "t1", title: "Turn 1", updatedAt: 2000, createdAt: 1000, entries: freshFromTab2.slice(0, 2) });
					});
				}
				return { id: "t1", title: "Turn 1", updatedAt: 4000, createdAt: 1000, entries: freshFromTab2 };
			}
			if (method === "agentThreadSave") {
				savedThreads.push(args[0]);
				return null;
			}
			if (method === "agent" && args[0] === "ask") {
				return { sessionID: "ses-p301", outcome: "succeeded", text: "Follow-up reply", tokens: { input: 5, output: 5 } };
			}
			return null;
		};

		syncWorkspaceThreads(canonical(ws.root), ws.root);
		await allDelivered();
		// Seed unloaded summary for `t1` (entries: []) so `switchThread("t1")` sets `loadingThreadId = "t1"`.
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.2" };
			s.activeThreadId = null;
			s.entries = [];
			s.threads = [{ id: "t1", title: "Turn 1", updatedAt: 2000, entryCount: 2, entries: [] }];
		});
		flush();

		switchThread("t1");
		for (let i = 0; i < 1000 && !releaseFirstLoad; i++) await new Promise((r) => setTimeout(r, 5));
		expect(typeof releaseFirstLoad).toBe("function");

		// Sibling Tab 2 saves `t1` BEFORE Tab 1's lazy switchThread load resolves.
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "save", threadId: "t1" });
		for (let i = 0; i < 40 && !snapshot(agent).entries.some((e) => e.text === "Reply 2 from Tab 2"); i++) {
			await allDelivered();
		}
		releaseFirstLoad();
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBe("t1");
		expect(snapshot(agent).entries.some((e) => e.text === "Reply 2 from Tab 2")).toBe(true);

		// Follow-up user turn in Tab 1 must continue and save under `id: "t1"` (NOT mint a duplicate `thr_*`!).
		const reply = await ask("Follow-up question", { keep: true });
		expect(reply?.outcome).toBe("succeeded");
		expect(snapshot(agent).activeThreadId).toBe("t1");
		expect(savedThreads.length).toBeGreaterThanOrEqual(1);
		expect(savedThreads.at(-1)?.id).toBe("t1");
	});

	test("[C3-P3-02][C3-P3-03][REQ-13][REQ-18][STATE-05] peer sync distinguishes automation vs chat busy turns, clears busy-chat cache, and deleteThread clears peer flags", async () => {
		const ws = makeWorkspace({ root: "/ws-c3p302" });
		setState((s) => {
			s.workspace = ws;
		});
		const oldEntries = [
			{ role: "user" as const, text: "Chat Q1" },
			{ role: "agent" as const, text: "Chat A1" },
		];
		const updatedEntries = [
			...oldEntries,
			{ role: "user" as const, text: "Chat Q2 from Tab 2" },
			{ role: "agent" as const, text: "Chat A2 from Tab 2" },
		];
		let resolveAsk!: (val: any) => void;
		let listData: any[] = [{ id: "t1", title: "Chat Q1", updatedAt: 4000, createdAt: 1000, entryCount: 4 }];
		const savedPayloads: any[] = [];
		rpcHandler = (method, args) => {
			if (method === "agentThreadsList") return listData;
			if (method === "agentThreadLoad" && args[0] === "t1") {
				return { id: "t1", title: "Chat Q1", updatedAt: 4000, createdAt: 1000, entries: updatedEntries };
			}
			if (method === "agentThreadSave") {
				savedPayloads.push(args[0]);
				return null;
			}
			if (method === "agentThreadDelete") return true;
			if (method === "agent" && args[0] === "ask") {
				return new Promise((res) => {
					resolveAsk = res;
				});
			}
			return null;
		};

		syncWorkspaceThreads(canonical(ws.root), ws.root);
		await allDelivered();
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.2" };
			s.activeThreadId = "t1";
			s.entries = oldEntries.map((e, i) => ({ ...e, id: i + 1 }));
			s.threads = [{ id: "t1", title: "Chat Q1", updatedAt: 2000, entries: oldEntries }];
		});
		flush();

		// (a) During an in-flight `channel: "automation"` (Tidy/Plan) turn, peer `save` on `t1` reloads fresh entries & keeps `activeThreadId === "t1"`.
		const autoTurn1 = ask("Tidy step 1", { channel: "automation" });
		for (let i = 0; i < 1000 && !resolveAsk; i++) await new Promise((r) => setTimeout(r, 5));
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "save", threadId: "t1" });
		for (let i = 0; i < 40 && !snapshot(agent).entries.some((e) => e.text === "Chat A2 from Tab 2"); i++) {
			await allDelivered();
		}
		expect(snapshot(agent).activeThreadId).toBe("t1");
		expect(snapshot(agent).entries.some((e) => e.text === "Chat A2 from Tab 2")).toBe(true);
		resolveAsk({ sessionID: "ses-auto-1", outcome: "succeeded", text: "ok" });
		await autoTurn1;
		// Starting a new thread after automation finishes must NOT emit a ghost duplicate save.
		startNewThread();
		await allDelivered();
		expect(savedPayloads).toEqual([]);

		// (b) During an automation turn, peer `delete` on active `t1` clears `s.entries` immediately so finishing + `startNewThread()` never resurrects `t1`.
		resolveAsk = undefined as any;
		setAgent((s) => {
			s.activeThreadId = "t1";
			s.entries = oldEntries.map((e, i) => ({ ...e, id: i + 20 }));
			s.threads = [{ id: "t1", title: "Chat Q1", updatedAt: 2000, entries: oldEntries }];
		});
		flush();
		const autoTurn2 = ask("Tidy step 2", { channel: "automation" });
		for (let i = 0; i < 1000 && !resolveAsk; i++) await new Promise((r) => setTimeout(r, 5));
		listData = [];
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "delete", threadId: "t1" });
		expect(snapshot(agent).activeThreadId).toBeNull();
		expect(snapshot(agent).entries).toEqual([]);
		resolveAsk({ sessionID: "ses-auto-2", outcome: "succeeded", text: "ok" });
		await autoTurn2;
		startNewThread();
		await allDelivered();
		expect(savedPayloads).toEqual([]);

		// (c) During a real interactive `channel: "chat"` busy turn, peer `save` detaches `activeThreadId` to `null` AND synchronously clears cached `entries: []` on `t1` in `s.threads`.
		resolveAsk = undefined as any;
		listData = [{ id: "t1", title: "Chat Q1", updatedAt: 4000, createdAt: 1000, entryCount: 4 }];
		setAgent((s) => {
			s.activeThreadId = "t1";
			s.entries = oldEntries.map((e, i) => ({ ...e, id: i + 40 }));
			s.threads = [{ id: "t1", title: "Chat Q1", updatedAt: 2000, entries: oldEntries }];
		});
		flush();
		const chatTurn = ask("Concurrent chat question", { keep: true, channel: "chat" });
		for (let i = 0; i < 1000 && !resolveAsk; i++) await new Promise((r) => setTimeout(r, 5));
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "save", threadId: "t1" });
		// Synchronous check BEFORE any refresh resolves: activeThreadId detached & cached entries invalidated!
		expect(snapshot(agent).activeThreadId).toBeNull();
		expect(snapshot(agent).threads.find((t) => t.id === "t1")?.entries).toEqual([]);
		resolveAsk({ sessionID: "ses-chat-1", outcome: "succeeded", text: "Concurrent answer" });
		await chatTurn;

		// (d) C3-P3-03 / C3-P4-04: deleteThread genuinely clears BOTH peerSyncedCleanThreadId (reload succeeded) and peerStaleActiveThreadId (reload rejected).
		const savedRpc = rpcHandler;
		const reuseReloaded = [
			{ role: "user" as const, text: "Reuse Q1" },
			{ role: "agent" as const, text: "Reuse A1 reloaded from Tab 2" },
		];
		rpcHandler = (method, args) => {
			if (method === "agentThreadLoad" && args[0] === "t-reuse") {
				return { id: "t-reuse", title: "Reuse", updatedAt: 5000, createdAt: 1000, entries: reuseReloaded };
			}
			if (method === "agentThreadLoad" && args[0] === "t-reuse-err") {
				return Promise.reject(new Error("transient sqlite load error"));
			}
			if (method === "agentThreadsList") {
				return [
					{ id: "t-reuse", title: "Reuse", updatedAt: 5000, createdAt: 1000, entryCount: 2 },
					{ id: "t-reuse-err", title: "Reuse Err", updatedAt: 5000, createdAt: 1000, entryCount: 2 },
				];
			}
			return savedRpc(method, args);
		};
		// Part 1: peerSyncedCleanThreadId set after successful peer reload -> blocks persistCurrentThread BEFORE deleteThread, allows AFTER deleteThread.
		setAgent((s) => {
			s.activeThreadId = "t-reuse";
			s.entries = oldEntries.map((e, i) => ({ ...e, id: i + 60 }));
			s.threads = [{ id: "t-reuse", title: "Reuse", updatedAt: 2000, entries: oldEntries }];
		});
		flush();
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "save", threadId: "t-reuse" });
		for (let i = 0; i < 40 && !snapshot(agent).entries.some((e) => e.text === "Reuse A1 reloaded from Tab 2"); i++) {
			await allDelivered();
		}
		expect(snapshot(agent).entries.some((e) => e.text === "Reuse A1 reloaded from Tab 2")).toBe(true);
		const beforeCleanCheck = savedPayloads.length;
		await persistCurrentThread();
		expect(savedPayloads.length).toBe(beforeCleanCheck); // proves peerSyncedCleanThreadId === "t-reuse" is active!
		expect(await deleteThread("t-reuse")).toBe(true);
		setAgent((s) => {
			s.activeThreadId = "t-reuse";
			s.entries = [{ id: 99, role: "user", text: "Freshly recreated after delete" }];
		});
		flush();
		await persistCurrentThread();
		expect(savedPayloads.length).toBe(beforeCleanCheck + 1);
		expect(savedPayloads.at(-1)?.id).toBe("t-reuse");

		// Part 2: peerStaleActiveThreadId remains set after failed peer reload -> blocks persistCurrentThread BEFORE deleteThread, allows AFTER deleteThread.
		setAgent((s) => {
			s.activeThreadId = "t-reuse-err";
			s.entries = oldEntries.map((e, i) => ({ ...e, id: i + 120 }));
			s.threads = [{ id: "t-reuse-err", title: "Reuse Err", updatedAt: 2000, entries: oldEntries }];
		});
		flush();
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "save", threadId: "t-reuse-err" });
		await allDelivered();
		const beforeStaleCheck = savedPayloads.length;
		await persistCurrentThread();
		expect(savedPayloads.length).toBe(beforeStaleCheck); // proves peerStaleActiveThreadId === "t-reuse-err" is active!
		expect(await deleteThread("t-reuse-err")).toBe(true);
		setAgent((s) => {
			s.activeThreadId = "t-reuse-err";
			s.entries = [{ id: 130, role: "user", text: "Freshly recreated after failed reload delete" }];
		});
		flush();
		await persistCurrentThread();
		expect(savedPayloads.length).toBe(beforeStaleCheck + 1);
		expect(savedPayloads.at(-1)?.id).toBe("t-reuse-err");
	});

	test("[C3-P4-01][REQ-13][REQ-18][STATE-05] switchThread lazy-load populates entries even when an automation turn is busy so follow-up chat never overwrites SQLite history", async () => {
		const ws = makeWorkspace({ root: "/ws-c3p401" });
		setState((s) => {
			s.workspace = ws;
		});
		const persistedHistory = [
			{ role: "user" as const, text: "Original Q1" },
			{ role: "agent" as const, text: "Original A1" },
		];
		let resolveThreadLoad!: (rec: any) => void;
		let resolveAutoAsk!: (val: any) => void;
		const savedPayloads: any[] = [];
		rpcHandler = (method, args) => {
			if (method === "agentThreadsList") {
				return [{ id: "t1", title: "Original Q1", updatedAt: 2000, createdAt: 1000, entryCount: 2 }];
			}
			if (method === "agentThreadLoad" && args[0] === "t1") {
				return new Promise((res) => {
					resolveThreadLoad = res;
				});
			}
			if (method === "agentThreadSave") {
				savedPayloads.push(args[0]);
				return null;
			}
			if (method === "agent" && args[0] === "ask") {
				const req = (args[1] as any)?.[0];
				if (req?.text === "Tidy automation") {
					return new Promise((res) => {
						resolveAutoAsk = res;
					});
				}
				return { sessionID: "ses-p401-chat", outcome: "succeeded", text: "Follow-up A2", tokens: { input: 4, output: 4 } };
			}
			return null;
		};

		syncWorkspaceThreads(canonical(ws.root), ws.root);
		await allDelivered();
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.2" };
			s.activeThreadId = null;
			s.entries = [];
			s.threads = [{ id: "t1", title: "Original Q1", updatedAt: 2000, entryCount: 2, entries: [] }];
		});
		flush();

		switchThread("t1");
		for (let i = 0; i < 1000 && !resolveThreadLoad; i++) await new Promise((r) => setTimeout(r, 5));
		expect(typeof resolveThreadLoad).toBe("function");

		// Start a background automation turn BEFORE `agentThreadLoad("t1")` resolves.
		const autoPromise = ask("Tidy automation", { channel: "automation" });
		for (let i = 0; i < 1000 && !resolveAutoAsk; i++) await new Promise((r) => setTimeout(r, 5));
		expect(snapshot(agent).busy).toBe(true);

		// Resolve lazy-load WHILE automation turn is busy -> MUST still populate `s.entries`!
		resolveThreadLoad({ id: "t1", title: "Original Q1", updatedAt: 2000, createdAt: 1000, entries: persistedHistory });
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBe("t1");
		expect(snapshot(agent).entries.some((e) => e.text === "Original A1")).toBe(true);

		resolveAutoAsk({ sessionID: "ses-p401-auto", outcome: "succeeded", text: "ok" });
		await autoPromise;

		// Follow-up interactive chat turn MUST preserve original history when saving `t1`.
		const reply = await ask("Follow-up Q2", { channel: "chat", keep: true });
		expect(reply?.outcome).toBe("succeeded");
		const lastSaved = savedPayloads.at(-1);
		expect(lastSaved?.id).toBe("t1");
		expect(lastSaved?.entries.some((e: any) => e.text === "Original A1")).toBe(true);
		expect(lastSaved?.entries.some((e: any) => e.text === "Follow-up Q2")).toBe(true);
	});

	test("[C3-P4-02][REQ-13][STATE-05][CTR-06] peer clear preserves lazy-load guard for surviving pinned thread so early ask never overwrites SQLite history", async () => {
		const ws = makeWorkspace({ root: "/ws-c3p402" });
		setState((s) => {
			s.workspace = ws;
		});
		const pinnedHistory = [
			{ role: "user" as const, text: "Pinned Q1" },
			{ role: "agent" as const, text: "Pinned A1" },
			{ role: "user" as const, text: "Pinned Q2" },
			{ role: "agent" as const, text: "Pinned A2" },
		];
		let resolvePinnedLoad!: (rec: any) => void;
		const savedPayloads: any[] = [];
		rpcHandler = (method, args) => {
			if (method === "agentThreadsList") {
				return [{ id: "t-pin", title: "Pinned Q1", updatedAt: 3000, createdAt: 1000, pinned: true, entryCount: 4 }];
			}
			if (method === "agentThreadLoad" && args[0] === "t-pin") {
				return new Promise((res) => {
					resolvePinnedLoad = res;
				});
			}
			if (method === "agentThreadSave") {
				savedPayloads.push(args[0]);
				return null;
			}
			if (method === "agent" && args[0] === "ask") {
				return { sessionID: "ses-p402", outcome: "succeeded", text: "New reply", tokens: { input: 5, output: 5 } };
			}
			return null;
		};

		syncWorkspaceThreads(canonical(ws.root), ws.root);
		await allDelivered();
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.2" };
			s.activeThreadId = null;
			s.entries = [];
			s.threads = [{ id: "t-pin", title: "Pinned Q1", updatedAt: 3000, pinned: true, entryCount: 4, entries: [] }];
		});
		flush();

		// Subcase A: Tab 1 lazy-loads pinned `t-pin`; peer `clear` arrives and `agentThreadsList` resolves with `[t-pin]` BEFORE `agentThreadLoad` resolves.
		switchThread("t-pin");
		for (let i = 0; i < 1000 && !resolvePinnedLoad; i++) await new Promise((r) => setTimeout(r, 5));
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "clear" });
		await allDelivered(); // allow agentThreadsList() to resolve first!

		// Sending `ask()` BEFORE `agentThreadLoad("t-pin")` completes MUST detach onto a fresh `thr_*` ID (NEVER overwrite `t-pin`!).
		const earlyReply = await ask("Early question before pinned load finishes", { channel: "chat", keep: true });
		expect(earlyReply?.outcome).toBe("succeeded");
		expect(savedPayloads.length).toBeGreaterThanOrEqual(1);
		expect(savedPayloads.at(-1)?.id).not.toBe("t-pin");
		expect(savedPayloads.some((p) => p.id === "t-pin")).toBe(false);
		resolvePinnedLoad({ id: "t-pin", title: "Pinned Q1", updatedAt: 3000, createdAt: 1000, pinned: true, entries: pinnedHistory });
		await allDelivered();

		// Subcase B: If user waits for `agentThreadLoad("t-pin")` to finish after peer `clear` confirmed survival, `t-pin` loads and continues cleanly!
		resolvePinnedLoad = undefined as any;
		setAgent((s) => {
			s.activeThreadId = null;
			s.entries = [];
			s.threads = [{ id: "t-pin", title: "Pinned Q1", updatedAt: 3000, pinned: true, entryCount: 4, entries: [] }];
		});
		flush();
		switchThread("t-pin");
		for (let i = 0; i < 1000 && !resolvePinnedLoad; i++) await new Promise((r) => setTimeout(r, 5));
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "clear" });
		await allDelivered();
		resolvePinnedLoad({ id: "t-pin", title: "Pinned Q1", updatedAt: 3000, createdAt: 1000, pinned: true, entries: pinnedHistory });
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBe("t-pin");
		expect(snapshot(agent).entries.some((e) => e.text === "Pinned A2")).toBe(true);

		const contReply = await ask("Continue pinned thread", { channel: "chat", keep: true });
		expect(contReply?.outcome).toBe("succeeded");
		expect(savedPayloads.at(-1)?.id).toBe("t-pin");
		expect(savedPayloads.at(-1)?.entries.some((e: any) => e.text === "Pinned A2")).toBe(true);
		expect(savedPayloads.at(-1)?.entries.some((e: any) => e.text === "Continue pinned thread")).toBe(true);
	});

	test("[C3-P4-03][C3-P4-04][REQ-13][STATE-05][CTR-06] peer clear preserves post-clear local turns, detaches concurrent busy chat turns, evicts unpinned threads across superseded lists, and peer pin updates locally saved threads", async () => {
		const ws = makeWorkspace({ root: "/ws-c3p403" });
		setState((s) => {
			s.workspace = ws;
		});
		const oldEntries = [
			{ role: "user" as const, text: "Old Q1" },
			{ role: "agent" as const, text: "Old A1" },
		];
		let listResolver: ((items: any[]) => void) | null = null;
		let deferNextList = false;
		let immediateList: any[] = [];
		let askResolver: ((val: any) => void) | null = null;
		let deferNextAsk = false;
		const savedPayloads: any[] = [];
		rpcHandler = (method, args) => {
			if (method === "agentThreadsList") {
				if (deferNextList) {
					deferNextList = false;
					return new Promise((res) => {
						listResolver = res;
					});
				}
				return immediateList;
			}
			if (method === "agentThreadSave") {
				savedPayloads.push(args[0]);
				return null;
			}
			if (method === "agent" && args[0] === "ask") {
				if (deferNextAsk) {
					deferNextAsk = false;
					return new Promise((res) => {
						askResolver = res;
					});
				}
				return { sessionID: "ses-p403-fast", outcome: "succeeded", text: "Post-clear answer", tokens: { input: 5, output: 5 } };
			}
			return null;
		};

		syncWorkspaceThreads(canonical(ws.root), ws.root);
		await allDelivered();
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.2" };
			s.activeThreadId = "t-old";
			s.entries = oldEntries.map((e, i) => ({ ...e, id: i + 1 }));
			s.threads = [{ id: "t-old", title: "Old Q1", updatedAt: 2000, entries: oldEntries }];
		});
		flush();

		// (a) Post-clear local turn created while peer clear's `agentThreadsList()` is still in flight MUST survive when `[]` arrives!
		deferNextList = true;
		listResolver = null;
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "clear" });
		for (let i = 0; i < 1000 && !listResolver; i++) await new Promise((r) => setTimeout(r, 5));
		expect(typeof listResolver).toBe("function");

		const postClearReply = await ask("Brand new post-clear Q", { channel: "chat", keep: true });
		expect(postClearReply?.outcome).toBe("succeeded");
		const postClearId = snapshot(agent).activeThreadId;
		expect(postClearId).toBeTruthy();
		expect(postClearId).not.toBe("t-old"); // never resurrected cleared `t-old`!
		expect(savedPayloads.at(-1)?.id).toBe(postClearId);

		// Now resolve the stale `agentThreadsList()` from peer clear with `[]`:
		listResolver!([]);
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBe(postClearId);
		expect(snapshot(agent).entries.some((e) => e.text === "Brand new post-clear Q")).toBe(true);
		expect(snapshot(agent).threads.some((t) => t.id === postClearId)).toBe(true);

		// (b) Concurrent busy interactive chat turn on `t1` when peer `clear` arrives MUST detach synchronously so finishing never resurrects `t1` and never gets wiped by `[]`.
		setAgent((s) => {
			s.activeThreadId = "t1";
			s.entries = oldEntries.map((e, i) => ({ ...e, id: i + 30 }));
			s.threads = [{ id: "t1", title: "Old Q1", updatedAt: 2000, entries: oldEntries }];
		});
		flush();
		deferNextAsk = true;
		askResolver = null;
		const busyChatPromise = ask("Concurrent chat during peer clear", { channel: "chat", keep: true });
		for (let i = 0; i < 1000 && !askResolver; i++) await new Promise((r) => setTimeout(r, 5));
		deferNextList = true;
		listResolver = null;
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "clear" });
		// Synchronous detach BEFORE `agentThreadsList` resolves!
		expect(snapshot(agent).activeThreadId).toBeNull();
		expect(snapshot(agent).entries.some((e) => e.text === "Concurrent chat during peer clear")).toBe(true);

		// Finish the chat turn BEFORE `agentThreadsList` resolves:
		askResolver!({ sessionID: "ses-p403-busy", outcome: "succeeded", text: "Busy chat answer", tokens: { input: 6, output: 6 } });
		await busyChatPromise;
		const busyNewId = snapshot(agent).activeThreadId;
		expect(busyNewId).toBeTruthy();
		expect(busyNewId).not.toBe("t1");
		expect(savedPayloads.at(-1)?.id).toBe(busyNewId);

		// Stale `[]` list resolves -> MUST preserve `busyNewId` and its entries!
		for (let i = 0; i < 1000 && !listResolver; i++) await new Promise((r) => setTimeout(r, 5));
		listResolver!([]);
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBe(busyNewId);
		expect(snapshot(agent).entries.some((e) => e.text === "Busy chat answer")).toBe(true);
		expect(snapshot(agent).threads.some((t) => t.id === busyNewId)).toBe(true);

		// (c) Idle unpinned active thread is evicted on peer `clear`, even if a subsequent peer `pin` supersedes `hydrateSeq` before clear's list resolves.
		setAgent((s) => {
			s.activeThreadId = "t-unpinned";
			s.entries = oldEntries.map((e, i) => ({ ...e, id: i + 60 }));
			s.threads = [
				{ id: "t-unpinned", title: "Old Q1", updatedAt: 2000, entries: oldEntries },
				{ id: "t-other", title: "Other", updatedAt: 1500, entries: oldEntries },
			];
		});
		flush();
		deferNextList = true;
		listResolver = null;
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "clear" });
		for (let i = 0; i < 1000 && !listResolver; i++) await new Promise((r) => setTimeout(r, 5));
		const staleClearListResolver = listResolver!;
		immediateList = [{ id: "t-other", title: "Other", updatedAt: 2500, createdAt: 1000, pinned: true, entryCount: 2 }];
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "pin", threadId: "t-other" });
		await allDelivered();
		staleClearListResolver([]);
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBeNull();
		expect(snapshot(agent).entries).toEqual([]);
		expect(snapshot(agent).threads.map((t) => t.id)).toEqual(["t-other"]);

		// (d) Sibling peer `pin` updates a thread that was previously saved locally (`locallyMutatedThreads`).
		setAgent((s) => {
			s.activeThreadId = "t-local";
			s.entries = oldEntries.map((e, i) => ({ ...e, id: i + 90 }));
			s.threads = [{ id: "t-local", title: "Old Q1", updatedAt: 2000, entries: oldEntries }];
		});
		flush();
		await persistCurrentThread(); // adds `t-local` to locallyMutatedThreads
		immediateList = [{ id: "t-local", title: "Old Q1", updatedAt: 3000, createdAt: 1000, pinned: true, entryCount: 2 }];
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "pin", threadId: "t-local" });
		await allDelivered();
		expect(snapshot(agent).threads.find((t) => t.id === "t-local")?.pinned).toBe(true);
	});

	test("[C3-P5-01][REQ-13][KNOB-07][STATE-05][CTR-06] clearSavedThreads(true) preserves surviving pinned active-thread guards and reconciles pending peer clears", async () => {
		const ws = makeWorkspace({ root: "/ws-c3p501" });
		setState((s) => {
			s.workspace = ws;
		});
		const oldEntries = [
			{ role: "user" as const, text: "Pinned Q1" },
			{ role: "agent" as const, text: "Pinned A1" },
		];
		const tab2Entries = [
			...oldEntries,
			{ role: "user" as const, text: "Pinned Q2 from Tab 2" },
			{ role: "agent" as const, text: "Pinned A2 from Tab 2" },
		];
		let loadMode: "reject" | "defer" | "resolve" = "reject";
		let resolveLoad: ((rec: any) => void) | null = null;
		let deferList = false;
		let resolveList: ((items: any[]) => void) | null = null;
		let listItems: any[] = [{ id: "t-pin", title: "Pinned Q1", updatedAt: 4000, createdAt: 1000, pinned: true, entryCount: 4 }];
		const savedPayloads: any[] = [];
		rpcHandler = (method, args) => {
			if (method === "agentThreadsList") {
				if (deferList) {
					deferList = false;
					return new Promise((res) => {
						resolveList = res;
					});
				}
				return listItems;
			}
			if (method === "agentThreadLoad" && args[0] === "t-pin") {
				if (loadMode === "reject") return Promise.reject(new Error("transient load fail"));
				if (loadMode === "defer") {
					return new Promise((res) => {
						resolveLoad = res;
					});
				}
				return { id: "t-pin", title: "Pinned Q1", updatedAt: 4000, createdAt: 1000, pinned: true, entries: tab2Entries };
			}
			if (method === "agentThreadsClear") return 1;
			if (method === "agentThreadSave") {
				savedPayloads.push(args[0]);
				return null;
			}
			return null;
		};

		syncWorkspaceThreads(canonical(ws.root), ws.root);
		await allDelivered();

		// (a1) Failed peer save reload on pinned active `t-pin` -> clearSavedThreads(true) MUST keep peerStaleActiveThreadId so startNewThread never overwrites SQLite!
		loadMode = "reject";
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.2" };
			s.activeThreadId = "t-pin";
			s.entries = oldEntries.map((e, i) => ({ ...e, id: i + 1 }));
			s.threads = [
				{ id: "t-pin", title: "Pinned Q1", updatedAt: 2000, pinned: true, entries: oldEntries },
				{ id: "t-drop", title: "Unpinned", updatedAt: 1500, entries: oldEntries },
			];
		});
		flush();
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "save", threadId: "t-pin" });
		await allDelivered();
		clearSavedThreads(true);
		expect(snapshot(agent).threads.map((t) => t.id)).toEqual(["t-pin"]);
		expect(snapshot(agent).activeThreadId).toBe("t-pin");
		await persistCurrentThread();
		startNewThread();
		await allDelivered();
		expect(savedPayloads).toEqual([]);

		// (a2) In-flight peer save reload on pinned active `t-pin` -> clearSavedThreads(true) MUST NOT cancel threadLoadSeq!
		loadMode = "defer";
		resolveLoad = null;
		setAgent((s) => {
			s.activeThreadId = "t-pin";
			s.entries = oldEntries.map((e, i) => ({ ...e, id: i + 20 }));
			s.threads = [
				{ id: "t-pin", title: "Pinned Q1", updatedAt: 2000, pinned: true, entries: oldEntries },
				{ id: "t-drop", title: "Unpinned", updatedAt: 1500, entries: oldEntries },
			];
		});
		flush();
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "save", threadId: "t-pin" });
		for (let i = 0; i < 1000 && !resolveLoad; i++) await new Promise((r) => setTimeout(r, 5));
		clearSavedThreads(true);
		resolveLoad!({ id: "t-pin", title: "Pinned Q1", updatedAt: 4000, createdAt: 1000, pinned: true, entries: tab2Entries });
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBe("t-pin");
		expect(snapshot(agent).entries.some((e) => e.text === "Pinned A2 from Tab 2")).toBe(true);

		// (d) Freshly peer-synced `peerSyncedCleanThreadId` stays clean across clearSavedThreads(true) -> zero redundant ping-pong save!
		clearSavedThreads(true);
		startNewThread();
		await allDelivered();
		expect(savedPayloads).toEqual([]);

		// (b) Lazy-loading pinned `t-pin` -> clearSavedThreads(true) MUST NOT cancel lazy-load or leave `t-pin` blank!
		loadMode = "defer";
		resolveLoad = null;
		setAgent((s) => {
			s.activeThreadId = null;
			s.entries = [];
			s.threads = [
				{ id: "t-pin", title: "Pinned Q1", updatedAt: 2000, pinned: true, entryCount: 4, entries: [] },
				{ id: "t-drop", title: "Unpinned", updatedAt: 1500, entries: oldEntries },
			];
		});
		flush();
		switchThread("t-pin");
		for (let i = 0; i < 1000 && !resolveLoad; i++) await new Promise((r) => setTimeout(r, 5));
		clearSavedThreads(true);
		expect(snapshot(agent).activeThreadId).toBe("t-pin");
		resolveLoad!({ id: "t-pin", title: "Pinned Q1", updatedAt: 4000, createdAt: 1000, pinned: true, entries: tab2Entries });
		await allDelivered();
		expect(snapshot(agent).entries.some((e) => e.text === "Pinned A2 from Tab 2")).toBe(true);

		// (c) Peer unpinned & cleared `t-pin` (`peerClearPending = true`) -> local clearSavedThreads(true) MUST reconcile against SQLite and evict `t-pin` instead of resurrecting it!
		deferList = true;
		resolveList = null;
		listItems = []; // SQLite already unpinned + cleared `t-pin`!
		setAgent((s) => {
			s.activeThreadId = "t-pin";
			s.entries = oldEntries.map((e, i) => ({ ...e, id: i + 50 }));
			s.threads = [
				{ id: "t-pin", title: "Pinned Q1", updatedAt: 2000, pinned: true, entries: oldEntries },
				{ id: "t-drop", title: "Unpinned", updatedAt: 1500, entries: oldEntries },
			];
		});
		flush();
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "clear" });
		for (let i = 0; i < 1000 && !resolveList; i++) await new Promise((r) => setTimeout(r, 5));
		const stalePreClearList = resolveList!;
		clearSavedThreads(true);
		// Immediate persist before post-clear reconciliation MUST be blocked (peerClearPending still true!)
		await persistCurrentThread();
		expect(savedPayloads).toEqual([]);
		await allDelivered();
		stalePreClearList([]);
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBeNull();
		expect(snapshot(agent).entries).toEqual([]);
		expect(snapshot(agent).threads).toEqual([]);
		expect(savedPayloads).toEqual([]);
	});

	test("[C3-P5-02][REQ-13][STATE-05][STATE-10][CTR-06] migrateWorkspaceThreadsKey resolves peerClearPending and re-dispatches orphaned lazy/peer active-thread loads", async () => {
		const wsOld = makeWorkspace({ root: "/ws-c3p502-old" });
		setState((s) => {
			s.workspace = wsOld;
		});
		const oldEntries = [
			{ role: "user" as const, text: "Old Q1" },
			{ role: "agent" as const, text: "Old A1" },
		];
		const freshEntries = [
			{ role: "user" as const, text: "Migrated Q1" },
			{ role: "agent" as const, text: "Migrated A1 fresh" },
		];
		const savedPayloads: any[] = [];
		const listByRoot = new Map<string, any[]>();
		let deferOldList = false;
		let deferOldLoad = false;
		let resolveOldList: ((items: any[]) => void) | null = null;
		let resolveOldLoad: ((rec: any) => void) | null = null;
		rpcHandler = (method, args) => {
			const root = String(args.at(-1) ?? "");
			if (method === "agentThreadsList") {
				if (deferOldList && root === wsOld.root) {
					deferOldList = false;
					return new Promise((res) => {
						resolveOldList = res;
					});
				}
				return listByRoot.get(root) ?? [];
			}
			if (method === "agentThreadLoad") {
				const id = String(args[0]);
				const loadRoot = String(args[1] ?? "");
				if (deferOldLoad && loadRoot === wsOld.root) {
					deferOldLoad = false;
					return new Promise((res) => {
						resolveOldLoad = res;
					});
				}
				return { id, title: "Migrated Q1", updatedAt: 5000, createdAt: 1000, pinned: id === "t-pin", entries: freshEntries };
			}
			if (method === "agentThreadSave") {
				savedPayloads.push(args[0]);
				return null;
			}
			if (method === "agent" && args[0] === "ask") {
				return { sessionID: "ses-p502", outcome: "succeeded", text: "Migrated reply", tokens: { input: 5, output: 5 } };
			}
			return null;
		};

		syncWorkspaceThreads(canonical(wsOld.root), wsOld.root);
		await allDelivered();

		// (a) Peer `clear` in flight on old workspace -> Save Workspace As migrates key -> MUST clear peerClearPending, evict unpinned thread, and let surviving pinned thread continue under its own ID!
		const wsNew1 = "/ws-c3p502-new-1.ssl-workspace";
		listByRoot.set(wsNew1, [{ id: "t-pin", title: "Pinned", updatedAt: 4000, createdAt: 1000, pinned: true, entryCount: 2 }]);
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.2" };
			s.activeThreadId = "t-unpinned";
			s.entries = oldEntries.map((e, i) => ({ ...e, id: i + 1 }));
			s.threads = [
				{ id: "t-pin", title: "Pinned", updatedAt: 4000, pinned: true, entries: oldEntries },
				{ id: "t-unpinned", title: "Old Q1", updatedAt: 2000, entries: oldEntries },
			];
		});
		flush();
		deferOldList = true;
		resolveOldList = null;
		activeSocket!.push("agentThreadsChanged", { workspaceId: wsOld.root, action: "clear" });
		for (let i = 0; i < 1000 && !resolveOldList; i++) await new Promise((r) => setTimeout(r, 5));

		migrateWorkspaceThreadsKey(canonical(wsNew1), wsNew1);
		await allDelivered();
		resolveOldList!([]);
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBeNull();
		expect(snapshot(agent).entries).toEqual([]);
		expect(snapshot(agent).threads.map((t) => t.id)).toEqual(["t-pin"]);

		// Continuing pinned `t-pin` after migration MUST NOT be blocked by a leaked `peerClearPending = true`!
		switchThread("t-pin");
		await allDelivered();
		const replyAfterMigrate = await ask("Continue pinned after Save Workspace As", { channel: "chat", keep: true });
		expect(replyAfterMigrate?.outcome).toBe("succeeded");
		expect(snapshot(agent).activeThreadId).toBe("t-pin");
		expect(savedPayloads.at(-1)?.id).toBe("t-pin");

		// (b) In-flight `switchThread("t1")` lazy-load when `migrateWorkspaceThreadsKey` runs -> MUST re-dispatch against migrated DB and populate entries!
		syncWorkspaceThreads(canonical(wsOld.root), wsOld.root, true);
		await allDelivered();
		const wsNew2 = "/ws-c3p502-new-2.ssl-workspace";
		listByRoot.set(wsNew2, [{ id: "t1", title: "Migrated Q1", updatedAt: 5000, createdAt: 1000, entryCount: 2 }]);
		setAgent((s) => {
			s.activeThreadId = null;
			s.entries = [];
			s.threads = [{ id: "t1", title: "Migrated Q1", updatedAt: 3000, entryCount: 2, entries: [] }];
		});
		flush();
		deferOldLoad = true;
		resolveOldLoad = null;
		switchThread("t1");
		for (let i = 0; i < 1000 && !resolveOldLoad; i++) await new Promise((r) => setTimeout(r, 5));

		migrateWorkspaceThreadsKey(canonical(wsNew2), wsNew2);
		for (let i = 0; i < 40 && !snapshot(agent).entries.some((e) => e.text === "Migrated A1 fresh"); i++) {
			await allDelivered();
		}
		resolveOldLoad!({ id: "t1", title: "Stale Old", updatedAt: 1000, createdAt: 1000, entries: oldEntries });
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBe("t1");
		expect(snapshot(agent).entries.some((e) => e.text === "Migrated A1 fresh")).toBe(true);

		// (c) In-flight peer `save` reload when `migrateWorkspaceThreadsKey` runs -> MUST re-dispatch against migrated DB and clear peerStaleActiveThreadId!
		syncWorkspaceThreads(canonical(wsOld.root), wsOld.root, true);
		await allDelivered();
		const wsNew3 = "/ws-c3p502-new-3.ssl-workspace";
		listByRoot.set(wsOld.root, [{ id: "t1", title: "Old Q1", updatedAt: 2000, createdAt: 1000, entryCount: 2 }]);
		listByRoot.set(wsNew3, [{ id: "t1", title: "Migrated Q1", updatedAt: 5000, createdAt: 1000, entryCount: 2 }]);
		setAgent((s) => {
			s.activeThreadId = "t1";
			s.entries = oldEntries.map((e, i) => ({ ...e, id: i + 40 }));
			s.threads = [{ id: "t1", title: "Old Q1", updatedAt: 2000, entries: oldEntries }];
		});
		flush();
		deferOldLoad = true;
		resolveOldLoad = null;
		activeSocket!.push("agentThreadsChanged", { workspaceId: wsOld.root, action: "save", threadId: "t1" });
		for (let i = 0; i < 1000 && !resolveOldLoad; i++) await new Promise((r) => setTimeout(r, 5));

		migrateWorkspaceThreadsKey(canonical(wsNew3), wsNew3);
		for (let i = 0; i < 40 && !snapshot(agent).entries.some((e) => e.text === "Migrated A1 fresh"); i++) {
			await allDelivered();
		}
		resolveOldLoad!({ id: "t1", title: "Stale Old", updatedAt: 1000, createdAt: 1000, entries: oldEntries });
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBe("t1");
		expect(snapshot(agent).entries.some((e) => e.text === "Migrated A1 fresh")).toBe(true);
	});

	test("[C3-P5-03][REQ-13][REQ-18][STATE-05][CTR-06] deleteThread prunes deleted thread even if automation or chat starts mid-RPC, and stale pre-clear pinThread cannot block peer clear", async () => {
		const ws = makeWorkspace({ root: "/ws-c3p503" });
		setState((s) => {
			s.workspace = ws;
		});
		const oldEntries = [
			{ role: "user" as const, text: "Del Q1" },
			{ role: "agent" as const, text: "Del A1" },
		];
		let resolveDelete: ((ok: boolean) => void) | null = null;
		let resolveAsk: ((val: any) => void) | null = null;
		let resolvePin: ((ok: boolean) => void) | null = null;
		let resolveClearList: ((items: any[]) => void) | null = null;
		let deferClearList = false;
		const savedPayloads: any[] = [];
		rpcHandler = (method, args) => {
			if (method === "agentThreadsList") {
				if (deferClearList) {
					deferClearList = false;
					return new Promise((res) => {
						resolveClearList = res;
					});
				}
				return [];
			}
			if (method === "agentThreadDelete") {
				return new Promise<boolean>((res) => {
					resolveDelete = res;
				});
			}
			if (method === "agentThreadPin") {
				return new Promise<boolean>((res) => {
					resolvePin = res;
				});
			}
			if (method === "agentThreadSave") {
				savedPayloads.push(args[0]);
				return null;
			}
			if (method === "agent" && args[0] === "ask") {
				return new Promise((res) => {
					resolveAsk = res;
				});
			}
			return null;
		};

		syncWorkspaceThreads(canonical(ws.root), ws.root);
		await allDelivered();

		// (a) Automation turn starts while `agentThreadDelete("t1")` is awaiting -> delete MUST still prune `t1`, clear entries, and prevent resurrection!
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.2" };
			s.activeThreadId = "t1";
			s.entries = oldEntries.map((e, i) => ({ ...e, id: i + 1 }));
			s.threads = [{ id: "t1", title: "Del Q1", updatedAt: 2000, entries: oldEntries }];
		});
		flush();
		resolveDelete = null;
		resolveAsk = null;
		const delAutoPromise = deleteThread("t1");
		for (let i = 0; i < 1000 && !resolveDelete; i++) await new Promise((r) => setTimeout(r, 5));
		const autoPromise = ask("Tidy step mid-delete", { channel: "automation" });
		for (let i = 0; i < 1000 && !resolveAsk; i++) await new Promise((r) => setTimeout(r, 5));
		resolveDelete!(true);
		expect(await delAutoPromise).toBe(true);
		expect(snapshot(agent).threads).toEqual([]);
		expect(snapshot(agent).activeThreadId).toBeNull();
		expect(snapshot(agent).entries).toEqual([]);
		resolveAsk!({ sessionID: "ses-p503-auto", outcome: "succeeded", text: "ok" });
		await autoPromise;
		startNewThread();
		await allDelivered();
		expect(savedPayloads).toEqual([]);

		// (b) Interactive chat turn starts while `agentThreadDelete("t1")` is awaiting -> delete MUST prune `t1` and detach activeThreadId so finishing saves to a new ID without resurrecting `t1`!
		setAgent((s) => {
			s.activeThreadId = "t1";
			s.entries = oldEntries.map((e, i) => ({ ...e, id: i + 20 }));
			s.threads = [{ id: "t1", title: "Del Q1", updatedAt: 2000, entries: oldEntries }];
		});
		flush();
		resolveDelete = null;
		resolveAsk = null;
		const delChatPromise = deleteThread("t1");
		for (let i = 0; i < 1000 && !resolveDelete; i++) await new Promise((r) => setTimeout(r, 5));
		const chatPromise = ask("Concurrent chat mid-delete", { channel: "chat", keep: true });
		for (let i = 0; i < 1000 && !resolveAsk; i++) await new Promise((r) => setTimeout(r, 5));
		resolveDelete!(true);
		expect(await delChatPromise).toBe(true);
		expect(snapshot(agent).threads.some((t) => t.id === "t1")).toBe(false);
		expect(snapshot(agent).activeThreadId).toBeNull();
		expect(snapshot(agent).entries.some((e) => e.text === "Concurrent chat mid-delete")).toBe(true);
		resolveAsk!({ sessionID: "ses-p503-chat", outcome: "succeeded", text: "Fresh chat answer", tokens: { input: 5, output: 5 } });
		await chatPromise;
		expect(savedPayloads.length).toBe(1);
		expect(savedPayloads[0]?.id).not.toBe("t1");
		expect(snapshot(agent).activeThreadId).toBe(savedPayloads[0]?.id);

		// (c) Stale pre-clear `pinThread("t-clear", true)` resolving AFTER peer `action: "clear"` must NOT add `t-clear` to `locallyMutatedThreads` or block eviction!
		setAgent((s) => {
			s.activeThreadId = "t-clear";
			s.entries = oldEntries.map((e, i) => ({ ...e, id: i + 50 }));
			s.threads = [{ id: "t-clear", title: "Del Q1", updatedAt: 2000, entries: oldEntries }];
		});
		flush();
		resolvePin = null;
		resolveClearList = null;
		const pinPromise = pinThread("t-clear", true);
		for (let i = 0; i < 1000 && !resolvePin; i++) await new Promise((r) => setTimeout(r, 5));
		deferClearList = true;
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "clear" });
		for (let i = 0; i < 1000 && !resolveClearList; i++) await new Promise((r) => setTimeout(r, 5));
		resolvePin!(true);
		expect(await pinPromise).toBe(false);
		resolveClearList!([]);
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBeNull();
		expect(snapshot(agent).entries).toEqual([]);
		expect(snapshot(agent).threads).toEqual([]);
	});

	test("[C3-P6-01][REQ-13][STATE-05][STATE-10] migrateWorkspaceThreadsKey never hijacks blank New/Clear canvas and evicts pre-migration deleted threads", async () => {
		const wsOld = makeWorkspace({ root: "/ws-c3p601-old" });
		setState((s) => {
			s.workspace = wsOld;
		});
		const savedEntries = [
			{ role: "user" as const, text: "Historical Q1" },
			{ role: "agent" as const, text: "Historical A1" },
		];
		const listByRoot = new Map<string, any[]>();
		let resolveDelete: ((ok: boolean) => void) | null = null;
		let deferNewList = false;
		let resolveNewList: ((items: any[]) => void) | null = null;
		const savedPayloads: any[] = [];
		rpcHandler = (method, args) => {
			const root = String(args.at(-1) ?? "");
			if (method === "agentThreadsList") {
				if (deferNewList && root !== wsOld.root) {
					deferNewList = false;
					return new Promise((res) => {
						resolveNewList = res;
					});
				}
				return listByRoot.get(root) ?? [];
			}
			if (method === "agentThreadLoad") {
				return { id: String(args[0]), title: "Historical Q1", updatedAt: 2000, createdAt: 1000, entries: savedEntries };
			}
			if (method === "agentThreadDelete") {
				return new Promise<boolean>((res) => {
					resolveDelete = res;
				});
			}
			if (method === "agentThreadSave") {
				savedPayloads.push(args[0]);
				return null;
			}
			return null;
		};

		// (a) Single-tab `startNewThread()` followed by `Save Workspace As…` MUST keep canvas blank (never auto-restore `t1`!).
		const wsNew1 = "/ws-c3p601-new-1.ssl-workspace";
		listByRoot.set(wsOld.root, [{ id: "t1", title: "Historical Q1", updatedAt: 2000, createdAt: 1000, entryCount: 2 }]);
		listByRoot.set(wsNew1, [{ id: "t1", title: "Historical Q1", updatedAt: 2000, createdAt: 1000, entryCount: 2 }]);
		syncWorkspaceThreads(canonical(wsOld.root), wsOld.root, true);
		for (let i = 0; i < 500 && snapshot(agent).activeThreadId !== "t1"; i++) await new Promise((r) => setTimeout(r, 10));
		expect(snapshot(agent).activeThreadId).toBe("t1");
		startNewThread();
		expect(snapshot(agent).activeThreadId).toBeNull();
		expect(snapshot(agent).entries).toEqual([]);

		migrateWorkspaceThreadsKey(canonical(wsNew1), wsNew1);
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBeNull();
		expect(snapshot(agent).entries).toEqual([]);
		expect(snapshot(agent).threads.map((t) => t.id)).toEqual(["t1"]);

		// (b) Single-tab `clearEntries()` followed by `Save Workspace As…` MUST also keep canvas blank!
		const wsNew2 = "/ws-c3p601-new-2.ssl-workspace";
		listByRoot.set(wsNew2, [{ id: "t1", title: "Historical Q1", updatedAt: 2000, createdAt: 1000, entryCount: 2 }]);
		switchThread("t1");
		await allDelivered();
		clearEntries();
		expect(snapshot(agent).activeThreadId).toBeNull();
		expect(snapshot(agent).entries).toEqual([]);
		migrateWorkspaceThreadsKey(canonical(wsNew2), wsNew2);
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBeNull();
		expect(snapshot(agent).entries).toEqual([]);
		expect(snapshot(agent).threads.map((t) => t.id)).toEqual(["t1"]);

		// (c) `deleteThread("t1")` completed in SQLite right before `Save Workspace As…` -> migrated DB has `[]`, so `t1` MUST be evicted and never resurrected!
		syncWorkspaceThreads(canonical(wsOld.root), wsOld.root, true);
		for (let i = 0; i < 500 && snapshot(agent).activeThreadId !== "t1"; i++) await new Promise((r) => setTimeout(r, 10));
		await persistCurrentThread(); // also proves locallyMutatedThreads pre-migration doesn't resurrect deleted `t1`!
		savedPayloads.length = 0;

		const wsNew3 = "/ws-c3p601-new-3.ssl-workspace";
		listByRoot.set(wsNew3, []); // `t1` was already deleted before migration!
		resolveDelete = null;
		const delPromise = deleteThread("t1");
		for (let i = 0; i < 1000 && !resolveDelete; i++) await new Promise((r) => setTimeout(r, 5));

		deferNewList = true;
		resolveNewList = null;
		migrateWorkspaceThreadsKey(canonical(wsNew3), wsNew3);
		for (let i = 0; i < 1000 && !resolveNewList; i++) await new Promise((r) => setTimeout(r, 5));
		resolveDelete!(true);
		await delPromise;
		// Persist BEFORE migrated DB list resolves MUST be blocked (pending delete guard)
		await persistCurrentThread();
		expect(savedPayloads).toEqual([]);
		resolveNewList!([]);
		await allDelivered();
		expect(snapshot(agent).threads).toEqual([]);
		expect(snapshot(agent).activeThreadId).toBeNull();
		expect(snapshot(agent).entries).toEqual([]);
		await persistCurrentThread();
		expect(savedPayloads).toEqual([]);
	});

	test("[C3-P6-02][REQ-13][KNOB-07][CTR-06][STATE-05] persistCurrentThread omits pinned from SQLite save and lets peer unpin update local pinned state", async () => {
		const ws = makeWorkspace({ root: "/ws-c3p602" });
		setState((s) => {
			s.workspace = ws;
		});
		const entries1 = [
			{ role: "user" as const, text: "Pin Q1" },
			{ role: "agent" as const, text: "Pin A1" },
		];
		let deferList = false;
		let resolveList: ((items: any[]) => void) | null = null;
		let listData: any[] = [{ id: "t-pin", title: "Pin Q1", updatedAt: 2000, createdAt: 1000, pinned: true, entryCount: 2 }];
		const savedPayloads: any[] = [];
		rpcHandler = (method, args) => {
			if (method === "agentThreadsList") {
				if (deferList) {
					deferList = false;
					return new Promise((res) => {
						resolveList = res;
					});
				}
				return listData;
			}
			if (method === "agentThreadSave") {
				savedPayloads.push(args[0]);
				return null;
			}
			if (method === "agentThreadPin") return true;
			return null;
		};

		syncWorkspaceThreads(canonical(ws.root), ws.root);
		await allDelivered();

		// (a) `persistCurrentThread()` on a locally pinned thread MUST omit `pinned` from `backend.agentThreadSave` payload while preserving local `pinned: true`.
		setAgent((s) => {
			s.activeThreadId = "t-pin";
			s.entries = entries1.map((e, i) => ({ ...e, id: i + 1 }));
			s.threads = [{ id: "t-pin", title: "Pin Q1", updatedAt: 2000, pinned: true, entries: entries1 }];
		});
		flush();
		await persistCurrentThread();
		expect(savedPayloads.length).toBe(1);
		expect(savedPayloads[0]?.id).toBe("t-pin");
		expect("pinned" in savedPayloads[0]).toBe(false);
		expect(savedPayloads[0]?.pinned).toBeUndefined();
		expect(snapshot(agent).threads.find((t) => t.id === "t-pin")?.pinned).toBe(true);

		// (b) Peer Tab 2 unpins `t-pin` (`action: "pin"`), Tab 1 runs `persistCurrentThread()` BEFORE `agentThreadsList` resolves with `pinned: false` -> local `threads` MUST keep new entries AND apply `pinned: undefined`!
		deferList = true;
		resolveList = null;
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "pin", threadId: "t-pin" });
		for (let i = 0; i < 1000 && !resolveList; i++) await new Promise((r) => setTimeout(r, 5));
		setAgent((s) => {
			s.entries = [...s.entries, { id: 99, role: "user", text: "New local entry during peer unpin" }];
		});
		flush();
		await persistCurrentThread();
		expect(savedPayloads.at(-1)?.pinned).toBeUndefined();

		resolveList!([{ id: "t-pin", title: "Pin Q1", updatedAt: 2500, createdAt: 1000, pinned: false, entryCount: 2 }]);
		await allDelivered();
		const afterPeerUnpin = snapshot(agent).threads.find((t) => t.id === "t-pin");
		expect(afterPeerUnpin?.pinned).toBeUndefined();
		expect(afterPeerUnpin?.entries.some((e) => e.text === "New local entry during peer unpin")).toBe(true);

		// (c) Conversely, if Tab 1 runs `pinThread("t-pin", true)` while an older `agentThreadsList` (`pinned: false`) is in flight, Tab 1's local `pinned: true` is preserved!
		deferList = true;
		resolveList = null;
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "import" });
		for (let i = 0; i < 1000 && !resolveList; i++) await new Promise((r) => setTimeout(r, 5));
		expect(await pinThread("t-pin", true)).toBe(true);
		resolveList!([{ id: "t-pin", title: "Pin Q1", updatedAt: 2500, createdAt: 1000, pinned: false, entryCount: 2 }]);
		await allDelivered();
		expect(snapshot(agent).threads.find((t) => t.id === "t-pin")?.pinned).toBe(true);
	});

	test("[C3-P6-03][REQ-13][KNOB-07][STATE-05][CTR-06] clearSavedThreads(true) reconciles from SQLite whenever local pinThread or peer pin refresh raced the clear", async () => {
		const ws = makeWorkspace({ root: "/ws-c3p603" });
		setState((s) => {
			s.workspace = ws;
		});
		const entries1 = [
			{ role: "user" as const, text: "Race Q1" },
			{ role: "agent" as const, text: "Race A1" },
		];
		let resolvePin: ((ok: boolean) => void) | null = null;
		let deferNextList = false;
		let resolveDeferredList: ((items: any[]) => void) | null = null;
		let postClearList: any[] = [];
		const savedPayloads: any[] = [];
		rpcHandler = (method, args) => {
			if (method === "agentThreadsList") {
				if (deferNextList) {
					deferNextList = false;
					return new Promise((res) => {
						resolveDeferredList = res;
					});
				}
				return postClearList;
			}
			if (method === "agentThreadPin") {
				return new Promise<boolean>((res) => {
					resolvePin = res;
				});
			}
			if (method === "agentThreadsClear") return 1;
			if (method === "agentThreadSave") {
				savedPayloads.push(args[0]);
				return null;
			}
			return null;
		};

		syncWorkspaceThreads(canonical(ws.root), ws.root);
		await allDelivered();

		// (a) Local `pinThread("t-pin", false)` in flight on active pinned `t-pin` + `clearSavedThreads(true)` -> SQLite deletes `t-pin`; reconcile MUST evict `t-pin` with zero resurrection!
		postClearList = [];
		setAgent((s) => {
			s.activeThreadId = "t-pin";
			s.entries = entries1.map((e, i) => ({ ...e, id: i + 1 }));
			s.threads = [{ id: "t-pin", title: "Race Q1", updatedAt: 2000, pinned: true, entries: entries1 }];
		});
		flush();
		await persistCurrentThread(); // also in locallyMutatedThreads!
		savedPayloads.length = 0;

		resolvePin = null;
		const unpinPromise = pinThread("t-pin", false);
		for (let i = 0; i < 1000 && !resolvePin; i++) await new Promise((r) => setTimeout(r, 5));
		clearSavedThreads(true);
		// Immediate persist before post-clear list finishes MUST be blocked!
		await persistCurrentThread();
		expect(savedPayloads).toEqual([]);
		resolvePin!(true);
		expect(await unpinPromise).toBe(false);
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBeNull();
		expect(snapshot(agent).entries).toEqual([]);
		expect(snapshot(agent).threads).toEqual([]);
		expect(savedPayloads).toEqual([]);

		// (b) Local `pinThread("t-new-pin", true)` in flight on unpinned `t-new-pin` + `clearSavedThreads(true)` -> SQLite keeps `t-new-pin`; reconcile MUST restore `t-new-pin` (`pinned: true`)!
		postClearList = [{ id: "t-new-pin", title: "Race Q1", updatedAt: 2500, createdAt: 1000, pinned: true, entryCount: 2 }];
		setAgent((s) => {
			s.activeThreadId = null;
			s.entries = [];
			s.threads = [{ id: "t-new-pin", title: "Race Q1", updatedAt: 2000, entries: entries1 }];
		});
		flush();
		resolvePin = null;
		const pinNewPromise = pinThread("t-new-pin", true);
		for (let i = 0; i < 1000 && !resolvePin; i++) await new Promise((r) => setTimeout(r, 5));
		clearSavedThreads(true);
		resolvePin!(true);
		expect(await pinNewPromise).toBe(false);
		await allDelivered();
		expect(snapshot(agent).threads.map((t) => ({ id: t.id, pinned: t.pinned }))).toEqual([{ id: "t-new-pin", pinned: true }]);

		// (c) Sibling `action: "pin"` in flight (`peerRefreshInFlight === true`, `peerClearPending === false`) + `clearSavedThreads(true)` -> reconcile MUST evict peer-unpinned & deleted `t-peer-pin`!
		postClearList = [];
		setAgent((s) => {
			s.activeThreadId = "t-peer-pin";
			s.entries = entries1.map((e, i) => ({ ...e, id: i + 40 }));
			s.threads = [{ id: "t-peer-pin", title: "Race Q1", updatedAt: 2000, pinned: true, entries: entries1 }];
		});
		flush();
		deferNextList = true;
		resolveDeferredList = null;
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "pin", threadId: "t-peer-pin" });
		for (let i = 0; i < 1000 && !resolveDeferredList; i++) await new Promise((r) => setTimeout(r, 5));
		// Even if Tab 1 saved entries on `t-peer-pin` before clicking Clear unpinned:
		await persistCurrentThread();
		savedPayloads.length = 0;
		const stalePeerPinList = resolveDeferredList!;
		clearSavedThreads(true);
		await persistCurrentThread();
		expect(savedPayloads).toEqual([]);
		await allDelivered();
		stalePeerPinList([]);
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBeNull();
		expect(snapshot(agent).entries).toEqual([]);
		expect(snapshot(agent).threads).toEqual([]);
		expect(savedPayloads).toEqual([]);
	});

	test("[C3-P7-01][REQ-13][KNOB-07][STATE-05][STATE-10][CTR-06] stale pre-migration pinThread/deleteThread settlements cannot corrupt post-migration pending tokens", async () => {
		const ws1 = makeWorkspace({ root: "/ws-c3p701-1" });
		const ws2 = "/ws-c3p701-2.ssl-workspace";
		const ws3 = "/ws-c3p701-3.ssl-workspace";
		setState((s) => {
			s.workspace = ws1;
		});
		const entries1 = [
			{ role: "user" as const, text: "Epoch Q1" },
			{ role: "agent" as const, text: "Epoch A1" },
		];
		const pinResolvers: Array<(ok: boolean) => void> = [];
		const delResolvers: Array<(ok: boolean) => void> = [];
		const listByRoot = new Map<string, any[]>();
		let deferRoot: string | null = null;
		let resolveDeferredList: ((items: any[]) => void) | null = null;
		const savedPayloads: any[] = [];
		rpcHandler = (method, args) => {
			const root = String(args.at(-1) ?? "");
			if (method === "agentThreadsList") {
				if (deferRoot && root === deferRoot) {
					deferRoot = null;
					return new Promise((res) => {
						resolveDeferredList = res;
					});
				}
				return listByRoot.get(root) ?? [];
			}
			if (method === "agentThreadPin") {
				return new Promise<boolean>((res) => {
					pinResolvers.push(res);
				});
			}
			if (method === "agentThreadDelete") {
				return new Promise<boolean>((res) => {
					delResolvers.push(res);
				});
			}
			if (method === "agentThreadsClear") return 1;
			if (method === "agentThreadSave") {
				savedPayloads.push(args[0]);
				return null;
			}
			return null;
		};

		// (a) Pre-migration `pinThread("t1", false)` #1 settles AFTER post-migration `pinThread("t1", false)` #2 starts -> `clearSavedThreads(true)` on W2 MUST still reconcile and evict `t1`!
		listByRoot.set(ws1.root, [{ id: "t1", title: "Epoch Q1", updatedAt: 2000, createdAt: 1000, pinned: true, entryCount: 2 }]);
		listByRoot.set(ws2, [{ id: "t1", title: "Epoch Q1", updatedAt: 2000, createdAt: 1000, pinned: true, entryCount: 2 }]);
		syncWorkspaceThreads(canonical(ws1.root), ws1.root, true);
		await allDelivered();
		setAgent((s) => {
			s.activeThreadId = "t1";
			s.entries = entries1.map((e, i) => ({ ...e, id: i + 1 }));
			s.threads = [{ id: "t1", title: "Epoch Q1", updatedAt: 2000, pinned: true, entries: entries1 }];
		});
		flush();

		const oldPin = pinThread("t1", false);
		for (let i = 0; i < 1000 && pinResolvers.length < 1; i++) await new Promise((r) => setTimeout(r, 5));
		migrateWorkspaceThreadsKey(canonical(ws2), ws2);
		await allDelivered(); // post-migration list resolves with `[t1 (pinned: true)]`

		// Start post-migration unpin #2 on W2, THEN settle stale W1 unpin #1!
		const newPin = pinThread("t1", false);
		for (let i = 0; i < 1000 && pinResolvers.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
		pinResolvers[0]!(true);
		expect(await oldPin).toBe(false);

		// Now W2 clicks Clear unpinned -> post-clear SQLite list is `[]`; W2 MUST reconcile & evict `t1` with zero resurrection!
		listByRoot.set(ws2, []);
		clearSavedThreads(true);
		await persistCurrentThread();
		expect(savedPayloads).toEqual([]);
		pinResolvers[1]!(true);
		expect(await newPin).toBe(false);
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBeNull();
		expect(snapshot(agent).entries).toEqual([]);
		expect(snapshot(agent).threads).toEqual([]);
		expect(savedPayloads).toEqual([]);

		// (b) Pre-migration `deleteThread("t1")` #1 settles AFTER post-migration `deleteThread("t1")` #2 starts -> migration to W3 MUST still set `peerClearPending` and block resurrection!
		listByRoot.set(ws1.root, [{ id: "t1", title: "Epoch Q1", updatedAt: 2000, createdAt: 1000, entryCount: 2 }]);
		listByRoot.set(ws2, [{ id: "t1", title: "Epoch Q1", updatedAt: 2000, createdAt: 1000, entryCount: 2 }]);
		listByRoot.set(ws3, []);
		syncWorkspaceThreads(canonical(ws1.root), ws1.root, true);
		await allDelivered();
		setAgent((s) => {
			s.activeThreadId = "t1";
			s.entries = entries1.map((e, i) => ({ ...e, id: i + 30 }));
			s.threads = [{ id: "t1", title: "Epoch Q1", updatedAt: 2000, entries: entries1 }];
		});
		flush();

		const oldDel = deleteThread("t1");
		for (let i = 0; i < 1000 && delResolvers.length < 1; i++) await new Promise((r) => setTimeout(r, 5));
		migrateWorkspaceThreadsKey(canonical(ws2), ws2);
		await allDelivered();

		const newDel = deleteThread("t1");
		for (let i = 0; i < 1000 && delResolvers.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
		delResolvers[0]!(true);
		expect(await oldDel).toBe(false);

		deferRoot = ws3;
		resolveDeferredList = null;
		migrateWorkspaceThreadsKey(canonical(ws3), ws3);
		for (let i = 0; i < 1000 && !resolveDeferredList; i++) await new Promise((r) => setTimeout(r, 5));
		// Persist BEFORE W3 list resolves MUST be blocked because W2's delete token was NOT wiped by W1's settle!
		await persistCurrentThread();
		expect(savedPayloads).toEqual([]);
		delResolvers[1]!(true);
		await newDel;
		resolveDeferredList!([]);
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBeNull();
		expect(snapshot(agent).entries).toEqual([]);
		expect(snapshot(agent).threads).toEqual([]);
	});

	test("[C3-P7-02][REQ-13][KNOB-07][STATE-05][CTR-06] clearSavedThreads(true) reconciles after interleaved peer refresh and recovers peerClearPending on clear RPC rejection", async () => {
		const ws = makeWorkspace({ root: "/ws-c3p702" });
		setState((s) => {
			s.workspace = ws;
		});
		const entries1 = [
			{ role: "user" as const, text: "Clear Q1" },
			{ role: "agent" as const, text: "Clear A1" },
		];
		let resolvePin: ((ok: boolean) => void) | null = null;
		let resolveClear: ((n: number) => void) | null = null;
		let rejectClear: ((err: Error) => void) | null = null;
		let listData: any[] = [{ id: "t-pin", title: "Clear Q1", updatedAt: 2000, createdAt: 1000, pinned: true, entryCount: 2 }];
		const savedPayloads: any[] = [];
		rpcHandler = (method, args) => {
			if (method === "agentThreadsList") return listData;
			if (method === "agentThreadPin") {
				return new Promise<boolean>((res) => {
					resolvePin = res;
				});
			}
			if (method === "agentThreadsClear") {
				return new Promise<number>((res, rej) => {
					resolveClear = res;
					rejectClear = rej;
				});
			}
			if (method === "agentThreadSave") {
				savedPayloads.push(args[0]);
				return null;
			}
			if (method === "agent" && args[0] === "ask") {
				return { sessionID: "ses-p702", outcome: "succeeded", text: "Post-recovery answer", tokens: { input: 5, output: 5 } };
			}
			return null;
		};

		syncWorkspaceThreads(canonical(ws.root), ws.root);
		await allDelivered();

		// (a) Interleaved peer refresh resolves with pre-clear `[t-pin]` WHILE `agentThreadsClear(true)` is still in flight -> `peerClearPending` MUST stay set and post-clear reconcile MUST evict `t-pin`!
		listData = [{ id: "t-pin", title: "Clear Q1", updatedAt: 2000, createdAt: 1000, pinned: true, entryCount: 2 }];
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.2" };
			s.activeThreadId = "t-pin";
			s.entries = entries1.map((e, i) => ({ ...e, id: i + 1 }));
			s.threads = [{ id: "t-pin", title: "Clear Q1", updatedAt: 2000, pinned: true, entries: entries1 }];
		});
		flush();

		resolvePin = null;
		resolveClear = null;
		const unpinP = pinThread("t-pin", false);
		for (let i = 0; i < 1000 && !resolvePin; i++) await new Promise((r) => setTimeout(r, 5));
		clearSavedThreads(true);
		for (let i = 0; i < 1000 && !resolveClear; i++) await new Promise((r) => setTimeout(r, 5));

		// Sibling event triggers `agentThreadsList` BEFORE `agentThreadsClear(true)` settles, returning pre-clear `[t-pin]`:
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "pin", threadId: "t-pin" });
		await allDelivered();
		// `peerClearPending` MUST still block `persistCurrentThread()` while clear RPC is in flight!
		await persistCurrentThread();
		expect(savedPayloads).toEqual([]);

		// Now `agentThreadsClear(true)` finishes (post-clear SQLite list is `[]`):
		listData = [];
		resolvePin!(true);
		await unpinP;
		resolveClear!(1);
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBeNull();
		expect(snapshot(agent).entries).toEqual([]);
		expect(snapshot(agent).threads).toEqual([]);
		expect(savedPayloads).toEqual([]);

		// (b) Rejected `agentThreadsClear(true)` MUST still reconcile in `.finally()` and clear `peerClearPending` so surviving `t-pin` is not permanently stuck!
		listData = [{ id: "t-pin", title: "Clear Q1", updatedAt: 2000, createdAt: 1000, pinned: true, entryCount: 2 }];
		setAgent((s) => {
			s.activeThreadId = "t-pin";
			s.entries = entries1.map((e, i) => ({ ...e, id: i + 30 }));
			s.threads = [{ id: "t-pin", title: "Clear Q1", updatedAt: 2000, pinned: true, entries: entries1 }];
		});
		flush();
		resolvePin = null;
		rejectClear = null;
		const pinP2 = pinThread("t-pin", false);
		for (let i = 0; i < 1000 && !resolvePin; i++) await new Promise((r) => setTimeout(r, 5));
		clearSavedThreads(true);
		for (let i = 0; i < 1000 && !rejectClear; i++) await new Promise((r) => setTimeout(r, 5));
		rejectClear!(new Error("SQLITE_BUSY transient failure"));
		resolvePin!(false);
		await pinP2;
		await allDelivered();

		// `peerClearPending` MUST be cleared now -> `ask()` continues and saves under `id: "t-pin"` (NOT forked)!
		const reply = await ask("Follow-up after failed clear", { channel: "chat", keep: true });
		expect(reply?.outcome).toBe("succeeded");
		expect(snapshot(agent).activeThreadId).toBe("t-pin");
		expect(savedPayloads.at(-1)?.id).toBe("t-pin");
	});

	test("[C3-P7-03][REQ-13][REQ-04][STATE-05][STATE-10][CTR-06] migrateWorkspaceThreadsKey detaches busy interactive chat turn when pending delete/pin sets peerClearPending", async () => {
		const wsOld = makeWorkspace({ root: "/ws-c3p703-old" });
		const wsNew1 = "/ws-c3p703-new-1.ssl-workspace";
		const wsNew2 = "/ws-c3p703-new-2.ssl-workspace";
		setState((s) => {
			s.workspace = wsOld;
		});
		const oldEntries = [
			{ role: "user" as const, text: "Chat Q1" },
			{ role: "agent" as const, text: "Chat A1" },
		];
		let resolveDelete: ((ok: boolean) => void) | null = null;
		let resolvePin: ((ok: boolean) => void) | null = null;
		let resolveAsk: ((val: any) => void) | null = null;
		let resolveNewList: ((items: any[]) => void) | null = null;
		const savedPayloads: any[] = [];
		rpcHandler = (method, args) => {
			const root = String(args.at(-1) ?? "");
			if (method === "agentThreadsList") {
				if (root === wsNew1 || root === wsNew2) {
					return new Promise((res) => {
						resolveNewList = res;
					});
				}
				return [];
			}
			if (method === "agentThreadDelete") {
				return new Promise<boolean>((res) => {
					resolveDelete = res;
				});
			}
			if (method === "agentThreadPin") {
				return new Promise<boolean>((res) => {
					resolvePin = res;
				});
			}
			if (method === "agentThreadSave") {
				savedPayloads.push(args[0]);
				return null;
			}
			if (method === "agent" && args[0] === "ask") {
				return new Promise((res) => {
					resolveAsk = res;
				});
			}
			return null;
		};

		// (a) Active chat `ask("Q2")` + in-flight `deleteThread("t1")` + `migrateWorkspaceThreadsKey(wsNew1)` -> MUST detach `activeThreadId = null`, save reply under fresh `thr_*`, and keep entries on screen after `[]` resolves!
		syncWorkspaceThreads(canonical(wsOld.root), wsOld.root, true);
		await allDelivered();
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.2" };
			s.activeThreadId = "t1";
			s.entries = oldEntries.map((e, i) => ({ ...e, id: i + 1 }));
			s.threads = [{ id: "t1", title: "Chat Q1", updatedAt: 2000, entries: oldEntries }];
		});
		flush();
		resolveDelete = null;
		resolveAsk = null;
		resolveNewList = null;
		const delP = deleteThread("t1");
		for (let i = 0; i < 1000 && !resolveDelete; i++) await new Promise((r) => setTimeout(r, 5));
		const chatP1 = ask("Busy Q2 during delete+migrate", { channel: "chat", keep: true });
		for (let i = 0; i < 1000 && !resolveAsk; i++) await new Promise((r) => setTimeout(r, 5));

		migrateWorkspaceThreadsKey(canonical(wsNew1), wsNew1);
		// Synchronous detach BEFORE list resolves!
		expect(snapshot(agent).activeThreadId).toBeNull();
		for (let i = 0; i < 1000 && !resolveNewList; i++) await new Promise((r) => setTimeout(r, 5));
		resolveDelete!(true);
		await delP;

		// Finish chat turn BEFORE migrated DB list resolves!
		resolveAsk!({ sessionID: "ses-p703-1", outcome: "succeeded", text: "Completed A2 reply", tokens: { input: 5, output: 5 } });
		await chatP1;
		const savedId1 = snapshot(agent).activeThreadId;
		expect(savedId1).toBeTruthy();
		expect(savedId1).not.toBe("t1");
		expect(savedPayloads.at(-1)?.id).toBe(savedId1);
		expect(savedPayloads.at(-1)?.entries.some((e: any) => e.text === "Completed A2 reply")).toBe(true);

		// Migrated DB list resolves with `[]` -> MUST keep `savedId1` and `Completed A2 reply` intact!
		resolveNewList!([]);
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBe(savedId1);
		expect(snapshot(agent).entries.some((e) => e.text === "Completed A2 reply")).toBe(true);
		expect(snapshot(agent).threads.some((t) => t.id === savedId1)).toBe(true);

		// (b) Active chat `ask("Q3")` + in-flight `pinThread("t2", true)` + `migrateWorkspaceThreadsKey(wsNew2)` -> reply MUST be persisted and kept on screen when `[t1, t2]` resolves!
		syncWorkspaceThreads(canonical(wsOld.root), wsOld.root, true);
		await allDelivered();
		setAgent((s) => {
			s.activeThreadId = "t1";
			s.entries = oldEntries.map((e, i) => ({ ...e, id: i + 40 }));
			s.threads = [
				{ id: "t1", title: "Chat Q1", updatedAt: 2000, entries: oldEntries },
				{ id: "t2", title: "Other", updatedAt: 1500, entries: oldEntries },
			];
		});
		flush();
		resolvePin = null;
		resolveAsk = null;
		resolveNewList = null;
		const chatP2 = ask("Busy Q3 during pin+migrate", { channel: "chat", keep: true });
		for (let i = 0; i < 1000 && !resolveAsk; i++) await new Promise((r) => setTimeout(r, 5));
		const pinP = pinThread("t2", true);
		for (let i = 0; i < 1000 && !resolvePin; i++) await new Promise((r) => setTimeout(r, 5));

		migrateWorkspaceThreadsKey(canonical(wsNew2), wsNew2);
		expect(snapshot(agent).activeThreadId).toBeNull();
		for (let i = 0; i < 1000 && !resolveNewList; i++) await new Promise((r) => setTimeout(r, 5));
		resolvePin!(true);
		await pinP;

		const beforeCount = savedPayloads.length;
		resolveAsk!({ sessionID: "ses-p703-2", outcome: "succeeded", text: "Completed A3 reply", tokens: { input: 5, output: 5 } });
		await chatP2;
		expect(savedPayloads.length).toBe(beforeCount + 1);
		const savedId2 = savedPayloads.at(-1)?.id;
		expect(savedPayloads.at(-1)?.entries.some((e: any) => e.text === "Completed A3 reply")).toBe(true);

		resolveNewList!([
			{ id: "t1", title: "Chat Q1", updatedAt: 2000, createdAt: 1000, entryCount: 2 },
			{ id: "t2", title: "Other", updatedAt: 1500, createdAt: 1000, pinned: true, entryCount: 2 },
		]);
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBe(savedId2);
		expect(snapshot(agent).entries.some((e) => e.text === "Completed A3 reply")).toBe(true);
		expect(snapshot(agent).threads.some((t) => t.id === savedId2)).toBe(true);
	});

	test("[C3-P8-01][REQ-13][REQ-04][STATE-05][CTR-06] in-flight deleteThread guards persistCurrentThread, switchThread, and fast ask against SQLite resurrection and UI wipe", async () => {
		const ws = makeWorkspace({ root: "/ws-c3p801" });
		setState((s) => {
			s.workspace = ws;
		});
		const entries1 = [
			{ role: "user" as const, text: "Delete Guard Q1" },
			{ role: "agent" as const, text: "Delete Guard A1" },
		];
		const entries2 = [
			{ role: "user" as const, text: "Other Q2" },
			{ role: "agent" as const, text: "Other A2" },
		];
		let resolveDelete: ((ok: boolean) => void) | null = null;
		let rejectDelete: ((err: Error) => void) | null = null;
		const savedPayloads: any[] = [];
		rpcHandler = (method, args) => {
			if (method === "agentThreadsList") return [];
			if (method === "agentThreadDelete") {
				return new Promise<boolean>((res, rej) => {
					resolveDelete = res;
					rejectDelete = rej;
				});
			}
			if (method === "agentThreadPin") return true;
			if (method === "agentThreadSave") {
				savedPayloads.push(args[0]);
				return null;
			}
			if (method === "agent" && args[0] === "ask") {
				return { sessionID: "ses-p801-fast", outcome: "succeeded", text: "Fast reply before delete resolves", tokens: { input: 4, output: 4 } };
			}
			return null;
		};

		syncWorkspaceThreads(canonical(ws.root), ws.root);
		await allDelivered();

		// (a) `deleteThread("t1")` in flight + `switchThread("t2")` / `startNewThread()` / `persistCurrentThread()` before delete resolves -> ZERO resurrection save for `t1`, and switching back to `t1` is ignored!
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.2" };
			s.activeThreadId = "t1";
			s.entries = entries1.map((e, i) => ({ ...e, id: i + 1 }));
			s.threads = [
				{ id: "t1", title: "Delete Guard Q1", updatedAt: 2000, entries: entries1 },
				{ id: "t2", title: "Other Q2", updatedAt: 1500, entries: entries2 },
			];
		});
		flush();
		resolveDelete = null;
		const delP1 = deleteThread("t1");
		for (let i = 0; i < 1000 && !resolveDelete; i++) await new Promise((r) => setTimeout(r, 5));

		await persistCurrentThread();
		expect(savedPayloads).toEqual([]);
		switchThread("t2");
		expect(savedPayloads).toEqual([]);
		expect(snapshot(agent).activeThreadId).toBe("t2");
		// Attempting to switch back onto `t1` or pin `t1` while its delete RPC is in flight MUST be ignored!
		switchThread("t1");
		expect(snapshot(agent).activeThreadId).toBe("t2");
		expect(await pinThread("t1", true)).toBe(false);
		expect(snapshot(agent).threads.find((t) => t.id === "t1")?.pinned).toBeUndefined();
		resolveDelete!(true);
		expect(await delP1).toBe(true);
		expect(snapshot(agent).threads.map((t) => t.id)).toEqual(["t2"]);

		// (b) `deleteThread("t1")` in flight + fast `ask("Fast Q2")` settles BEFORE `deleteThread("t1")` resolves -> detaches onto fresh `thr_*`, never saves `t1`, and delete resolution never wipes the new reply!
		setAgent((s) => {
			s.activeThreadId = "t1";
			s.entries = entries1.map((e, i) => ({ ...e, id: i + 20 }));
			s.threads = [{ id: "t1", title: "Delete Guard Q1", updatedAt: 2000, entries: entries1 }];
		});
		flush();
		savedPayloads.length = 0;
		resolveDelete = null;
		const delP2 = deleteThread("t1");
		for (let i = 0; i < 1000 && !resolveDelete; i++) await new Promise((r) => setTimeout(r, 5));

		const fastReply = await ask("Fast Q2 during delete", { channel: "chat", keep: true });
		expect(fastReply?.outcome).toBe("succeeded");
		const freshId = snapshot(agent).activeThreadId;
		expect(freshId).toBeTruthy();
		expect(freshId).not.toBe("t1");
		expect(savedPayloads.map((p) => p.id)).toEqual([freshId]);

		resolveDelete!(true);
		expect(await delP2).toBe(true);
		expect(snapshot(agent).activeThreadId).toBe(freshId);
		expect(snapshot(agent).entries.some((e) => e.text === "Fast reply before delete resolves")).toBe(true);

		// (c) If `deleteThread("t-fail")` rejects, `finally` removes its token so `persistCurrentThread()` and `switchThread("t-fail")` work normally again!
		setAgent((s) => {
			s.activeThreadId = "t-fail";
			s.entries = entries1.map((e, i) => ({ ...e, id: i + 40 }));
			s.threads = [
				{ id: "t-fail", title: "Delete Guard Q1", updatedAt: 2000, entries: entries1 },
				{ id: "t2", title: "Other Q2", updatedAt: 1500, entries: entries2 },
			];
		});
		flush();
		savedPayloads.length = 0;
		rejectDelete = null;
		const delFailP = deleteThread("t-fail");
		for (let i = 0; i < 1000 && !rejectDelete; i++) await new Promise((r) => setTimeout(r, 5));
		rejectDelete!(new Error("transient sqlite error"));
		expect(await delFailP).toBe(false);
		await persistCurrentThread();
		expect(savedPayloads.map((p) => p.id)).toEqual(["t-fail"]);
		switchThread("t2");
		switchThread("t-fail");
		expect(snapshot(agent).activeThreadId).toBe("t-fail");
	});

	test("[C3-P8-02][REQ-13][KNOB-07][STATE-05][CTR-06] overlapping peer pin during unguarded clearSavedThreads(true) arms peerClearPending & detaches busy chat, and retention prune evicts ghost activeThreadId", async () => {
		const ws = makeWorkspace({ root: "/ws-c3p802" });
		setState((s) => {
			s.workspace = ws;
		});
		const entries1 = [
			{ role: "user" as const, text: "Peer Clear Race Q1" },
			{ role: "agent" as const, text: "Peer Clear Race A1" },
		];
		let resolveClear: ((n: number) => void) | null = null;
		let deferNextList = false;
		let resolveList: ((items: any[]) => void) | null = null;
		let listItems: any[] = [];
		let resolveAsk: ((val: any) => void) | null = null;
		const savedPayloads: any[] = [];
		rpcHandler = (method, args) => {
			if (method === "agentThreadsList") {
				if (deferNextList) {
					deferNextList = false;
					return new Promise((res) => {
						resolveList = res;
					});
				}
				return listItems;
			}
			if (method === "agentThreadsClear") {
				return new Promise<number>((res) => {
					resolveClear = res;
				});
			}
			if (method === "agentThreadSave") {
				savedPayloads.push(args[0]);
				return null;
			}
			if (method === "agent" && args[0] === "ask") {
				return new Promise((res) => {
					resolveAsk = res;
				});
			}
			return null;
		};

		syncWorkspaceThreads(canonical(ws.root), ws.root);
		await allDelivered();

		// (a) `clearSavedThreads(true)` with NO local pin in flight (`needPostClearReconcile === false`) + peer `action: "pin"` arriving while clear is in flight!
		listItems = [{ id: "t-pin", title: "Peer Clear Race Q1", updatedAt: 2000, createdAt: 1000, pinned: false, entryCount: 2 }];
		setAgent((s) => {
			s.status = { state: "ready", version: "2.3.2" };
			s.activeThreadId = "t-pin";
			s.entries = entries1.map((e, i) => ({ ...e, id: i + 1 }));
			s.threads = [{ id: "t-pin", title: "Peer Clear Race Q1", updatedAt: 2000, pinned: true, entries: entries1 }];
		});
		flush();

		resolveClear = null;
		clearSavedThreads(true);
		for (let i = 0; i < 1000 && !resolveClear; i++) await new Promise((r) => setTimeout(r, 5));

		// Tab 2's unpin event arrives WHILE `agentThreadsClear(true)` is still awaiting:
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "pin", threadId: "t-pin" });
		await allDelivered();
		// MUST be guarded during clear RPC:
		await persistCurrentThread();
		expect(savedPayloads).toEqual([]);

		// Now `agentThreadsClear(true)` finishes -> defer `finishClear()`'s post-clear reconcile list!
		deferNextList = true;
		resolveList = null;
		resolveClear!(1);
		for (let i = 0; i < 1000 && !resolveList; i++) await new Promise((r) => setTimeout(r, 5));
		// MUST STILL be guarded while `finishClear()`'s post-clear list is in flight:
		await persistCurrentThread();
		expect(savedPayloads).toEqual([]);

		resolveList!([]);
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBeNull();
		expect(snapshot(agent).entries).toEqual([]);
		expect(snapshot(agent).threads).toEqual([]);
		expect(savedPayloads).toEqual([]);

		// (b) Same race with a concurrent busy interactive chat `ask()` started AFTER `clearSavedThreads(true)` before peer `action: "pin"` arrives -> MUST detach synchronously & save under fresh `thr_*`!
		listItems = [{ id: "t-pin", title: "Peer Clear Race Q1", updatedAt: 2000, createdAt: 1000, pinned: false, entryCount: 2 }];
		setAgent((s) => {
			s.activeThreadId = "t-pin";
			s.entries = entries1.map((e, i) => ({ ...e, id: i + 20 }));
			s.threads = [{ id: "t-pin", title: "Peer Clear Race Q1", updatedAt: 2000, pinned: true, entries: entries1 }];
		});
		flush();
		resolveClear = null;
		resolveAsk = null;
		clearSavedThreads(true);
		for (let i = 0; i < 1000 && !resolveClear; i++) await new Promise((r) => setTimeout(r, 5));
		const chatP = ask("Busy chat after clear before peer pin", { channel: "chat", keep: true });
		for (let i = 0; i < 1000 && !resolveAsk; i++) await new Promise((r) => setTimeout(r, 5));

		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "pin", threadId: "t-pin" });
		// Synchronous detach!
		expect(snapshot(agent).activeThreadId).toBeNull();
		resolveAsk!({ sessionID: "ses-p802", outcome: "succeeded", text: "Busy reply preserved", tokens: { input: 4, output: 4 } });
		await chatP;
		const freshChatId = snapshot(agent).activeThreadId;
		expect(freshChatId).toBeTruthy();
		expect(freshChatId).not.toBe("t-pin");
		expect(savedPayloads.at(-1)?.id).toBe(freshChatId);

		listItems = [];
		resolveClear!(1);
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBe(freshChatId);
		expect(snapshot(agent).entries.some((e) => e.text === "Busy reply preserved")).toBe(true);
		expect(snapshot(agent).threads.some((t) => t.id === freshChatId)).toBe(true);

		// (c) Retention/TTL/budget pruning on peer `action: "save"` omits idle unpinned `t-pruned` -> MUST evict `activeThreadId` and `entries` so `startNewThread()` never resurrects `t-pruned`!
		savedPayloads.length = 0;
		listItems = [{ id: "t-newer", title: "Newer", updatedAt: 5000, createdAt: 4000, entryCount: 2 }];
		setAgent((s) => {
			s.activeThreadId = "t-pruned";
			s.entries = entries1.map((e, i) => ({ ...e, id: i + 50 }));
			s.threads = [{ id: "t-pruned", title: "Peer Clear Race Q1", updatedAt: 1000, entries: entries1 }];
		});
		flush();
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "save", threadId: "t-newer" });
		await allDelivered();
		expect(snapshot(agent).activeThreadId).toBeNull();
		expect(snapshot(agent).entries).toEqual([]);
		expect(snapshot(agent).threads.map((t) => t.id)).toEqual(["t-newer"]);
		startNewThread();
		await allDelivered();
		expect(savedPayloads).toEqual([]);
	});

	test("[C3-P8-03][REQ-13][KNOB-07][STATE-05] late agentThreadLoad in switchThread and reloadActiveThreadFromPeer preserves newer local pinThread state", async () => {
		const ws = makeWorkspace({ root: "/ws-c3p803" });
		setState((s) => {
			s.workspace = ws;
		});
		const oldEntries = [
			{ role: "user" as const, text: "Pin Race Q1" },
			{ role: "agent" as const, text: "Pin Race A1" },
		];
		const updatedEntries = [
			...oldEntries,
			{ role: "user" as const, text: "Pin Race Q2 from Tab 2" },
			{ role: "agent" as const, text: "Pin Race A2 from Tab 2" },
		];
		let resolveLoad: ((rec: any) => void) | null = null;
		let listData: any[] = [{ id: "t1", title: "Pin Race Q1", updatedAt: 3000, createdAt: 1000, entryCount: 4 }];
		rpcHandler = (method, args) => {
			if (method === "agentThreadsList") return listData;
			if (method === "agentThreadLoad" && args[0] === "t1") {
				return new Promise((res) => {
					resolveLoad = res;
				});
			}
			if (method === "agentThreadPin") return true;
			if (method === "agentThreadsClear") return 0;
			return null;
		};

		syncWorkspaceThreads(canonical(ws.root), ws.root);
		await allDelivered();

		// (a) Deferred `switchThread("t1")` load + `await pinThread("t1", true)` resolves first + late load resolves with `pinned: false` -> `pinned: true` MUST survive, and `clearSavedThreads(true)` preserves `t1`!
		setAgent((s) => {
			s.activeThreadId = null;
			s.entries = [];
			s.threads = [{ id: "t1", title: "Pin Race Q1", updatedAt: 2000, entryCount: 2, entries: [] }];
		});
		flush();
		resolveLoad = null;
		switchThread("t1");
		for (let i = 0; i < 1000 && !resolveLoad; i++) await new Promise((r) => setTimeout(r, 5));
		expect(await pinThread("t1", true)).toBe(true);
		expect(snapshot(agent).threads.find((t) => t.id === "t1")?.pinned).toBe(true);

		resolveLoad!({ id: "t1", title: "Pin Race Q1", updatedAt: 2000, createdAt: 1000, pinned: false, entries: oldEntries });
		await allDelivered();
		expect(snapshot(agent).entries.some((e) => e.text === "Pin Race A1")).toBe(true);
		expect(snapshot(agent).threads.find((t) => t.id === "t1")?.pinned).toBe(true);

		clearSavedThreads(true);
		expect(snapshot(agent).activeThreadId).toBe("t1");
		expect(snapshot(agent).threads.map((t) => t.id)).toEqual(["t1"]);

		// (b) Deferred peer-save `reloadActiveThreadFromPeer("t1")` + `await pinThread("t1", true)` resolves first + late load resolves with `pinned: false` -> `pinned: true` preserved!
		setAgent((s) => {
			s.activeThreadId = "t1";
			s.entries = oldEntries.map((e, i) => ({ ...e, id: i + 10 }));
			s.threads = [{ id: "t1", title: "Pin Race Q1", updatedAt: 2000, entries: oldEntries }];
		});
		flush();
		resolveLoad = null;
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "save", threadId: "t1" });
		for (let i = 0; i < 1000 && !resolveLoad; i++) await new Promise((r) => setTimeout(r, 5));
		expect(await pinThread("t1", true)).toBe(true);
		resolveLoad!({ id: "t1", title: "Pin Race Q1", updatedAt: 3000, createdAt: 1000, pinned: false, entries: updatedEntries });
		await allDelivered();
		expect(snapshot(agent).entries.some((e) => e.text === "Pin Race A2 from Tab 2")).toBe(true);
		expect(snapshot(agent).threads.find((t) => t.id === "t1")?.pinned).toBe(true);

		// Symmetric unpin case: `await pinThread("t1", false)` resolves first + late load resolves with `pinned: true` -> unpinned (`undefined`) preserved!
		resolveLoad = null;
		activeSocket!.push("agentThreadsChanged", { workspaceId: ws.root, action: "save", threadId: "t1" });
		for (let i = 0; i < 1000 && !resolveLoad; i++) await new Promise((r) => setTimeout(r, 5));
		expect(await pinThread("t1", false)).toBe(true);
		resolveLoad!({ id: "t1", title: "Pin Race Q1", updatedAt: 4000, createdAt: 1000, pinned: true, entries: updatedEntries });
		await allDelivered();
		expect(snapshot(agent).threads.find((t) => t.id === "t1")?.pinned).toBeUndefined();
	});

	test("[C3-P9-01][REQ-13][STATE-05][STATE-10][CTR-06] Tab 1 active conversation and chatSession survive peer save + Save Workspace As migration cleanly when old-key [] arrives post-migration", async () => {
		const wsOld = makeWorkspace({ root: "/ws-c3p901-old" });
		const wsNew = "/ws-c3p901-old/Proj.ssl-workspace";
		setState((s) => {
			s.workspace = wsOld;
		});
		const entries1 = [
			{ role: "user" as const, text: "Tab 1 Q1" },
			{ role: "agent" as const, text: "Tab 1 A1" },
		];
		let resolveOldPeerList: ((items: any[]) => void) | null = null;
		let deferOldList = false;
		rpcHandler = (method, args) => {
			const root = String(args.at(-1) ?? "");
			if (method === "agentThreadsList") {
				if (deferOldList && root === wsOld.root) {
					deferOldList = false;
					return new Promise((res) => {
						resolveOldPeerList = res;
					});
				}
				if (root === wsNew) {
					return [
						{ id: "t1", title: "Tab 1 Q1", updatedAt: 2000, createdAt: 1000, entryCount: 2 },
						{ id: "t2", title: "Tab 2 Q1", updatedAt: 3000, createdAt: 1500, entryCount: 2 },
					];
				}
				return [{ id: "t1", title: "Tab 1 Q1", updatedAt: 2000, createdAt: 1000, entryCount: 2 }];
			}
			return null;
		};

		syncWorkspaceThreads(canonical(wsOld.root), wsOld.root);
		await allDelivered();
		setAgent((s) => {
			s.activeThreadId = "t1";
			s.chatSession = "ses-tab1-keep";
			s.entries = entries1.map((e, i) => ({ ...e, id: i + 1 }));
			s.threads = [{ id: "t1", title: "Tab 1 Q1", updatedAt: 2000, entries: entries1 }];
		});
		flush();

		// Tab 2 flushes t2 before Save Workspace As -> Tab 1 starts agentThreadsList(wsOld.root),
		// then atomic Save Workspace As emits workspaceChanged (migrateWorkspaceThreadsKey) BEFORE stale [] arrives for wsOld.root!
		deferOldList = true;
		resolveOldPeerList = null;
		activeSocket!.push("agentThreadsChanged", { workspaceId: wsOld.root, action: "save", threadId: "t2" });
		for (let i = 0; i < 1000 && !resolveOldPeerList; i++) await new Promise((r) => setTimeout(r, 5));

		migrateWorkspaceThreadsKey(canonical(wsNew), wsNew);
		resolveOldPeerList!([]); // stale post-commit old-root reply arrives AFTER workspaceChanged -> opSync !== sync drops it!
		await allDelivered();

		expect(snapshot(agent).activeThreadId).toBe("t1");
		expect(snapshot(agent).chatSession).toBe("ses-tab1-keep");
		expect(snapshot(agent).entries.some((e) => e.text === "Tab 1 A1")).toBe(true);
		expect(snapshot(agent).threads.map((t) => t.id)).toContain("t1");
		expect(snapshot(agent).threads.map((t) => t.id)).toContain("t2");
	});
});

describe("ADR 0057 Agent View, Reasoning, Slash Commands, Approvals & 27-Theme AA", () => {
	test("[REQ-08] a command that is sent asks what the command says, and the conversation shows what was written", async () => {
		const { typedCommand } = await import("../src/view/agent/logic");
		expect(typedCommand("/ssl-review")).toEqual({ name: "ssl-review", args: "" });
		expect(typedCommand("/SSL-Review the dates,\nand the end")).toEqual({ name: "ssl-review", args: "the dates,\nand the end" });
		expect(typedCommand("/src/Lots/Expiry.ssl is wrong")).toBeNull();
		expect(typedCommand("Is a / b right?")).toBeNull();
		// The box is drawn by a browser only: what Send does with a command is held here in the source.
		const src = readFileSync(resolve(import.meta.dir, "../src/view/agent/Agent.tsx"), "utf8");
		const send = src.slice(src.indexOf("	const askNow = (next: Waiting) => {"), src.indexOf("	const pickModel ="));
		expect(send).toContain("command ? await applySlashCommand(command.item, command.args) : next.text");
		expect(send).toContain("askWith(next, asks)");
		expect(src).toContain("{ shown: next.text }");
		const asked: any[] = [];
		rpcHandler = (method, args) => {
			// As the backend names them: from the folder of the code on.
			// The first one was made a moment ago and is empty yet; a folder above the project is called as one of tests is.
			if (method === "catalogFiles") return ["Lots/Empty.ssl", "Lots/Expiry.ssl"];
			if (method === "read" && args[0] === "/test/ws-command/src/Lots/Empty.ssl") return { text: "\n", binary: false };
			if (method === "read" && args[0] === "/test/ws-command/src/Lots/Expiry.ssl") return { text: "/* EXPIRY - when a lot is over;\n:RETURN 1;\n", binary: false };
			if (method === "agent" && args[0] === "ask") return (asked.push([args[1]].flat()[0]), { sessionID: "s-cmd", outcome: "succeeded", text: "None." });
			return null;
		};
		// A snippet kept with the documents is in front, or a test: neither is an example of the project's code.
		const inFront = ["docs/knowledge/snippets/Kept.ssl", "src/Tests/ExpiryTest.ssl"].map((name) => canonical(`/test/ws-command/${name}`));
		const front = (path: string) => setState((s) => { s.groups = [{ tabs: [path], active: path } as any]; s.activeGroup = 0; });
		for (const path of inFront) documents.set(path, { path, model: createFakeModel("/* KEPT;\n:RETURN 2;\n", "ssl", makeUri("file", path)), savedVersion: 1 } as any);
		setState((s) => { s.workspace = makeWorkspace({ root: "/test/ws-command" }); });
		front(inFront[0]!);
		setAgent((s) => { s.status = { state: "ready", version: "2.6.7" } as any; s.models = [{ providerID: "ollama", id: "m", name: "M", local: true, tools: true, variants: [] }] as any; });
		flush();
		await askAbout("Follow it through.", false, false, { shown: "/ssl-review" });
		flush();
		expect(asked[0].text).toContain("Follow it through.");
		// The scripts there are go along: a model names others that nobody wrote.
		expect(asked[0].text).toContain("- src/Lots/Expiry.ssl");
		expect(asked[0].text).toContain("no code that was not asked for");
		// And how the project's own begin: what a new one is to look like.
		expect(asked[0].text).toContain("src/Lots/Expiry.ssl begins so:\n```ssl\n/* EXPIRY - when a lot is over;");
		const mine = snapshot(agent).entries.filter((e) => e.role === "user").at(-1)!;
		expect(mine.text).toStartWith("/ssl-review");
		expect(mine.text).not.toContain("Follow it through.");
		front(inFront[1]!);
		setAgent((s) => { s.chatSession = null; });
		flush();
		await askAbout("Write one like it.", false, false);
		expect(asked[1].text).toContain("src/Lots/Expiry.ssl begins so:\n```ssl\n/* EXPIRY - when a lot is over;");
		for (const path of inFront) documents.delete(path);
		setState((s) => { s.groups = [{ tabs: [], active: null } as any]; });
	});

	test("[REQ-06][REQ-08] parseSlashDraft & matchingInstructionsForFile handle slash queries, args, and applyTo scoping", () => {
		expect(parseSlashDraft("/")).toEqual({ query: "", commandSlug: "", args: "" });
		expect(parseSlashDraft("/rev")).toEqual({ query: "rev", commandSlug: "rev", args: "" });
		expect(parseSlashDraft("/Review-SSL src/Due.ssl check guards")).toEqual({
			query: "review-ssl",
			commandSlug: "Review-SSL",
			args: "src/Due.ssl check guards",
		});
		expect(parseSlashDraft("not a slash")).toBeNull();
		expect(parseSlashDraft("/review\nsecond line")).toBeNull();
		expect(parseSlashDraft("/bad!cmd")).toBeNull();

		const instructions = [
			{ id: "1", name: "AGENTS.md", path: "/ws/AGENTS.md", relPath: "AGENTS.md", scope: "workspace" as const, kind: "agents-md" as const, source: "opencode" as const, lines: 10, size: 100 },
			{ id: "2", name: "SSL Rules", path: "/ws/.opencode/rules/ssl.md", relPath: ".opencode/rules/ssl.md", scope: "workspace" as const, kind: "rule" as const, source: "opencode" as const, applyTo: "**/*.ssl", lines: 8, size: 80 },
			{ id: "3", name: "Docs Rules", path: "/ws/.opencode/rules/docs.md", relPath: ".opencode/rules/docs.md", scope: "workspace" as const, kind: "rule" as const, source: "opencode" as const, applyTo: "docs/**/*.md", lines: 5, size: 50 },
		];
		expect(matchingInstructionsForFile(instructions, "scripts/DueDates.ssl").map((i) => i.name)).toEqual(["SSL Rules"]);
		expect(matchingInstructionsForFile(instructions, "docs/specs/Release.md").map((i) => i.name)).toEqual(["Docs Rules"]);
		expect(matchingInstructionsForFile(instructions, "README.txt")).toEqual([]);
		expect(matchingInstructionsForFile(instructions, "")).toEqual([]);
	});

	test("[REQ-02][REQ-03][REQ-04][STATE-03] store handles reasoning deltas, permission/form approvals, shell allowAlways refusal, and chooseReasoningVariant", async () => {
		const calls: { method: string; args: unknown[] }[] = [];
		let savedPatch = null as Record<string, unknown> | null;
		let finishAsk: ((reply: AgentReply) => void) | null = null;
		rpcHandler = (method, args) => {
			calls.push({ method, args });
			if (method === "saveSettings") {
				savedPatch = args[1] as Record<string, unknown>;
				return { ...snapshot(state).settings, ...savedPatch };
			}
			if (method === "agent") {
				const op = args[0];
				const opArgs = (args[1] ?? []) as any[];
				if (op === "ask") {
					return new Promise<AgentReply>((resolve) => {
						finishAsk = resolve;
					});
				}
				if (op === "replyPermission") return { ok: true, decision: opArgs[0]?.decision };
				if (op === "replyForm") return { ok: true };
				if (op === "cancelForm") return true;
				if (op === "closeSession") return true;
			}
			return null;
		};

		setAgent((s) => {
			s.status = { state: "ready", version: "2.5.1", serverMode: "private" };
			s.entries = [];
			s.pendingPermissions = [];
			s.pendingForms = [];
			s.chatSession = "ses_old";
		});
		flush();

		// 1. chooseReasoningVariant saves User setting and drops chatSession
		await chooseReasoningVariant("high");
		flush();
		expect(savedPatch).toEqual({ agentReasoningVariant: "high" });
		expect(snapshot(agent).chatSession).toBeNull();

		// 2. Rogue permission.asked while NO turn is active is dropped cleanly
		activeSocket!.push("agent", {
			type: "permission.asked",
			data: { id: "rogue_1", sessionID: "ses_rogue", action: "shell", resource: "ls", allowAlways: false },
		});
		flush();
		expect(snapshot(agent).pendingPermissions.length).toBe(0);

		// 3. During an active interactive ask(), session binding routes reasoning deltas, permission & form prompts
		const askPromise = ask("Explain guards", { show: "Explain guards", variant: "high", permissionProfile: "interactive" });
		for (let i = 0; i < 1000 && !finishAsk; i++) await new Promise((r) => setTimeout(r, 5));
		activeSocket!.push("agent", { type: "session", data: { sessionID: "ses_live" } });
		activeSocket!.push("agent", {
			type: "permission.asked",
			data: {
				id: "req_sh_1",
				sessionID: "ses_live",
				action: "shell",
				resource: "ls",
				allowAlways: false,
			},
		});
		flush();
		expect(snapshot(agent).pendingPermissions.length).toBe(1);
		expect(snapshot(agent).pendingPermissions[0]!.allowAlways).toBe(false);
		await replyPermission("ses_live", "req_sh_1", "always");
		flush();
		const permRpc = calls.find((c) => c.method === "agent" && c.args[0] === "replyPermission");
		expect((permRpc?.args[1] as any[])?.[0]?.decision).toBe("once");
		expect(snapshot(agent).pendingPermissions.length).toBe(0);

		activeSocket!.push("agent", {
			type: "form.created",
			data: {
				id: "form_live_1",
				sessionID: "ses_live",
				title: "Choose environment",
				fields: [{ key: "env", title: "Env", type: "string" }],
			},
		});
		flush();
		expect(snapshot(agent).pendingForms.length).toBe(1);
		await replyForm("ses_live", "form_live_1", { env: "test" });
		flush();
		expect(snapshot(agent).pendingForms.length).toBe(0);

		activeSocket!.push("agent", {
			type: "form.created",
			data: { id: "form_live_2", sessionID: "ses_live", title: "Cancel me", fields: [] },
		});
		flush();
		expect(snapshot(agent).pendingForms.length).toBe(1);
		await cancelForm("ses_live", "form_live_2");
		flush();
		expect(snapshot(agent).pendingForms.length).toBe(0);

		// Stream reasoning delta + text delta and finish turn
		activeSocket!.push("agent", { type: "session.reasoning.delta", data: { sessionID: "ses_live", delta: "Step 1: checked guards." } });
		activeSocket!.push("agent", { type: "session.text.delta", data: { sessionID: "ses_live", delta: "Final reasoned reply." } });
		flush();
		finishAsk!({
			outcome: "succeeded",
			text: "Final reasoned reply.",
			reasoning: "Step 1: checked guards.",
			sessionID: "ses_live",
			tokens: { input: 20, output: 10 },
			cost: 0,
		});
		const res = await askPromise;
		flush();
		expect(res?.outcome).toBe("succeeded");
		const agentEntry = snapshot(agent).entries.find((e) => e.role === "agent" && e.text === "Final reasoned reply.");
		expect(agentEntry?.reasoning).toBe("Step 1: checked guards.");
	});

	test("[CTR-13] ADR 0057 new Agent, Customizations & Plan run surfaces meet 27-theme WCAG AA contrast & narrow CSS rules", () => {
		const styleCss = readFileSync(resolve(import.meta.dir, "../src/view/style.css"), "utf8");
		const planCss = readFileSync(resolve(import.meta.dir, "../src/view/plan/planCanvas.css"), "utf8");
		for (const sel of [
			".agent-fold",
			".agent-approval-card",
			".agent-slash-menu",
			".agent-slash-item",
			".cust-mode-btn",
			".cust-pick-chip",
			".cust-assets-box",
		]) {
			expect(styleCss).toContain(sel);
		}
		for (const sel of [".plan-test-run-pill", ".plan-test-run-bar", ".pa-test-script-acts"]) {
			expect(planCss).toContain(sel);
		}
		// Visual defect ratchets (V1, V4): narrow 720px wrapping on drawer actions & bounded context chips
		expect(styleCss).toMatch(/\.cust-drawer-acts\s*\{[^}]*flex-wrap:\s*wrap/);
		expect(styleCss).toMatch(/\.cust-mode-toggle\s*\{[^}]*flex-wrap:\s*wrap/);
		expect(styleCss).toMatch(/\.agent-ctx-chips\s*\{[^}]*max-height:/);
		expect(styleCss).toMatch(/\.agent-ctx-chips\s*\{[^}]*overflow-y:\s*auto/);
		const parseHex = (h: string): [number, number, number] => {
			const clean = h.replace("#", "");
			return [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)];
		};
		const blendHex = (fg: string, bg: string, pct: number) => {
			const [r1, g1, b1] = parseHex(fg);
			const [r2, g2, b2] = parseHex(bg);
			const p = pct / 100;
			const ch = (a: number, b: number) => Math.round(a * p + b * (1 - p)).toString(16).padStart(2, "0");
			return `#${ch(r1, r2)}${ch(g1, g2)}${ch(b1, b2)}`;
		};
		const themes = [
			...allOklchThemes().map((t) => ({ id: t.id, s: t.studio })),
			...([
				["studio-dark", darkTheme],
				["studio-light", lightTheme],
			] as const).map(([id, raw]) => {
				const c = (raw as any).colors as Record<string, string>;
				return {
					id,
					s: {
						sideBg: c["sideBar.background"],
						panelBg: c["panel.background"] ?? c["sideBar.background"],
						fg: c["foreground"] ?? c["editor.foreground"] ?? c["sideBar.foreground"],
						strongFg: c["tab.activeForeground"],
						muted: c["descriptionForeground"],
						accent: c["focusBorder"] ?? c["button.background"],
						selected: c["list.activeSelectionBackground"],
						ok: c["testing.iconPassed"],
						error: c["editorError.foreground"],
						warning: c["editorWarning.foreground"],
					},
				};
			}),
		];
		expect(themes.length).toBe(27);
		const failures: string[] = [];
		for (const { id, s } of themes) {
			// P3-11 + Pass 2 P3 polish: Check ALL actual style.css & planCanvas.css color-mix pairs across all 27 themes
			const pairs: [string, string, string][] = [
				[".agent-approval-card (fg on 8% warning/sideBg)", s.fg, blendHex(s.warning, s.sideBg, 8)],
				[".agent-form-card (fg on 8% accent/sideBg)", s.fg, blendHex(s.accent, s.sideBg, 8)],
				[".agent-form-desc (muted on 8% accent/sideBg)", s.muted, blendHex(s.accent, s.sideBg, 8)],
				[".agent-fold (muted on sideBg)", s.muted, s.sideBg],
				[".agent-pick, .agent-add (muted on sideBg)", s.muted, s.sideBg],
				[".agent-ctx-hint (strongFg on 14% warning/sideBg)", s.strongFg, blendHex(s.warning, s.sideBg, 14)],
				[".agent-slash-cmd (accent on panelBg)", s.accent, s.panelBg],
				[".agent-slash-item.active (strongFg on selected)", s.strongFg, s.selected],
				[".cust-pick-chip.active (strongFg on 16% accent/sideBg)", s.strongFg, blendHex(s.accent, s.sideBg, 16)],
				[".plan-test-run-pill.passed (strongFg on 16% ok/sideBg)", s.strongFg, blendHex(s.ok, s.sideBg, 16)],
				[".plan-test-run-pill.failed (strongFg on 16% error/sideBg)", s.strongFg, blendHex(s.error, s.sideBg, 16)],
				[".plan-test-run-pill.blocked (strongFg on 16% warning/sideBg)", s.strongFg, blendHex(s.warning, s.sideBg, 16)],
			];
			for (const [label, fg, bg] of pairs) {
				const ratio = contrast(fg, bg);
				if (ratio < TEXT) failures.push(`${id} :: ${label} = ${ratio.toFixed(2)}:1`);
			}
		}
		expect(failures).toEqual([]);
	});

	test("[P1-5][P2-8][REQ-03][REQ-07][REQ-08][STATE-09] peer settingsChanged resets chatSession on reasoningVariant/backgroundService, and Agent.tsx guards Hub skill dedup & slash workspace race", async () => {
		// P1-5: sibling-tab settingsChanged on agentReasoningVariant & agentUseBackgroundService resets chatSession
		let servedSettings = { ...snapshot(state).settings, agentReasoningVariant: "", agentUseBackgroundService: false };
		rpcHandler = (method) => {
			if (method === "settings") {
				return { effective: servedSettings, user: servedSettings, workspace: {}, folder: {}, folders: {} };
			}
			if (method === "agent") return true;
			return null;
		};
		setState((s) => {
			s.settings = { ...servedSettings };
		});
		setAgent((s) => {
			s.chatSession = "ses_peer_var";
		});
		flush();

		servedSettings = { ...servedSettings, agentReasoningVariant: "high" };
		activeSocket!.push("settingsChanged", {});
		await allDelivered();
		flush();
		expect(snapshot(agent).chatSession).toBeNull();

		setAgent((s) => {
			s.chatSession = "ses_peer_svc";
		});
		flush();
		servedSettings = { ...servedSettings, agentUseBackgroundService: true };
		activeSocket!.push("settingsChanged", {});
		await allDelivered();
		flush();
		expect(snapshot(agent).chatSession).toBeNull();

		// P2-8: Agent.tsx skips inline duplicate skill injection by name/id too, and re-checks sameWorkspaceSession after await activatePersona
		const agentSrc = readFileSync(resolve(import.meta.dir, "../src/view/agent/Agent.tsx"), "utf8");
		expect(agentSrc).toContain("runtimeSkillIds?.has(sk.name.toLowerCase())");
		expect(agentSrc).toContain("rtSkillIdSet.add(sk.name.toLowerCase())");
		const slashIdx = agentSrc.indexOf("const applySlashCommand");
		const slashBody = agentSrc.slice(slashIdx, slashIdx + 2400);
		expect(slashBody.match(/sameWorkspaceSession\(startKey, startRoot, startReset\)/g)?.length).toBeGreaterThanOrEqual(2);
	});

	test("[ADR-0058][REQ-11][REQ-14][REQ-09] Tidy fallback + baseline LSP, live Diagnostics chip injection, reviewProposedEdit SSL/DS check + non-sending Fix with Agent", async () => {
		const ws = makeWorkspace({ root: "/ws-adr58" });
		const sslPath = "/ws-adr58/src/Calc.ssl";
		const dsPath = "/ws-adr58/src/SampleQuery.ds";
		const original = ":PROCEDURE Calc;\n\t:RETURN 1;\n:ENDPROC;\n";
		const model = createFakeModel(original, "ssl", makeUri("file", sslPath));
		const dsModel = createFakeModel("SELECT * FROM ORDERS WHERE ORDNO = ?sOrdNo?;", "ssl", makeUri("file", dsPath));
		documents.set(canonical(sslPath), {
			path: sslPath,
			model: model as any,
			savedVersion: model.getAlternativeVersionId(),
			savedText: original,
			mtime: 1,
		});
		documents.set(canonical(dsPath), {
			path: dsPath,
			model: dsModel as any,
			savedVersion: dsModel.getAlternativeVersionId(),
			savedText: dsModel.getValue(),
			mtime: 1,
		});
		setState((s) => {
			s.workspace = ws;
			s.groups = [{ tabs: [canonical(sslPath), canonical(dsPath)], active: canonical(sslPath), preview: null }];
			s.activeGroup = 0;
		});
		setAgent((s) => {
			s.status = { state: "ready", version: "2.5.1" };
			s.models = [{ providerID: "ollama", id: "qwen3:14b", name: "Qwen3", local: true, tools: true, variants: [] }];
		});
		flush();

		const origAnalyze = session.analyze.bind(session);
		const analyzeNames: string[] = [];
		const askCalls: { prompt: string; opts: any }[] = [];
		session.analyze = (async (text: string, name = "text.ssl") => {
			analyzeNames.push(name);
			if (text.includes("BadCall(")) {
				return {
					diagnostics: [{ line: 2, severity: 1, code: "direct_procedure_call", message: "Direct call BadCall" }],
					symbols: [],
					timedOut: false,
				};
			}
			return {
				diagnostics: [{ line: 2, severity: 2, code: "unused_variable", message: "Unused local sTmp" }],
				symbols: [],
				timedOut: false,
			};
		}) as any;

		rpcHandler = (method, args) => {
			if (method === "read") throw new Error("ENOENT");
			if (method === "searchScan") return { hits: [], timedOut: false };
			if (method === "agent" && args[0] === "skills") return []; // Starter Pack NOT installed in opencode yet!
			if (method === "agent" && args[0] === "ask") {
				const raw = Array.isArray(args[1]) ? args[1][0] : args[1];
				const req = raw && typeof raw === "object" ? (raw as Record<string, any>) : { text: String(raw ?? "") };
				askCalls.push({ prompt: String(req.text ?? ""), opts: req });
				return { sessionID: "s-adr58", outcome: "succeeded", text: "```markdown\n# Tidy context\nMapped Calc.ssl.\n```" };
			}
			return null;
		};

		try {
			// 1. Tidy Step 1 runs cleanly without ssl-tidy-context installed in opencode, injecting fallback + baseline LSP diagnostics!
			startTidy();
			await runStep(0);
			flush();
			expect(askCalls.length).toBe(1);
			expect(askCalls[0]!.opts?.skills).toBeUndefined();
			expect(askCalls[0]!.prompt).toContain("BUILT-IN STARTER SKILL (ssl-tidy-context)");
			expect(askCalls[0]!.prompt).toContain("LIVE STARLIMS-LSP DIAGNOSTICS FOR src/Calc.ssl");
			expect(askCalls[0]!.prompt).toContain("unused_variable");
			closeReview();
			resetTidy();

			// 2. askAbout() injects live LSP errors/warnings (ignoring Info/Hint) with fix hints & sandbox profile framing
			publishFindings(model as any, "starlims-lsp", [
				{ line: 2, column: 2, endLine: 2, endColumn: 10, severity: 1, code: "direct_procedure_call", message: "Direct call Foo()" },
				{ line: 3, column: 1, endLine: 3, endColumn: 8, severity: 3, code: "info_only", message: "Should be skipped" },
			]);
			flush();
			await askAbout("Fix the errors in this file", false, false);
			flush();
			expect(askCalls.length).toBe(2);
			expect(askCalls[1]!.prompt).toContain("LIVE STARLIMS-LSP DIAGNOSTICS FOR src/Calc.ssl");
			expect(askCalls[1]!.prompt).toContain("direct_procedure_call");
			expect(askCalls[1]!.prompt).toContain("DoProc");
			expect(askCalls[1]!.prompt).not.toContain("info_only");
			expect(askCalls[1]!.prompt).toContain("You cannot read files in this session; answer from the documents above.");
			clearUriDiagnostics(model.uri.toString());

			// 3. reviewProposedEdit validates proposed SSL with starlims-lsp and provides non-sending Fix with Agent handoff!
			chooseHandler = (_p, buttons) => buttons[0] ?? null;
			await reviewProposedEdit("```ssl\n:PROCEDURE Calc;\n\tBadCall();\n:ENDPROC;\n```", sslPath);
			flush();
			const rev = currentReviewSync();
			expect(rev).not.toBeNull();
			const sslCheck = rev!.checks?.find((c) => c.label === "No SSL errors");
			expect(sslCheck?.ok).toBe(false);
			expect(sslCheck?.detail).toContain("Direct call BadCall");
			expect(rev!.note).toContain("DoProc");
			expect(typeof rev!.onFixWithAgent).toBe("function");

			const askCountBeforeFix = askCalls.length;
			rev!.onFixWithAgent!(rev!.proposed);
			flush();
			// Fix with Agent drafts only — NEVER auto-sends or spends tokens!
			expect(askCalls.length).toBe(askCountBeforeFix);
			closeReview();

			// 4. reviewProposedEdit on a .ds file passes the .ds filename to session.analyze (not hardcoded text.ssl)
			analyzeNames.length = 0;
			await reviewProposedEdit("```ssl\nSELECT * FROM ORDERS WHERE ORDNO = ?sOrdNo?;\n```", dsPath);
			flush();
			expect(analyzeNames).toContain("SampleQuery.ds");
			closeReview();

			// 5. DEF-3: Read-only folder review omits onFixWithAgent even when a unified diff patch ALSO fails,
			// and canShowFixWithAgent hides the button whenever isReadOnly becomes true reactively!
			setState((s) => {
				s.workspace = makeWorkspace({
					root: "/ws-adr58",
					folders: [
						{ path: "/ws-adr58", name: "Primary", primary: true },
						{ path: "/ws-adr58/src", name: "SrcRO", primary: false, readOnly: true },
					],
				});
			});
			flush();
			await reviewProposedEdit("```ssl\n:PROCEDURE Calc;\n\t:RETURN 2;\n:ENDPROC;\n```", sslPath);
			flush();
			const roRev = currentReviewSync();
			expect(roRev?.blocked).toContain("read-only");
			expect(roRev?.onFixWithAgent).toBeUndefined();
			closeReview();

			await reviewProposedEdit("```diff\n--- a/src/Calc.ssl\n+++ b/src/Calc.ssl\n@@ -99,1 +99,1 @@\n-MISSING\n+NEW\n```", sslPath);
			flush();
			const roDiffRev = currentReviewSync();
			expect(roDiffRev?.blocked).toBeTruthy();
			expect(roDiffRev?.onFixWithAgent).toBeUndefined();
			closeReview();

			const dummyFix = () => {};
			expect(canShowFixWithAgent({ checks: [{ label: "No SSL errors", ok: false }], onFixWithAgent: dummyFix }, false)).toBe(true);
			expect(canShowFixWithAgent({ checks: [{ label: "No SSL errors", ok: false }], onFixWithAgent: dummyFix }, true)).toBe(false);
			expect(canShowFixWithAgent({ compare: { left: "A", right: "B" }, checks: [{ label: "Err", ok: false }], onFixWithAgent: dummyFix }, false)).toBe(false);

			// 6. DEF-4: Hidden `.ssl-studio/*` and outside-workspace files NEVER leak diagnostics into Agent prompts;
			// allowed non-SSL workspace docs get "LIVE DIAGNOSTICS FOR ..." (never falsely labeled STARLIMS-LSP).
			setState((s) => {
				s.workspace = ws;
			});
			const hiddenSettingsPath = "/ws-adr58/.ssl-studio/settings.json";
			const outsidePath = "/outside-ws/Secret.ssl";
			const docMdPath = "/ws-adr58/docs/Spec.md";
			const hiddenModel = createFakeModel("{ bad json", "json", makeUri("file", hiddenSettingsPath));
			const outsideModel = createFakeModel(":PROCEDURE Sec;\n:ENDPROC;\n", "ssl", makeUri("file", outsidePath));
			const docMdModel = createFakeModel("# Spec\n", "markdown", makeUri("file", docMdPath));
			documents.set(canonical(hiddenSettingsPath), { path: hiddenSettingsPath, model: hiddenModel as any, savedVersion: 1, savedText: "{ bad json", mtime: 1 });
			documents.set(canonical(outsidePath), { path: outsidePath, model: outsideModel as any, savedVersion: 1, savedText: outsideModel.getValue(), mtime: 1 });
			documents.set(canonical(docMdPath), { path: docMdPath, model: docMdModel as any, savedVersion: 1, savedText: "# Spec\n", mtime: 1 });
			publishFindings(hiddenModel as any, "docs", [{ line: 1, column: 1, endLine: 1, endColumn: 5, severity: 1, code: "json", source: "docs", message: "SECRET_SETTINGS_ERROR" }]);
			publishFindings(outsideModel as any, "starlims-lsp", [{ line: 1, column: 1, endLine: 1, endColumn: 5, severity: 1, code: "missing_semicolon", source: "starlims-lsp", message: "OUTSIDE_SECRET_ERROR" }]);
			publishFindings(docMdModel as any, "docs", [{ line: 1, column: 1, endLine: 1, endColumn: 5, severity: 1, code: "table", source: "docs", message: "Overwide table cell" }]);

			try {
				setState((s) => {
					s.groups = [{ tabs: [canonical(hiddenSettingsPath)], active: canonical(hiddenSettingsPath), preview: null }];
				});
				flush();
				const beforeHidden = askCalls.length;
				await askAbout("Check settings", false, false);
				flush();
				expect(askCalls.length).toBe(beforeHidden + 1);
				expect(askCalls.at(-1)!.prompt).not.toContain("SECRET_SETTINGS_ERROR");

				setState((s) => {
					s.groups = [{ tabs: [canonical(outsidePath)], active: canonical(outsidePath), preview: null }];
				});
				flush();
				const beforeOutside = askCalls.length;
				await askAbout("Check outside", false, false);
				flush();
				expect(askCalls.length).toBe(beforeOutside + 1);
				expect(askCalls.at(-1)!.prompt).not.toContain("OUTSIDE_SECRET_ERROR");

				setState((s) => {
					s.groups = [{ tabs: [canonical(docMdPath)], active: canonical(docMdPath), preview: null }];
				});
				flush();
				const beforeMd = askCalls.length;
				await askAbout("Check spec doc", false, false);
				flush();
				expect(askCalls.length).toBe(beforeMd + 1);
				expect(askCalls.at(-1)!.prompt).toContain("LIVE DIAGNOSTICS FOR docs/Spec.md");
				expect(askCalls.at(-1)!.prompt).toContain("Overwide table cell");
				expect(askCalls.at(-1)!.prompt).not.toContain("STARLIMS-LSP");
			} finally {
				clearUriDiagnostics(hiddenModel.uri.toString());
				clearUriDiagnostics(outsideModel.uri.toString());
				clearUriDiagnostics(docMdModel.uri.toString());
			}
		} finally {
			clearUriDiagnostics(model.uri.toString());
			session.analyze = origAnalyze;
		}
	});
});

test("[REQ-08] the questions to start from go by what is in front", () => {
	expect(startersFor("/ws/src/A.ssl", false).join()).toContain("step by step");
	expect(startersFor(null, false)).toEqual(startersFor("/ws/src/A.ssl", false));
	const ticket = startersFor("/ws/docs/tickets/DEMO-7/DEMO-7.md", true);
	expect(ticket.join()).not.toContain("house style");
	expect(startersFor("/ws/docs/states.md", false)).not.toEqual(ticket);
});

test("[REQ-08] the project's own prompts come before the app's questions, each group under its heading (ADR 0026)", () => {
	const src = readSrc("src/view/agent/Agent.tsx");
	const start = src.slice(src.indexOf('<div class="agent-start">'));
	const places = ["Kept in this project</p>", "<For each={keptPrompts()}>", "Questions to start from</p>", "<For each={starters()}>"].map((part) => start.indexOf(part));
	expect(places.every((place) => place > 0)).toBe(true);
	expect(places).toEqual(places.toSorted((a, b) => a - b));
});

describe("the agent's changes beside the person's, step after step (ADR 0106, ADR 0107)", () => {
	const root = "/ws-beside";
	const at = (rel: string) => canonical(`${root}/${rel}`);
	/** Runs with these files on a made-up disk, and gives what the steps need: an edit of the agent's, what the person types, and what is there. */
	async function onDisk(init: Record<string, string>, run: (on: Awaited<ReturnType<typeof stepsOn>>) => Promise<void>) {
		const [choosing, { analyze }] = [chooseHandler, session];
		const { keepChanges, newTurn } = await import("../src/view/agent/editorTools");
		newTurn();
		const on = await stepsOn(new Map(Object.entries(init).map(([rel, text]) => [at(rel), text])));
		session.analyze = (async () => ({ diagnostics: [], symbols: [], timedOut: false })) as any;
		setState((s) => { s.workspace = makeWorkspace({ root }); s.groups = [{ tabs: [], active: null }] as any; s.activeGroup = 0; });
		flush();
		try {
			await run(on);
		} finally {
			keepChanges();
			flush();
			chooseHandler = choosing;
			session.analyze = analyze;
		}
	}
	async function stepsOn(files: Map<string, string>) {
		const { runEditorTool, undoChanges } = await import("../src/view/agent/editorTools");
		const { applyText, save } = await import("../src/view/state");
		rpcHandler = (method, args) => {
			const path = canonical(String(args[0]));
			if (method === "files") return [...files.keys()];
			if (method === "sizes") return Object.fromEntries((args[0] as string[]).filter((one) => files.has(canonical(one))).map((one) => [one, 1]));
			if (method === "read") {
				if (!files.has(path)) throw new Error("ENOENT");
				return { text: files.get(path), mtime: 1, binary: false };
			}
			if (method === "write") return (files.set(path, String(args[1])), { mtime: 1 });
			return null;
		};
		let asked = "";
		chooseHandler = ((prompt: string, answers: string[]) => ((asked = prompt), answers[0] ?? null)) as any;
		const call = async (name: "read" | "edit" | "create" | "search", args: Record<string, unknown>) => {
			const answer = await runEditorTool({ name, args });
			flush();
			return answer;
		};
		return {
			call,
			edit: async (rel: string, old_text: string, new_text: string) => call("edit", { path: rel, old_text, new_text }),
			typed: (rel: string, text: string) => (applyText(at(rel), text), flush()),
			saved: async (rel: string, text: string) => (applyText(at(rel), text), flush(), await save(at(rel)), flush()),
			undone: async () => ((asked = ""), await undoChanges(), flush(), { asked, said: snapshot(state).notices.at(-1)?.text }),
			disk: (rel: string) => files.get(at(rel)),
			now: (rel: string) => documents.get(at(rel))?.model.getValue(),
		};
	}
	const listed = async () => snapshot((await import("../src/view/agent/editorTools")).changes).list;
	const FIVE = "one\ntwo\nthree\nfour\nfive\n";

	test("[REQ-21] what the person has not saved is saved neither by a later edit of the agent nor by its undo", async () => {
		await onDisk({ "a.ssl": FIVE }, async ({ edit, typed, undone, disk, now }) => {
			await edit("a.ssl", "one", "ONE");
			typed("a.ssl", `ONE\ntwo\nthree\nfour\nfive\n:IF half typ\n`);
			expect((await edit("a.ssl", "two", "TWO")).text).toContain("not saved");
			// The one after that is no other case: the half line would have gone to the disk with it.
			expect((await edit("a.ssl", "three", "THREE")).text).toContain("not saved");
			expect(disk("a.ssl")).toBe(FIVE.replace("one", "ONE"));
			const { asked, said } = await undone();
			expect(asked).toBe("");
			expect(now("a.ssl")).toBe(`${FIVE}:IF half typ\n`);
			expect(disk("a.ssl")).not.toContain("half");
			expect(said).toContain("a.ssl is not saved: the file on the disk still has the agent's change.");
		});
	});

	test("[REQ-21] a line that the person saved stays when the agent takes its change back and the save lays it out anew", async () => {
		const formatRanges = (session as any).formatRangesAsDocument;
		const before = { formatOnSave: snapshot(state).settings.formatOnSave, lsp: snapshot(state).lsp };
		await onDisk({ "a.ssl": "a := 0;\nx:=1;\nb := 0;\n" }, async ({ edit, saved, undone, disk, now }) => {
			setState((s) => { s.settings.formatOnSave = true; s.lsp = { state: "running" } as any; });
			flush();
			(session as any).formatRangesAsDocument = async (model: any) =>
				model.getValue().split("\n").flatMap((line: string, i: number) => {
					const to = line.replace(/(\w):=(\S)/, "$1 := $2");
					return to === line ? [] : [{ range: new FakeRange(i + 1, 1, i + 1, line.length + 1), text: to }];
				});
			try {
				await edit("a.ssl", "x:=1;", "x := 2;");
				await saved("a.ssl", "a := 0;\nx := 2;\nb := 0;\nmine := 1;\n");
				await edit("a.ssl", "x := 2;", "x:=1;");
				expect(now("a.ssl")).toBe("a := 0;\nx := 1;\nb := 0;\nmine := 1;\n");
				expect(await listed()).toMatchObject([{ added: 1, removed: 1 }]);
				expect((await undone()).asked).toBe("");
				expect([now("a.ssl"), disk("a.ssl")]).toEqual(["a := 0;\nx:=1;\nb := 0;\nmine := 1;\n", "a := 0;\nx:=1;\nb := 0;\nmine := 1;\n"]);
			} finally {
				(session as any).formatRangesAsDocument = formatRanges;
				setState((s) => { s.settings.formatOnSave = before.formatOnSave; s.lsp = before.lsp as any; });
				flush();
			}
		});
	});

	test("[REQ-21] after a stash that took the person's lines too there is nothing to undo, and nothing of it comes back", async () => {
		for (const mine of [`ONE\ntwo\nthree\nfour\nfive\nmine\n`, `ONE\ntwo\nmine\nthree\nfour\nfive\n`])
			await onDisk({ "a.ssl": FIVE }, async ({ edit, saved, undone, now }) => {
				await edit("a.ssl", "one", "ONE");
				await saved("a.ssl", mine);
				// A line of its own right beside the person's.
				await edit("a.ssl", "mine", "mine\nits own");
				await edit("a.ssl", "four", "FOUR");
				await saved("a.ssl", FIVE);
				const { asked, said } = await undone();
				expect([asked, said, now("a.ssl")]).toEqual(["", "The agent's change is not in a.ssl any more, so there is nothing to undo.", FIVE]);
			});
	});

	/** With `format on save` on and the language server at work: `meanwhile` is what the person does while it is waited for. */
	async function laidOutOnSave(run: () => Promise<void>, meanwhile: () => void = () => {}) {
		const formatRanges = (session as any).formatRangesAsDocument;
		const before = { formatOnSave: snapshot(state).settings.formatOnSave, lsp: snapshot(state).lsp };
		setState((s) => { s.settings.formatOnSave = true; s.lsp = { state: "running" } as any; });
		flush();
		(session as any).formatRangesAsDocument = async (model: any) => {
			const edits = model.getValue().split("\n").flatMap((line: string, i: number) => {
				const to = line.replace(/(\w):=(\S)/, "$1 := $2");
				return to === line ? [] : [{ range: new FakeRange(i + 1, 1, i + 1, line.length + 1), text: to }];
			});
			meanwhile();
			return edits;
		};
		try {
			await run();
		} finally {
			(session as any).formatRangesAsDocument = formatRanges;
			setState((s) => { s.settings.formatOnSave = before.formatOnSave; s.lsp = before.lsp as any; });
			flush();
		}
	}

	test("[REQ-21] what is typed while the agent's change is being saved is not saved with it, nor taken for the agent's", async () => {
		await onDisk({ "a.ssl": FIVE }, async ({ edit, typed, undone, disk, now }) => {
			// Once while it is laid out, once while the disk is looked at.
			const types = () => typed("a.ssl", `${now("a.ssl")}:IF half typ\n`);
			let once = true;
			await laidOutOnSave(async () => {
				expect((await edit("a.ssl", "one", "ONE")).text).toContain("the user is typing in it");
			}, () => once && ((once = false), types()));
			expect([now("a.ssl"), disk("a.ssl")]).toEqual([`${FIVE.replace("one", "ONE")}:IF half typ\n`, FIVE]);
			expect(await listed()).toMatchObject([{ added: 1, removed: 1 }]);
			const { asked, said } = await undone();
			expect([asked, said, now("a.ssl"), disk("a.ssl")]).toEqual(["", "The agent's change is out of a.ssl, and what you typed there stays.", `${FIVE}:IF half typ\n`, FIVE]);
		});
		await onDisk({ "b.ssl": FIVE }, async ({ edit, typed, disk, now }) => {
			await edit("b.ssl", "one", "ONE");
			const other = rpcHandler;
			let reads = 0;
			rpcHandler = async (method, args) => {
				if (method === "read" && !reads++) await Promise.resolve(), typed("b.ssl", `${now("b.ssl")}half\n`);
				return other(method, args);
			};
			await edit("b.ssl", "two", "TWO");
			expect(reads).toBeGreaterThan(0);
			expect(disk("b.ssl")).toBe(FIVE.replace("one", "ONE"));
		});
	});

	test("[REQ-21] after a stash, or a change that was taken out by hand, the agent's next edit counts from what is there", async () => {
		await onDisk({ "a.ssl": FIVE }, async ({ edit, saved, undone, now }) => {
			await edit("a.ssl", "one", "ONE");
			await saved("a.ssl", `ONE\ntwo\nthree\nfour\nfive\nmine\n`);
			await edit("a.ssl", "two", "TWO");
			await saved("a.ssl", FIVE);
			await edit("a.ssl", "four", "FOUR");
			expect(await listed()).toMatchObject([{ added: 1, removed: 1 }]);
			const { asked } = await undone();
			expect([asked, now("a.ssl")]).toEqual(["", FIVE]);
		});
		await onDisk({ "a.ssl": FIVE }, async ({ edit, saved, undone, now }) => {
			await edit("a.ssl", "one", "ONE");
			await saved("a.ssl", "one\nmine 1\nmine 2\ntwo\nthree\nfour\nfive\n");
			await edit("a.ssl", "three", "THREE");
			expect(await listed()).toMatchObject([{ added: 1, removed: 1 }]);
			const { asked } = await undone();
			expect([asked, now("a.ssl")]).toEqual(["", "one\nmine 1\nmine 2\ntwo\nthree\nfour\nfive\n"]);
		});
	});

	test("[REQ-21] a line that the agent only moved is its change still, and what the disk has of it is said", async () => {
		await onDisk({ "a.ssl": FIVE }, async ({ edit, saved, typed, undone, now }) => {
			await edit("a.ssl", "one\ntwo\nthree\n", "three\n/* first;\none\ntwo\n");
			await saved("a.ssl", "three\none\ntwo\nfour\nfive\n");
			const { asked } = await undone();
			expect(asked).toContain("a.ssl was changed after the agent's edit.");
			expect(now("a.ssl")).toBe(FIVE);
			// Taken out by hand and not saved: the file has it still.
			await edit("a.ssl", "one", "ONE");
			typed("a.ssl", "one\nmine\ntwo\nthree\nfour\nfive\n");
			expect((await undone()).said).toBe("The agent's change is not in a.ssl any more, so there is nothing to undo. a.ssl is not saved: the file on the disk still has the agent's change.");
		});
	});

	test("[REQ-21] after a save that failed, only what is so is said, and the next edit is saved", async () => {
		await onDisk({ "a.ssl": "a:=0;\nb := 0;\n" }, async ({ edit, typed, saved, undone, disk, now }) => {
			const good = rpcHandler;
			const full = () => (rpcHandler = (method, args) => { if (method === "write") throw new Error("no space left"); return good(method, args); });
			full();
			await laidOutOnSave(async () => {
				expect((await edit("a.ssl", "a:=0;", "a:=1;")).text).toContain("It is not saved");
				expect(now("a.ssl")).toBe("a := 1;\nb := 0;\n");
				rpcHandler = good;
				// It is the agent's own text, laid out: nothing of the person's holds it back.
				expect((await edit("a.ssl", "b := 0;", "b := 1;")).text).not.toContain("not saved");
			});
			expect(disk("a.ssl")).toBe("a := 1;\nb := 1;\n");
			// Its undo fails: the editor has it back, the file has not.
			full();
			expect((await undone()).said).toBe("a.ssl is as before the agent. a.ssl is not saved: the file on the disk still has the agent's change.");
			rpcHandler = good;
			// Never written, it is not on the disk either.
			const { newTurn } = await import("../src/view/agent/editorTools");
			await saved("a.ssl", "a := 0;\n");
			newTurn();
			full();
			await edit("a.ssl", "a := 0;", "a := 2;");
			typed("a.ssl", "a := 2;\nmine\n");
			expect((await undone()).said).toBe("The agent's change is out of a.ssl, and what you typed there stays.");
			// What the person has saved since is no text of the agent's any more, also when they come back to it.
			rpcHandler = good;
			await saved("a.ssl", "a := 0;\n");
			newTurn();
			full();
			await edit("a.ssl", "a := 0;", "a := 2;");
			rpcHandler = good;
			await saved("a.ssl", "a := 2;\nmore\n");
			typed("a.ssl", "a := 2;\n");
			expect((await edit("a.ssl", "a := 2;", "a := 3;")).text).toContain("not saved");
			expect(disk("a.ssl")).toBe("a := 2;\nmore\n");
		});
	});

	test("[REQ-21] a change that the person saved with their own work is taken out of the file as well", async () => {
		await onDisk({ "a.ssl": FIVE }, async ({ edit, typed, undone, disk }) => {
			const { openFile, save } = await import("../src/view/state");
			await openFile(at("a.ssl"), { keep: true });
			typed("a.ssl", `${FIVE}mine\n`);
			await edit("a.ssl", "one", "ONE");
			await save(at("a.ssl"));
			flush();
			expect(disk("a.ssl")).toContain("ONE");
			expect((await undone()).said).toBe("a.ssl is as before the agent.");
			expect(disk("a.ssl")).toBe(`${FIVE}mine\n`);
		});
	});

	test("[REQ-21] what the agent knows of a file goes with its name, and does not grow by what a save lays out", async () => {
		await onDisk({ "a.ssl": "a:=0;\nb := 0;\nc := 0;\n" }, async ({ call }) => {
			await call("read", { path: "a.ssl", from: 2, to: 3 });
			await laidOutOnSave(async () => void (await call("edit", { path: "a.ssl", old_text: "b := 0;", new_text: "b := 1;" })));
			// Its first line was laid out by the save, and the agent has never seen it.
			expect((await call("create", { path: "a.ssl", text: "x := 1;" })).text).toContain("you have not read line 1.");
			await call("read", { path: "a.ssl", from: 1, to: 1 });
			expect((await call("read", { path: "a.ssl", from: 3, to: 2 })).text).toBe("There is nothing from line 3 to 2: from is the first line to read, to the last.");
			expect((await call("create", { path: "a.ssl", text: "x := 1;" })).text).toContain("Written anew.");
		});
		await onDisk({ "old.ssl": FIVE, "new.ssl": FIVE }, async ({ call }) => {
			const { pathChanges } = await import("../src/view/state");
			await call("read", { path: "old.ssl" });
			pathChanges.renamed.forEach((told) => told((path) => (path === at("old.ssl") ? at("new.ssl") : path)));
			expect((await call("create", { path: "new.ssl", text: "x := 1;" })).text).toContain("Written anew.");
		});
	});

	test("[REQ-21] a file that the agent made where the person had taken one away is gone again when that is undone", async () => {
		const { newTurn } = await import("../src/view/agent/editorTools");
		const { closeTab } = await import("../src/view/state");
		await onDisk(Object.fromEntries([["a.ssl", FIVE]]), async ({ edit, call, undone }) => {
			await edit("a.ssl", "one", "ONE");
			await closeTab(at("a.ssl"), 0, { discard: true, pinned: true });
			flush();
			const good = rpcHandler;
			let there = false;
			rpcHandler = (method, args) => {
				if (!there && (method === "read" || method === "files" || method === "sizes")) return method === "read" ? Promise.reject(new Error("ENOENT")) : method === "files" ? [] : {};
				if (method === "create" || method === "write") there = true;
				return good(method, args);
			};
			newTurn();
			expect((await call("create", { path: "a.ssl", text: "x := 1;" })).text).toContain("Created a.ssl.");
			expect(await listed()).toMatchObject([{ before: null }]);
			expect((await undone()).said).toContain("is gone again");
		});
	});

	test("[REQ-21] Keep and Undo while the agent's change is being saved are not turned round by that save", async () => {
		const { keepChanges, undoChanges } = await import("../src/view/agent/editorTools");
		/** Runs what is pressed once the text is on its way to the disk, and lets it arrive a moment later. */
		const whileWritten = async (run: () => Promise<unknown>, press: () => unknown) => {
			const good = rpcHandler;
			let once = true;
			let pressed: unknown;
			const kept: string[] = [];
			rpcHandler = async (method, args) => {
				if (method === "historyKeep") kept.push(String(args[0]));
				if (method === "write" && once) (once = false), (pressed = press()), await Bun.sleep(5);
				return good(method, args);
			};
			try {
				await run();
				await pressed;
				flush();
				return kept.length;
			} finally {
				rpcHandler = good;
			}
		};
		await onDisk({ "k.ssl": FIVE, "u.ssl": FIVE }, async ({ edit, undone, disk, now }) => {
			await edit("k.ssl", "five", "FIVE");
			// One version is made of it, as with any that is kept.
			expect(await whileWritten(() => edit("k.ssl", "one", "ONE"), () => keepChanges())).toBeGreaterThanOrEqual(1);
			expect([(await listed()).length, disk("k.ssl")]).toEqual([0, "ONE\ntwo\nthree\nfour\nFIVE\n"]);
			await undone();
			expect(now("k.ssl")).toBe("ONE\ntwo\nthree\nfour\nFIVE\n");
			await whileWritten(() => edit("u.ssl", "one", "ONE"), () => undoChanges());
			expect([(await listed()).length, now("u.ssl"), disk("u.ssl")]).toEqual([0, FIVE, FIVE]);
		});
	});

	test("[REQ-21] that the disk still has the agent's change is said only where it has", async () => {
		await onDisk({ "s.ssl": FIVE, "x.ssl": FIVE }, async ({ edit, typed, saved, undone }) => {
			await edit("s.ssl", "one", "ONE");
			// A stash, and then a line of their own that is not saved.
			await saved("s.ssl", FIVE);
			typed("s.ssl", `${FIVE}mine\n`);
			expect((await undone()).said).toBe("The agent's change is not in s.ssl any more, so there is nothing to undo.");
			await edit("s.ssl", "one", "ONE");
			await saved("s.ssl", FIVE);
			typed("s.ssl", `${FIVE}mine\n`);
			await edit("s.ssl", "three", "THREE");
			expect((await undone()).said).toBe("s.ssl is as before the agent.");
			// It has another text of the agent's than the editor had.
			await edit("x.ssl", "five", "five\nX");
			typed("x.ssl", `${FIVE}X\nmine\n`);
			await edit("x.ssl", "X", "Y");
			expect((await undone()).said).toBe("x.ssl is as before the agent. x.ssl is not saved: the file on the disk still has the agent's change.");
		});
	});

	test("[REQ-21] what gets into an open field while the agent's change is saved stays in it, and what is typed while Undo saves is not saved", async () => {
		const { holdsPendingEdit } = await import("../src/view/state");
		await onDisk({ "f.csv": "Name,Limit\nA,1\n", "u.ssl": FIVE }, async ({ edit, typed, undone, disk, now }) => {
			const good = rpcHandler;
			let field = "";
			const off = holdsPendingEdit(() => {
				if (!field) return;
				const row = field;
				field = "";
				typed("f.csv", `${now("f.csv")}${row}\n`);
			});
			// Typed after the tool has looked, while local history gets its version.
			rpcHandler = (method, args) => (method === "historyKeep" && (field = "B,2"), good(method, args));
			try {
				await edit("f.csv", "A,1", "A,5");
			} finally {
				rpcHandler = good;
			}
			expect([field, disk("f.csv")]).toEqual(["B,2", "Name,Limit\nA,5\n"]);
			expect(await listed()).toMatchObject([{ added: 1, removed: 1 }]);
			expect((await undone()).said).toBe("The agent's change is out of f.csv, and what you typed there stays. f.csv is not saved: the file on the disk still has the agent's change.");
			expect([now("f.csv"), disk("f.csv")]).toEqual(["Name,Limit\nA,1\nB,2\n", "Name,Limit\nA,5\n"]);
			off();
			// The disk is looked at before Undo's text goes to it.
			await edit("u.ssl", "one", "ONE");
			let once = true;
			rpcHandler = async (method, args) => {
				if (method === "read" && once) (once = false), await Promise.resolve(), typed("u.ssl", `${now("u.ssl")}half\n`);
				return good(method, args);
			};
			const { said } = await undone();
			rpcHandler = good;
			expect([now("u.ssl"), disk("u.ssl")]).toEqual([`${FIVE}half\n`, FIVE.replace("one", "ONE")]);
			expect(said).toBe("u.ssl is as before the agent. u.ssl is not saved: the file on the disk still has the agent's change.");
		});
	});

	test("[REQ-21] a line the agent took out is missed also where others are the same, and a file that is renamed while it is saved keeps its change", async () => {
		await onDisk({ "j.ssl": "a;\n:ENDIF;\n:ENDIF;\n:ENDIF;\nb;\n", "old.ssl": FIVE, "new.ssl": FIVE }, async ({ call, edit, saved, undone, now }) => {
			await call("read", { path: "j.ssl" });
			await call("create", { path: "j.ssl", text: "a;\n:ENDIF;\nx := 1;\n:ENDIF;\nb;" });
			await saved("j.ssl", "a;\n:ENDIF;\n:ENDIF;\nb;\n");
			const { asked } = await undone();
			expect([asked, now("j.ssl")]).toEqual(["j.ssl was changed after the agent's edit. Undoing takes those changes away too.", "a;\n:ENDIF;\n:ENDIF;\n:ENDIF;\nb;\n"]);
			const { pathChanges } = await import("../src/view/state");
			const good = rpcHandler;
			rpcHandler = async (method, args) => {
				if (method === "write") pathChanges.renamed.forEach((told) => told((path) => (path === at("old.ssl") ? at("new.ssl") : path)));
				return good(method, args);
			};
			await edit("old.ssl", "one", "ONE");
			rpcHandler = good;
			expect((await listed()).map((change) => change.path)).toEqual([at("new.ssl")]);
		});
	});

	test("[REQ-21] the marks stand on the agent's lines and on none of the person's", async () => {
		const { mark } = await import("../src/view/agent/editorTools");
		await onDisk({ "a.ssl": FIVE }, async ({ edit, saved }) => {
			await edit("a.ssl", "two", "TWO");
			const model = documents.get(at("a.ssl"))!.model as any;
			let marked: number[][] = [];
			model.deltaDecorations = (_: string[], those: any[]) => ((marked = those.map(({ range }) => [range.startLineNumber, range.endLineNumber])), those.map((_, i) => `mark${i}`));
			await saved("a.ssl", "mine 1\none\nTWO\nthree\nfour\nmine 2\nfive\n");
			mark(at("a.ssl"), (await listed())[0]);
			expect(marked).toEqual([[3, 3]]);
			// Taken back by the agent itself, there is nothing of its own any more.
			await edit("a.ssl", "TWO", "two");
			expect(marked).toEqual([]);
			// Where the person has been at one of the agent's lines, the other is still the agent's.
			await edit("a.ssl", "two", "TWO");
			await edit("a.ssl", "four", "FOUR");
			await saved("a.ssl", "mine 1\none\nTWO\nthree\nFOUR and mine\nmine 2\nfive\n");
			mark(at("a.ssl"), (await listed())[0]);
			expect(marked).toEqual([[3, 3]]);
		});
	});

	test("[REQ-21] a long file that was read part by part, as it is told to, can be written anew, and a refusal names all that is missing", async () => {
		const lines = Array.from({ length: 900 }, (_, i) => `nValue${i} := ${"x".repeat((i * 7) % 61)};`);
		await onDisk({ "big.ssl": `${lines.join("\n")}\n`, "wide.ssl": `one\n${"x".repeat(90_000)}\nthree\n`, "empty.ssl": "\n" }, async ({ call }) => {
			let parts = 0;
			for (let from: number | undefined = 1; from; parts++) from = Number(/read them with from (\d+)\)/.exec((await call("read", { path: "big.ssl", from })).text)?.[1]) || undefined;
			expect(parts).toBeGreaterThan(1);
			expect((await call("create", { path: "big.ssl", text: "a := 1;" })).text).toContain("Written anew.");
			const { newTurn } = await import("../src/view/agent/editorTools");
			await call("create", { path: "big.ssl", text: lines.slice(0, 40).join("\n") });
			const { keepChanges } = await import("../src/view/agent/editorTools");
			keepChanges();
			newTurn();
			await call("read", { path: "big.ssl", from: 1, to: 9 });
			await call("read", { path: "big.ssl", from: 11, to: 20 });
			// What it reads before an edit of its own and after it comes together.
			await call("edit", { path: "big.ssl", old_text: lines[1], new_text: "changed := 1;\nand := 2;" });
			expect((await call("create", { path: "big.ssl", text: "a := 1;" })).text).toContain("you have not read lines 11, 22-41.");
			// A line that no reading shows whole is said to be so, and not asked for again and again.
			for (const from of [1, 2, 3]) await call("read", { path: "wide.ssl", from });
			expect((await call("create", { path: "wide.ssl", text: "a := 1;" })).text).toContain("line 2 is too long to be shown to you: change this file with edit.");
			// There is nothing to read in an empty one.
			expect((await call("create", { path: "empty.ssl", text: "a := 1;" })).failed).toBeUndefined();
		});
	});

	test("[REQ-21] a table is written anew only once the cell that somebody is typing in is left, and not over what is in it then", async () => {
		const { commitPendingEdits, holdsPendingEdit, openFile } = await import("../src/view/state");
		await onDisk({ "r.csv": "Name,Limit\nA,1\nB,2\n" }, async ({ call, now, typed }) => {
			await openFile(at("r.csv"), { keep: true });
			await call("read", { path: "r.csv" });
			let open = true;
			const off = holdsPendingEdit(() => {
				if (!open) return;
				open = false;
				typed("r.csv", now("r.csv")!.split("\n").with(2, "B,99").join("\n"));
			}, () => open, { of: () => at("r.csv") });
			try {
				const written = call("create", { path: "r.csv", text: "Name,Limit\nNew,0\nA,1\nB,2" });
				await Bun.sleep(120);
				expect([open, now("r.csv")]).toEqual([true, "Name,Limit\nA,1\nB,2\n"]);
				commitPendingEdits();
				const { text } = await written;
				// It is another text than the one that was read, and what the person typed stands in it.
				expect(text).toContain("is there already");
				expect(now("r.csv")).toBe("Name,Limit\nA,1\nB,99\n");
			} finally {
				off();
			}
		});
	});

	test("[REQ-04] a line that has the word more than once is one line of the answer, long ones too", async () => {
		await onDisk({ "seed.sql": "" }, async ({ call }) => {
			const other = rpcHandler;
			rpcHandler = (method, args) => (method === "searchScan" ? { hits: ["first piece LOT", "second piece LOT", "third LOT"].map((text, i) => ({ path: at("seed.sql"), line: i < 2 ? 7 : 8, text })), timedOut: false } : other(method, args));
			expect((await call("search", { text: "LOT" })).text.split("\n")).toEqual(["seed.sql:7: first piece LOT", "seed.sql:8: third LOT"]);
		});
	});
});

