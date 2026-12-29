// View-layer runtime, real Solid 2.0.3 createRoot mounted diagnostics, bridge,
// automation, Read-Only, multi-root, paid-model, 27-theme WCAG AA contrast,
// and adversarial assurance tests for Planning Mode & Flowcharts
// (docs/features/planning-mode-and-flowcharts.md).
import { afterAll, describe, expect, mock, setSystemTime, test } from "bun:test";
import { withBrowse } from "./browseStandIn";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRoot, createSignal, flush, getOwner, runWithOwner, snapshot } from "solid-js";
import { contrast, TEXT } from "../src/shared/contrast";
import { checkTables } from "../src/shared/docTables";
import { allOklchThemes } from "../src/shared/oklchTheme";
import { DEFAULT_SETTINGS, type Workspace } from "../src/shared/protocol";
import { DialogQueue, type DialogOverlay } from "../src/view/dialogQueue";
import dark from "../src/view/themes/studio-dark.json";
import light from "../src/view/themes/studio-light.json";
import type { Plan } from "../src/view/plan/model";
import { allAnswered } from "./late";

// --- Save original global descriptors for clean 3-OS cross-file isolation ----
const SHIM_KEYS = ["localStorage", "window", "document", "self", "location", "WebSocket"] as const;
const savedGlobalDescriptors = new Map<string, PropertyDescriptor | undefined>();
for (const key of SHIM_KEYS) savedGlobalDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));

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
		querySelectorAll: () => [],
		addEventListener() {},
		removeEventListener() {},
	};
} else {
	if (!(globalThis as any).document.body) (globalThis as any).document.body = { style: {} };
	else if (!(globalThis as any).document.body.style) (globalThis as any).document.body.style = {};
	if (!(globalThis as any).document.addEventListener) (globalThis as any).document.addEventListener = () => {};
	if (!(globalThis as any).document.removeEventListener) (globalThis as any).document.removeEventListener = () => {};
	if (typeof (globalThis as any).document.querySelectorAll !== "function") (globalThis as any).document.querySelectorAll = () => [];
}
if (typeof (globalThis as any).self === "undefined") (globalThis as any).self = globalThis;
if (typeof (globalThis as any).location === "undefined") (globalThis as any).location = (globalThis as any).window.location;

const makeUri = (scheme: string, fsPath: string) => {
	const normalized = fsPath.replace(/\\/g, "/");
	const raw = scheme === "file" ? `file://${normalized.startsWith("/") ? "" : "/"}${normalized}` : `${scheme}:${fsPath}`;
	return { scheme, fsPath, path: normalized, toString: () => raw };
};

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

const noopProxy = (base: Record<string, any> = {}): any =>
	new Proxy(base, {
		get(target, prop) {
			if (prop in target) return target[prop as any];
			return () => ({ dispose() {} });
		},
	});

const activeMockModels = new Set<any>();
const modelCreateListeners = new Set<(m: any) => void>();

mock.module("monaco-editor/editor/editor.api", () => ({
	Range: class {
		constructor(
			public startLineNumber: number,
			public startColumn: number,
			public endLineNumber: number,
			public endColumn: number,
		) {}
		static fromPositions(a: { lineNumber: number; column: number }, b: { lineNumber: number; column: number }) {
			return { startLineNumber: a.lineNumber, startColumn: a.column, endLineNumber: b.lineNumber, endColumn: b.column };
		}
	},
	Position: class {
		constructor(public lineNumber: number, public column: number) {}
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
	KeyCode: { KeyF: 36, KeyZ: 56, KeyY: 55, Enter: 3, Escape: 9 },
	editor: noopProxy({
		createModel(text: string, lang: string, uri: any) {
			let value = text;
			let version = 1;
			let disposed = false;
			const changeListeners = new Set<() => void>();
			const disposeListeners = new Set<() => void>();
			// As Monaco has it: each edit makes a state with a number of its own, and undo and redo come back to that number.
			let [state, states] = [1, 1];
			const [done, undone]: { value: string; state: number }[][] = [[], []];
			const back = (from: { value: string; state: number }[], to: { value: string; state: number }[]) => {
				const there = from.pop();
				if (!there) return;
				to.push({ value, state });
				[value, state] = [there.value, there.state];
				version++;
				for (const cb of [...changeListeners]) cb();
			};
			const model = {
				uri,
				getAlternativeVersionId: () => state,
				undo: () => back(done, undone),
				redo: () => back(undone, done),
				getLanguageId: () => lang,
				getValue: () => value,
				getVersionId: () => version,
				getLineMaxColumn: (ln: number) => (value.split("\n")[ln - 1]?.length ?? 0) + 1,
				setValue: (next: string) => {
					value = next;
					version++;
					for (const cb of [...changeListeners]) cb();
				},
				getEOL: () => "\n",
				detectIndentation() {},
				isDisposed: () => disposed,
				dispose: () => {
					if (disposed) return;
					for (const cb of [...disposeListeners]) cb();
					disposed = true;
					activeMockModels.delete(model);
					changeListeners.clear();
					disposeListeners.clear();
				},
				pushStackElement() {},
				getPositionAt(offset: number) {
					const before = value.slice(0, offset).split("\n");
					return { lineNumber: before.length, column: (before.at(-1)?.length ?? 0) + 1 };
				},
				getOffsetAt(pos: { lineNumber: number; column: number }) {
					const lines = value.split("\n");
					let off = 0;
					for (let i = 0; i < pos.lineNumber - 1 && i < lines.length; i++) off += lines[i]!.length + 1;
					return off + Math.max(0, pos.column - 1);
				},
				pushEditOperations(_s: any, edits: { range: any; text: string }[]) {
					done.push({ value, state });
					undone.length = 0;
					state = ++states;
					for (const ed of edits) {
						const lines = value.split("\n");
						const startOff = (() => {
							let off = 0;
							for (let i = 0; i < ed.range.startLineNumber - 1; i++) off += (lines[i]?.length ?? 0) + 1;
							return off + Math.max(0, ed.range.startColumn - 1);
						})();
						const endOff = (() => {
							let off = 0;
							for (let i = 0; i < ed.range.endLineNumber - 1; i++) off += (lines[i]?.length ?? 0) + 1;
							return off + Math.max(0, ed.range.endColumn - 1);
						})();
						value = value.slice(0, startOff) + ed.text + value.slice(endOff);
					}
					version++;
					for (const cb of [...changeListeners]) cb();
					return [];
				},
				onDidChangeContent: (cb: () => void) => {
					changeListeners.add(cb);
					return { dispose: () => void changeListeners.delete(cb) };
				},
				onWillDispose: (cb: () => void) => {
					disposeListeners.add(cb);
					return { dispose: () => void disposeListeners.delete(cb) };
				},
			};
			activeMockModels.add(model);
			for (const cb of [...modelCreateListeners]) cb(model);
			return model;
		},
		onDidCreateModel: (cb: (m: any) => void) => {
			modelCreateListeners.add(cb);
			return { dispose: () => void modelCreateListeners.delete(cb) };
		},
		setModelMarkers() {},
		getModelMarkers: () => [],
		getModels: () => [...activeMockModels],
		getModel: (uri: any) => [...activeMockModels].find((m) => String(m.uri) === String(uri)) ?? null,
		defineTheme() {},
		setTheme() {},
	}),
	languages: noopProxy({ SymbolKind: { Function: 11, Method: 5 } }),
}));

const ROOT = resolve(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(resolve(ROOT, rel), "utf8");
const between = (src: string, start: string, end: string) => {
	const a = src.indexOf(start);
	const b = src.indexOf(end, a + start.length);
	if (a < 0 || b < 0) throw new Error(`Slice not found: ${start} .. ${end}`);
	return src.slice(a, b);
};

// Runtime mocks for backend / dialogs / agent so automation tests NEVER touch paid models or disk
let chooseAnswer: string | null = null;
let askHandler: ((title: string, initial?: string) => Promise<string | null> | string | null) | null = null;
let chooseHandler: ((title: string, choices?: readonly string[]) => Promise<string | null> | string | null) | null = null;
let quickPickHandler: ((opts: any) => Promise<any> | any) | null = null;
let onHistoryKeepHook: ((path: string) => Promise<void> | void) | null = null;
let onAgentAskHook: ((input?: any) => Promise<void> | void) | null = null;
let openWorkspaceResult: Workspace | null = null;
const chooseCalls: string[] = [];
const askDialogCalls: string[] = [];
const readCalls: string[] = [];
const writeCalls: { path: string; text: string }[] = [];
const historyKeepCalls: string[] = [];
const searchScanHits: { path: string; line: number; text: string }[] = [];
const diskFiles = new Map<string, string>();
let agentAskCalls = 0;
let agentStartState = "ready";
let agentSkills: { id: string }[] = [{ id: "ssl-unit-test" }, { id: "ssl-new-procedure" }];
let agentReplyText = "";
let strictAnswer: { code: string; severity: number; message: string; line: number }[] | null = null;

// Full DialogQueue.unified export isolation so 3-OS alphabetical CI order never poisons downstream view tests (C3-11).
const [planDialogOverlay, setPlanDialogOverlay] = createSignal<DialogOverlay | null>(null);
const planDialogQueue = DialogQueue.unified(setPlanDialogOverlay);
let planTestActive = true;

mock.module(resolve(import.meta.dir, "../src/view/dialogs.tsx"), () => withBrowse({
	currentDialogOverlay: () => planDialogOverlay(),
	finishDialogOverlay: (overlay: DialogOverlay, value: any) => planDialogQueue.finishOverlay(overlay, value),
	ask: async (title: string, initial = "", options?: { secret?: boolean }) => {
		if (!planTestActive) return planDialogQueue.ask(title, initial, options);
		askDialogCalls.push(title);
		if (askHandler) return await askHandler(title, initial);
		return "1";
	},
	choose: async (title: string, choices: readonly string[] = [], opts?: any) => {
		if (!planTestActive) return planDialogQueue.choose(title, choices as string[], opts);
		chooseCalls.push(title);
		if (chooseHandler) return await chooseHandler(title, choices);
		return chooseAnswer;
	},
	quickPick: async (opts: any) => {
		if (!planTestActive) return opts?.canPickMany ? planDialogQueue.quickPickMany(opts) : planDialogQueue.quickPick(opts);
		if (quickPickHandler) return await quickPickHandler(opts);
		return null;
	},
	quickPickMany: async (opts: any) => planDialogQueue.quickPickMany(opts),
	browseWorkspaceFile: async (opts: any) => planDialogQueue.browseWorkspaceFile({ ...opts, exclude: new Set(opts?.exclude ?? []) }),
	Dialogs: () => null,
	FileBrowserModal: () => null,
}));

const { connect, disconnectForTest } = await import("../src/view/backend");
const { agent, setAgent } = await import("../src/view/agent/store");
const { closeReview, review } = await import("../src/view/editor/Review");
const {
	canonical,
	commitPendingEdits,
	documents,
	fileChangedOnDisk,
	forgetKeptRecord,
	historyChanged,
	openWorkspaceFile,
	planDocVersion,
	scriptsChanged,
	setState,
	state,
	workspaceKey,
	workspaceResetEpoch,
} = await import("../src/view/state");
const { monaco } = await import("../src/view/editor/monaco");
const { diagnostics, session } = await import("../src/view/lsp/session");

const savedWorkspace = structuredClone(snapshot(state.workspace));
const savedSettings = structuredClone(snapshot(state.settings));
const origSessionWorkspaceSymbols = session.workspaceSymbols;
const origSessionScriptCalls = session.scriptCalls;
const origSessionAnalyze = session.analyze;
const origSessionScratchCalls = session.scratchCalls;
const origSessionScratchAnalyze = (session as any).scratchAnalyze;
const origSessionScratchSymbols = session.scratchSymbols;
const origSessionScratchTree = session.scratchTree;
const origSessionFormatText = session.formatText;
const origSessionSupports = session.supports;

class TestRpcSocket extends EventTarget {
	static CONNECTING = 0;
	static OPEN = 1;
	static CLOSING = 2;
	static CLOSED = 3;
	readyState = 0;
	constructor(_url: string) {
		super();
		queueMicrotask(() => {
			this.readyState = 1;
			this.dispatchEvent(new Event("open"));
		});
	}
	send(raw: string) {
		const msg = JSON.parse(raw) as { id: number; method: string; args: any[] };
		void (async () => {
			try {
				let result: unknown = null;
				const { method, args } = msg;
				if (method === "read") {
					const p = String(args[0]);
					readCalls.push(p);
					if (!diskFiles.has(p)) throw new Error(`ENOENT: no such file or directory, open '${p}'`);
					result = { path: p, text: diskFiles.get(p)!, binary: false };
				} else if (method === "write") {
					const [p, text] = [String(args[0]), String(args[1])];
					writeCalls.push({ path: p, text });
					diskFiles.set(p, text);
					result = undefined;
				} else if (method === "create") {
					const p = String(args[0]);
					if (diskFiles.has(p)) throw new Error(`EEXIST: file already exists '${p}'`);
					diskFiles.set(p, "");
					result = undefined;
				} else if (method === "sizes") {
					const out: Record<string, number> = {};
					for (const p of (args[0] as string[]) ?? []) {
						if (diskFiles.has(p)) out[p] = diskFiles.get(p)!.length;
					}
					result = out;
				} else if (method === "trash") {
					diskFiles.delete(String(args[0]));
					result = undefined;
				} else if (method === "stat") {
					const p = String(args[0]);
					result = diskFiles.has(p) ? { exists: true, kind: "file", size: diskFiles.get(p)!.length } : { exists: false };
				} else if (method === "files") {
					result = [...diskFiles.keys()];
				} else if (method === "searchScan") {
					result = { hits: [...searchScanHits], timedOut: false };
				} else if (method === "strictFindings") {
					result = strictAnswer;
				} else if (method === "historyKeep") {
					const p = String(args[0]);
					historyKeepCalls.push(p);
					if (onHistoryKeepHook) await onHistoryKeepHook(p);
					result = undefined;
				} else if (method === "settings") {
					result = { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
				} else if (method === "project") {
					result = null;
				} else if (method === "lspState") {
					result = { state: "stopped" };
				} else if (method === "openWorkspace") {
					result = openWorkspaceResult;
				} else if (method === "agent") {
					const [sub] = args;
					if (sub === "skills") result = agentSkills;
					else if (sub === "ask") {
						agentAskCalls++;
						if (onAgentAskHook) await onAgentAskHook(args[1]?.[0]);
						result = { outcome: "succeeded", text: agentReplyText, tokens: { input: 100, output: 50 }, cost: 0.01 };
					} else if (sub === "status" || sub === "start") {
						result = { state: agentStartState };
					} else if (sub === "models") {
						result = snapshot(agent).models;
					} else {
						result = null;
					}
				}
				this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id: msg.id, result }) }));
			} catch (err: any) {
				this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id: msg.id, error: String(err?.message ?? err) }) }));
			}
		})();
	}
	close() {
		this.readyState = 3;
	}
}
(globalThis as any).WebSocket = TestRpcSocket;
await connect();

(session as any).workspaceSymbols = async () => [];
(session as any).scriptCalls = async () => ({ procedures: [], edges: [], name: "Sample" });
(session as any).analyze = async () => ({ diagnostics: [], symbols: [{ name: "RunTests", kind: 11, children: [] }, { name: "ValidateFields", kind: 11, children: [] }], timedOut: false });
(session as any).scratchCalls = async () => [];
(session as any).scratchAnalyze = async () => [];
(session as any).scratchSymbols = async () => [{ name: "RunTests", kind: 12, range: { startLineNumber: 1, endLineNumber: 5 }, selectionRange: { startLineNumber: 1, endLineNumber: 1 } }];
(session as any).scratchTree = async () => [{ kind: "procedure", name: "ValidateFields", range: { start: { line: 0 }, end: { line: 2 } } }];
(session as any).formatText = async (t: string) => t;
(session as any).supports = () => false;

const {
	acceptAll,
	acceptSuggestion,
	answer,
	assistOf,
	confirmPaidAutomation,
	createPlanDocTicker,
	currentAssistEpoch,
	latestAssistOf,
	planAgentHandoffOptions,
	readContext,
	specState,
	refine,
	resetAssists,
	stopAssist,
	survey,
	surveySaid,
	updateAssist,
	writeSpec,
} = await import("../src/view/plan/run");
const { answerUnit, discardRun, hasScopedSpecUnits, loadRun, readScript, resetBuildRuns, retryUnit, reviewBuild, runFile, startBuild, startScopedBuild } = await import("../src/view/plan/buildRun");
const { updateAffectedTests, writeTests } = await import("../src/view/plan/testScript");
const { driftFor, openProcedure, openScript, readDrift, readProcedurePreview, resolveLinkedDocPath, resolvePlanScriptPath, resolveReference, scriptUri } = await import("../src/view/plan/drift") as any;
const { trackPlan } = await import("../src/view/plan/check");
const { edgeAtLine, nodeLines, parsePlan, printPlan, PROCEDURE_DRAG, SHAPE_DRAG } = await import("../src/view/plan/model");
const { addQuestions, planHash, printSpec } = await import("../src/view/plan/assist");
const { nodePrints, recordBuilt } = await import("../src/view/plan/built");
const { forgetPlaces, placesGoAlong } = await import("../src/view/editor/places");
const { activePlanBridge, builderRequests, pendingField, registerPlanBridge, requestPlanPaletteTab, planPaletteTabRequest } = await import("../src/view/plan/planBridge");
const { PlanView, planPictureSuggestedPath } = await import("../src/view/plan/PlanView");
const { PlanTextView, planTextUndoAction, resolveBuilderSaveMode } = await import("../src/view/plan/PlanTextView");
const { createDraftAnswer, DraftAnswerInput, PlanAssistant, StuckUnitAnswerInput, resolveDriftOpenAction, safeDecisionsOf } = await import("../src/view/plan/PlanAssistant");
const { NodeImplementation, PlanImplementation, targetsField } = await import("../src/view/plan/PlanCodeDrilldown");
const { NodeTests, PlanTests, TestCaseList, testEmptyCopy } = await import("../src/view/plan/PlanTests");
const { Palette } = await import("../src/view/panels/Palette");
const { RowMenu } = await import("../src/view/panels/RowMenu");
const { DRAG_TYPE } = await import("../src/shared/editorDocHelpers");
const { recall } = await import("../src/view/graph/canvas");
const { savePicture } = await import("../src/view/graph/picture");
const { flowchartSourceRows, importMermaidPlanCommand, newPlanCommand, sanitizePlanStem } = await import("../src/view/commands");

async function captureSolidDiagnostics(fn: () => void | Promise<void>): Promise<string[]> {
	const diags: string[] = [];
	const origWarn = console.warn;
	const origError = console.error;
	const inspect = (args: unknown[]) => {
		const msg = args.map((a) => (a instanceof Error ? a.message : String(a))).join(" ");
		if (/STRICT_READ_UNTRACKED|PRIMITIVE_IN_EFFECT_CALLBACK|REACTIVE_WRITE_IN_OWNED_SCOPE|TypeError|ReferenceError|Cannot access .* before initialization/i.test(msg)) {
			const frame = (new Error().stack ?? "").split("\n").find((l) => l.includes("/src/"))?.trim() ?? "";
			diags.push(frame ? `${msg} @ ${frame}` : msg);
		}
	};
	console.warn = (...args: unknown[]) => inspect(args);
	console.error = (...args: unknown[]) => inspect(args);
	try {
		await fn();
	} finally {
		console.warn = origWarn;
		console.error = origError;
	}
	return diags;
}

function setupPlanWorkspace(opts: { readOnly?: boolean; model?: string; localModel?: boolean; planText?: string; planDoc?: string; built?: boolean; extraFolders?: Workspace["folders"] } = {}) {
	resetAssists();
	resetBuildRuns();
	closeReview();
	forgetKeptRecord();
	for (const doc of [...documents.values()]) {
		try {
			doc.model?.dispose?.();
		} catch {}
	}
	for (const m of [...monaco.editor.getModels()]) {
		try {
			m?.dispose?.();
		} catch {}
	}
	activeMockModels.clear();
	modelCreateListeners.clear();
	documents.clear();
	diskFiles.clear();
	readCalls.length = 0;
	writeCalls.length = 0;
	historyKeepCalls.length = 0;
	chooseCalls.length = 0;
	askDialogCalls.length = 0;
	searchScanHits.length = 0;
	agentAskCalls = 0;
	chooseAnswer = null;
	askHandler = null;
	chooseHandler = null;
	quickPickHandler = null;
	onHistoryKeepHook = null;
	onAgentAskHook = null;
	openWorkspaceResult = null;

	const ws: Workspace = {
		root: "/ws",
		name: "PrimaryWS",
		folders: [
			{ path: "/ws", name: "PrimaryWS", primary: true, readOnly: Boolean(opts.readOnly) },
			{ path: "/shared", name: "SharedLib", primary: false, readOnly: false },
			...(opts.extraFolders ?? []),
		],
	};
	const planPath = "/ws/design/SampleFlow.plan.json";
	const planDocPath = "/ws/design/SampleFlow.plan.md";
	let planObj = parsePlan(
		opts.planText ??
			JSON.stringify({
				version: 1,
				title: "Sample Intake Flow",
				goal: "Receive and route sample.",
				targets: ["src/SampleFlow.ssl"],
				groups: [{ id: "g1", name: "Intake" }],
				nodes: [
					{ id: "n1", kind: "start", text: "Receive sample" },
					{ id: "n2", kind: "step", text: "Validate fields", group: "g1" },
					{ id: "n3", kind: "end", text: "Done" },
				],
				edges: [
					{ from: "n1", to: "n2" },
					{ from: "n2", to: "n3" },
				],
			}),
	).plan!;
	if (opts.built) {
		planObj = recordBuilt(
			planObj,
			[{ name: "ValidateFields", script: "src/SampleFlow.ssl", nodes: ["n2"], status: "passed", attempts: 1 }],
			[{ name: "ValidateFields", nodes: ["n2"] }],
		);
	}
	const text = printPlan(planObj);
	const model = monaco.editor.createModel(text, "json", monaco.Uri.file(planPath));
	documents.set(canonical(planPath), { path: planPath, model, binary: false, savedText: text } as any);
	diskFiles.set(planPath, text);
	if (opts.planDoc !== undefined) {
		diskFiles.set(planDocPath, opts.planDoc);
	} else {
		diskFiles.set(
			planDocPath,
			printSpec(
				"# Plan Doc\n## Prior art\nNone.",
				[{ name: "ValidateFields", script: "src/SampleFlow.ssl", nodes: ["n2"] }],
				[{ node: "n2", becomes: "ValidateFields" }],
				planHash(planObj),
			),
		);
	}
	diskFiles.set("/ws/src/SampleFlow.ssl", ":PROCEDURE ValidateFields;\n\t:RETURN .T.;\n:ENDPROC;\n");
	setState((s) => {
		s.workspace = ws;
		s.messages = [];
		s.settings.agentModel = opts.model ?? "ollama/qwen3";
		s.settings.agentOwnModels = [];
		s.groups = [{ tabs: [planPath], active: planPath, pinned: [], mode: "text" }];
		s.activeGroup = 0;
	});
	setAgent((s) => {
		s.status = { state: "ready" };
		s.models = [
			{ providerID: "ollama", id: "qwen3", name: "Qwen3", local: true } as any,
			{ providerID: "openrouter", id: "paid-pro", name: "Paid Pro", local: false } as any,
		];
		s.busy = false;
	});
	flush();
	return { planPath, planDocPath, planObj };
}

afterAll(() => {
	// Release local dialog overrides so downstream alphabetical CI files fall through to real DialogQueue.unified (C3-11).
	planTestActive = false;
	chooseAnswer = null;
	resetAssists();
	resetBuildRuns();
	closeReview();
	forgetKeptRecord();
	askHandler = null;
	chooseHandler = null;
	quickPickHandler = null;
	onHistoryKeepHook = null;
	onAgentAskHook = null;
	openWorkspaceResult = null;
	const pendingOv = planDialogOverlay();
	if (pendingOv) planDialogQueue.finishOverlay(pendingOv, null);
	setState((s) => {
		s.workspace = savedWorkspace;
		s.settings = structuredClone(savedSettings);
		s.project = null;
		s.centerView = "editors";
		s.groups = [{ tabs: [], active: null, pinned: [], mode: "text" }];
		s.activeGroup = 0;
	});
	setAgent((s) => {
		s.busy = false;
	});
	for (const doc of [...documents.values()]) {
		try {
			doc.model?.dispose?.();
		} catch {}
	}
	for (const m of [...monaco.editor.getModels()]) {
		try {
			m?.dispose?.();
		} catch {}
	}
	activeMockModels.clear();
	modelCreateListeners.clear();
	documents.clear();
	storage.clear();
	disconnectForTest();
	flush();
	(session as any).workspaceSymbols = origSessionWorkspaceSymbols;
	(session as any).scriptCalls = origSessionScriptCalls;
	(session as any).analyze = origSessionAnalyze;
	(session as any).scratchCalls = origSessionScratchCalls;
	(session as any).scratchAnalyze = origSessionScratchAnalyze;
	(session as any).scratchSymbols = origSessionScratchSymbols;
	(session as any).scratchTree = origSessionScratchTree;
	(session as any).formatText = origSessionFormatText;
	(session as any).supports = origSessionSupports;
	for (const key of SHIM_KEYS) {
		const desc = savedGlobalDescriptors.get(key);
		if (desc) Object.defineProperty(globalThis, key, desc);
		else delete (globalThis as any)[key];
	}
});

function parseHex(h: string): [number, number, number] {
	const s = h.replace("#", "");
	return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}
function mixSrgb(a: string, pctA: number, b: string): string {
	const [r1, g1, b1] = parseHex(a);
	const [r2, g2, b2] = parseHex(b);
	const t = pctA / 100;
	return "#" + [Math.round(r1 * t + r2 * (1 - t)), Math.round(g1 * t + g2 * (1 - t)), Math.round(b1 * t + b2 * (1 - t))].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** Waits until it is so, for a while. */
const settled = async (ok: () => boolean) => {
	for (let tries = 0; tries < 3000 && !(flush(), ok()); tries++) await new Promise((next) => setTimeout(next, 1));
	expect(ok()).toBe(true);
};

// =============================================================================
// 1. RED -> GREEN DEFECT RATCHETS (B1-B8 + Q1-Q6 + 27-THEME CONTRAST)
// =============================================================================
describe("Phase 2 Red->Green Defect Ratchets (B1-B8, Q1-Q6 & 27-theme contrast)", () => {
	test("[REQ-18][CTR-03] B1: survey() excludes companion .plan.md files (ADR 0033) instead of retired .spec.md", async () => {
		const { planObj } = setupPlanWorkspace();
		searchScanHits.push(
			{ path: "/ws/design/SampleFlow.plan.md", line: 3, text: "Validate fields companion doc hit" },
			{ path: "/ws/src/SampleFlow.ssl", line: 1, text: ":PROCEDURE ValidateFields;" },
		);
		const out = await survey(planObj);
		expect(out).not.toContain("SampleFlow.plan.md");
		expect(out).toContain("src/SampleFlow.ssl");
	});

	test("[REQ-18] a data source and a script called by name are found among the files of the folder", async () => {
		const { planObj } = setupPlanWorkspace();
		diskFiles.set("/ws/src/DueDates/Holidays.ds", "SELECT DAY FROM HOLIDAYS\n");
		diskFiles.set("/ws/src/DueDates/SaveDueDates.ssl", ":RETURN .T.;\n");
		const out = await survey({ ...planObj, goal: "Leave out the days of DueDates.Holidays" });
		expect(out).toContain("SELECT DAY FROM HOLIDAYS");
		expect(await readContext([{ procedure: "DueDates.SaveDueDates" }])).toContain('ExecFunction("DueDates.SaveDueDates", {...})');
	});

	/**
	 * Scripts of a project on rain and snow, with the procedures in them that the server finds by name. What begins with a
	 * colon is a statement of the script's own: with `:CLASS Gauge` it is a class, and its procedures are methods.
	 */
	/** Two local models to ask, of which one holds much. */
	const smallAndLarge = () => {
		const { models } = snapshot(agent);
		const { agentModel } = snapshot(state).settings;
		const of = (id: string, context?: number) => ({ providerID: "ollama", id, name: id, local: true, tools: true, variants: [], context }) as any;
		const set = (list: any[], model?: string) => {
			setAgent((s) => { s.models = list; });
			setState((s) => { s.settings.agentModel = model!; });
			flush();
		};
		return { use: (id: "small" | "large") => set([of("small"), of("large", 512_000)], `ollama/${id}`), leave: () => set(models, agentModel) };
	};

	const rainAndSnow = (scripts: Record<string, string[]>) => {
		for (const [file, names] of Object.entries(scripts)) diskFiles.set(`/ws/${file}`, names.map((name, i) => (name.startsWith(":") ? `${name};` : `:PROCEDURE ${name};\n:RETURN "${file} ${i}";\n:ENDPROC;`)).join("\n"));
		const lineOf = (names: string[], i: number) => names.slice(0, i).reduce((line, name) => line + (name.startsWith(":") ? 1 : 3), 0);
		const { workspaceSymbols, scratchTree, supports, request } = session as any;
		const asked: [string, string][] = [];
		Object.assign(session, {
			workspaceSymbols: async (query: string) =>
				Object.entries(scripts).flatMap(([file, names]) => names.flatMap((name, i) => (!name.startsWith(":") && name.toLowerCase().includes(query.toLowerCase()) ? [{ name, kind: names[0]!.startsWith(":CLASS") ? 6 : 12, location: { uri: `file:///ws/${file}`, range: { start: { line: lineOf(names, i), character: 0 }, end: { line: lineOf(names, i) + 2, character: 9 } } } }] : []))),
			scratchTree: async (text: string) => {
				const lines = text.split("\n");
				return lines.flatMap((line, at) => {
					const [, word, name] = /^:(CLASS|PROCEDURE|RETURN) (\w+);/.exec(line) ?? [];
					const range = { start: { line: at }, end: { line: word === "PROCEDURE" ? lines.indexOf(":ENDPROC;", at) : at } };
					return word ? [{ kind: word === "PROCEDURE" ? "procedure" : "statement", keyword: word, name, range }] : [];
				});
			},
			supports: (what: string) => what === "ssl/callGraph",
			request: async (method: string, params: any) => {
				if (method !== "ssl/callGraph") throw new Error(`Not asked for here: ${method}`);
				asked.push([params.textDocument.uri, params.procedure]);
				return { nodes: [{ id: "a", name: params.procedure }], edges: [{ from: "a", target: "Rain.Days.DayList", resolved: true }] };
			},
		});
		return { asked, restore: () => Object.assign(session, { workspaceSymbols, scratchTree, supports, request }) };
	};

	test("[REQ-18] the survey has the code that a step or a decision is linked to, from the script the name says, once for each", async () => {
		const { planObj } = setupPlanWorkspace();
		const { asked, restore } = rainAndSnow({ "src/Snow/Melt.ssl": ["Of"], "src/Rain.Days/DaySum.ssl": ["Before", "Of"], "src/Rain.Levels/Marks.ssl": ["Highest"], "src/Snow/Marks.ssl": ["Marks"] });
		diskFiles.set("/ws/src/Rain.Days/DayList.ds", "SELECT DAY, RAIN FROM RAIN_DAY\n");
		const step = (id: string, kind: string, ref: string) => ({ id, kind, text: `Step ${id}`, ref });
		const nodes = [step("s0", "start", "Snow.Melt.Of"), step("s1", "step", "Rain.Days.DaySum.Of"), step("s2", "decision", "Rain.Levels.Marks"), step("s3", "call", "rain.days.daylist"), step("s4", "step", "Rain.Days.DaySum.Of"), step("s5", "step", "Rain.Weeks.WeekSum.Of")];
		try {
			const out = await survey({ ...planObj, nodes, edges: [] } as any);
			const called = out.slice(out.indexOf("WHAT THE CHART CALLS:"), out.indexOf("DATA SOURCES."));
			expect(called).toBe(
				[
					"WHAT THE CHART CALLS:",
					`Rain.Days.DaySum.Of, called from another script as ExecFunction("Rain.Days.DaySum.Of", {...}):`,
					`:PROCEDURE Of;\n:RETURN "src/Rain.Days/DaySum.ssl 1";\n:ENDPROC;`,
					`Rain.Levels.Marks, called from another script as ExecFunction("Rain.Levels.Marks", {...}):`,
					`:PROCEDURE Highest;\n:RETURN "src/Rain.Levels/Marks.ssl 0";\n:ENDPROC;`,
					"",
				].join("\n"),
			);
			// What is still to be written is not taken for another of its name, which the agent is told of when it asks.
			expect(await readContext([{ procedure: "Rain.Weeks.WeekSum.Of" }])).toContain('ExecFunction("Snow.Melt.Of", {...})');
			// The data source stands among the data sources, and only there.
			expect(out.split("SELECT DAY, RAIN FROM RAIN_DAY")).toHaveLength(2);
			expect(asked).toEqual([["file:///ws/src/Rain.Days/DaySum.ssl", "Of"]]);
			expect(out).toContain("THEIR CALLERS AND CALLEES:\nOf calls Rain.Days.DayList");
		} finally {
			restore();
		}
	});

	test("[REQ-18] linked code is given with the call that another script makes to it: a class, a method, a name alone, a procedure", async () => {
		const { planObj } = setupPlanWorkspace();
		const { restore } = rainAndSnow({ "src/Snow/Gauge.ssl": [":CLASS Gauge", "Read"], "src/Snow/Melt.ssl": ["Of", "Days"], "src/Rain/Days.ssl": ["Sum"] });
		diskFiles.set("/ws/src/Rain/Hours.ds.txt", "SELECT HOUR, RAIN FROM RAIN_HOUR\n");
		const { classStatement } = session as any;
		const calls = async (...refs: string[]) => {
			const out = await survey({ ...planObj, title: "x", goal: "", nodes: refs.map((ref, i) => ({ id: `s${i}`, kind: "step", text: "x", ref })), edges: [] } as any);
			expect(out).not.toContain("(cut");
			return out.split("\n").filter((line) => /^(Snow|Rain|Of|RunDS\().*:$/.test(line));
		};
		try {
			expect(await calls("Snow.Gauge", "Snow.Gauge.Read", "Of", "Rain.Days", "Snow.Melt.Days", "Rain.Hours")).toEqual([
				`Snow.Gauge, called from another script as CreateUdObject("Snow.Gauge", {...}):`,
				`Snow.Gauge.Read, called from another script as CreateUdObject("Snow.Gauge", {...}):Read(...):`,
				`Of, called from another script as ExecFunction("Snow.Melt.Of", {...}):`,
				`Rain.Days, called from another script as ExecFunction("Rain.Days", {...}):`,
				`Snow.Melt.Days, called from another script as ExecFunction("Snow.Melt.Days", {...}):`,
				// A data source stands among the data sources, and only there.
				`RunDS("Rain.Hours") runs src/Rain/Hours.ds.txt:`,
			]);
			// The agent asks for a script by its whole name, and another has a procedure of that last name.
			expect((await readContext([{ procedure: "Rain.Days" }])).split("\n").slice(1, 3)).toEqual([`PROCEDURE Rain.Days, in src/Rain/Days.ssl, called from another script as ExecFunction("Rain.Days", {...}):`, ":PROCEDURE Sum;"]);
			expect(await readContext([{ procedure: "Snow.Gauge" }])).toContain(`PROCEDURE Snow.Gauge, in src/Snow/Gauge.ssl, called from another script as CreateUdObject("Snow.Gauge", {...}):\n:CLASS Gauge;`);
			// Where the server does not say what the script is, nothing is said of how it is called.
			Object.assign(session, { classStatement: async () => Promise.reject(new Error("The server is gone.")) });
			expect(await calls("Snow.Gauge")).toEqual(["Snow.Gauge:"]);
			expect(await readContext([{ procedure: "Snow.Gauge" }])).toContain("PROCEDURE Snow.Gauge, in src/Snow/Gauge.ssl:\n:CLASS Gauge;");
		} finally {
			Object.assign(session, { classStatement });
			restore();
		}
	});

	test("[REQ-20] the build of a procedure is told how to call the class and the script that it is to call", async () => {
		const units = [{ name: "ValidateFields", script: "src/SampleFlow.ssl", nodes: ["n2"], calls: ["Snow.Gauge", "Snow.Melt.Of", "Len"] }];
		const chart = setupPlanWorkspace().planObj;
		const { planPath } = setupPlanWorkspace({ planDoc: printSpec("# Plan Doc\n## Prior art\nNone.", units, chart.nodes.map((n) => ({ node: n.id, becomes: "ValidateFields" })), planHash(chart)) });
		const { restore } = rainAndSnow({ "src/Snow/Gauge.ssl": [":CLASS Gauge", "Read"], "src/Snow/Melt.ssl": ["Of"] });
		const { classStatement } = session as any;
		const told: string[] = [];
		onAgentAskHook = (input: any) => void told.push(String(input?.text ?? ""));
		agentReplyText = "```ssl\n:PROCEDURE ValidateFields;\n:ENDPROC;\n```";
		const calls = async () => {
			told.length = 0;
			updateAssist(planPath, { run: undefined });
			resetBuildRuns();
			await startBuild(planPath);
			const [prompt] = told.filter((text) => text.startsWith("PLAN STAGE: build\n"));
			return prompt!.split("\n").filter((line) => /^Snow\.\w+(\.\w+)?(, called here as .*)?:$/.test(line));
		};
		try {
			const of = `Snow.Melt.Of, called here as ExecFunction("Snow.Melt.Of", {...}):`;
			expect(await calls()).toEqual([`Snow.Gauge, called here as CreateUdObject("Snow.Gauge", {...}):`, of]);
			Object.assign(session, { classStatement: async () => Promise.reject(new Error("The server is gone.")) });
			expect(await calls()).toEqual(["Snow.Gauge:", of]);
		} finally {
			Object.assign(session, { classStatement });
			closeReview();
			restore();
		}
	});

	test("[REQ-18] the code of the linked steps is whole while the survey has room for it, and otherwise cut to equal shares of what the data sources leave", async () => {
		const { planObj } = setupPlanWorkspace();
		const long = ["OfDay", "OfWeek", "OfMonth", "OfSeason", "OfYear", "OfDecade"];
		const { restore } = rainAndSnow({ "src/Rain/Sums.ssl": [...long, "Brief", "Longest"] });
		const { use, leave } = smallAndLarge();
		const texts = [...long.map((name) => `:PROCEDURE ${name};\n${`nRain := nRain + 1; /* ${name};\n`.repeat(50)}:ENDPROC;`), ":PROCEDURE Brief;\n:RETURN 1;\n:ENDPROC;", `:PROCEDURE Longest;\n${"nRain := nRain + 1;\n".repeat(1000)}:ENDPROC;`];
		diskFiles.set("/ws/src/Rain/Sums.ssl", texts.join("\n"));
		diskFiles.set("/ws/src/Rain/DayList.ds", "SELECT DAY, RAIN FROM RAIN_DAY\n");
		const lists = [1, 2, 3, 4, 5].map((n) => `HourList${n}`);
		for (const name of lists) diskFiles.set(`/ws/src/Rain/${name}.ds`, "SELECT HOUR, RAIN FROM RAIN_HOUR\n".repeat(420));
		const surveyOf = (...names: string[]) => survey({ ...planObj, title: "x", goal: "", nodes: [...names, "DayList"].map((name, i) => ({ id: `s${i}`, kind: "step", text: "x", ref: name.includes("List") ? `Rain.${name}` : `Rain.Sums.${name}` })), edges: [] } as any);
		/** How much of the code of each is in it. */
		const given = (out: string) => out.slice(0, out.indexOf("DATA SOURCES")).split(/^Rain\.Sums\.\w+, called from another script as ExecFunction\("Rain\.Sums\.\w+", \{\.\.\.\}\):\n/m).slice(1).map((code) => code.trimEnd().replace(/ … \(cut short\)$/, "").length);
		try {
			use("small");
			const lengths = [...long, "Brief"].map((_, i) => texts[i]!.length);
			// Three of some 1,500 characters and the short one fit: nothing is cut.
			const some = await surveyOf(...long.slice(0, 3), "Brief");
			expect([given(some), some.includes("(cut")]).toEqual([[...lengths.slice(0, 3), lengths[6]!], false]);
			// Six do not. The short one is whole still, the others are cut at the same place, to a word, and together they fill the survey.
			const all = await surveyOf(...long, "Brief");
			expect(all).toContain('RunDS("Rain.DayList") runs src/Rain/DayList.ds:\nSELECT DAY, RAIN FROM RAIN_DAY');
			expect(all).not.toContain("(cut here");
			const shares = given(all);
			expect([shares.length, shares[6], Math.max(...shares.slice(0, 6)) - Math.min(...shares.slice(0, 6)) < 30]).toEqual([7, lengths[6]!, true]);
			expect([all.length > 5900, all.length <= 6000]).toEqual([true, true]);
			// Much else to say leaves them a part of their own.
			const crowded = given(await surveyOf(...long, "Brief", ...lists)).reduce((sum, share) => sum + share, 0);
			expect([crowded > 1600, crowded <= 1800]).toEqual([true, true]);
			// A large model has room for all of it and for longer ones, and for more beside much else.
			use("large");
			expect(given(await surveyOf(...long, "Brief", "Longest"))).toEqual([...lengths, texts[7]!.length]);
			expect(given(await surveyOf(...long, "Brief", ...lists))).toEqual(lengths);
		} finally {
			leave();
			restore();
		}
	});

	test("[REQ-13] the check of a chart says which linked code is not there, of a step and a decision as of a call", async () => {
		setupPlanWorkspace();
		const { restore } = rainAndSnow({ "src/Snow/Melt.ssl": ["Of"], "src/Rain/Days.ssl.txt": ["Sum"] });
		const { workspaceSymbols } = session;
		const asked = new Set<string>();
		session.workspaceSymbols = async (name) => (asked.add(name), workspaceSymbols(name));
		const refs = ["Snow.Melt.Of", "Rain.Days", "src/Rain/Days.ssl.txt", "Snow.Melt.Late", "Rain.Days.Sum", "Rain.Weeks", "Rain.Days.Of"];
		const step = (at: number) => ({ id: `s${at + 1}`, kind: ["step", "decision", "call"][at % 3], text: `Step ${at + 1}`, ref: refs[at] });
		const ends = [{ id: "s0", kind: "start", text: "A day", ref: "Nowhere.At.All" }, { id: "s8", kind: "end", text: "Done", ref: "Nowhere.At.All" }];
		const nodes = [ends[0], ...refs.map((_, at) => step(at)), ends[1]];
		const text = printPlan({ version: 1, title: "The melt of a day", groups: [], nodes, edges: nodes.slice(1).map((n, i) => ({ from: nodes[i]!.id, to: n!.id })) } as any);
		const model = monaco.editor.createModel(text, "json", monaco.Uri.file("/ws/design/Melt.plan.json"));
		const said = () => (snapshot(diagnostics)[model.uri.toString()] ?? []).filter((d: any) => d.code === "plan-unresolved-ref").map((d: any) => [text.split("\n")[d.line - 1]!.match(/"id": "(\w+)"/)?.[1], d.message]);
		try {
			trackPlan(model);
			await settled(() => said().length > 0);
			expect(said()).toEqual([["s4", "Snow.Melt.Late"], ["s6", "Rain.Weeks"], ["s7", "Rain.Days.Of"]].map(([id, ref]) => [id, `Nothing in the workspace is called ${ref}.`]));
			// A path is looked for among the files: the server is asked for names only.
			expect([...asked]).toEqual(["Of", "Days", "Late", "Sum", "Weeks"]);
		} finally {
			model.dispose();
			restore();
		}
	});

	test("[REQ-13] a chart that cannot be read is marked in the Problems at the place its own message leads to", async () => {
		setupPlanWorkspace();
		const lines = printPlan({ version: 1, title: "The snow of a day", groups: [], nodes: [{ id: "n1", kind: "start", text: "Start" }, { id: "n2", kind: "end", text: "End" }], edges: [] }).trimEnd().split("\n");
		const step = lines.findIndex((line) => line.includes('"n2"'));
		const marked = async (text: string) => {
			const model = monaco.editor.createModel(text, "json", monaco.Uri.file("/ws/design/Snow.plan.json"));
			const said = () => (snapshot(diagnostics)[model.uri.toString()] ?? []) as any[];
			try {
				trackPlan(model);
				await settled(() => said().length > 0);
				return said().map((d) => [d.code, d.message, d.line, d.column, d.endLine, d.endColumn]);
			} finally {
				model.dispose();
			}
		};
		const odd = lines.with(step, lines[step]!.replace('"end"', '"stop"'));
		expect(parsePlan(odd.join("\n")).at).toEqual({ line: step + 1, column: 1 });
		expect(await marked(odd.join("\n"))).toEqual([["plan-unreadable", 'Node n2 has an unknown kind: "stop".', step + 1, 1, step + 1, odd[step]!.length + 1]]);
		const open = lines.with(step - 1, lines[step - 1]!.replace(/,$/, ""));
		const { line, column } = parsePlan(open.join("\n")).at!;
		expect((await marked(open.join("\n"))).map((one) => one.slice(2, 4))).toEqual([[line, column]]);
		// No place is named: the first line has it.
		expect(await marked('{ "version": 2 }')).toEqual([["plan-unreadable", "This plan is version 2; SSL Studio reads version 1.", 1, 1, 1, 2]]);
	});

	test("[REQ-13] a chart drawn by hand is compared with its script and the stages with its regions, whichever ending a script has", async () => {
		const { planPath, planObj } = setupPlanWorkspace();
		const { scriptCalls, scratchSymbols } = session as any;
		const nodes = [{ id: "s1", kind: "step", text: "Add up the rain", ref: "Rain.Days.DaySum" }, { id: "s2", kind: "decision", text: "Above the mark?", ref: "Rain.Levels.IsAbove" }];
		Object.assign(session, {
			scriptCalls: async (uri: string) => (/\/Melt\.(ssl|srvscr)(\.txt)?$/.test(uri) ? { name: "Snow.Melt", procedures: [{ name: "Report", line: 1 }], edges: [{ from: "Report", target: "Rain.Days.DaySum.Of", resolved: true, to: { script: "/ws/src/Rain.Days/DaySum.ssl", procedure: "Of" } }] } : null),
			scratchSymbols: async (text: string) => [...text.matchAll(/region (\w+);/g)].map(([, name]) => ({ name, kind: monaco.languages.SymbolKind.Namespace, children: [] })),
		});
		const groups = [{ id: "g1", name: "Adding" }, { id: "g2", name: "Judging" }];
		const staged = nodes.map((n, i) => ({ ...n, group: groups[i]!.id }));
		try {
			for (const target of ["src/Snow/Melt.ssl", "src/Snow/Melt.ssl.txt", "src/Snow/Melt.srvscr", "src/Snow/Melt.srvscr.txt"]) {
				diskFiles.set(`/ws/${target}`, "/* region Adding;\n:PROCEDURE Report;\n:ENDPROC;\n/* endregion;\n");
				const items = await readDrift(monaco.Uri.file(planPath).toString(), { ...planObj, groups, nodes: staged, edges: [], targets: [target] } as any);
				expect(items.map((d: any) => [d.kind, d.node, d.unit])).toEqual([["orphan", "s2", "Judging"], ["missing-call", "s2", target]]);
			}
		} finally {
			Object.assign(session, { scriptCalls, scratchSymbols });
		}
	});

	test("[REQ-13] the name of a script leads to it and to its own statements, also with .txt behind its ending", async () => {
		setupPlanWorkspace();
		const scripts = ["DaySum.ssl", "DayTotal.ssl.txt", "DayLog.srvscr", "DayMark.srvscr.txt"];
		// Another script has procedures that are called as these scripts are.
		const { restore } = rainAndSnow({ "src/Snow/Sums.ssl": scripts.map((file) => file.split(".")[0]!), ...Object.fromEntries(scripts.map((file, i) => [`src/Rain.Days/${file}`, [`:RETURN ${i}`, "Whole"]])) });
		try {
			for (const [i, file] of scripts.entries()) {
				const [name, script] = [file.split(".")[0]!, `src/Rain.Days/${file}`];
				for (const ref of [`Rain.Days.${name}`, script, file, script.replaceAll("/", "\\")]) {
					expect([ref, await resolveReference(ref)]).toMatchObject([ref, { name, script, line: 1 }]);
					expect([ref, await readProcedurePreview(undefined, { name: ref })]).toEqual([ref, { name, script, line: 1, endLine: 1, code: `:RETURN ${i};` }]);
				}
				expect(await readProcedurePreview(undefined, { name: `Rain.Days.${name}.Whole` })).toMatchObject({ name: "Whole", script, line: 2, endLine: 4 });
			}
			expect(await resolveReference("DaySum")).toMatchObject({ name: "DaySum", script: "src/Snow/Sums.ssl", line: 1 });
			expect(await resolveReference("Day.ssl.txt")).toBeNull();
		} finally {
			restore();
		}
	});

	test("[REQ-13] a name with dots leads to the script it says, and to none where that one is not there", async () => {
		setupPlanWorkspace();
		const { restore } = rainAndSnow({ "src/Snow/Melt.ssl": ["Of", "Late"], "src/Rain.Days/DaySum.ssl": ["Before", "Of"], "src/Rain/DaySum.ssl": ["Of"], "src/Rain.Days/DayTotal.ssl.txt": ["Whole"] });
		for (const file of ["Snow/DayList.ds", "Rain.Days/DayListOld.ds", "Rain.Days/DayList.ds", "Rain.Days/Levels.ds.txt"]) diskFiles.set(`/ws/src/${file}`, `SELECT 1 FROM ${file.split("/")[0]}\n`);
		const found = async (ref: string) => {
			const at = await resolveReference(ref);
			return at && [at.script, at.line];
		};
		try {
			expect(await found("Rain.Days.DaySum.Of")).toEqual(["src/Rain.Days/DaySum.ssl", 4]);
			expect(await found("rain.daysum.of")).toEqual(["src/Rain/DaySum.ssl", 1]);
			expect(await found("Rain.Days.DayList")).toEqual(["src/Rain.Days/DayList.ds", 1]);
			// Others have a procedure or a file of that last name.
			expect([await found("Rain.Weeks.WeekSum.Of"), await found("Snow.Days.DayList"), await found("Rain.Days.Day")]).toEqual([null, null, null]);
			// A procedure that is not in its script yet leads to the script.
			expect(await found("Rain.Days.DaySum.ToCome")).toEqual(["src/Rain.Days/DaySum.ssl", 1]);
			// Files as they are handed out, with .txt behind their own ending.
			expect(await found("Rain.Days.DayTotal")).toEqual(["src/Rain.Days/DayTotal.ssl.txt", 1]);
			expect(await found("Rain.Days.DayTotal.Whole")).toEqual(["src/Rain.Days/DayTotal.ssl.txt", 1]);
			expect(await resolveReference("src\\Rain.Days\\DayTotal.ssl.txt")).toMatchObject({ name: "DayTotal", script: "src/Rain.Days/DayTotal.ssl.txt" });
			expect(await readProcedurePreview(undefined, { name: "Rain.Days.Levels" })).toMatchObject({ name: "Levels", script: "src/Rain.Days/Levels.ds.txt", code: "SELECT 1 FROM Rain.Days" });
		} finally {
			restore();
		}
	});

	test("[REQ-18][REQ-19][REQ-20][REQ-23][REQ-24][CTR-06][ERR-09] B2: RO workspace blocks refine, writeSpec, answer, startBuild, discardRun & writeTests BEFORE spending LLM turns or writing", async () => {
		const { planPath } = setupPlanWorkspace({ readOnly: true, built: true });
		await refine(planPath);
		await writeSpec(planPath);
		await startBuild(planPath);
		await writeTests(planPath);
		answer(planPath, "Which table?", "SAMPLES");
		discardRun(planPath);
		flush();

		expect(agentAskCalls).toBe(0);
		expect(writeCalls.length).toBe(0);
		expect(snapshot(state).messages.some((m) => m.text.toLowerCase().includes("read-only"))).toBe(true);
	});

	test("[REQ-23] what the language server finds in a test script is mended with edits, not by writing the script again", async () => {
		const { planPath } = setupPlanWorkspace({ readOnly: false, built: true });
		const analyzed = (session as any).analyze;
		(session as any).analyze = async (text: string) => ({
			...(await analyzed(text)),
			diagnostics: text.includes("nSpare") ? [{ line: 3, severity: 2, code: "unused_variable", message: "Variable 'nSpare' is declared but never used" }] : [],
		});
		const asked: string[] = [];
		agentReplyText = "```ssl\n/* Path 1: main;\n:PROCEDURE RunTests;\n\t:DECLARE nSpare;\n\t:RETURN .T.;\n:ENDPROC;\n```";
		onAgentAskHook = async (input: any) => {
			asked.push(input.text);
			if (asked.length === 2) agentReplyText = "```ssl\n<<<<<<< SEARCH\n\t:DECLARE nSpare;\n=======\n>>>>>>> REPLACE\n```";
		};
		try {
			await writeTests(planPath);
			flush();
			expect(asked.length).toBe(2);
			expect(asked[1]).toContain("one edit for each place");
			expect(asked[1]).toContain("nSpare");
			expect(review()!.proposed).toContain(":PROCEDURE RunTests;\n\t:RETURN .T.;");
			expect(review()!.note).toBeUndefined();
		} finally {
			(session as any).analyze = analyzed;
			onAgentAskHook = null;
			closeReview();
			flush();
		}
	});

	test("[REQ-13] a build can be accepted when the tab of its plan was closed while it was reviewed", async () => {
		const { planPath, planObj } = setupPlanWorkspace({ readOnly: false, built: true });
		diskFiles.delete("/ws/src/NewTarget.ssl");
		updateAssist(planPath, {
			run: {
				planHash: planHash(planObj), prints: nodePrints(planObj), model: "ollama/qwen3", started: "2026-12-05T00:00:00Z", status: "done", tokens: 1, cost: 0, budget: { tokens: 400000 },
				map: [{ node: "n2", unit: "ValidateFields" }], accepted: [],
				units: [{ name: "ValidateFields", script: "src/NewTarget.ssl", signature: ":PROCEDURE ValidateFields;", nodes: ["n2"], status: "passed", attempts: 1, code: ":PROCEDURE ValidateFields;\n\t:RETURN .T.;\n:ENDPROC;" }],
			} as any,
		});
		flush();
		await reviewBuild(planPath);
		flush();
		diskFiles.set(planPath, documents.get(planPath)!.model.getValue());
		documents.get(planPath)!.model.dispose();
		documents.delete(planPath);
		setState((s) => {
			for (const g of s.groups) g.tabs = g.tabs.filter((tab) => tab !== planPath);
			s.messages = [];
		});
		flush();
		try {
			await review()!.onAccept(review()!.proposed);
			flush();
			expect(diskFiles.get("/ws/src/NewTarget.ssl")).toContain(":PROCEDURE ValidateFields;");
			// Recorded in the plan, which is open again for it.
			expect(JSON.parse(documents.get(planPath)!.model.getValue()).built.units.map((u: any) => u.name)).toContain("ValidateFields");
			expect(snapshot(state).messages.map((m) => m.text)).toEqual(["Created src/NewTarget.ssl."]);
		} finally {
			closeReview();
			flush();
		}
	});

	test("[REQ-13] accepting a build records what its code calls, so that those calls are no difference", async () => {
		const { scriptCalls, scratchCalls, scratchTree } = session as any;
		const call = (target: string, script?: string, procedure?: string) => ({ from: "ValidateFields", target, resolved: Boolean(script), ...(script ? { to: { script: `/ws/${script}`, procedure } } : {}) });
		const later = globalThis.setTimeout;
		const inScript = [call("Lots.Lot.IsOpen", "src/Lots/Lot.ssl", "IsOpen"), call("Lots.Lot.Gone"), call("oGauge:Read", "src/Rain/Gauge.ssl", "Read"), call("Mean", "src/NewTarget.ssl", "Mean"), call("Days.Of", "Days.ssl", "Of")];
		let edges = inScript;
		const isWritten = () => diskFiles.has("/ws/src/NewTarget.ssl");
		/** What the server says of a text that is meant for the script. Without one it does not say where the calls go. */
		const plain = () => [{ from: "ValidateFields", target: "Lots.Lot.IsOpen", resolved: true }];
		let answer: (text: string) => Promise<unknown> | unknown = () => edges;
		/** Each text that was asked about, and whether the script had been written by then. */
		let asked: { text: string; written: boolean }[] = [];
		Object.assign(session, {
			scriptCalls: async (uri: string) => (uri === "file:///ws/src/NewTarget.ssl" && isWritten() ? { name: "NewTarget", procedures: [{ name: "ValidateFields", line: 1 }], edges } : null),
			scratchCalls: async (text: string, file?: string) => {
				asked.push({ text, written: isWritten() });
				return file === "/ws/src/NewTarget.ssl" ? answer(text) : plain();
			},
		});
		/** What is recorded for the procedure when its build is accepted, and the plan with it. */
		const accept = async (edited = (text: string) => text) => {
			const { planPath, planObj } = setupPlanWorkspace({ readOnly: false, built: true });
			diskFiles.delete("/ws/src/NewTarget.ssl");
			asked = [];
			updateAssist(planPath, {
				run: {
					planHash: planHash(planObj), prints: nodePrints(planObj), model: "ollama/qwen3", started: "2026-12-05T00:00:00Z", status: "done", tokens: 1, cost: 0, budget: { tokens: 400000 },
					map: [{ node: "n2", unit: "ValidateFields" }], accepted: [],
					units: [{ name: "ValidateFields", script: "src/NewTarget.ssl", signature: ":PROCEDURE ValidateFields;", nodes: ["n2"], status: "passed", attempts: 1, code: ":PROCEDURE ValidateFields;\n\t:RETURN .T.;\n:ENDPROC;" }],
				} as any,
			});
			flush();
			await reviewBuild(planPath);
			flush();
			await review()!.onAccept(edited(review()!.proposed));
			flush();
			// While it is accepted no other file can be opened: once the script is there, nothing is waited for.
			expect(asked.filter((each) => each.written)).toEqual([]);
			const plan = JSON.parse(documents.get(planPath)!.model.getValue());
			return { also: plan.built.units.find((u: any) => u.name === "ValidateFields").also, told: async () => (await readDrift(monaco.Uri.file(planPath).toString(), plan)).filter((d: any) => d.unit === "ValidateFields").map((d: any) => d.message) };
		};
		try {
			const { also, told } = await accept();
			// By whole names, however the code writes them.
			expect(also).toEqual(["Lots.Lot.IsOpen", "Rain.Gauge.Read", "src.NewTarget.Mean", "Days.Of"]);
			expect(await told()).toEqual([]);
			edges = [...inScript, call("oPillow:Read", "src/Snow/Pillow.ssl", "Read")];
			expect(await told()).toEqual(["ValidateFields also calls oPillow:Read, which the chart does not show."]);
			edges = inScript;
			// Its own procedure by the whole name: the server looks for a file, which is not there yet.
			(session as any).scratchTree = async () => ["ValidateFields", "Mean"].map((name, i) => ({ kind: "procedure", name, range: { start: { line: i * 4 }, end: { line: i * 4 + 2 } } }));
			answer = () => [call("SRC.newtarget.mean")];
			expect((await accept()).also).toEqual(["src.NewTarget.Mean"]);
			// Another script's `Mean`, and the script itself, are not.
			answer = () => [call("Other.NewTarget.Mean"), call("src.NewTarget")];
			expect((await accept()).also).toBeUndefined();
			(session as any).scratchTree = scratchTree;
			// The last call was taken out in the review, where the proposed text has it still.
			const taken = (text: string) => `${text}/* Checked by hand;\n`;
			answer = (text) => (text.includes("by hand") ? [] : edges);
			expect((await accept(taken)).also).toBeUndefined();
			expect((await accept()).also).toHaveLength(4);
			// A server that fails, or never answers, leaves the calls of the proposed text. Its four seconds are short ones here.
			globalThis.setTimeout = ((run: () => void, ms = 0, ...more: unknown[]) => later(run, ms / 100, ...more)) as typeof setTimeout;
			const silent = () => new Promise(() => {});
			for (const fails of [silent, () => Promise.reject(new Error("gone"))]) {
				answer = fails;
				expect((await accept()).also).toEqual(["Lots.Lot.IsOpen"]);
				answer = (text) => (text.includes("by hand") ? fails() : edges);
				expect((await accept(taken)).also).toHaveLength(4);
			}
			globalThis.setTimeout = later;
			// Where another project is opened meanwhile, nothing is written or recorded, and that one is told nothing.
			answer = (text) => {
				if (!text.includes("by hand")) return edges;
				setState((s) => {
					s.workspace = { root: "/other", name: "Other", folders: [{ path: "/other", name: "Other", primary: true, readOnly: false }] };
					s.messages = [];
				});
				flush();
				return edges;
			};
			expect([(await accept(taken)).also, isWritten(), snapshot(state).messages]).toEqual([undefined, false, []]);
		} finally {
			globalThis.setTimeout = later;
			Object.assign(session, { scriptCalls, scratchCalls, scratchTree });
			closeReview();
			flush();
		}
	});

	const specReply = (questions: unknown[]) =>
		[
			"<<<SPEC",
			"# Plan Doc\n## Prior art\nNone.",
			"<<<UNITS",
			JSON.stringify([{ name: "ValidateFields", script: "SampleFlow.ssl", nodes: ["n1", "n2", "n3"], lines: 12 }]),
			"<<<MAP",
			JSON.stringify([{ node: "n2", becomes: "ValidateFields" }]),
			"<<<QUESTIONS",
			JSON.stringify(questions),
			"<<<END",
		].join("\n");
	const decisionsNow = (path: string) => (JSON.parse(documents.get(path)!.model.getValue()).decisions ?? []) as { question: string; [key: string]: unknown }[];

	test("[REQ-19] a plan doc that assumed answers is read with them, and approving it answers them", async () => {
		const { planPath, planDocPath } = setupPlanWorkspace({ readOnly: false, planDoc: "" });
		diskFiles.delete(planDocPath);
		const before = decisionsNow(planPath).length;
		agentReplyText = specReply([{ question: "Which table?", node: "n2", assumed: "SAMPLES" }]);
		await writeSpec(planPath);
		expect(review()).not.toBeNull();
		expect(review()!.checks?.some((c) => c.ok === null && c.detail?.includes("Which table? SAMPLES"))).toBe(true);
		// The unit goes in the script the plan names.
		expect(review()!.proposed).toContain('"script": "src/SampleFlow.ssl"');
		// Your own words in the review are the answer that counts.
		await review()!.onAccept(review()!.proposed.replace("** SAMPLES", "** ORDERS"));
		closeReview();
		flush();
		expect(decisionsNow(planPath).slice(before)).toEqual([{ question: "Which table?", node: "n2", answer: "ORDERS" }]);
		expect(await specState(planPath)).toBe("current");
	});

	test("[REQ-19] rejecting it leaves the questions to answer, and one with no assumption holds the doc back", async () => {
		const { planPath, planDocPath } = setupPlanWorkspace({ readOnly: false, planDoc: "" });
		diskFiles.delete(planDocPath);
		const before = decisionsNow(planPath).length;
		agentReplyText = specReply([{ question: "Which table?", assumed: "SAMPLES" }]);
		await writeSpec(planPath);
		await review()!.onReject!();
		closeReview();
		flush();
		expect(decisionsNow(planPath).slice(before)).toEqual([{ question: "Which table?", suggested: ["SAMPLES"] }]);

		const again = setupPlanWorkspace({ readOnly: false, planDoc: "" });
		diskFiles.delete(again.planDocPath);
		agentReplyText = specReply([{ question: "Which table?", assumed: "SAMPLES" }, { question: "Who may release?" }]);
		await writeSpec(again.planPath);
		flush();
		expect(review()).toBeNull();
		expect(decisionsNow(again.planPath).map((d) => d.question)).toEqual(expect.arrayContaining(["Which table?", "Who may release?"]));
	});

	test("[REQ-18] a model with room is given the code of the procedures the chart's words match, and of the ones beside them", async () => {
		const { planObj } = setupPlanWorkspace({ readOnly: false });
		diskFiles.set("/ws/src/Helper.ssl", ":PROCEDURE ValidateIt;\n:RETURN 1;\n:ENDPROC;\n:PROCEDURE Beside;\n:RETURN 2;\n:ENDPROC;\n");
		const { workspaceSymbols, scratchTree } = session as any;
		const { use, leave } = smallAndLarge();
		(session as any).workspaceSymbols = async () => [{ name: "ValidateIt", kind: 12, location: { uri: "file:///ws/src/Helper.ssl", range: { start: { line: 0 }, end: { line: 0 } } } }];
		(session as any).scratchTree = async () => ["ValidateIt", "Beside"].map((name, i) => ({ kind: "procedure", name, range: { start: { line: i * 3 }, end: { line: i * 3 + 2 } } }));
		searchScanHits.push({ path: "/ws/src/Helper.ssl", line: 1, text: ":PROCEDURE ValidateIt;" });
		try {
			use("large");
			const large = await survey(planObj);
			expect(large).toContain(":PROCEDURE ValidateIt;\n:RETURN 1;\n:ENDPROC;");
			expect(large).toContain(":PROCEDURE Beside;\n:RETURN 2;\n:ENDPROC;");
			// A line found by several of the chart's words is told once.
			expect(large.split("src/Helper.ssl:1:")).toHaveLength(2);
			use("small");
			const small = await survey(planObj);
			expect(small).toContain("ValidateIt in src/Helper.ssl");
			expect(small).not.toContain(":RETURN 1;");
		} finally {
			Object.assign(session, { workspaceSymbols, scratchTree });
			leave();
		}
	});

	test("[REQ-08] what a build is judged by holds the strict check's findings, but not an unused variable or a listed global", async () => {
		const { read } = await import("../src/view/plan/buildRun");
		const kept = session.sslSettings;
		strictAnswer = [
			{ code: "undeclared_variable", severity: 2, message: "Variable 'EXITFOR' is not declared", line: 4 },
			{ code: "undeclared_variable", severity: 2, message: "Variable 'gsSite' is not declared", line: 5 },
			{ code: "unused_variable", severity: 4, message: "Variable 'nA' is declared but never used", line: 2 },
		];
		session.sslSettings = () => ({ diagnostics: { globals: ["GSSITE"] } });
		try {
			expect((await read("x := 1;")).findings).toEqual([strictAnswer[0]!]);
			// With the check on in the style profile the editor's answer holds the finding too: it is said once.
			const analyze = session.analyze;
			session.analyze = async () => ({ diagnostics: [strictAnswer![0]!], symbols: [], timedOut: false });
			try {
				expect((await read("x := 1;")).findings).toEqual([strictAnswer[0]!]);
			} finally {
				session.analyze = analyze;
			}
			// A server that gave no answer to it leaves the editor's findings as they are.
			strictAnswer = null;
			expect((await read("x := 1;")).findings).toEqual([]);
		} finally {
			strictAnswer = null;
			session.sslSettings = kept;
		}
	});

	test("[REQ-18] a refine that asks to read what it was given is taken as answered, and does not cost a turn", async () => {
		const { planPath } = setupPlanWorkspace({ readOnly: false });
		agentReplyText = `<<<QUESTIONS\n[{"question":"Which status?"}]\n>>>QUESTIONS\n<<<CONTEXT\n[{"element":"the SAMPLES table"}]\n>>>CONTEXT`;
		await refine(planPath);
		flush();
		expect(agentAskCalls).toBe(1);
		expect(decisionsNow(planPath).some((d) => d.question === "Which status?")).toBe(true);
	});

	test("[REQ-22][REQ-23][CTR-06][ERR-09] B3: reviewBuild & writeTests pass target path into openReview() and guard RO before backend.write", async () => {
		const { planPath, planObj } = setupPlanWorkspace({ readOnly: false, built: true });
		// Populate a passed build unit waiting for review
		updateAssist(planPath, {
			run: {
				planHash: planHash(planObj),
				prints: nodePrints(planObj),
				model: "ollama/qwen3",
				started: "2026-12-05T00:00:00Z",
				status: "done",
				tokens: 100,
				cost: 0,
				budget: { tokens: 400000 },
				map: [{ node: "n2", unit: "ValidateFields" }],
				accepted: [],
				units: [
					{
						name: "ValidateFields",
						script: "src/NewTarget.ssl",
						signature: ":PROCEDURE ValidateFields;",
						nodes: ["n2"],
						status: "passed",
						attempts: 1,
						code: ":PROCEDURE ValidateFields;\n\t:RETURN .T.;\n:ENDPROC;",
					},
				],
			} as any,
		});
		flush();
		await reviewBuild(planPath);
		flush();
		const buildRev = review();
		expect(buildRev).not.toBeNull();
		expect(buildRev!.path).toBe("/ws/src/NewTarget.ssl");
		closeReview();
		flush();

		// Now verify writeTests passes path into openReview()
		agentReplyText = "```ssl\n/* Path 1: main;\n:PROCEDURE RunTests;\n\t:RETURN .T.;\n:ENDPROC;\n```";
		await writeTests(planPath);
		flush();
		const testRev = review();
		expect(testRev).not.toBeNull();
		expect(testRev!.path).toBe("/ws/src/SampleFlowTests.ssl");
		// Runtime + source guard: flipping folder to read-only while review is open blocks onAccept without calling backend.write
		writeCalls.length = 0;
		setState((s) => {
			s.workspace = {
				...s.workspace!,
				folders: s.workspace!.folders!.map((f) => ({ ...f, readOnly: true })),
			};
		});
		flush();
		await expect(testRev!.onAccept(testRev!.proposed)).rejects.toThrow(/read-only/i);
		expect(writeCalls.length).toBe(0);
		closeReview();
		flush();

		expect(readSrc("src/view/plan/buildRun.ts")).toContain("isPathReadOnly(full,");
		expect(readSrc("src/view/plan/testScript.ts")).toContain("isPathReadOnly(full,");
	});

	test("[REQ-18][CTR-06][STATE-06] B4: acceptSuggestion & acceptAll preserve suggestions when savePlan fails (RO or failed applyText)", () => {
		const { planPath } = setupPlanWorkspace({ readOnly: true });
		const proposal = { key: "s1", type: "node" as const, temp: "t1", node: { kind: "step" as const, text: "Log error" }, why: "audit" };
		updateAssist(planPath, { suggestions: [proposal] });
		flush();

		acceptSuggestion(planPath, "s1");
		flush();
		expect(assistOf(planPath).suggestions.length).toBe(1);

		acceptAll(planPath);
		flush();
		expect(assistOf(planPath).suggestions.length).toBe(1);

		// Also isolate the post-applySuggestion savePlan() return check on a WRITABLE folder when applyText returns false
		const writable = setupPlanWorkspace({ readOnly: false });
		const doc = documents.get(writable.planPath)!;
		const origIsDisposed = doc.model.isDisposed;
		doc.model.isDisposed = () => true; // applyText refuses disposed models and returns false without throwing
		updateAssist(writable.planPath, { suggestions: [proposal] });
		flush();

		acceptSuggestion(writable.planPath, "s1");
		flush();
		expect(assistOf(writable.planPath).suggestions.length).toBe(1);

		acceptAll(writable.planPath);
		flush();
		expect(assistOf(writable.planPath).suggestions.length).toBe(1);
		doc.model.isDisposed = origIsDisposed;
	});

	test("[REQ-11][REQ-24][CTR-06][ERR-09] B5: syncMermaidToDoc checks isPathReadOnly on closed targets & checks applyText boolean before success toast", () => {
		const src = readSrc("src/view/plan/PlanView.tsx");
		const fn = between(src, "const syncMermaidToDoc = async () => {", "const findingCount = () =>");
		expect(fn).toContain("isPathReadOnly(target.path)");
		expect(fn).toContain("if (!applyText(canon, next)) return");
	});

	test("[REQ-13][REQ-24][CTR-07][ERR-09] B6: secondary multi-root paths never double-join Primary root in drift.ts & PlanView.tsx", () => {
		expect(typeof resolvePlanScriptPath).toBe("function");
		// Relative Primary path joins root cleanly
		expect(resolvePlanScriptPath("/ws", "src/Sample.ssl")).toBe("/ws/src/Sample.ssl");
		// Absolute secondary POSIX & Windows paths stay untouched when in workspace roots (never /ws//shared/...)
		expect(resolvePlanScriptPath("/ws", "/shared/Helpers/Calc.ssl")).toBe("/shared/Helpers/Calc.ssl");
		expect(resolvePlanScriptPath("C:\\ws", "D:\\shared\\Calc.ssl", ["C:\\ws", "D:\\shared"])).toBe("D:\\shared\\Calc.ssl");
		// Unregistered outside roots are refused fail-closed (C3-1)
		expect(resolvePlanScriptPath("C:\\ws", "D:\\evil\\Calc.ssl", ["C:\\ws", "D:\\shared"])).toBeNull();
		expect(scriptUri("/shared/Helpers/Calc.ssl", "/ws")).toBe("file:///shared/Helpers/Calc.ssl");

		const planViewSrc = readSrc("src/view/plan/PlanView.tsx");
		const showGraph = between(planViewSrc, "const showStepInGraph = async (", "const createDocForStep = async (");
		expect(showGraph).toContain("resolvePlanScriptPath(");
	});

	test("[REQ-08][REQ-24][CTR-06][ERR-09] B7: Palette linkDoc/unlinkDoc & PlanView createDocForStep guard RO and post-await workspace switch", () => {
		const paletteSrc = readSrc("src/view/panels/Palette.tsx");
		const linkBlock = between(paletteSrc, "const linkDoc = (d: DocFile) => {", "const openLinkedDoc = (item:");
		expect(linkBlock).toContain("isPathReadOnly(plan.path)");
		expect(linkBlock).toContain("if (!savePlan(plan.path,");

		const planViewSrc = readSrc("src/view/plan/PlanView.tsx");
		const createDoc = between(planViewSrc, "const createDocForStep = async (", "const runAlign = (");
		expect(createDoc).toContain("isReadOnly()");
		expect(createDoc).toContain("workspaceKey()");
	});

	test("[REQ-16][REQ-19][CTR-03] B8: Zero stale user-facing 'spec' copy for companion .plan.md (ADR 0033)", () => {
		expect(readSrc("src/view/plan/PlanAssistant.tsx")).not.toContain("Needs an approved spec");
		expect(readSrc("src/view/plan/PlanAssistant.tsx")).not.toContain("The agent builds from the spec");
		expect(readSrc("src/view/plan/buildRun.ts")).not.toContain("The spec lists nothing to build.");
		expect(readSrc("src/view/plan/PlanCodeDrilldown.tsx")).not.toContain("generate a spec and build");
		expect(readSrc("src/view/panels/Palette.tsx")).not.toContain("run the spec build");
	});

	test("[REQ-17] Q1: Node right-click 'Write tests' scopes to clicked step runWriteTests(n.id)", () => {
		const src = readSrc("src/view/plan/PlanView.tsx");
		const nodeMenu = between(src, "const nodeContextMenu = async (", "const edgeContextMenu = async (");
		expect(nodeMenu).toContain("else if (picked === WRITE_TESTS) void runWriteTests(n.id);");
	});

	test("[REQ-24][CTR-06][ERR-09] Q2: Upfront fail-closed RO lock in PlanView, planBridge, Palette, PlanTextView, PlanTests, PlanCodeDrilldown & PlanAssistant", () => {
		const planViewSrc = readSrc("src/view/plan/PlanView.tsx");
		expect(planViewSrc).toContain("const beginInlineEdit =");
		expect(planViewSrc).toContain("plan-readonly-pill");
		expect(readSrc("src/view/plan/planBridge.ts")).toContain("readOnly: () => boolean;");
		expect(readSrc("src/view/plan/PlanTextView.tsx")).toContain("readOnly?: boolean");
		expect(readSrc("src/view/plan/PlanTests.tsx")).toContain("readOnly?: boolean");
		expect(readSrc("src/view/plan/PlanCodeDrilldown.tsx")).toContain("readOnly?: boolean");
		expect(readSrc("src/view/plan/PlanAssistant.tsx")).toContain("isPathReadOnly(props.path)");
	});

	test("[REQ-18][REQ-19][REQ-23][CTR-04][ERR-05] Q3: Multi-turn refine, writeSpec & writeTests prompt via choose() before spending paid model tokens", async () => {
		const { planPath } = setupPlanWorkspace({ readOnly: false, model: "openrouter/paid-pro", built: true });
		chooseAnswer = null; // user cancels confirmation
		await refine(planPath);
		await writeSpec(planPath);
		await writeTests(planPath);
		flush();

		expect(chooseCalls.length).toBe(3);
		expect(chooseCalls.every((c) => c.toLowerCase().includes("cost money"))).toBe(true);
		expect(agentAskCalls).toBe(0);
	});

	test("[REQ-08][REQ-15] Q5: Unused ActivePlanBridge.setNodeRef removed cleanly", () => {
		expect(readSrc("src/view/plan/planBridge.ts")).not.toContain("setNodeRef");
		expect(readSrc("src/view/plan/PlanView.tsx")).not.toContain("setNodeRef");
	});

	test("[REQ-11][REQ-19][CTR-07][ERR-06] Q6: Mermaid import scans all multi-root folders & writeSpec uses EOL-normalized sameText conflict guard", () => {
		const cmdSrc = readSrc("src/view/commands.ts");
		const imp = between(cmdSrc, "async function importMermaidPlanCommand()", "async function gitBlameLineCommand()");
		expect(imp).toContain("isInsideWorkspace(f)");
		expect(imp).toContain("relativeInWorkspace(");

		const runSrc = readSrc("src/view/plan/run.ts");
		const onAccept = between(runSrc, "onAccept: async (reviewed) => {", "setState((s) => {");
		expect(onAccept).toContain("sameText(currentDocText, original)");
	});

	test("[REQ-05] a press on the line of an arrow that is seen reaches the wider one beneath it, which chooses the arrow", () => {
		expect(readSrc("src/view/plan/planCanvas.css")).toMatch(/\.plan-edge \.g-edge \{\s*pointer-events: none;/);
		expect(readSrc("src/view/plan/PlanView.tsx")).toContain('class="plan-edge-hit" onClick={choose}');
	});

	test("[REQ-05] a plus that is not seen takes no press, so that one meant for an arrow adds no step", () => {
		const css = readSrc("src/view/plan/planCanvas.css");
		expect(css).toMatch(/\n\.plan-port \{[^}]*opacity: 0;\s*pointer-events: none;/);
		expect(css).toMatch(/\.plan-node:hover \.plan-port,\s*\.plan-node\.selected \.plan-port,\s*\.plan-edge:hover \.plan-port:not\(\.apart\),\s*\.plan-edge\.on \.plan-port \{\s*opacity: 1;\s*pointer-events: auto;/);
		expect(readSrc("src/view/plan/PlanView.tsx")).toContain("besideLine(l.points, l.mid, [...nodeBoxById().values()])");
	});

	test("[CTR-12] 27-theme WCAG AA (>=4.5:1) contrast across Planning Mode pills, active buttons & Test Builder badges (incl. Classic Light, Stone & Split Warm)", () => {
		const css = readSrc("src/view/plan/planCanvas.css");
		// Verify strong-fg contrast fixes in planCanvas.css
		expect(css).toMatch(/\.plan-status-pill\.warn,\s*\.plan-status-menu\.warn > button\s*\{[^}]*color:\s*var\(--strong-fg\)/);
		expect(css).toMatch(/\.plan-dock-btn\.active\s*\{[^}]*color:\s*var\(--strong-fg\)/);
		expect(css).toMatch(/\.plan-test-kw\.given\s*\{[^}]*color:\s*var\(--strong-fg\)/);
		expect(css).toMatch(/\.plan-test-case-step\.journey\.active\s*\{[^}]*color:\s*var\(--strong-fg\)/);
		expect(css).toMatch(/\.plan-text-build-btn\s*\{[^}]*color:\s*var\(--strong-fg\)/);
		expect(css).toMatch(/\.plan-text-anchor-pill\s*\{[^}]*color:\s*var\(--strong-fg\)/);

		// Mathematical 27-theme sweep
		const themes = [
			...allOklchThemes().map((t) => ({ name: t.name, s: t.studio as any })),
			...(
				[
					["Classic Dark", dark],
					["Classic Light", light],
				] as const
			).map(([name, t]) => {
				const accent = t.colors["focusBorder"]!;
				return {
					name,
					s: {
						sideBg: t.colors["sideBar.background"]!,
						panelBg: (t.colors as any)["panel.background"] ?? t.colors["sideBar.background"]!,
						tabBg: t.colors["tab.inactiveBackground"]!,
						bg: t.colors["editor.background"]!,
						fg: t.colors["editor.foreground"]!,
						strongFg: t.colors["tab.activeForeground"]!,
						muted: t.colors["descriptionForeground"]!,
						accent,
						accentFg: contrast("#ffffff", accent) >= contrast("#111111", accent) ? "#ffffff" : "#111111",
						ok: t.colors["testing.iconPassed"]!,
						warning: t.colors["editorWarning.foreground"]!,
						error: t.colors["editorError.foreground"]!,
						info: t.colors["editorInfo.foreground"]!,
						inputBg: t.colors["input.background"]!,
						inputFg: t.colors["input.foreground"]!,
						editorBg: t.colors["editor.background"]!,
						editorFg: t.colors["editor.foreground"]!,
						editorStrong: t.colors["tab.activeForeground"]!,
						editorAccent: accent,
						editorOk: t.colors["testing.iconPassed"]!,
						editorWarning: t.colors["editorWarning.foreground"]!,
						editorError: t.colors["editorError.foreground"]!,
						editorInfo: t.colors["editorInfo.foreground"]!,
						editorStripBg: t.colors["tab.inactiveBackground"]!,
					},
				};
			}),
		];
		expect(themes.length).toBe(27);
		for (const { name, s } of themes) {
			const isSplit = name.startsWith("Split Warm");
			const eBg = isSplit ? s.editorBg : s.bg;
			const eTab = isSplit ? s.editorStripBg : s.tabBg;
			const eSide = isSplit ? s.editorStripBg : s.sideBg;
			const eStrong = isSplit ? s.editorStrong : s.strongFg;
			const eWarn = isSplit ? s.editorWarning : s.warning;
			const eError = isSplit ? s.editorError : s.error;
			const eOk = isSplit ? s.editorOk : s.ok;
			const eAccent = isSplit ? s.editorAccent : s.accent;
			const eFg = isSplit ? s.editorFg : s.fg;
			const pBg = s.panelBg ?? s.sideBg;
			expect(contrast(eFg, eBg), `${name} canvas node text`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(eStrong, mixSrgb(eWarn, 11, eTab)), `${name} status.warn`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(eOk, mixSrgb(eOk, 9, eTab)), `${name} status.ok`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.accent, 16, pBg)), `${name} dock.active`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.accent, 12, s.sideBg)), `${name} test-kw.given`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(eStrong, mixSrgb(eAccent, 14, eSide)), `${name} builder-tag`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.accentFg, s.accent), `${name} palette tab badge`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.inputFg, s.inputBg), `${name} plan-impl-pre`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(eStrong, mixSrgb(eError, 12, eSide)), `${name} danger:hover on editor side`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.error, 12, s.sideBg)), `${name} danger:hover on panel side`).toBeGreaterThanOrEqual(TEXT);
			// Cycle 2 D11: edge Yes/No/Missing pill labels, step badge, and RO pill across all 27 themes
			expect(contrast(mixSrgb(eOk, 82, eStrong), mixSrgb(eOk, 10, eSide)), `${name} plan-label.yes`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(mixSrgb(eWarn, 82, eStrong), mixSrgb(eWarn, 10, eSide)), `${name} plan-label.no`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(eWarn, eSide), `${name} plan-label.missing`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(mixSrgb(s.accent, 75, s.strongFg), mixSrgb(s.accent, 12, s.sideBg)), `${name} plan-step-badge`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(eStrong, mixSrgb(eWarn, 10, eTab)), `${name} plan-readonly-pill`).toBeGreaterThanOrEqual(TEXT);
		}
	});
});

// =============================================================================
// 2. RUNTIME BRIDGE, VIEW HELPERS, EPOCH/HANDOFF & SOURCE-INVARIANT CONTRACTS
// =============================================================================
describe("Planning Mode — Bridge, Runtime Automation, Hygiene & Source Contracts", () => {
	test("[REQ-15][KNOB-10][CTR-11][STATE-07][STATE-09] planBridge per-group registration, pendingField commit on key switch/flush, and builderRequests handoff", () => {
		const b1 = { path: "/ws/design/A.plan.json", readOnly: () => false } as any;
		const b2 = { path: "/ws/design/B.plan.json", readOnly: () => true } as any;
		const dispose1 = registerPlanBridge(b1);
		flush();
		expect(activePlanBridge()?.path).toBe("/ws/design/A.plan.json");

		// Second split/active view replaces bridge; disposing stale b1 must NOT clear b2
		const dispose2 = registerPlanBridge(b2);
		flush();
		dispose1();
		flush();
		expect(activePlanBridge()?.path).toBe("/ws/design/B.plan.json");
		dispose2();
		flush();
		expect(activePlanBridge()).toBeNull();

		// Palette tab handoff
		requestPlanPaletteTab("assistant");
		flush();
		expect(planPaletteTabRequest()?.tab).toBe("assistant");

		// Builder request queue (one-shot seq handoff)
		const reqs = builderRequests();
		reqs.ask({ nodeId: "n2" });
		flush();
		const pending = reqs.pending();
		expect(pending?.nodeId).toBe("n2");
		reqs.taken(pending!);
		flush();
		expect(reqs.pending()).toBeNull();

		// pendingField commits dirty draft when key switches or external save asks
		const commits: [string, string][] = [];
		let holdCommit: (() => void) | null = null;
		let holdTyped: (() => boolean) | null = null;
		let setKey!: (v: string) => void;
		let setVal!: (v: string) => void;
		let field!: ReturnType<typeof pendingField>;
		const disposeRoot = createRoot((dispose) => {
			const [key, _setKey] = createSignal("n1");
			const [val, _setVal] = createSignal("Initial");
			setKey = _setKey;
			setVal = _setVal;
			field = pendingField(
				{
					get value() { return val(); },
					get resetKey() { return key(); },
					onCommit: (text, k) => commits.push([k, text]),
				},
				{
					hold: (commit, typed) => {
						holdCommit = commit;
						holdTyped = typed ?? null;
						return () => {
							holdCommit = null;
							holdTyped = null;
						};
					},
				},
			);
			return dispose;
		});
		flush();
		expect(holdTyped!()).toBe(false);
		field.type("Edited step");
		expect(holdTyped!()).toBe(true);
		// External save commits pending draft without losing text
		holdCommit!();
		expect(commits).toEqual([["n1", "Edited step"]]);
		expect(holdTyped!()).toBe(false);

		// Key change commits draft under previous node's key
		field.type("Second draft");
		setKey("n2");
		setVal("Node 2");
		flush();
		expect(commits).toEqual([["n1", "Edited step"], ["n1", "Second draft"]]);
		expect(field.draft()).toBe("Node 2");
		disposeRoot();
	});

	test("[REQ-09][REQ-16][KNOB-11] PlanTextView undo/builder helpers & PlanAssistant safeDecisionsOf / resolveDriftOpenAction", () => {
		expect(planTextUndoAction({ key: "z", ctrlKey: true, metaKey: false, shiftKey: false, altKey: false }, false)).toBe("undo");
		expect(planTextUndoAction({ key: "z", ctrlKey: true, metaKey: false, shiftKey: true, altKey: false }, false)).toBe("redo");
		expect(planTextUndoAction({ key: "y", ctrlKey: true, metaKey: false, shiftKey: false, altKey: false }, false)).toBe("redo");
		expect(planTextUndoAction({ key: "z", ctrlKey: true, metaKey: false, shiftKey: false, altKey: false }, true)).toBeNull();

		const { planObj } = setupPlanWorkspace();
		expect(resolveBuilderSaveMode(planObj, null)).toBe("create");
		expect(resolveBuilderSaveMode(planObj, "missing-id")).toBe("recreate");
		const withTest = { ...planObj, tests: [{ id: "t1", title: "Valid" }] };
		expect(resolveBuilderSaveMode(withTest, "t1")).toBe("update");

		// safeDecisionsOf filters hand-edited corrupt/duplicate entries cleanly
		const dirtyPlan = {
			...planObj,
			decisions: [
				null,
				42,
				{ question: "" },
				{ question: "Use rush bench?", answer: "Yes", suggested: ["Yes", 123, ""] },
				{ question: "use rush bench?", answer: "Duplicate" },
			],
		} as any;
		const clean = safeDecisionsOf(dirtyPlan);
		expect(clean).toHaveLength(1);
		expect(clean[0]!.suggested).toEqual(["Yes"]);

		// resolveDriftOpenAction maps built unit, target script, or fallback node cleanly
		expect(
			resolveDriftOpenAction(
				{ kind: "missing-call", unit: "ValidateFields", message: "m", severity: "warning" },
				[{ name: "ValidateFields", script: "src/SampleFlow.ssl", nodes: ["n2"], calls: [] }],
				["src/SampleFlow.ssl"],
				new Set(["n2"]),
			),
		).toEqual({ kind: "unit", unit: { name: "ValidateFields", script: "src/SampleFlow.ssl", nodes: ["n2"], calls: [] } });
		expect(
			resolveDriftOpenAction(
				{ kind: "gone", unit: "RemovedProc", node: "n2", message: "m", severity: "warning" },
				[],
				["src/SampleFlow.ssl"],
				new Set(["n2"]),
			),
		).toEqual({ kind: "node", nodeId: "n2" });
	});

	test("[REQ-17][REQ-18][REQ-19][KNOB-09][CTR-04][CTR-13][STATE-10][ERR-04][ERR-07] handoff caps, surveySaid timeout note, writeSpec open-Q block, paid confirm approve, and resetAssists epoch bump", async () => {
		const { planPath, planObj } = setupPlanWorkspace({ readOnly: false, model: "openrouter/paid-pro" });

		// surveySaid appends timeout notice when nouns were unsearched
		expect(surveySaid("Hit 1", false, [])).toBe("Hit 1");
		expect(surveySaid("Nothing matched", true, ["Validate"])).toContain("NOT SEARCHED TO THE END");
		expect(surveySaid("Hit 1", false, ["Validate"])).toContain("Hit 1\nNOT SEARCHED TO THE END");

		// planAgentHandoffOptions caps scripts at 3 without ticket, attaches plan & existing scripts
		const handoffPlan = {
			...planObj,
			targets: ["src/A.ssl", "src/B.ssl", "src/C.ssl", "src/D.ssl"],
		};
		for (const f of ["/ws/src/A.ssl", "/ws/src/B.ssl", "/ws/src/C.ssl", "/ws/src/D.ssl"]) diskFiles.set(f, ":PROCEDURE P;\n:ENDPROC;");
		const opts = await planAgentHandoffOptions(planPath, handoffPlan);
		expect(opts).not.toBeNull();
		expect(opts!.attachFiles.filter((f) => f.endsWith(".ssl")).length).toBeLessThanOrEqual(3);
		expect(opts!.attachFiles).toContain(planPath);

		// writeSpec refuses BEFORE LLM or paid confirmation when plan has unanswered open questions (ERR-04)
		const withOpenQ = addQuestions(planObj, [{ question: "Which status code?" }]);
		documents.get(planPath)!.model.setValue(printPlan(withOpenQ));
		chooseCalls.length = 0;
		agentAskCalls = 0;
		await writeSpec(planPath);
		flush();
		expect(agentAskCalls).toBe(0);
		expect(chooseCalls.length).toBe(0);
		expect(snapshot(state).messages.some((m) => /question/i.test(m.text))).toBe(true);

		// confirmPaidAutomation: approves when user clicks Run, skips prompt for local/own models
		chooseCalls.length = 0;
		chooseAnswer = "Run Refine";
		expect(await confirmPaidAutomation("Refine", 4, () => true)).toBe(true);
		expect(chooseCalls.length).toBe(1);

		setState((s) => { s.settings.agentOwnModels = ["openrouter/paid-pro"]; });
		flush();
		chooseCalls.length = 0;
		expect(await confirmPaidAutomation("Refine", 4, () => true)).toBe(true);
		expect(chooseCalls.length).toBe(0);

		// resetAssists bumps assistEpoch and clears suggestions/running state (STATE-10, CTR-13)
		const epochBefore = currentAssistEpoch();
		updateAssist(planPath, { running: "refine", suggestions: [{ key: "s1", type: "node", temp: "t1", node: { kind: "step", text: "X" } } as any] });
		flush();
		stopAssist(planPath);
		resetAssists();
		flush();
		expect(currentAssistEpoch()).toBe(epochBefore + 1);
		expect(latestAssistOf(planPath).running).toBe("");
		expect(latestAssistOf(planPath).suggestions).toHaveLength(0);
	});

	test("[REQ-11][KNOB-05][KNOB-12][ERR-08] flowchartSourceRows discovery priority, project.plans default, and check.ts cadence", () => {
		const validMmd = "flowchart TD\n  A[Start] --> B[End]";
		const md = `Intro\n\`\`\`mermaid\n${validMmd}\n\`\`\`\nMore text\n`;
		const rows = flowchartSourceRows(
			{
				document: { name: "intake.md", text: md, selection: validMmd, cursorLine: 3 },
				clipboard: validMmd,
			},
			(src) => /flowchart\s+(TD|LR)/i.exec(src)?.[0] ?? null,
		);
		expect(rows.some((r) => r.value.from === "text")).toBe(true);
		expect(rows.some((r) => r.value.from === "clipboard")).toBe(true);
		expect(rows.some((r) => r.value.from === "file")).toBe(true);

		// Clipboard refused & empty Markdown document rows
		const refusedRows = flowchartSourceRows({ document: { name: "empty.md", text: "# No chart", selection: "", cursorLine: 1 }, clipboard: null }, () => null);
		expect(refusedRows.some((r) => r.value.from === "nothing")).toBe(true);
		expect(refusedRows.some((r) => r.value.from === "clipboard" && /not allowed/i.test(r.description ?? ""))).toBe(true);

		// project.plans defaults to "design" in newPlanCommand & importMermaidPlanCommand
		const cmdSrc = readSrc("src/view/commands.ts");
		expect(cmdSrc).toContain('state.project?.plans ?? "design"');

		// check.ts cadence constants (KNOB-12: 200ms plan debounce, 1500ms SSL, MAX_INDEX_RETRIES = 6)
		const checkSrc = readSrc("src/view/plan/check.ts");
		expect(checkSrc).toContain('OWNER = "plan"');
		expect(checkSrc).toContain("ms = 200");
		expect(checkSrc).toContain("delay = 1500");
		expect(checkSrc).toContain("MAX_INDEX_RETRIES = 6");
	});

	test("[CTR-02][CTR-10][CTR-11][CTR-13][ERR-02] ADR 0003 zero SSL parsing, Solid 2 & ELK recovery, drag/bridge & serialized publish invariants", () => {
		// CTR-02: src/view/plan/* never parses/tokenizes/formats SSL (LSP owns SSL)
		const planDir = resolve(import.meta.dir, "../src/view/plan");
		for (const file of readdirSync(planDir)) {
			if (!file.endsWith(".ts") && !file.endsWith(".tsx")) continue;
			const src = readFileSync(join(planDir, file), "utf8");
			expect(src, `${file} must not import an SSL parser`).not.toMatch(/sslParser|tokenizeSsl|formatSslLocal/i);
		}

		// CTR-10 & ERR-02: ELK ++layoutRun guard + error recovery, keyed edit <Show>, RegionBoundary, non-keyed Palette <Show>
		const planViewSrc = readSrc("src/view/plan/PlanView.tsx");
		expect(planViewSrc).toContain("++layoutRun");
		expect(planViewSrc).toContain("cancelActiveDrag");
		expect(planViewSrc).toContain("SUGGESTED_ONLY");
		expect(planViewSrc).toContain("nodePlace(printed, next, lead)");
		expect(planViewSrc).toContain("marqueeMoved(");
		expect(planViewSrc).toContain("props.group");
		expect(planViewSrc).toContain("nodeFor");
		expect(planViewSrc).toMatch(/\.catch\([\s\S]{0,200}notify\(/);

		const editorGroupSrc = readSrc("src/view/editor/EditorGroup.tsx");
		expect(editorGroupSrc).toContain("<RegionBoundary");
		expect(editorGroupSrc).toContain("<PlanView");

		const paletteSrc = readSrc("src/view/panels/Palette.tsx");
		expect(paletteSrc).toContain("activePlanBridge()");
		expect(paletteSrc).toContain("holdsPendingEdit");

		// CTR-13: buildRun.ts serializes writes per run file via queued `publish`
		const buildRunSrc = readSrc("src/view/plan/buildRun.ts");
		expect(buildRunSrc).toContain("const saving = new Map<string, Promise<unknown>>()");
		expect(buildRunSrc).toContain("function publish(");
	});

	test("[CTR-14] Public repository hygiene & ADR 0008 doc-table compliance across Planning Mode files", () => {
		const specPath = resolve(import.meta.dir, "../docs/features/planning-mode-and-flowcharts.md");
		const specText = readFileSync(specPath, "utf8");
		expect(checkTables(specText)).toEqual([]);

		// Zero forbidden legacy demo or credential/transcript identifiers across plan code, spec & assurance tests
		const forbidden = [/\bBAL\d{2,}\b/i, /\bservice\.json\b/, /sk-[a-zA-Z0-9]{20,}/];
		const scanFiles = [
			"src/shared/planSummary.ts",
			"docs/features/planning-mode-and-flowcharts.md",
			"test/planningModeAssurance.test.ts",
			...readdirSync(resolve(import.meta.dir, "../src/view/plan"))
				.filter((f) => /\.(ts|tsx|css)$/.test(f))
				.map((f) => `src/view/plan/${f}`),
		];
		for (const relPath of scanFiles) {
			const content = readSrc(relPath);
			for (const pat of forbidden) {
				expect(pat.test(content), `Forbidden pattern ${pat} found in ${relPath}`).toBe(false);
			}
		}
	});

	test("[REQ-24][CTR-06][ERR-09] P1-1 (Pass 1 QA ratchet): JourneyDetailBox hides Save-as-test on RO, TestCaseList refuses externalDraft & closes forms on RO, PlanTextView closes builder on RO", () => {
		const testsSrc = readSrc("src/view/plan/PlanTests.tsx");
		const journeyBox = between(testsSrc, "function JourneyDetailBox(", "export function NodeTests(");
		expect(journeyBox).toContain("readOnly?: boolean");
		expect(journeyBox).toContain("!props.readOnly");

		const nodeTests = between(testsSrc, "export function NodeTests(", "export function PlanTests(");
		expect(nodeTests).toMatch(/<JourneyDetailBox[\s\S]{0,300}readOnly=\{props\.readOnly\}/);
		const planTests = testsSrc.slice(testsSrc.indexOf("export function PlanTests("));
		expect(planTests).toMatch(/<JourneyDetailBox[\s\S]{0,300}readOnly=\{props\.readOnly\}/);

		const testList = between(testsSrc, "export function TestCaseList(", "function JourneyDetailBox(");
		expect(testList).toMatch(/if\s*\(props\.readOnly\)\s*\{\s*props\.onConsumeDraft\?\.\(\);/);
		expect(testList).toContain("() => props.readOnly");

		const textViewSrc = readSrc("src/view/plan/PlanTextView.tsx");
		expect(textViewSrc).toMatch(/props\.readOnly[\s\S]{0,120}closeBuilder\(\)/);
	});

	test("[REQ-06][REQ-24][CTR-12] P1-2 & P2-1 (Pass 1 QA ratchet): narrow compact topbar collapses Read-only/Auto-layout text & float-bar collapses labels + clamps cleanly", () => {
		const css = readSrc("src/view/plan/planCanvas.css");
		expect(css).toContain(".plan-topbar.compact .plan-readonly-text");
		expect(css).toContain(".plan-topbar.compact .plan-reset-text");
		expect(css).toContain(".plan.compact .plan-float-bar button:has(.codicon-glyph)");
		expect(css).toMatch(/\.plan-float-bar\s*\{[^}]*max-width:\s*calc\(100%\s*-\s*16px\)/);

		const planViewSrc = readSrc("src/view/plan/PlanView.tsx");
		expect(planViewSrc).toContain("clampFloatBarLeft(");
	});

	test("[REQ-24][CTR-06][ERR-09] P2-2 (Pass 1 QA ratchet): RO chart context menus & more() disable mutating actions, apply() returns boolean, and reverseSelectedEdge/createDocForStep check it", () => {
		const planViewSrc = readSrc("src/view/plan/PlanView.tsx");
		const applyFn = between(planViewSrc, "const apply = (next: Plan, selectId?: string | null, way", "const applyEdit =");
		expect(applyFn).toContain("notifyReadOnly()");
		expect(applyFn).toContain("if (!applyText(props.path, printed)) return false");

		const revFn = between(planViewSrc, "const reverseSelectedEdge =", "const resetEdgeRoute =");
		// The arrow that is chosen then goes with the edit: one that was refused chooses nothing.
		expect(revFn).toContain("apply(reverseEdge(p, e.from, e.to), undefined, { from: e.to, to: e.from });");

		const createDocFn = between(planViewSrc, "const createDocForStep = async (", "const runAlign =");
		expect(createDocFn).toContain("if (!latest || !apply(addNodeDoc(latest, node.id, rel))) return");

		const nodeMenu = between(planViewSrc, "const nodeContextMenu = async (", "const edgeContextMenu = async (");
		expect(nodeMenu).toContain("disabled: ro");
		const edgeMenu = between(planViewSrc, "const edgeContextMenu = async (", "const groupContextMenu = async (");
		expect(edgeMenu).toContain("disabled: ro");
		const groupMenu = between(planViewSrc, "const groupContextMenu = async (", "const canvasContextMenu = async (");
		expect(groupMenu).toContain("disabled: ro");
		const canvasMenu = between(planViewSrc, "const canvasContextMenu = async (", "const commitEdit =");
		expect(canvasMenu).toContain("disabled: ro");
		const moreFn = between(planViewSrc, "const more = (", "let dragging:");
		expect(moreFn).toMatch(/Auto-layout \(reset manual positions\)[\s\S]{0,140}disabled:\s*ro/);
	});

	test("[CTR-03][CTR-04][CTR-07][CTR-12][ERR-07] P3-1..P3-5 (Pass 1 QA polish): judgeUnit plan doc copy, 27-theme danger hover AA, Review RO parity, offline opencode pre-confirm check & openScript", async () => {
		// P3-1: judgeUnit says "The plan doc says it calls"
		const buildSrc = readSrc("src/view/plan/build.ts");
		expect(buildSrc).not.toContain("The spec says it calls");
		expect(buildSrc).toContain("The plan doc says it calls");

		// P3-2: danger hover buttons use var(--strong-fg) so Classic Light clears WCAG AA >= 4.5:1
		const css = readSrc("src/view/plan/planCanvas.css");
		expect(css).toMatch(/\.plan-float-bar button\.danger:hover\s*\{[^}]*color:\s*var\(--strong-fg\)/);
		expect(css).toMatch(/\.plan-test-delete-btn:hover\s*\{[^}]*color:\s*var\(--strong-fg\)/);
		expect(css).toMatch(/\.plan-text-choice-chip-x:hover\s*\{[^}]*color:\s*var\(--strong-fg\)/);

		// P3-3 & P3-5: PlanAssistant aligns hero Review button & uses multi-root openScript for built test script
		const assistantSrc = readSrc("src/view/plan/PlanAssistant.tsx");
		expect(assistantSrc).not.toContain("isReadOnly() && (canRealBuild() || hasReviewableBuild())");
		expect(assistantSrc).toContain("openScript(tests().script)");

		// P3-4: confirmPaidAutomation does not prompt when opencode is offline (status.state !== "ready")
		setupPlanWorkspace({ readOnly: false, model: "openrouter/paid-pro" });
		const prevStart = agentStartState;
		agentStartState = "off";
		setAgent((s) => {
			s.status = { state: "off" } as any;
			s.models = [];
		});
		flush();
		chooseCalls.length = 0;
		const ok = await confirmPaidAutomation("Refine", 4, () => true);
		agentStartState = prevStart;
		expect(ok).toBe(false);
		expect(chooseCalls.length).toBe(0);
	});

	test("[REQ-06][CTR-12][STATE-08] P2-A & P2-B (Pass 2 QA ratchet): floatBarPos reacts to canvas resize within same breakpoint & multi-select bar uses compact labels + kind-aware half-width", () => {
		const planViewSrc = readSrc("src/view/plan/PlanView.tsx");
		const watch = between(planViewSrc, "const watchCanvas = (", "const bindCanvas = (");
		expect(watch).toContain("setCanvasSize(");

		const floatPos = between(planViewSrc, "const floatBarPos = createMemo(() => {", "// --- Plan & Node Field Mutators");
		expect(floatPos).toContain("canvasSize()");
		expect(floatPos).toContain('floatBarHalfWidth("multi"');
		expect(floatPos).toContain('floatBarHalfWidth("edge"');
		expect(floatPos).toContain('floatBarHalfWidth(to ? "open" : "node"');

		// Multi-select bar collapses verbose labels on compact/tight canvases so 3+ nodes fit inside 310px & 410px with 0 clip
		expect(planViewSrc).toContain("MULTI_ALIGN_BUTTONS");
		expect(planViewSrc).toContain('compact() || tight() ? btn().short : btn().full');
		expect(planViewSrc).toContain('short: "H"');
		expect(planViewSrc).toContain('short: "V"');
	});

	test("[REQ-24][CTR-12] P3-A..P3-C (Pass 2 QA polish): tight breakpoint eliminates 360-374px deadband, .plan-build-bar wraps, and RO PlanTests empty copy omits Add test", () => {
		const planViewSrc = readSrc("src/view/plan/PlanView.tsx");
		expect(planViewSrc).toContain("setTight(width > 0 && width < 390)");

		const css = readSrc("src/view/plan/planCanvas.css");
		expect(css).toMatch(/\.plan-build-bar\s*\{[^}]*flex-wrap:\s*wrap/);

		const testsSrc = readSrc("src/view/plan/PlanTests.tsx");
		const nodeTests = between(testsSrc, "export function NodeTests(", "export function PlanTests(");
		expect(nodeTests).toMatch(/props\.readOnly\s*\?/);
		const planTests = testsSrc.slice(testsSrc.indexOf("export function PlanTests("));
		expect(planTests).toMatch(/props\.readOnly\s*\?/);
	});
});

// =============================================================================
// 3. CYCLE 2 REAL SOLID 2.0.3 MOUNTS & ADVERSARIAL RATCHETS (D1-D14)
// =============================================================================
describe("Cycle 2 Real Solid 2.0.3 Mounts & Adversarial Ratchets (D1-D14)", () => {
	test("[REQ-03] a chart goes to the step a search result is in, when it is opened there and when it is in front already", async () => {
		const { planPath } = setupPlanWorkspace({ readOnly: false });
		const { openFile, revealInFront } = await import("../src/view/state");
		const text = documents.get(canonical(planPath))!.model.getValue();
		const plan = (parsePlan(text) as { plan: any }).plan;
		const lines = nodeLines(text, plan);
		const [first, second] = plan.nodes.slice(1, 3).map((node: { id: string }) => lines.get(node.id)!);
		setState((s) => {
			s.centerView = "editors";
			s.groups = [{ tabs: [planPath], active: planPath, pinned: [], mode: "text" }] as any;
			s.activeGroup = 0;
			s.cursor = { line: 1, column: 1 };
		});
		flush();
		await openFile(planPath, { preview: true, reveal: { line: first, column: 5, preserveFocus: true } });
		flush();
		const dispose = createRoot((d) => {
			PlanView({ path: planPath, group: 0, mode: "chart" });
			return d;
		});
		flush();
		await Bun.sleep(5);
		flush();
		expect(state.cursor.line).toBe(first);
		// False when nothing in front takes the place that was asked for.
		expect(revealInFront(planPath, { line: second, preserveFocus: true })).toBe(true);
		flush();
		expect(state.cursor.line).toBe(second);
		dispose();
		expect(revealInFront(planPath, { line: first })).toBe(false);
		// A hit in an arrow is that arrow, on each of its lines.
		const at = text.split("\n").findIndex((line: string) => line.includes('"to"')) + 1;
		expect(edgeAtLine(text, at)).toEqual({ from: plan.edges[0].from, to: plan.edges[0].to });
		expect(edgeAtLine(text, first)).toBeNull();
	});

	test("[D7][D10][D12][D13][REQ-02][REQ-03][REQ-15][REQ-16][REQ-24][CTR-10][STATE-09] Real Solid 2.0.3 createRoot mounts of PlanView (chart, text, corrupt, split), PlanTextView, PlanAssistant, PlanCodeDrilldown, PlanTests & Palette emit zero diagnostics and clean up bridges", async () => {
		const { planPath, planObj } = setupPlanWorkspace({ readOnly: false, built: true });
		const secondPath = "/ws/design/BenchUnit01.plan.json";
		const secondText = printPlan({ ...planObj, title: "Bench Unit 01 Verification" });
		const secondModel = monaco.editor.createModel(secondText, "json", monaco.Uri.file(secondPath));
		documents.set(canonical(secondPath), { path: secondPath, model: secondModel, binary: false, savedText: secondText } as any);

		const corruptPath = "/ws/design/Corrupt.plan.json";
		const corruptModel = monaco.editor.createModel("{ bad json", "json", monaco.Uri.file(corruptPath));
		documents.set(canonical(corruptPath), { path: corruptPath, model: corruptModel, binary: false, savedText: "{ bad json" } as any);

		setState((s) => {
			s.centerView = "editors";
			s.groups = [
				{ tabs: [planPath], active: planPath, pinned: [], mode: "text" },
				{ tabs: [secondPath], active: secondPath, pinned: [], mode: "text" },
			];
			s.activeGroup = 0;
		});
		flush();

		const diags = await captureSolidDiagnostics(async () => {
			// Mount PlanView in chart mode, split chart mode, text mode, and corrupt JSON mode (D7 + D12)
			const disposeChartA = createRoot((d) => {
				PlanView({ path: planPath, group: 0, mode: "chart" });
				return d;
			});
			const disposeChartB = createRoot((d) => {
				PlanView({ path: secondPath, group: 1, mode: "chart" });
				return d;
			});
			const disposeText = createRoot((d) => {
				PlanView({ path: planPath, group: 0, mode: "text" });
				return d;
			});
			const disposeCorrupt = createRoot((d) => {
				PlanView({ path: corruptPath, group: 0, mode: "chart" });
				return d;
			});
			const disposeTextView = createRoot((d) => {
				PlanTextView({
					plan: planObj,
					selectedId: "n2",
					peekedId: null,
					readOnly: false,
					allPaths: { paths: [], truncated: false },
					activePathIndex: null,
					onPathNodes: null,
					codeStateOf: () => "grey",
					troubleOf: () => undefined,
					onSelectNode() {},
					onPeekNode() {},
					onShowOnChart() {},
					onStepPath() {},
					onClearPath() {},
					onHighlightPath() {},
					onAddTestCase() {},
					onUpdateTestCase() {},
					onRemoveTestCase() {},
				});
				return d;
			});
			const disposeAssistant = createRoot((d) => {
				PlanAssistant({
					path: planPath,
					plan: planObj,
					text: printPlan(planObj),
					onSelect() {},
				});
				return d;
			});
			const disposeImpl = createRoot((d) => {
				PlanImplementation({
					plan: planObj,
					builtUnits: [],
					open: true,
					readOnly: false,
					onToggle() {},
					onOpenUnit() {},
					onOpenScript() {},
					onSetTargets() {},
					onCommitOnEnter() {},
					bindTextarea: () => () => {},
					fitTextarea() {},
				});
				NodeImplementation({
					plan: planObj,
					planUri: monaco.Uri.file(planPath).toString(),
					node: planObj.nodes[1]!,
					open: true,
					onToggle() {},
					onOpenUnit() {},
					onOpenRef() {},
					onOpenScript() {},
				});
				return d;
			});
			const disposeTests = createRoot((d) => {
				PlanTests({
					plan: planObj,
					allPaths: { paths: [], truncated: false },
					activePathIndex: null,
					open: true,
					readOnly: false,
					onToggle() {},
					onHighlightPath() {},
					onStepPath() {},
					onJumpToNode() {},
					onOpenScript() {},
					onAddTestCase() {},
					onUpdateTestCase() {},
					onRemoveTestCase() {},
					onTriggerScheduled() {},
				});
				NodeTests({
					plan: planObj,
					node: planObj.nodes[1]!,
					allPaths: { paths: [], truncated: false },
					activePathIndex: null,
					open: true,
					readOnly: false,
					onToggle() {},
					onHighlightPath() {},
					onJumpToNode() {},
					onOpenScript() {},
					onAddTestCase() {},
					onUpdateTestCase() {},
					onRemoveTestCase() {},
					onTriggerScheduled() {},
				});
				TestCaseList({
					plan: planObj,
					cases: [],
					paths: [],
					activePathIndex: null,
					heading: "Business tests",
					emptyText: "No tests yet",
					readOnly: false,
					onHighlightPath() {},
					onJumpToNode() {},
					onAddTestCase() {},
					onUpdateTestCase() {},
					onRemoveTestCase() {},
				});
				return d;
			});
			const disposePalette = createRoot((d) => {
				Palette();
				return d;
			});
			flush();

			// Active group 0 registered its bridge cleanly; toggling Read-Only mid-mount emits zero errors (D10)
			expect(activePlanBridge()?.path).toBe(planPath);
			expect(activePlanBridge()?.readOnly()).toBe(false);
			setState((s) => {
				s.workspace = {
					root: "/ws",
					name: "PrimaryWS",
					folders: [{ path: "/ws", name: "PrimaryWS", primary: true, readOnly: true }],
				};
			});
			flush();
			expect(activePlanBridge()?.readOnly()).toBe(true);

			// DraftAnswerInput & StuckUnitAnswerInput mount cleanly with reactive resetKey (D8 + D13)
			const [resetPath, setResetPath] = createSignal(planPath);
			const [ansVal, setAnsVal] = createSignal("Initial answer");
			const disposeInputs = createRoot((d) => {
				DraftAnswerInput({
					get value() {
						return ansVal();
					},
					ariaLabel: "Question answer",
					onCommit() {},
				});
				StuckUnitAnswerInput({
					get resetKey() {
						return resetPath();
					},
					ariaLabel: "Stuck unit answer",
					onSubmit() {},
				});
				return d;
			});
			flush();
			setResetPath(secondPath);
			setAnsVal("Updated answer");
			flush();

			disposeInputs();
			disposePalette();
			disposeTests();
			disposeImpl();
			disposeAssistant();
			disposeTextView();
			disposeCorrupt();
			disposeText();
			disposeChartB();
			disposeChartA();
			flush();
			expect(activePlanBridge()).toBeNull();
		});
		expect(diags).toEqual([]);

		// Verify per-instance unique SVG marker IDs (D12 — zero global #plan-arrow-* collisions in split view)
		const planViewSrc = readSrc("src/view/plan/PlanView.tsx");
		expect(planViewSrc).toContain("const arrowPrefix = createUniqueId();");
		expect(planViewSrc).not.toContain('id={`plan-arrow-${kind}`}');
		expect(planViewSrc).not.toContain('marker-end="url(#plan-arrow-on)"');
	});

	test("[D1][REQ-11][CTR-07][ERR-08][ERR-09] planPictureSuggestedPath omits leading slash for root-level & secondary plans and passes live savePicture()", async () => {
		setupPlanWorkspace({ readOnly: false });

		expect(planPictureSuggestedPath("/ws", "/ws/RootLevel.plan.json", "Bench Unit 01 Verification")).toBe("Bench-Unit-01-Verification.svg");
		expect(planPictureSuggestedPath("/ws", "/ws/design/BenchUnit01.plan.json", "Bench Unit 01")).toBe("design/Bench-Unit-01.svg");
		expect(planPictureSuggestedPath("/ws", "/shared/sub/RemoteFlow.plan.json", "EQ-01 Flow")).toBe("EQ-01-Flow.svg");
		expect(planPictureSuggestedPath(undefined, "/ws/RootLevel.plan.json", "EQ-01")).toBe("EQ-01.svg");

		// Execute real savePicture() with the root-level suggested path: must succeed with zero relative-path error
		const suggested = planPictureSuggestedPath("/ws", "/ws/RootLevel.plan.json", "Bench Unit 01 Verification");
		expect(suggested.startsWith("/")).toBe(false);
		const makeNode = (html: string): any => ({
			children: [],
			setAttribute() {},
			removeAttribute() {},
			querySelectorAll: () => [],
			cloneNode() {
				return makeNode(html);
			},
			outerHTML: html,
		});
		const drawnNode = makeNode("<g><rect width=\"10\" height=\"10\"/></g>");
		const fakeSvg = {
			querySelector: (sel: string) => (sel.includes("g[transform]") ? drawnNode : null),
			querySelectorAll: () => [],
		} as unknown as SVGSVGElement;
		const origSerializer = (globalThis as any).XMLSerializer;
		const origGetComputed = (globalThis as any).getComputedStyle;
		(globalThis as any).XMLSerializer = class {
			serializeToString(node: any) {
				return node.outerHTML ?? "<g/>";
			}
		};
		(globalThis as any).getComputedStyle = () => ({ getPropertyValue: () => "" });
		try {
			await savePicture(fakeSvg, { width: 320, height: 180 }, suggested, {
				ask: async (_title, def) => def ?? null,
			});
		} finally {
			if (origSerializer === undefined) delete (globalThis as any).XMLSerializer;
			else (globalThis as any).XMLSerializer = origSerializer;
			if (origGetComputed === undefined) delete (globalThis as any).getComputedStyle;
			else (globalThis as any).getComputedStyle = origGetComputed;
		}
		expect(writeCalls.some((w) => w.path === "/ws/Bench-Unit-01-Verification.svg")).toBe(true);
		expect(state.messages.some((m) => m.kind === "error")).toBe(false);
	});

	test("[D2][D3][REQ-02][REQ-07][CTR-12] Narrow ultratight topbar folds secondary controls, float-bar Decision has Codicon + no scrollbar, and Split Warm re-scopes portaled .graph-find-list", () => {
		const styleCss = readSrc("src/view/style.css");
		const splitLine = styleCss.split("\n").find((line) => line.includes('[data-editor-theme="light"]') && line.includes(".plan"));
		expect(splitLine).toBeDefined();
		expect(splitLine!).toContain(".graph-find-list");

		const canvasCss = readSrc("src/view/plan/planCanvas.css");
		expect(canvasCss).toMatch(/\.plan-topbar\.tight\s+\.graph-find-box\s*\{[^}]*flex:\s*0 0 auto;[^}]*min-width:\s*0;/);
		expect(canvasCss).toContain(".plan-topbar.tight .graph-find-box:has(input)");
		expect(canvasCss).toContain(".plan-topbar.ultratight .plan-dir-switch");
		expect(canvasCss).toContain(".plan-topbar.ultratight .plan-export-menu");
		expect(canvasCss).toContain(".plan-topbar.ultratight .plan-reset-pill");
		expect(canvasCss).toContain(".plan-topbar.ultratight:has(.graph-find) .plan-topbar-title");
		expect(canvasCss).toMatch(/\.plan-float-bar\s*\{[^}]*scrollbar-width:\s*none;/);
		expect(canvasCss).toContain(".plan-float-bar::-webkit-scrollbar");

		// Float-bar Decision button carries a Codicon glyph so compact/tight icon-only collapse works cleanly
		const planViewSrc = readSrc("src/view/plan/PlanView.tsx");
		expect(planViewSrc).toContain("setUltraTight(width > 0 && width < 300)");
		expect(planViewSrc).toMatch(/Toggle Step \/ Decision \(D\)[\s\S]{0,180}<Icon name=\{node\(\)\.kind === "decision" \? "symbol-field" : "question"\}/);
	});

	test("[D4][REQ-01][REQ-11][REQ-24][CTR-06][ERR-09][STATE-10] newPlanCommand & importMermaidPlanCommand block nested RO design/, abort on same-Primary [A,B]->[A,C] switch, re-check RO post-await, and reject open binary targets", async () => {
		// 1. Nested RO design/ inside writable Primary blocks newPlanCommand upfront before ask()
		setupPlanWorkspace({
			readOnly: false,
			extraFolders: [{ path: "/ws/design", name: "DesignRO", primary: false, readOnly: true }],
		});
		await newPlanCommand();
		expect(askDialogCalls.length).toBe(0);
		expect(writeCalls.length).toBe(0);
		expect(state.messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

		// 2. Nested RO design/ blocks importMermaidPlanCommand upfront before quickPick/ask
		setupPlanWorkspace({
			readOnly: false,
			extraFolders: [{ path: "/ws/design", name: "DesignRO", primary: false, readOnly: true }],
		});
		let qpCalls = 0;
		quickPickHandler = async () => {
			qpCalls++;
			return null;
		};
		await importMermaidPlanCommand();
		expect(qpCalls).toBe(0);
		expect(writeCalls.length).toBe(0);
		expect(state.messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

		// 3. Same-Primary [A, B] -> [A, C] workspace switch mid-ask aborts newPlanCommand with 0 writes
		setupPlanWorkspace({ readOnly: false });
		askHandler = async () => {
			setState((s) => {
				s.workspace = {
					root: "/ws",
					name: "PrimaryWS",
					workspaceFile: "/ws/alt.ssl-workspace",
					folders: [
						{ path: "/ws", name: "PrimaryWS", primary: true, readOnly: false },
						{ path: "/other", name: "OtherLib", primary: false, readOnly: false },
					],
				};
			});
			flush();
			return "BenchUnit02";
		};
		await newPlanCommand();
		expect(writeCalls.length).toBe(0);

		// 4. Mid-prompt RO toggle blocks newPlanCommand before backend.write: the dialog itself says why
		setupPlanWorkspace({ readOnly: false });
		askHandler = async () => {
			setState((s) => {
				s.workspace = {
					root: "/ws",
					name: "PrimaryWS",
					folders: [
						{ path: "/ws", name: "PrimaryWS", primary: true, readOnly: false },
						{ path: "/ws/design", name: "DesignRO", primary: false, readOnly: true },
					],
				};
			});
			flush();
			return "BenchUnit03";
		};
		await newPlanCommand();
		expect(writeCalls.length).toBe(0);

		// A plan is the first folder's: another one is not offered, only to be refused then.
		setupPlanWorkspace({ readOnly: false, extraFolders: [{ path: "/lib", name: "Library", primary: false, readOnly: false }] });
		askHandler = async () => "/lib/BenchUnit04";
		const saidBefore = state.messages.length;
		await newPlanCommand();
		expect([writeCalls.length, state.messages.slice(saidBefore).map((m) => m.text)]).toEqual([0, []]);

		// 5. importMermaidPlanCommand aborts on same-Primary [A, B] -> [A, C] switch mid-prompt
		setupPlanWorkspace({ readOnly: false });
		quickPickHandler = async () => ({ from: "text", name: "Imported", source: "flowchart TD\nA[Start] --> B[Verify EQ-01]" });
		askHandler = async () => {
			setState((s) => {
				s.workspace = {
					root: "/ws",
					name: "PrimaryWS",
					workspaceFile: "/ws/alt.ssl-workspace",
					folders: [
						{ path: "/ws", name: "PrimaryWS", primary: true, readOnly: false },
						{ path: "/other", name: "OtherLib", primary: false, readOnly: false },
					],
				};
			});
			flush();
			return "EqImport";
		};
		await importMermaidPlanCommand();
		expect(writeCalls.length).toBe(0);

		// 6. importMermaidPlanCommand rejects open binary destination document without writing
		setupPlanWorkspace({ readOnly: false });
		const binDest = "/ws/design/EqBinary.plan.json";
		const binModel = monaco.editor.createModel("", "plaintext", monaco.Uri.file(binDest));
		documents.set(canonical(binDest), { path: binDest, model: binModel, binary: true, savedText: "" } as any);
		quickPickHandler = async () => ({ from: "text", name: "EqBinary", source: "flowchart TD\nA[Start] --> B[Verify EQ-01]" });
		askHandler = async () => "EqBinary";
		chooseHandler = async () => "Overwrite existing plan";
		await importMermaidPlanCommand();
		expect(writeCalls.length).toBe(0);
		expect(state.messages.some((m) => m.kind === "error" && /binary/i.test(m.text))).toBe(true);
	});

	test("[D5][REQ-18][REQ-19][REQ-20][REQ-22][REQ-23][REQ-24][CTR-06][ERR-09] Nested RO runFile/scripts, post-historyKeep RO, historyChanged.fire, binary open-doc guard, savePlan return check, and RO menu gating", async () => {
		// 1. Nested RO .ssl-studio/plans/ blocks startBuild upfront before spending any LLM turn
		const { planPath: p1 } = setupPlanWorkspace({
			readOnly: false,
			extraFolders: [{ path: "/ws/.ssl-studio/plans", name: "PlansStateRO", primary: false, readOnly: true }],
		});
		await startBuild(p1);
		expect(agentAskCalls).toBe(0);
		expect(state.messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

		// 2. Nested RO target script dir blocks startBuild upfront before spending any LLM turn
		const { planPath: p2 } = setupPlanWorkspace({
			readOnly: false,
			extraFolders: [{ path: "/ws/src", name: "SrcRO", primary: false, readOnly: true }],
		});
		await startBuild(p2);
		expect(agentAskCalls).toBe(0);
		expect(state.messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

		// 3. writeSpec closed-file onAccept re-checks RO after await backend.historyKeep(file)
		const { planPath: p3, planDocPath } = setupPlanWorkspace({ readOnly: false, planDoc: "" });
		diskFiles.delete(planDocPath);
		agentReplyText = [
			"<<<SPEC",
			"# Plan Doc\n## Prior art\nNone.",
			"<<<UNITS",
			JSON.stringify([{ name: "ValidateFields", script: "src/SampleFlow.ssl", nodes: ["n2"], lines: 12 }]),
			"<<<MAP",
			JSON.stringify([{ node: "n2", becomes: "ValidateFields" }]),
			"<<<END",
		].join("\n");
		await writeSpec(p3);
		expect(review()).not.toBeNull();
		onHistoryKeepHook = () => {
			setState((s) => {
				s.workspace = {
					root: "/ws",
					name: "PrimaryWS",
					folders: [
						{ path: "/ws", name: "PrimaryWS", primary: true, readOnly: false },
						{ path: "/ws/design", name: "DesignRO", primary: false, readOnly: true },
					],
				};
			});
			flush();
		};
		await expect(review()!.onAccept(review()!.proposed)).rejects.toThrow(/read-only/i);
		expect(writeCalls.some((w) => w.path === planDocPath)).toBe(false);
		closeReview();

		// 4. reviewBuild closed-file accept fires historyChanged.fire(canonical(full)) & open binary doc throws cleanly
		const { planPath: p4, planObj: obj4 } = setupPlanWorkspace({ readOnly: false });
		diskFiles.delete("/ws/src/SampleFlow.ssl");
		updateAssist(p4, {
			run: {
				planHash: planHash(obj4),
				prints: nodePrints(obj4),
				model: "ollama/qwen3",
				started: "2026-12-06T00:00:00Z",
				status: "built",
				tokens: 50,
				cost: 0,
				budget: { tokens: 400_000 },
				accepted: [],
				map: [{ node: "n2", unit: "ValidateFields" }],
				units: [
					{
						name: "ValidateFields",
						script: "src/SampleFlow.ssl",
						signature: ":PROCEDURE ValidateFields;",
						nodes: ["n2"],
						status: "passed",
						attempts: 1,
						code: ":PROCEDURE ValidateFields;\n\t:RETURN .T.;\n:ENDPROC;\n",
					},
				],
			} as any,
		});
		flush();
		const firedPaths: string[] = [];
		const unsubHistory = historyChanged.listen((p) => firedPaths.push(p));
		try {
			await reviewBuild(p4);
			flush();
			expect(review()).not.toBeNull();
			await review()!.onAccept(review()!.proposed);
			expect(firedPaths).toContain(canonical("/ws/src/SampleFlow.ssl"));
		} finally {
			unsubHistory();
			closeReview();
			flush();
		}

		// 5. reviewBuild onReject refuses upfront when folder turned RO (never prompts askUser)
		const { planPath: p5, planObj: obj5 } = setupPlanWorkspace({ readOnly: false });
		updateAssist(p5, {
			run: {
				planHash: planHash(obj5),
				prints: nodePrints(obj5),
				model: "ollama/qwen3",
				started: "2026-12-06T00:00:00Z",
				status: "built",
				tokens: 50,
				cost: 0,
				budget: { tokens: 400_000 },
				accepted: [],
				map: [{ node: "n2", unit: "ValidateFields" }],
				units: [
					{
						name: "ValidateFields",
						script: "src/SampleFlow.ssl",
						signature: ":PROCEDURE ValidateFields;",
						nodes: ["n2"],
						status: "passed",
						attempts: 1,
						code: ":PROCEDURE ValidateFields;\n\t:RETURN .T.;\n:ENDPROC;\n",
					},
				],
			} as any,
		});
		flush();
		await reviewBuild(p5);
		flush();
		expect(review()).not.toBeNull();
		setState((s) => {
			s.workspace = {
				root: "/ws",
				name: "PrimaryWS",
				folders: [{ path: "/ws", name: "PrimaryWS", primary: true, readOnly: true }],
			};
		});
		flush();
		askDialogCalls.length = 0;
		await review()!.onReject?.();
		expect(askDialogCalls.length).toBe(0);
		expect(state.messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);
		closeReview();
		flush();

		// 6. writeTests closed-file accept fires historyChanged.fire(canonical(full))
		const { planPath: p6 } = setupPlanWorkspace({ readOnly: false, built: true });
		agentReplyText = "```ssl\n/* Path 1 */\n:PROCEDURE RunTests;\n\t:RETURN .T.;\n:ENDPROC;\n```";
		const testFired: string[] = [];
		const unsubTestHistory = historyChanged.listen((p) => testFired.push(p));
		try {
			await writeTests(p6);
			flush();
			expect(review()).not.toBeNull();
			await review()!.onAccept(review()!.proposed);
			expect(testFired).toContain(canonical("/ws/src/SampleFlowTests.ssl"));
		} finally {
			unsubTestHistory();
			closeReview();
			flush();
		}

		// 7. refine notifies error when savePlan returns false (plan model disposed mid-run)
		const { planPath: p7 } = setupPlanWorkspace({ readOnly: false });
		agentReplyText = `<<<QUESTIONS\n${JSON.stringify([{ question: "Which EQ-01 status code applies?" }])}\n<<<END`;
		onAgentAskHook = () => {
			documents.get(canonical(p7))?.model.dispose();
		};
		await refine(p7);
		flush();
		expect(state.messages.some((m) => m.kind === "error" && /could not save/i.test(m.text))).toBe(true);

		// Confirm PlanView & PlanAssistant Option A RO gating (write/build/export/promote disabled on RO; non-sending drafts stay enabled)
		const planViewSrc = readSrc("src/view/plan/PlanView.tsx");
		expect(planViewSrc).toContain("disabled: buildPlanDisabled()");
		expect(planViewSrc).toContain("disabled: writeTestsDisabled()");
		expect(planViewSrc).toContain("disabled: primaryRo");
		expect(planViewSrc).toContain('disabled: ro || isStepDocDirReadOnly("questions")');
		expect(planViewSrc).toContain('disabled: ro || isStepDocDirReadOnly("decisions")');
		expect(planViewSrc).toContain('disabled: ro || isStepDocDirReadOnly("specs")');
		const assistantSrc = readSrc("src/view/plan/PlanAssistant.tsx");
		expect(assistantSrc).toContain('disabled={isKnowledgeDirReadOnly("questions")}');
		expect(assistantSrc).toContain('disabled={isKnowledgeDirReadOnly("decisions")}');
	});

	test("[D6][STATE-10][CTR-13][ERR-09][REQ-08][REQ-12][REQ-13] drift.ts resets on onWorkspaceFullReset ([A,B]->[A,C]), resolveLinkedDocPath blocks traversal escapes, and planAgentHandoffOptions aborts on same-Primary [A,B]->[A,C] switch", async () => {
		const { planPath, planObj } = setupPlanWorkspace({ readOnly: false, built: true });
		const uri = monaco.Uri.file(planPath).toString();

		// 1. Seed drift cache, then perform a real same-Primary [A, B] -> [A, C] full workspace switch via openWorkspaceFile
		await readDrift(uri, planObj);
		expect(driftFor(uri).checked).toBe(true);

		openWorkspaceResult = {
			root: "/ws",
			name: "PrimaryWS",
			workspaceFile: "/ws/alt.ssl-workspace",
			folders: [
				{ path: "/ws", name: "PrimaryWS", primary: true, readOnly: false },
				{ path: "/other", name: "OtherLib", primary: false, readOnly: false },
			],
		};
		await openWorkspaceFile("/ws/alt.ssl-workspace");
		flush();
		expect(driftFor(uri).checked).toBe(false);
		expect(driftFor(uri).items).toEqual([]);

		// 2. resolveLinkedDocPath blocks path traversal, absolute paths, NUL bytes, and workspace root itself
		expect(resolveLinkedDocPath("/ws", "../../etc/passwd")).toBeNull();
		expect(resolveLinkedDocPath("/ws", "docs/../../secret.md")).toBeNull();
		expect(resolveLinkedDocPath("/ws", "/etc/passwd")).toBeNull();
		expect(resolveLinkedDocPath("/ws", "C:\\Windows\\win.ini")).toBeNull();
		expect(resolveLinkedDocPath("/ws", ".")).toBeNull();
		expect(resolveLinkedDocPath("/ws", "")).toBeNull();
		expect(resolveLinkedDocPath("/ws", "docs/specs/EQ-01.md")).toBe("/ws/docs/specs/EQ-01.md");

		// 3. planAgentHandoffOptions aborts cleanly when workspace switches [A, B] -> [A, C] with same Primary root
		const { planPath: p2, planObj: obj2 } = setupPlanWorkspace({ readOnly: false });
		const prevRoot = state.workspace?.root;
		const keyBefore = workspaceKey();
		// Flip workspace identity immediately after triggering handoff (before stat RPC resolves)
		const handoffPromise = planAgentHandoffOptions(p2, obj2);
		setState((s) => {
			s.workspace = {
				root: "/ws",
				name: "PrimaryWS",
				workspaceFile: "/ws/third.ssl-workspace",
				folders: [
					{ path: "/ws", name: "PrimaryWS", primary: true, readOnly: false },
					{ path: "/third", name: "ThirdLib", primary: false, readOnly: false },
				],
			};
		});
		flush();
		expect(state.workspace?.root).toBe(prevRoot);
		expect(workspaceKey()).not.toBe(keyBefore);
		expect(await handoffPromise).toBeNull();

		// 4. drift.ts readWorkspaceText / readScriptRegions skips disposed open docs & resolveReference aborts on [A,B]->[A,C] switch
		const { planPath: p3, planObj: obj3 } = setupPlanWorkspace({ readOnly: false });
		const binScript = "/ws/src/SampleFlow.ssl";
		const disposedModel = monaco.editor.createModel(":PROCEDURE ValidateFields;\n:ENDPROC;\n", "ssl", monaco.Uri.file(binScript));
		disposedModel.dispose();
		documents.set(canonical(binScript), { path: binScript, model: disposedModel, binary: false, savedText: "" } as any);
		await expect(readDrift(monaco.Uri.file(p3).toString(), obj3)).resolves.toEqual([]);
		const refPromise = resolveReference("src/SampleFlow.ssl");
		setState((s) => {
			s.workspace = {
				root: "/ws",
				name: "PrimaryWS",
				workspaceFile: "/ws/fourth.ssl-workspace",
				folders: [{ path: "/ws", name: "PrimaryWS", primary: true, readOnly: false }],
			};
		});
		flush();
		expect(await refPromise).toBeNull();
	});

	test("[D8][D9][D13][REQ-07][REQ-09][REQ-15][REQ-16][CTR-05][STATE-07] Target scripts Escape revert & pending commit, DraftAnswerInput Escape + holdsPendingEdit, inline IME guard, and Ctrl+Shift+F/C/V/Y non-interception", () => {
		// 1. targetsField supports Escape revert and holdsPendingEdit flush cleanly (writes run outside owned root like DOM events)
		const commits: string[] = [];
		const ctx = createRoot((dispose) => {
			const [targets, setTargets] = createSignal<string[]>(["src/Eq01.ssl"]);
			const field = targetsField({
				get targets() {
					return targets();
				},
				onSetTargets: (v) => commits.push(v),
			});
			return { field, setTargets, dispose };
		});
		try {
			flush();
			ctx.field.type("src/Eq01.ssl, src/Bogus.ssl");
			flush();
			expect(ctx.field.draft()).toBe("src/Eq01.ssl, src/Bogus.ssl");
			// Escape reverts without committing
			expect(ctx.field.revert()).toBe("src/Eq01.ssl");
			flush();
			expect(ctx.field.draft()).toBe("src/Eq01.ssl");
			commitPendingEdits();
			expect(commits).toEqual([]);

			// Typing again and flushing pending edits commits cleanly
			ctx.field.type("src/Eq01.ssl, src/Eq02.ssl");
			flush();
			commitPendingEdits();
			expect(commits).toEqual(["src/Eq01.ssl, src/Eq02.ssl"]);
			ctx.setTargets(["src/Eq01.ssl", "src/Eq02.ssl"]);
			flush();
		} finally {
			ctx.dispose();
		}

		// 2. PlanCodeDrilldown Target scripts takes the text back on Escape and leads to the chart; DraftAnswerInput handles Escape + holdsPendingEdit; inline edit guards IME
		const drilldownSrc = readSrc("src/view/plan/PlanCodeDrilldown.tsx");
		expect(drilldownSrc).toMatch(/if \(e\.key === "Escape"\)[\s\S]{0,180}scripts\.revert\(\)[\s\S]{0,80}focusEditor\(\)/);

		const assistantSrc = readSrc("src/view/plan/PlanAssistant.tsx");
		const draftFn = between(assistantSrc, "export function createDraftAnswer(", "export function StuckUnitAnswerInput(");
		expect(draftFn).toContain("holdsPendingEdit(");
		expect(draftFn).toMatch(/if \(e\.key === "Escape"\)[\s\S]{0,240}e\.currentTarget\.blur\(\)/);
		const stuckFn = between(assistantSrc, "export function StuckUnitAnswerInput(", "export function PlanAssistant(");
		expect(stuckFn).toContain("() => props.resetKey");
		expect(stuckFn).toContain('e.key === "Escape"');

		// 3. PlanView & PlanTextView never intercept Ctrl+Shift+F/C/V/Y and guard inline editor IME
		const planViewSrc = readSrc("src/view/plan/PlanView.tsx");
		expect(planViewSrc).toContain('if (mod && !e.shiftKey && !e.altKey && key === "f")');
		expect(planViewSrc).toContain('if (mod && !e.shiftKey && !e.altKey && key === "c")');
		expect(planViewSrc).toContain('if (mod && !e.shiftKey && !e.altKey && key === "v")');
		expect(planViewSrc).toContain('if (mod && !e.shiftKey && !e.altKey && key === "y")');
		expect(planViewSrc).toContain('if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f")');
		expect(planViewSrc).toContain("if (e.isComposing || e.keyCode === 229) return;");

		const textViewSrc = readSrc("src/view/plan/PlanTextView.tsx");
		expect(textViewSrc).toContain('if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f")');
	});

	/** The chart of a plan, drawn without a page: see `shown`. `done` puts the window back as it was. */
	const drawnChart = () => {
		const { planPath } = setupPlanWorkspace();
		const g = globalThis as any;
		const path = canonical(planPath);
		forgetPlaces();
		/** Where the zoom buttons lie over the chart; null when nothing says so. */
		let buttons: { x: number; y: number; width: number; height: number } | null = null;
		const buttonsAt = (place: typeof buttons) => void (buttons = place);
		/** Shows the chart in a window of that size, presses keys in it (`click` and `dblclick` are the mouse's, on the last step; what is given a function is what the last step is made of), leaves the tab. Says where the chart stood then. `early` are keys that are pressed before it is laid out. */
		const shown = async ({ early = [], ...size }: { width: number; height: number; early?: string[] }, ...keys: (string | ((part: (is: (props: any) => boolean) => any, wordsBox: () => { value: string; press: (key: string) => void }, chart: { part: (is: (props: any) => boolean) => any; press: (key: string) => void; way: (from: string, to: string) => any; point: (at: string | null) => void; step: (id: string) => any }) => void))[]) => {
			let page: any;
			const drawn = <T,>(draw: () => T): T => {
				g.__sslCaptureJsx = true;
				try {
					return draw();
				} finally {
					delete g.__sslCaptureJsx;
				}
			};
			const [owner, dispose] = createRoot((d) => ((page = drawn(() => PlanView({ path, group: 0, mode: "chart" }))), [getOwner(), d] as const));
			// What is drawn is read once when it is made, so it is made anew each time it is looked at.
			const find = (node: any, is: (props: any) => boolean): any => (Array.isArray(node) ? node.map((each) => find(each, is)).find(Boolean) : node?.props && (is(node.props) ? node.props : find(node.props.children, is)));
			const part = (is: (props: any) => boolean) => find(runWithOwner(owner, () => drawn(() => page.props.children.props.children(() => page.props.children.props.when))), is);
			try {
				flush();
				const canvas = part((props) => props["aria-label"]?.startsWith?.("Plan chart."));
				const heard: Record<string, () => void> = {};
				const el = { getBoundingClientRect: () => ({ left: 0, top: 0, ...size }), focus() {}, closest: () => null, addEventListener: (type: string, told: () => void) => (heard[type] = told) };
				canvas.ref(el);
				if (buttons) part((props) => props["aria-label"] === "Canvas controls").ref({ getBoundingClientRect: () => ({ left: buttons!.x, top: buttons!.y, width: buttons!.width, height: buttons!.height }) });
				const press = (key: string) => canvas.onKeyDown({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el, key: key.replace("ctrl+", ""), ctrlKey: key.startsWith("ctrl+") });
				for (const key of early) (press(key), flush());
				const at = () => part((props) => Boolean(props.when) && /^translate\(.*scale/.test(props.children?.props?.transform ?? ""))?.children.props.transform as string | undefined;
				for (let tries = 0; tries < 1000 && !at(); tries++) (await new Promise((next) => setTimeout(next, 5)), flush());
				await new Promise((next) => setTimeout(next, 5));
				flush();
				const event = { preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el };
				/** The box that the words of a step are typed in, as it is drawn once it is open. */
				const wordsBox = () => {
					const open = part((props) => props.keyed && Boolean(props.when?.node) && typeof props.children === "function");
					const input = runWithOwner(owner, () => drawn(() => open.children(open.when).props));
					const box = { value: "", isConnected: true, focus() {}, select() {}, press: (key: string) => input.onKeyDown({ ...event, key, currentTarget: box }) };
					input.ref(box);
					flush();
					return box;
				};
				for (const key of keys) {
					if (typeof key === "function" || key === "click" || key === "dblclick") {
						const stepOf = (id: string) => {
							const all = part((props) => typeof props.children === "function" && Array.isArray(props.each) && props.each.includes(id));
							const one = runWithOwner(owner, () => drawn(() => all.children(id).props));
							return runWithOwner(owner, () => drawn(() => one.children(() => one.when).props));
						};
						const step = stepOf("n3");
						if (typeof key === "function")
							await key((is) => find(step.children, is), wordsBox, {
								part,
								// A key that a button beside the chart has, and not the chart itself.
								press: (pressed) => (page.props.onKeyDown({ ...event, key: pressed, target: {}, currentTarget: {} }), flush()),
								/** The pointer comes over a step, or leaves the one it was at. */
								point: (at) => (at ? stepOf(at).onMouseEnter() : step.onMouseLeave(), flush()),
								/** What a step is made of, or the frame of a stage. */
								step: stepOf,
								way: (from, to) => {
									const ways = part((props) => typeof props.children === "function" && Array.isArray(props.each) && props.each.some((k: unknown) => typeof k === "string" && k.includes(from) && k.includes(to)));
									const way = runWithOwner(owner, () => drawn(() => ways.children(ways.each.find((k: string) => k.startsWith(from) && k.endsWith(to))).props));
									return runWithOwner(owner, () => drawn(() => way.children(() => way.when).props));
								},
							});
						else if (key === "click") heard.click?.(), step.onClick(event);
						else step.onDblClick(event);
					} else press(key);
					flush();
				}
				return at()!;
			} finally {
				dispose();
				await new Promise((next) => setTimeout(next, 5));
			}
		};
		// What lays a chart out takes these from the window. The other tests here have no layout.
		const lent = Object.entries({ Math, Array, Date, JSON, Object }).filter(([name]) => !(name in g.window));
		for (const [name, own] of lent) g.window[name] = own;
		const frame = g.requestAnimationFrame;
		g.requestAnimationFrame = (draw: () => void) => setTimeout(draw);
		const done = () => {
			for (const [name] of lent) delete g.window[name];
			if (frame) g.requestAnimationFrame = frame;
			else delete g.requestAnimationFrame;
			forgetPlaces();
		};
		return { path, shown, done, buttonsAt };
	};

	test("[REQ-07] a chosen step is not left under the zoom buttons that lie over the chart", async () => {
		const { path, shown, done, buttonsAt } = drawnChart();
		const window = { width: 720, height: 420 };
		// The first step is chosen, and the chart is as far in that it stands clear of the window's edge.
		setState((s) => void (s.cursor = { ...s.cursor, line: 1 + documents.get(path)!.model.getValue().split("\n").findIndex((line) => line.includes("Receive sample")) }));
		flush();
		const y = (at: string) => Number(/translate\([-\d.]+[ ,]+([-\d.]+)/.exec(at)![1]);
		try {
			const free = await shown(window, "0");
			forgetPlaces();
			// Far from it they change nothing.
			buttonsAt({ x: 700, y: 400, width: 20, height: 20 });
			expect(await shown(window, "0", "ArrowDown", "ArrowUp")).toBe(free);
			forgetPlaces();
			// Along the whole lower half, where the step would be under them: it is moved up, out from under.
			buttonsAt({ x: 0, y: y(free) + 40, width: 720, height: 60 });
			const moved = await shown(window, "0", "ArrowDown", "ArrowUp");
			expect(moved).not.toBe(free);
		} finally {
			done();
		}
	});

	test("[REQ-07] a chart shows the part that was looked at when one comes back to its tab, and is fitted again the way it was", async () => {
		const { path, shown, done } = drawnChart();
		const [wide, low, lower] = [{ width: 1200, height: 800 }, { width: 300, height: 90 }, { width: 280, height: 70 }];
		try {
			const [first, left] = [await shown(wide), await shown(wide, "-", "-")];
			expect(left).not.toBe(first);
			expect([await shown(wide), await shown(low)]).toEqual([left, left]);
			// A chosen step is brought into sight when it is chosen, and not when one comes back to a part that has it not.
			forgetPlaces();
			setState((s) => void (s.cursor = { ...s.cursor, line: 1 + documents.get(path)!.model.getValue().split("\n").findIndex((line) => line.includes("Receive sample")) }));
			flush();
			const near = await shown(wide, ..."++++++");
			expect(await shown(wide)).toBe(near);
			// What is clicked stays under the pointer, for the second click of a double-click. Then it is opened, and in sight as a whole.
			forgetPlaces();
			const before = await shown(low, "0", ..."++++++");
			forgetPlaces();
			expect(await shown(low, "0", ..."++++++", "click")).toBe(before);
			forgetPlaces();
			expect(await shown(low, "0", ..."++++++", "click", "dblclick")).not.toBe(before);
			forgetPlaces();
			// Under another name it is the same chart, and the first name has none.
			placesGoAlong(path, "/ws/design/Other.plan.json");
			setState((s) => void (s.cursor = { ...s.cursor, line: 1 }));
			expect(await shown(wide)).toBe(first);
			// Fitted to a window that has another size by then, it is fitted to that one: the whole of it, or what can be read of it.
			const [legible, whole] = [(forgetPlaces(), await shown(lower)), await shown(lower, "0")];
			expect(whole).not.toBe(legible);
			for (const [key, as] of [[[], legible], [["0"], whole]] as const) {
				forgetPlaces();
				await shown(low, ...key);
				expect(await shown(lower)).toBe(as);
			}
		} finally {
			done();
		}
	});

	test("[REQ-07] arrow keys that are pressed before the chart is laid out go to the same step as after that", async () => {
		const { shown, done } = drawnChart();
		const window = { width: 1200, height: 800 };
		try {
			const went: number[] = [];
			for (const [early, late] of [[[], []], [[], ["ArrowDown", "ArrowDown"]], [["ArrowDown", "ArrowDown"], []], [["ArrowDown"], ["ArrowDown"]]]) {
				forgetPlaces();
				setState((s) => void (s.cursor = { ...s.cursor, line: 1 }));
				await shown({ ...window, early }, ...late!);
				went.push(state.cursor.line);
			}
			expect(went[0]).toBe(1);
			expect(went[1]).toBeGreaterThan(1);
			expect(went.slice(2)).toEqual([went[1]!, went[1]!]);
		} finally {
			done();
		}
	});

	test("[REQ-07] Escape closes the legend also when the button that opened it has the keyboard", async () => {
		const { shown, done } = drawnChart();
		type Chart = { part: (is: (props: any) => boolean) => any; press: (key: string) => void };
		const button = (chart: Chart) => chart.part((props) => props["aria-label"] === "Keyboard shortcuts and legend");
		const open = (chart: Chart) => button(chart)["aria-pressed"];
		try {
			await shown(
				{ width: 1200, height: 800 },
				(_, __, chart) => (button(chart).onClick({ detail: 0 }), flush(), expect(open(chart)).toBe("true")),
				(_, __, chart) => (chart.press("a"), expect(open(chart)).toBe("true")),
				(_, __, chart) => (chart.press("Escape"), expect(open(chart)).toBe("false")),
				// With the chart itself in hand it goes as it always did, and "?" opens it.
				"?",
				(_, __, chart) => expect(open(chart)).toBe("true"),
				"Escape",
				(_, __, chart) => expect(open(chart)).toBe("false"),
			);
		} finally {
			done();
		}
	});

	test("[REQ-07] the way out that is chosen is the only strong one of its step", async () => {
		const { path, shown, done } = drawnChart();
		const model = documents.get(path)!.model;
		const plan = JSON.parse(model.getValue());
		const [from, others] = plan.edges.map((e: any) => [e.from, plan.edges.filter((x: any) => x.from === e.from || x.to === e.from)] as const).find(([, all]: any) => all.length > 1)!;
		const [mine, other] = [others.find((e: any) => e.from === from), others.find((e: any) => e.to === from)];
		setState((s) => void (s.cursor = { ...s.cursor, line: 1 + model.getValue().split("\n").findIndex((line: string) => line.includes(`"id": "${from}"`)) }));
		flush();
		const strong = (chart: any, e: any) => { const [, is] = chart.way(e.from, e.to).class; return { on: is.on, near: is.near }; };
		try {
			await shown(
				{ width: 1200, height: 800 },
				(_, __, chart) => expect([strong(chart, mine), strong(chart, other)]).toEqual([{ on: false, near: true }, { on: false, near: true }]),
				"e",
				(_, __, chart) => expect([strong(chart, mine), strong(chart, other)]).toEqual([{ on: true, near: false }, { on: false, near: false }]),
				// The pointer that clicked the step rests on it. At a step elsewhere it shows that one's ways.
				(_, __, chart) => (chart.point(from), expect(strong(chart, other)).toEqual({ on: false, near: false })),
				(_, __, chart) => (chart.point(other.from), expect(strong(chart, other)).toEqual({ on: false, near: true }), chart.point(null)),
				"Escape",
				(_, __, chart) => expect(strong(chart, other)).toEqual({ on: false, near: true }),
			);
		} finally {
			done();
		}
	});

	test("[REQ-13] the paper beside a chart that has none is asked for once, and again when one is there", async () => {
		const { planPath } = setupPlanWorkspace();
		const paper = "/ws/design/Lone.plan.md";
		const text = printPlan(parsePlan(diskFiles.get(planPath) ?? documents.get(canonical(planPath))!.model.getValue()).plan!);
		const model = monaco.editor.createModel(text, "json", monaco.Uri.file("/ws/design/Lone.plan.json"));
		const asked = () => readCalls.filter((p) => p === paper).length;
		trackPlan(model);
		await settled(() => asked() === 1);
		for (const title of ["One", "Two", "Three"]) {
			model.setValue(text.replace(/"title": "[^"]*"/, `"title": "${title}"`));
			// The chart is looked at 200 ms after a change.
			await new Promise((next) => setTimeout(next, 330));
			await allAnswered();
		}
		expect(asked()).toBe(1);
		diskFiles.set(paper, "# The paper\n");
		await fileChangedOnDisk(paper);
		model.setValue(text);
		await settled(() => asked() > 1);
		expect(asked()).toBe(2);
		model.dispose();
	});

	test("[REQ-06] undo and redo choose what the step was made on: one step, several, or an arrow", async () => {
		const { path, shown, done } = drawnChart();
		const model = documents.get(path)!.model;
		const plan = () => JSON.parse(model.getValue());
		const lineOf = (id: string) => 1 + model.getValue().split("\n").findIndex((line: string) => line.includes(`"id": "${id}"`));
		const choose = (id: string) => (setState((s) => void (s.cursor = { ...s.cursor, line: lineOf(id) })), flush());
		const wide = { width: 1200, height: 800 };
		try {
			const ids = plan().nodes.map((n: any) => n.id);
			choose("n2");
			await shown(wide, "Delete", () => expect(plan().nodes.map((n: any) => n.id)).not.toContain("n2"), "ctrl+z", () => {
				expect(plan().nodes.map((n: any) => n.id)).toEqual(ids);
				expect(state.cursor.line).toBe(lineOf("n2"));
			}, "ctrl+y", "ctrl+z", "Delete", () => expect(plan().nodes.map((n: any) => n.id)).not.toContain("n2"), "ctrl+z");
			expect(plan().nodes).toHaveLength(ids.length);
			// Several: all of them are chosen again, so a second Delete takes the same ones.
			await shown(wide, "ctrl+a", "Delete", () => expect(plan().nodes).toEqual([]), "ctrl+z", () => expect(plan().nodes).toHaveLength(ids.length), "Delete", () => expect(plan().nodes).toEqual([]), "ctrl+z");
			expect(plan().nodes.map((n: any) => n.id)).toEqual(ids);
			// A step made while an arrow was chosen is what is chosen when it is made again, and not the arrow.
			choose("n2");
			await shown(wide, "e", "b", (_, wordsBox) => wordsBox().press("Escape"), "ctrl+z", "ctrl+y", () => expect(plan().nodes).toHaveLength(ids.length + 1), "Delete", () => expect(plan().nodes.map((n: any) => n.id)).toEqual(ids), "ctrl+z", "ctrl+z");
			// And an arrow that was deleted is chosen again by the undo: a second Delete takes the same one.
			const [first] = plan().edges;
			choose(first.from);
			await shown(wide, "e", "Delete", () => expect(plan().edges).toHaveLength(ids.length - 2), "ctrl+z", "ctrl+y", "ctrl+z", () => expect(plan().edges).toHaveLength(ids.length - 1), "Delete", () => expect(plan().edges).toHaveLength(ids.length - 2), "ctrl+z");
			expect(plan().nodes.map((n: any) => n.id)).toEqual(ids);
		} finally {
			done();
		}
	});

	test("[REQ-12] a chart with an open end is not called clean, also before the check of the project has come round", async () => {
		const { path, shown, done } = drawnChart();
		const model = documents.get(path)!.model;
		setState((s) => void (s.cursor = { ...s.cursor, line: 1 + model.getValue().split("\n").findIndex((line: string) => line.includes(`"id": "n2"`)) }));
		flush();
		type Chart = { part: (is: (props: any) => boolean) => any };
		const said = (chart: Chart) => chart.part((props) => /^plan-status-menu (ok|warn)$/.test(props.class)).title;
		try {
			await shown(
				{ width: 1200, height: 800 },
				(_, __, chart) => expect(said(chart)).toStartWith("Clean"),
				"b",
				(_, wordsBox) => wordsBox().press("Escape"),
				(_, __, chart) => expect(said(chart)).toStartWith("1 finding"),
				"ctrl+z",
				(_, __, chart) => expect(said(chart)).toStartWith("Clean"),
			);
		} finally {
			done();
		}
	});

	test("[REQ-24] the paper beside a plan is read once, and compared with the chart as it changes", async () => {
		const { createSpecState } = await import("../src/view/plan/run");
		const { planHash } = await import("../src/view/plan/assist");
		const { planPath, planDocPath } = setupPlanWorkspace();
		const model = documents.get(canonical(planPath))!.model;
		const written = model.getValue();
		diskFiles.set(planDocPath, `# Paper\n\n<!-- plan ${planHash(JSON.parse(written))} -->\n`);
		const [text, setText] = createSignal(written);
		const type = (now: string) => (model.setValue(now), setText(now), flush());
		const [state, dispose] = createRoot((d) => [createSpecState(() => planPath, text), d] as const);
		try {
			await allAnswered();
			flush();
			expect(state()).toBe("current");
			const reads = readCalls.filter((path) => path === planDocPath).length;
			for (const words of ["Read", "Read the", "Read the level"]) type(written.replace("Receive sample", words));
			await allAnswered();
			flush();
			expect(state()).toBe("stale");
			type(written);
			expect(state()).toBe("current");
			expect(readCalls.filter((path) => path === planDocPath)).toHaveLength(reads);
		} finally {
			dispose();
			flush();
		}
	});

	test("[REQ-04] Enter on a chosen way out puts a step on it, and opens no other", async () => {
		const { path, shown, done } = drawnChart();
		const plan = () => JSON.parse(documents.get(path)!.model.getValue());
		const drawn = plan();
		const question = { ...drawn, nodes: drawn.nodes.map((n: any) => (n.id === "n2" ? { ...n, kind: "decision" } : n)), edges: drawn.edges.map((e: any) => (e.from === "n2" ? { ...e, label: "Yes" } : e)) };
		documents.get(path)!.model.setValue(JSON.stringify(question, null, 2));
		const before = plan();
		const way = before.edges.find((e: any) => e.from === "n2");
		setState((s) => void (s.cursor = { ...s.cursor, line: 1 + documents.get(path)!.model.getValue().split("\n").findIndex((line: string) => line.includes('"id": "n2"')) }));
		flush();
		try {
			await shown({ width: 1200, height: 800 }, "e", "Enter", () => {
				const made = plan().nodes.find((n: any) => !before.nodes.some((old: any) => old.id === n.id));
				expect(plan().nodes).toHaveLength(before.nodes.length + 1);
				// Out of the step it goes as before, by the same label, and from the new one to where that way led.
				expect(plan().edges.filter((e: any) => e.from === "n2")).toHaveLength(before.edges.filter((e: any) => e.from === "n2").length);
				expect(plan().edges).toContainEqual({ ...way, to: made.id });
				expect(plan().edges).toContainEqual({ from: made.id, to: way.to });
			});
		} finally {
			done();
		}
	});

	test("[REQ-06] Ctrl+A chooses every step, and Ctrl+X takes the chosen ones to where they are pasted", async () => {
		const { path, shown, done } = drawnChart();
		const texts = () => JSON.parse(documents.get(path)!.model.getValue()).nodes.map((n: any) => n.text);
		const before = texts();
		try {
			await shown({ width: 1200, height: 800 }, "ctrl+a", "ctrl+x", () => expect(texts()).toEqual([]), "ctrl+v", () => expect(texts()).toEqual(before));
			// Nothing is chosen: nothing is cut.
			setState((s) => void (s.cursor = { ...s.cursor, line: 1 }));
			await shown({ width: 1200, height: 800 }, "Escape", "ctrl+x", () => expect(texts()).toEqual(before));
		} finally {
			done();
		}
	});

	test("[REQ-08] a step that is there is linked to code of the project from the list, and a start is not", async () => {
		const { path, shown, done } = drawnChart();
		const now = (id: string) => JSON.parse(documents.get(path)!.model.getValue()).nodes.find((n: any) => n.id === id);
		const choose = (id: string) => (setState((s) => void (s.cursor = { ...s.cursor, line: 1 + documents.get(path)!.model.getValue().split("\n").findIndex((line) => line.includes(`"id": "${id}"`)) })), flush());
		const { linkStepToCode } = await import("../src/view/plan/planBridge");
		const titles: string[] = [];
		quickPickHandler = async (opts) => (titles.push(opts.title), "Snow.Pillows.PillowLib.ChangeOf");
		try {
			const was = now("n2");
			choose("n2");
			await shown({ width: 1200, height: 800 }, async () => {
				expect(linkStepToCode()).toBe(true);
				await settled(() => now("n2").ref?.startsWith("Snow"));
			});
			// The link alone: its words stay as they are.
			expect(now("n2")).toEqual({ ...was, ref: "Snow.Pillows.PillowLib.ChangeOf" });
			expect(titles).toEqual([`Code behind "${was.text}"`]);
			for (const [id, kind] of [["n1", "start"], ["n3", "end"]] as const) {
				choose(id);
				setState((s) => void (s.messages = []));
				await shown({ width: 1200, height: 800 }, async () => {
					expect(linkStepToCode()).toBe(true);
					await settled(() => snapshot(state).messages.length > 0 || titles.length > 1);
				});
				expect(snapshot(state).messages.map((m) => m.text)).toEqual(["Select the step that the code belongs to."]);
				expect(titles).toHaveLength(1);
				expect([now(id).kind, now(id).ref]).toEqual([kind, undefined]);
			}
		} finally {
			quickPickHandler = null;
			done();
		}
	});

	/**
	 * Draws a part of the window and looks through its elements: in a Show what it shows, in a For each of its rows.
	 * `act` does something with what was found, before it is put away.
	 */
	const drawnIn = <T,>(what: () => unknown, look: (all: (is: (node: any) => boolean, within?: any) => any[]) => T, act: (found: T) => void = () => {}): T => {
		const g = globalThis as any;
		g.__sslCaptureJsx = true;
		let end = () => {};
		const inside = (node: any): any[] => {
			if (Array.isArray(node)) return node.flatMap(inside);
			const props = node?.props;
			if (!props) return [];
			if ("when" in props) return props.when ? inside(typeof props.children === "function" ? props.children(props.keyed ? props.when : () => props.when) : props.children) : inside(props.fallback);
			if ("each" in props) return (props.each ?? []).flatMap((item: any, at: number) => inside(props.children(props.keyed === undefined ? item : () => item, () => at)));
			return [node, ...(typeof props.children === "function" ? [] : inside(props.children))];
		};
		try {
			const found = createRoot((dispose) => {
				end = dispose;
				const page = what();
				return look((is, within = page) => inside(within).filter(is));
			});
			act(found);
			return found;
		} finally {
			end();
			delete g.__sslCaptureJsx;
		}
	};
	const said = (node: any): string => (Array.isArray(node) ? node.map(said).join("") : typeof node === "string" || typeof node === "number" ? String(node) : node?.props && !("when" in node.props && !node.props.when) ? said(node.props.children) : "");
	const pointer = { preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 };
	/** What the menu of a step has, by a click with the right button; the first that answers to `take` is clicked. */
	const menuOf = (step: { onContextMenu: (e: unknown) => void }, take?: RegExp) => {
		const g = globalThis as any;
		const own = g.HTMLElement;
		g.HTMLElement ??= class {};
		try {
			step.onContextMenu(pointer);
			flush();
			return drawnIn(
				RowMenu,
				(all) => all((node) => node.type === "button" && node.props.role === "menuitem").map((item) => ({ name: said(all((node) => node.props.class === "menu-label", item)), press: item.props.onClick })),
				(items) => take && items.find((item) => take.test(item.name))!.press(),
			).map((item) => item.name);
		} finally {
			g.HTMLElement = own;
		}
	};

	/** The chart with the steps of a survey of the snow, one of them with a note and code; and its steps as they are now. */
	const snowChart = () => {
		const chart = drawnChart();
		const model = documents.get(chart.path)!.model;
		const plan = () => JSON.parse(model.getValue());
		const drawn = plan();
		const at = drawn.nodes.findIndex((n: any) => n.id === "n2");
		drawn.nodes[at] = { ...drawn.nodes[at], notes: "Only the courses above the lake.", ref: "Snow.Course.CourseLib.Depth" };
		drawn.nodes.splice(at + 1, 0, { id: "n4", kind: "step", text: "Read the pillows" });
		drawn.edges = [{ from: "n1", to: "n2" }, { from: "n2", to: "n4" }, { from: "n4", to: "n3" }];
		model.setValue(JSON.stringify(drawn, null, 2));
		flush();
		/** Reads and changes the chart as another window or the agent does. */
		const change = (to: (plan: any) => void) => {
			const next = plan();
			to(next);
			model.setValue(printPlan(next));
			flush();
		};
		const lock = (readOnly: boolean) => (setState((s) => void (s.workspace!.folders![0]!.readOnly = readOnly)), flush());
		return { ...chart, plan, change, lock, step: (id: string) => plan().nodes.find((n: any) => n.id === id), wide: { width: 1200, height: 800 } };
	};

	/** The code of that project: two scripts with a procedure each, which the server finds by name. */
	const snowCode = () => {
		const code = { "/ws/src/Snow.Course/CourseLib.ssl": "Depth", "/ws/src/Snow.Pillows/PillowLib.ssl": "Weight" };
		for (const [file, name] of Object.entries(code)) diskFiles.set(file, `:PROCEDURE ${name};\n:ENDPROC;\n`);
		const { workspaceSymbols } = session as any;
		const range = { start: { line: 0, character: 0 }, end: { line: 1, character: 9 } };
		(session as any).workspaceSymbols = async (query: string) => Object.entries(code).flatMap(([file, name]) => (name.toLowerCase().includes(query.toLowerCase()) ? [{ name, kind: 12, location: { uri: `file://${file}`, range } }] : []));
		setState((s) => void (s.project = { code: "src" } as any));
		flush();
		return () => {
			(session as any).workspaceSymbols = workspaceSymbols;
			setState((s) => void (s.project = null));
			flush();
		};
	};

	test("[REQ-10] a test that is said to have passed has the day of this computer, not the day in UTC", () => {
		const chart: Plan = { version: 1, title: "Snow", groups: [], nodes: [{ id: "n1", kind: "start", text: "Start" }], edges: [] };
		const deep = { id: "t1", title: "A deep course", expect: "A line for it" };
		const passed = (zone: string, at: string) => {
			const own = process.env.TZ;
			const told: unknown[] = [];
			process.env.TZ = zone;
			setSystemTime(new Date(at));
			try {
				const list = () => TestCaseList({ plan: chart, cases: [deep], paths: [], activePathIndex: null, heading: "Tests", emptyText: "", onHighlightPath() {}, onJumpToNode() {}, onAddTestCase() {}, onUpdateTestCase: (id, change) => void told.push([id, change]), onRemoveTestCase() {} });
				const press = (all: any, words: string) => (all((node: any) => node.type === "button" && said(node) === words)[0].props.onClick(), flush());
				drawnIn(list, (all) => all, (all) => (press(all, deep.title), press(all, "Passed")));
				return told;
			} finally {
				setSystemTime();
				if (own === undefined) delete process.env.TZ;
				else process.env.TZ = own;
			}
		};
		const run = (at: string) => [["t1", { lastRun: { at, result: "passed", planHash: planHash(chart) } }]];
		expect(passed("America/Los_Angeles", "2026-11-25T01:30:00Z")).toEqual(run("2026-11-24"));
		expect(passed("Pacific/Auckland", "2026-11-24T20:00:00Z")).toEqual(run("2026-11-25"));
	});

	test("[REQ-08] the menu of a step links that step to code and takes the link away, and nothing else of the chart changes", async () => {
		const { plan, step, shown, done, wide } = snowChart();
		const codeGone = snowCode();
		const before = plan();
		const asked: string[] = [];
		/** The rows with a check: the list opens on the first of them, and Enter takes it. */
		let checked: string[] = [];
		quickPickHandler = async (opts) => (asked.push(opts.title), (checked = opts.items.filter((item: any) => item.checked).map((item: any) => item.value)), "Snow.Pillows.PillowLib.Weight");
		const links = (names: string[]) => names.filter((name) => /link to/i.test(name));
		try {
			await shown(wide, async (_, __, chart) => {
				expect([links(menuOf(chart.step("n1"))), links(menuOf(chart.step("n3")))]).toEqual([[], []]);
				expect(links(menuOf(chart.step("n4"), /^Link to/))).toEqual(["Link to code…"]);
				await settled(() => Boolean(step("n4").ref));
				expect([asked, checked]).toEqual([[`Code behind "Read the pillows"`], []]);
				expect(plan()).toEqual({ ...before, nodes: before.nodes.map((n: any) => (n.id === "n4" ? { ...n, ref: "Snow.Pillows.PillowLib.Weight" } : n)) });
				expect(links(menuOf(chart.step("n2"), /^Remove link/))).toEqual(["Link to other code…", "Remove link to code"]);
				await settled(() => !step("n2").ref);
				const { ref: gone, ...rest } = before.nodes.find((n: any) => n.id === "n2");
				expect([gone, step("n2")]).toEqual(["Snow.Course.CourseLib.Depth", rest]);
				expect(step("n4").ref).toBe("Snow.Pillows.PillowLib.Weight");
				menuOf(chart.step("n4"), /^Link to other/);
				await settled(() => asked.length === 2);
				expect(checked).toEqual(["Snow.Pillows.PillowLib.Weight"]);
			});
		} finally {
			codeGone();
			quickPickHandler = null;
			done();
		}
	});

	test("[REQ-08] the code goes to the step it was asked for, whichever is chosen by then, and not into a chart that was locked", async () => {
		const { plan, step, shown, done, wide, lock } = snowChart();
		let meanwhile = () => {};
		let left = 0;
		quickPickHandler = async () => (meanwhile(), left++, "Snow.Pillows.PillowLib.Weight");
		const before = plan();
		try {
			await shown(wide, async (_, __, chart) => {
				meanwhile = () => lock(true);
				menuOf(chart.step("n4"), /^Link to/);
				await settled(() => left === 1);
				lock(false);
				expect(plan()).toEqual(before);
				meanwhile = () => (chart.step("n4").onClick(pointer), flush());
				menuOf(chart.step("n2"), /^Link to/);
				await settled(() => step("n2").ref === "Snow.Pillows.PillowLib.Weight");
				expect(step("n4")).toEqual(before.nodes.find((n: any) => n.id === "n4"));
			});
		} finally {
			lock(false);
			quickPickHandler = null;
			done();
		}
	});

	test("[REQ-04] a stage, its new name and a call are put into the chart as it has become while they were asked for", async () => {
		const { plan, step, change, shown, done, wide } = snowChart();
		let round = 0;
		/** Somebody else writes in the chart while the question is open. */
		const meanwhile = () => change((p) => void (p.nodes.find((n: any) => n.id === "n2").text = `Read the courses, round ${++round}`));
		const words = () => step("n2").text;
		askHandler = async (_, was) => (meanwhile(), was ? "Survey" : "Pillows");
		quickPickHandler = async () => (meanwhile(), "Snow.Pillows.PillowLib.Weight");
		try {
			await shown(wide, async (_, __, chart) => {
				menuOf(chart.step("n4"), /^Set stage group/);
				await settled(() => Boolean(step("n4").group));
				expect([words(), plan().groups.map((g: any) => g.name)]).toEqual(["Read the courses, round 1", ["Intake", "Pillows"]]);
				expect(plan().groups.find((g: any) => g.id === step("n4").group).name).toBe("Pillows");
				menuOf(chart.step("g1"), /^Rename stage/);
				await settled(() => plan().groups.some((g: any) => g.name === "Survey"));
				expect([words(), plan().groups.map((g: any) => g.name)]).toEqual(["Read the courses, round 2", ["Survey", "Pillows"]]);
				activePlanBridge()!.addCall();
				await settled(() => plan().nodes.length === 5);
				expect([words(), plan().nodes.find((n: any) => n.kind === "call")?.ref]).toEqual(["Read the courses, round 3", "Snow.Pillows.PillowLib.Weight"]);
			});
		} finally {
			askHandler = null;
			quickPickHandler = null;
			done();
		}
	});

	test("[REQ-08] a stage whose new name is left empty is taken apart, and one whose box is left with Escape stays as it is", async () => {
		const { plan, shown, done, wide } = snowChart();
		const before = plan();
		let answer: string | null = null;
		const asked: unknown[] = [];
		askHandler = async (title, was) => (asked.push([title, was]), answer);
		try {
			await shown(wide, async (_, __, chart) => {
				menuOf(chart.step("g1"), /^Rename stage/);
				await settled(() => asked.length === 1);
				await Promise.resolve();
				expect([plan(), asked]).toEqual([before, [["Rename stage (leave empty to ungroup)", "Intake"]]]);
				answer = "";
				menuOf(chart.step("g1"), /^Rename stage/);
				await settled(() => !plan().groups?.length);
				expect(plan()).toEqual({ ...before, groups: [], nodes: before.nodes.map(({ group: _, ...node }: any) => node) });
			});
		} finally {
			askHandler = null;
			done();
		}
	});

	test("[REQ-04] a call goes behind the step it is dropped on or into the arrow, else behind the chosen step, by its whole name", async () => {
		const { path, plan, change, shown, done, wide } = snowChart();
		const codeGone = snowCode();
		const before = plan();
		const choose = (id: string) => (setState((s) => void (s.cursor = { ...s.cursor, line: 1 + documents.get(path)!.model.getValue().split("\n").findIndex((line) => line.includes(`"id": "${id}"`)) })), flush());
		quickPickHandler = async (opts) => (await opts.find("Weight"), "Snow.Pillows.PillowLib.Weight");
		type Chart = { part: (is: (props: any) => boolean) => any; step: (id: string) => any; way: (from: string, to: string) => any };
		const made = (node: any, is: (props: any) => boolean): any => (Array.isArray(node) ? node.map((one) => made(one, is)).find(Boolean) : !node?.props ? undefined : is(node.props) ? node.props : (made(node.props.children, is) ?? made(node.props.fallback, is)));
		/** Drags something over a step, or over the middle of the arrow between two, and lets go of it there. */
		const drop = (chart: Chart, data: Record<string, string>, id: string, to?: string) => {
			const [, x, y, scale] = /translate\(([-\d.]+),([-\d.]+)\) scale\(([-\d.]+)\)/.exec(chart.part((props) => Boolean(props.when) && /^translate\(.*scale/.test(props.children?.props?.transform ?? "")).children.props.transform)!.map(Number);
			const box = made(chart.step(id).children, (props) => props.class === "node-shape" && "width" in props);
			const ends = to && made(chart.way(id, to).children, (props) => props.class === "g-edge").d.match(/-?[\d.]+/g).map(Number);
			const at = ends ? [(ends[0] + ends[2]) / 2, (ends[1] + ends[3]) / 2] : [box.x + box.width / 2, box.y + box.height / 2];
			const event = { ...pointer, clientX: at[0]! * scale! + x!, clientY: at[1]! * scale! + y!, dataTransfer: { getData: (type: string) => data[type] ?? "", types: Object.keys(data) } };
			const canvas = chart.part((props) => Boolean(props.onDrop));
			canvas.onDragOver(event);
			flush();
			canvas.onDrop(event);
			flush();
		};
		const weight = { [PROCEDURE_DRAG]: "Snow.Pillows.PillowLib.Weight" };
		const ways = (...ids: string[]) => ids.slice(1).map((id, i) => `${ids[i]}>${id}`).sort();
		try {
			for (const [chosen, act, now] of [
				["n4", (chart) => drop(chart, weight, "n2"), ways("n1", "n2", "new", "n4", "n3")],
				["n4", (chart) => drop(chart, weight, "n1", "n2"), ways("n1", "new", "n2", "n4", "n3")],
				["n4", (chart) => drop(chart, { [SHAPE_DRAG]: "call" }, "n2"), ways("n1", "n2", "new", "n4", "n3")],
				["n2", () => activePlanBridge()!.addCall(), ways("n1", "n2", "new", "n4", "n3")],
			] as [string, (chart: Chart) => void, string[]][]) {
				change((p) => void Object.assign(p, structuredClone(before)));
				choose(chosen);
				await shown(wide, async (_, __, chart) => {
					act(chart);
					await settled(() => plan().nodes.length === before.nodes.length + 1);
				});
				const added = plan().nodes.find((n: any) => !before.nodes.some((was: any) => was.id === n.id));
				expect([added.kind, added.text, added.ref]).toEqual(["call", "PillowLib.Weight", "Snow.Pillows.PillowLib.Weight"]);
				expect(plan().edges.map((e: any) => [e.from, e.to].map((id) => (id === added.id ? "new" : id)).join(">")).sort()).toEqual(now);
				expect(plan().nodes.filter((n: any) => n.id !== added.id)).toEqual(before.nodes);
			}
		} finally {
			codeGone();
			quickPickHandler = null;
			done();
		}
	});

	test("[REQ-08] the Palette offers a link to code for a step, and nothing of the kind for the start, the end or a locked chart", async () => {
		const { path, step, change, lock, shown, done, wide } = snowChart();
		const { NodeImplementation } = await import("../src/view/plan/PlanCodeDrilldown");
		quickPickHandler = async () => "Snow.Pillows.PillowLib.Weight";
		const choose = (id: string) => (setState((s) => void (s.cursor = { ...s.cursor, line: 1 + documents.get(path)!.model.getValue().split("\n").findIndex((line) => line.includes(`"id": "${id}"`)) })), flush());
		/** The part about the code of the step that is chosen, as the Palette draws it: its button, what it says where there is no code, and the procedures. */
		const offered = (press = false) => {
			const { click, ...part } = drawnIn(
				Palette,
				(all) => {
					const kind = said(all((node) => /^Selected \w+$/.test(said(node))).at(-1));
					const [code] = all((node) => node.type === NodeImplementation);
					if (!code) return { kind, id: null };
					const drawn = code.type({ ...code.props, open: true });
					const [button] = all((node) => node.type === "button" && /link to/i.test(said(node)), drawn);
					const texts = (name: string) => all((node) => node.props.class === name, drawn).map(said);
					return { kind, id: code.props.node.id, button: button ? said(button) : null, empty: texts("plan-impl-empty"), built: texts("plan-impl-fn"), click: button?.props.onClick };
				},
				(part) => press && part.click(),
			);
			return part;
		};
		const none = "No code is linked to this step yet.";
		const look = async (id: string, part: ReturnType<typeof offered>) => (choose(id), await shown(wide, () => expect(offered()).toEqual(part)));
		try {
			const linked = { kind: "Selected step", id: "n2", button: "Link to other code…", empty: [], built: [] };
			await look("n1", { kind: "Selected start", id: null });
			await look("n3", { kind: "Selected end", id: null });
			await look("n2", linked);
			await look("n4", { ...linked, id: "n4", button: "Link to code…", empty: [`${none} Link what is there, or have it built from the Assistant tab.`] });
			lock(true);
			await look("n4", { ...linked, id: "n4", button: null, empty: [none] });
			await look("n2", { ...linked, button: null });
			lock(false);
			// What was built for the end is shown, and not another link.
			change((p) => void (p.built = { nodes: {}, units: [{ name: "Finish", script: "src/Snow/Survey.ssl", nodes: ["n3"], calls: [] }] }));
			await look("n3", { kind: "Selected end", id: "n3", button: null, empty: [], built: ["Finish()"] });
			await look("n1", { kind: "Selected start", id: null });
			choose("n4");
			await shown(wide, async () => {
				offered(true);
				await settled(() => step("n4").ref === "Snow.Pillows.PillowLib.Weight");
			});
		} finally {
			lock(false);
			quickPickHandler = null;
			done();
		}
	});

	test("[REQ-08] a script from the Explorer and a procedure from the list of them are put on the chart by the whole name they are called by", async () => {
		const { plan, shown, done, wide } = snowChart();
		const { groupWorkspaceProcedures, Objects } = await import("../src/view/panels/Objects");
		const before = plan().nodes.map((n: any) => n.id);
		const added = () => plan().nodes.filter((n: any) => !before.includes(n.id)).map((n: any) => [n.kind, n.text, n.ref]);
		setState((s) => void (s.project = { code: "src" } as any));
		flush();
		/** What is made of a part, shown or not: a list that is empty while it is made still says how a row of it is. */
		const made = (node: any, is: (node: any) => boolean): any => (Array.isArray(node) ? node.map((one) => made(one, is)).find(Boolean) : !node?.props ? undefined : is(node) ? node : (made(node.props.children, is) ?? made(node.props.fallback, is)));
		const rowsOf = (node: any) => made(node, ({ props }) => "each" in props && typeof props.children === "function").props;
		/** What a procedure of the list has with it when it is dragged. */
		const dragged = (name: string, uri: string) => {
			const data: Record<string, string> = {};
			const symbol = { name, kind: 12, location: { uri, range: { start: { line: 0, character: 0 }, end: { line: 3, character: 0 } } } } as any;
			const [script] = groupWorkspaceProcedures([symbol], { filter: "", limit: 9, canonicalize: canonical, relativePath: (path: string) => path.replace("/ws/", ""), isInsideWorkspace: () => true });
			drawnIn(
				() => {
					const list = made(Objects(), (node) => node.type?.name === "Procedures");
					const group = rowsOf(list.type(list.props)).children(() => script);
					return rowsOf(group).children(() => script!.items[0]);
				},
				(all) => all((node) => Boolean(node.props.onDragStart))[0],
				(row) => row.props.onDragStart({ dataTransfer: { setData: (type: string, value: string) => (data[type] = value) } }),
			);
			return data;
		};
		const drop = (chart: { part: (is: (props: any) => boolean) => any }, data: Record<string, string>) => {
			chart.part((props) => Boolean(props.onDrop)).onDrop({ ...pointer, dataTransfer: { getData: (type: string) => data[type] ?? "", types: Object.keys(data) } });
			flush();
		};
		try {
			await shown(wide, (_, __, chart) => {
				drop(chart, { [DRAG_TYPE["explorer-row"]]: "/ws/src/Snow.Pillows/PillowLib.ssl" });
				expect(added()).toEqual([["call", "Snow.Pillows.PillowLib", "Snow.Pillows.PillowLib"]]);
				drop(chart, dragged("Weight", "file:///ws/src/Snow.Pillows/PillowLib.ssl"));
				expect(added()).toContainEqual(["call", "PillowLib.Weight", "Snow.Pillows.PillowLib.Weight"]);
				expect(added()).toHaveLength(2);
				// What is no code is no step, and that is said.
				drop(chart, { [DRAG_TYPE["explorer-row"]]: "/ws/docs/Pillows.md" });
				expect(added()).toHaveLength(2);
				expect(snapshot(state).messages.at(-1)?.text).toBe("Only a script or a data source can be a step of a chart, and Pillows.md is neither.");
				// A data source is one by its ending, in either form, and a query in a file of its own is none.
				drop(chart, { [DRAG_TYPE["explorer-row"]]: "/ws/src/Snow.Pillows/Deep.sql" });
				expect(added()).toHaveLength(2);
				expect(snapshot(state).messages.at(-1)?.text).toBe("Only a script or a data source can be a step of a chart. A data source is a .ds file, also one written in SQL, and Deep.sql is not.");
				drop(chart, { [DRAG_TYPE["explorer-row"]]: "/ws/src/Snow.Pillows/Weights.DS.txt" });
				expect(added().slice(2)).toEqual([["call", "Snow.Pillows.Weights", "Snow.Pillows.Weights"]]);
			});
		} finally {
			setState((s) => void (s.project = null));
			done();
		}
	});

	test("[REQ-06] Ctrl+X with an arrow chosen takes nothing away and says so, and what is cut comes back as the same step", async () => {
		const { path, shown, done } = drawnChart();
		const now = () => JSON.parse(documents.get(path)!.model.getValue());
		const choose = (id: string) => (setState((s) => void (s.cursor = { ...s.cursor, line: 1 + documents.get(path)!.model.getValue().split("\n").findIndex((line) => line.includes(`"id": "${id}"`)) })), flush());
		const [nodes, edges] = [now().nodes, now().edges];
		try {
			choose("n2");
			await shown({ width: 1200, height: 800 }, "e", "ctrl+x", () => expect([now().nodes, now().edges]).toEqual([nodes, edges]));
			expect(snapshot(state).messages.at(-1)?.text).toContain("An arrow cannot be cut");
			choose("n2");
			await shown({ width: 1200, height: 800 }, "ctrl+x", () => expect(now().nodes.map((n: any) => n.id)).not.toContain("n2"), "ctrl+v");
			// Its code and its tests go by its number; and it stands where it stood, as nothing is left there to cover.
			expect(now().nodes.find((n: any) => n.id === "n2")).toEqual(nodes.find((n: any) => n.id === "n2"));
		} finally {
			done();
		}
	});

	test("[REQ-04] the words of a step are left as they became meanwhile where nothing was typed, and given back where the step is gone", async () => {
		const { path, shown, done } = drawnChart();
		const model = documents.get(path)!.model;
		const plan = () => JSON.parse(model.getValue());
		const { printPlan } = await import("../src/view/plan/model");
		const change = (to: (plan: any) => void) => {
			const next = plan();
			to(next);
			model.setValue(printPlan(next));
			flush();
		};
		const words = () => plan().nodes.find((n: any) => n.id === "n2")?.text;
		const wide = { width: 1200, height: 800 };
		setState((s) => void (s.cursor = { ...s.cursor, line: 1 + model.getValue().split("\n").findIndex((line: string) => line.includes('"id": "n2"')) }));
		flush();
		let box: { value: string; press: (key: string) => void };
		try {
			await shown(wide, "F2", (_, wordsBox) => void (box = wordsBox()), () => change((p) => void (p.nodes.find((n: any) => n.id === "n2").text = "Read the gauge")), () => box.press("Enter"));
			expect(words()).toBe("Read the gauge");
			await shown(wide, "F2", (_, wordsBox) => void ((box = wordsBox()).value = "Read the gauge twice"), () => box.press("Enter"));
			expect(words()).toBe("Read the gauge twice");
			await shown(wide, "F2", (_, wordsBox) => void ((box = wordsBox()).value = "Read it at noon"), () => change((p) => void ((p.nodes = p.nodes.filter((n: any) => n.id !== "n2")), (p.edges = []))), () => box.press("Enter"));
			expect(words()).toBeUndefined();
			expect(snapshot(state).messages.at(-1)).toMatchObject({ text: expect.stringContaining("“Read it at noon”"), action: { label: "Copy it" } });
		} finally {
			done();
		}
	});

	test("[REQ-06] with the chosen step taken out by somebody else nothing is chosen, and Delete takes no neighbour", async () => {
		const { path, shown, done } = drawnChart();
		const model = documents.get(path)!.model;
		const { printPlan } = await import("../src/view/plan/model");
		const ids = () => JSON.parse(model.getValue()).nodes.map((n: any) => n.id);
		const before = ids();
		setState((s) => void (s.cursor = { ...s.cursor, line: 1 + model.getValue().split("\n").findIndex((line: string) => line.includes('"id": "n2"')) }));
		flush();
		try {
			const left = before.filter((id: string) => id !== "n2");
			// Its stage is still named above, so that another step is on its line now.
			const without = () => {
				const plan = JSON.parse(model.getValue());
				model.setValue(printPlan({ ...plan, nodes: plan.nodes.filter((n: any) => n.id !== "n2"), edges: [] }));
				flush();
			};
			await shown({ width: 1200, height: 800 }, without, () => expect(ids()).toEqual(left), "Delete", () => expect(ids()).toEqual(left));
		} finally {
			done();
		}
	});

	test("[REQ-04] a chart whose nodes are all gone begins again with a start and what was asked for", async () => {
		const { path, shown, done } = drawnChart();
		const kinds = () => JSON.parse(documents.get(path)!.model.getValue()).nodes.map((n: any) => n.kind);
		try {
			await shown({ width: 1200, height: 800 }, "ctrl+a", "Delete", () => expect(kinds()).toEqual([]), "Enter", () => expect(kinds()).toEqual(["start", "step"]));
			expect(JSON.parse(documents.get(path)!.model.getValue()).edges).toHaveLength(1);
		} finally {
			done();
		}
	});

	test("[REQ-08] several chosen steps go into a stage together, and the panel says that its fields are those of one", async () => {
		const { addAfter, newPlan, setGroup } = await import("../src/view/plan/model");
		const plan = newPlan("Levels");
		const two = addAfter(addAfter(plan, "n1", "step", "Read the gauge").plan, "n3", "step", "Write the level").plan;
		const staged = setGroup(two, new Set(["n3", "n4"]), "Reading");
		expect(staged.nodes.map((n) => [n.id, n.group])).toEqual([["n1", undefined], ["n2", undefined], ["n3", "g1"], ["n4", "g1"]]);
		expect(staged.groups).toEqual([{ id: "g1", name: "Reading" }]);
		expect(readSrc("src/view/plan/PlanView.tsx")).toContain("if (name && several) apply(setGroup(latest, several, name));");
		expect(readSrc("src/view/panels/Palette.tsx")).toContain("one of {several()}");
	});

	test("[REQ-04] a double click on a step's plus adds one step, and the plus takes no press in the step's words", async () => {
		const { path, shown, done } = drawnChart();
		const heard = new Map<string, (e: any) => void>();
		const { addEventListener, removeEventListener } = window;
		Object.assign(window, { addEventListener: (type: string, told: any) => void heard.set(type, told), removeEventListener: (type: string) => void heard.delete(type) });
		const steps = () => JSON.parse(documents.get(path)!.model.getValue()).nodes.length;
		try {
			const before = steps();
			let reach: any;
			await shown({ width: 1200, height: 800 }, (part) => {
				const plus = part((props) => props.class === "plan-port");
				reach = find(plus, "plan-port-hit");
				const press = (detail: number) => {
					const at = { button: 0, buttons: 1, detail, clientX: 0, clientY: 0, preventDefault() {}, stopPropagation() {} };
					plus.onMouseDown(at);
					heard.get("mouseup")?.({ ...at, buttons: 0 });
				};
				press(1);
				flush();
				expect(steps()).toBe(before + 1);
				press(2);
				flush();
				expect(steps()).toBe(before + 1);
			});
			// What is seen of it reaches 9.5 into the step, and so does what takes a press, in the way the chart goes.
			expect(reach.r - Math.max(reach.cx, reach.cy)).toBe(9.5);
			expect(readSrc("src/view/plan/PlanView.tsx")).toContain("if (l && !(e.detail > 1)) insertBetween(l.from, l.to);");
		} finally {
			Object.assign(window, { addEventListener, removeEventListener });
			done();
		}
		function find(node: any, name: string): any {
			return Array.isArray(node) ? node.map((each) => find(each, name)).find(Boolean) : node?.class === name ? node : node && (find(node.children, name) ?? (node.props && find(node.props, name)));
		}
	});

	test("[D14][KNOB-02][REQ-02][REQ-03][REQ-24] plan.direction persists in localStorage as a viewer preference, works on Read-Only plans, and never mutates .plan.json", () => {
		const { planPath } = setupPlanWorkspace({ readOnly: true });
		const doc = documents.get(canonical(planPath))!;
		const beforeText = doc.model.getValue();
		localStorage.clear();

		const dispose = createRoot((d) => {
			PlanView({ path: planPath, group: 0, mode: "chart" });
			return d;
		});
		try {
			flush();
			const bridge = activePlanBridge();
			expect(bridge).not.toBeNull();
			expect(bridge!.readOnly()).toBe(true);
			expect(bridge!.layoutDir()).toBe("DOWN");

			// Toggle direction on a Read-Only plan: persists via remember()/localStorage, leaves .plan.json untouched
			bridge!.toggleLayoutDir();
			flush();
			expect(bridge!.layoutDir()).toBe("RIGHT");
			expect(recall("plan.direction")).toBe("RIGHT");
			expect(doc.model.getValue()).toBe(beforeText);

			// Toggle back to DOWN
			bridge!.toggleLayoutDir();
			flush();
			expect(bridge!.layoutDir()).toBe("DOWN");
			expect(recall("plan.direction")).toBe("DOWN");
			expect(doc.model.getValue()).toBe(beforeText);
		} finally {
			dispose();
			localStorage.clear();
			flush();
		}
	});

	test("[P2-1][D5][REQ-24][CTR-06] ActivePlanBridge buildPlanDisabled & writeTestsDisabled accurately gate Palette Design & PlanTests across RO, nested-RO, built/unbuilt, and spec states", async () => {
		const waitTick = async () => {
			await allAnswered();
			flush();
		};

		// 1. RO workspace + current .plan.md + built units -> both buildPlanDisabled & writeTestsDisabled are true
		const roBuilt = setupPlanWorkspace({ readOnly: true, built: true });
		setState((s) => {
			s.centerView = "editors";
			s.groups = [{ tabs: [roBuilt.planPath], active: roBuilt.planPath, pinned: [], mode: "text" }];
			s.activeGroup = 0;
		});
		flush();
		let dispose = createRoot((d) => {
			PlanView({ path: roBuilt.planPath, group: 0, mode: "chart" });
			Palette();
			PlanTests({
				plan: roBuilt.planObj,
				activePathIndex: null,
				open: true,
				readOnly: true,
				writeTestsDisabled: true,
				onToggle() {},
				onHighlightPath() {},
				onStepPath() {},
				onJumpToNode() {},
				onOpenScript() {},
				onAddTestCase() {},
				onUpdateTestCase() {},
				onRemoveTestCase() {},
				onTriggerScheduled() {},
			});
			return d;
		});
		try {
			await waitTick();
			expect(activePlanBridge()?.buildPlanDisabled?.()).toBe(true);
			expect(activePlanBridge()?.writeTestsDisabled?.()).toBe(true);
		} finally {
			dispose();
			flush();
		}

		// 2. RO workspace + NO .plan.md + unbuilt -> both false so non-sending Agent composer drafts stay enabled
		const roDraft = setupPlanWorkspace({ readOnly: true, built: false, planDoc: "" });
		diskFiles.delete(roDraft.planDocPath);
		setState((s) => {
			s.centerView = "editors";
			s.groups = [{ tabs: [roDraft.planPath], active: roDraft.planPath, pinned: [], mode: "text" }];
			s.activeGroup = 0;
		});
		flush();
		dispose = createRoot((d) => {
			PlanView({ path: roDraft.planPath, group: 0, mode: "chart" });
			return d;
		});
		try {
			await waitTick();
			expect(activePlanBridge()?.buildPlanDisabled?.()).toBe(false);
			expect(activePlanBridge()?.writeTestsDisabled?.()).toBe(false);
		} finally {
			dispose();
			flush();
		}

		// 3. Writable plan with nested-RO target script folder (/ws/src) + nested-RO build state (/ws/.ssl-studio/plans)
		const nested = setupPlanWorkspace({
			readOnly: false,
			built: true,
			extraFolders: [
				{ path: "/ws/src", name: "SrcRO", primary: false, readOnly: true },
				{ path: "/ws/.ssl-studio/plans", name: "PlansRO", primary: false, readOnly: true },
			],
		});
		setState((s) => {
			s.centerView = "editors";
			s.groups = [{ tabs: [nested.planPath], active: nested.planPath, pinned: [], mode: "text" }];
			s.activeGroup = 0;
		});
		flush();
		dispose = createRoot((d) => {
			PlanView({ path: nested.planPath, group: 0, mode: "chart" });
			return d;
		});
		try {
			await waitTick();
			expect(activePlanBridge()?.buildPlanDisabled?.()).toBe(true);
			expect(activePlanBridge()?.writeTestsDisabled?.()).toBe(true);
		} finally {
			dispose();
			flush();
		}

		// Verify Palette & PlanTests bind those exact disabled guards
		const paletteSrc = readSrc("src/view/panels/Palette.tsx");
		expect(paletteSrc).toContain("disabled={Boolean(plan.buildPlanDisabled?.())}");
		expect(paletteSrc).toContain("writeTestsDisabled={plan.writeTestsDisabled?.()}");
		const planTestsSrc = readSrc("src/view/plan/PlanTests.tsx");
		expect(planTestsSrc).toContain("disabled={writeTestsBlocked()}");
	});

	test("[P2-2][P3-1][D5][D6][REQ-20][REQ-24][CTR-06][ERR-09][STATE-10] Resumed startBuild re-checks cannotWrite after budget dialog, and PlanAssistant guards unmount & workspaceKey()", async () => {
		// 1. P2-2: Mid-budget-prompt RO toggle on target script folder aborts resumed startBuild before spending any LLM turn
		const { planPath, planObj } = setupPlanWorkspace({ readOnly: false, model: "cloud/pro", localModel: false });
		updateAssist(planPath, {
			run: {
				planHash: planHash(planObj),
				prints: nodePrints(planObj),
				model: "cloud/pro",
				started: "2026-12-06T00:00:00Z",
				status: "budget",
				tokens: 100,
				cost: 1.0,
				budget: { cost: 1.0, tokens: 400_000 },
				accepted: [],
				map: [{ node: "n2", unit: "ValidateFields" }],
				units: [
					{
						name: "ValidateFields",
						script: "src/SampleFlow.ssl",
						signature: ":PROCEDURE ValidateFields;",
						nodes: ["n2"],
						status: "pending",
						attempts: 0,
					},
				],
			} as any,
		});
		flush();
		askHandler = () => {
			// Flip target script directory read-only while the budget prompt is open
			setState((s) => {
				s.workspace = {
					root: "/ws",
					name: "PrimaryWS",
					folders: [
						{ path: "/ws", name: "PrimaryWS", primary: true, readOnly: false },
						{ path: "/ws/src", name: "SrcRO", primary: false, readOnly: true },
					],
				};
			});
			flush();
			return "2";
		};
		await startBuild(planPath);
		flush();
		expect(askDialogCalls.length).toBe(1);
		expect(agentAskCalls).toBe(0);
		expect(writeCalls.length).toBe(0);
		expect(state.messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

		// 2. P3-1 + C3-4/C3-6: PlanAssistant tracks companionVersion(), workspaceKey() & reactive workspaceResetTick() and guards unmounted across async handlers
		const assistantSrc = readSrc("src/view/plan/PlanAssistant.tsx");
		expect(assistantSrc).toContain("const spec = createSpecState(() => props.path, () => props.text);");
		expect(assistantSrc).toContain("let unmounted = false;");
		expect(assistantSrc).toContain("if (!unmounted && ans === DISCARD");
		expect(assistantSrc).toContain("if (unmounted || !opts ||");
	});
});

// =============================================================================
// Cycle 3 Adversarial Ratchets (C3-1 through C3-12)
// =============================================================================

describe("Cycle 3 Adversarial Ratchets (C3-1..C3-12)", () => {
	test("[C3-1][CTR-07][REQ-24][ERR-09] Path confinement, .git refusal, writeTests unit-script guard, savePicture, sanitizePlanStem, and POSIX symlinked-ancestor FS coverage", async () => {
		setupPlanWorkspace();

		// 1. resolvePlanScriptPath blocks escapes, UNC, leading-\, control chars, and .git while preserving valid Primary/Secondary/Unicode paths
		expect(resolvePlanScriptPath("/ws", "/etc/passwd")).toBeNull();
		expect(resolvePlanScriptPath("/ws", "C:\\Windows\\win.ini")).toBeNull();
		expect(resolvePlanScriptPath("/ws", "\\\\evil\\share\\a.ssl")).toBeNull();
		expect(resolvePlanScriptPath("/ws", "\\foo\\bar.ssl")).toBeNull();
		expect(resolvePlanScriptPath("/ws", "C:rel.ssl")).toBeNull();
		expect(resolvePlanScriptPath("/ws", "../../etc/passwd")).toBeNull();
		expect(resolvePlanScriptPath("/ws", "src/../../outside.ssl")).toBeNull();
		expect(resolvePlanScriptPath("/ws", ".git/config")).toBeNull();
		expect(resolvePlanScriptPath("/ws", "sub/.git/HEAD")).toBeNull();
		expect(resolvePlanScriptPath("/ws", "src/../.git/hooks/pre-commit")).toBeNull();
		expect(resolvePlanScriptPath("/ws", ".GIT./config")).toBeNull();
		expect(resolvePlanScriptPath("/ws", ".git::$DATA/config")).toBeNull();
		expect(resolvePlanScriptPath("/ws", ".ssl-studio/settings.json")).toBeNull();
		expect(resolvePlanScriptPath("/ws", "sub/.ssl-studio/plans/run.json")).toBeNull();
		expect(resolvePlanScriptPath("/ws", ".SSL-STUDIO./settings.json")).toBeNull();
		expect(resolvePlanScriptPath("/ws", ".ssl-studio::$DATA/settings.json")).toBeNull();
		expect(resolvePlanScriptPath("/ws", "src/a\0b.ssl")).toBeNull();
		expect(resolvePlanScriptPath("/ws", "src/a\nb.ssl")).toBeNull();
		expect(resolvePlanScriptPath("/ws", "/shared/sub/../.git/config")).toBeNull();
		expect(resolvePlanScriptPath("/ws", "/shared/.ssl-studio/cache.ssl")).toBeNull();
		expect(resolvePlanScriptPath("/ws", "/shared/../../etc/passwd")).toBeNull();
		expect(resolvePlanScriptPath("/ws", "src/İnfo.ssl")).toBe("/ws/src/İnfo.ssl");
		expect(resolvePlanScriptPath("/ws", "/shared/Helpers/Calc.ssl")).toBe("/shared/Helpers/Calc.ssl");

		// openScript refuses .git / .ssl-studio / outside paths with error toast
		setState((s) => { s.messages = []; });
		await openScript("../../etc/passwd");
		await openScript(".git/config");
		await openScript(".ssl-studio/settings.json");
		expect(state.messages.filter((m) => m.kind === "error").length).toBe(3);

		// buildRun.ts readScript & loadRun refuse outside/.git/.ssl-studio script paths without calling backend.read
		diskFiles.set("/etc/passwd", "root:x:0:0");
		diskFiles.set("/ws/.git/config", "[core]");
		diskFiles.set("/ws/.ssl-studio/settings.json", "{}");
		readCalls.length = 0;
		expect(await readScript("../../etc/passwd", "/ws")).toBeNull();
		expect(await readScript(".git/config", "/ws")).toBeNull();
		expect(await readScript(".ssl-studio/settings.json", "/ws")).toBeNull();
		expect(readCalls).toEqual([]);

		// loadRun calling unitsTakenBack on a tampered .run.json referencing ../../etc/passwd must not read outside files
		const envRun = setupPlanWorkspace();
		const runPlan = parsePlan(documents.get(canonical(envRun.planPath))!.model.getValue()).plan!;
		diskFiles.set("/etc/passwd", "root:x:0:0");
		diskFiles.set(
			runFile(envRun.planPath, "/ws"),
			JSON.stringify({
				version: 1,
				planHash: planHash(runPlan),
				prints: nodePrints(runPlan),
				model: "ollama/qwen3",
				status: "built",
				tokens: 10,
				cost: 0,
				budget: { tokens: 100_000 },
				map: [{ node: "n2", becomes: "Leak" }],
				accepted: ["../../etc/passwd"],
				units: [{ name: "Leak", script: "../../etc/passwd", nodes: ["n2"], status: "passed", attempts: 1, given: "abc", was: ["xyz"] }],
			}),
		);
		readCalls.length = 0;
		await loadRun(envRun.planPath);
		expect(readCalls.some((p) => p.includes("passwd"))).toBe(false);

		// 2. resolveLinkedDocPath blocks .git/.ssl-studio metadata, control chars, and leading-\
		expect(resolveLinkedDocPath("/ws", ".git/config")).toBeNull();
		expect(resolveLinkedDocPath("/ws", "sub/.git/HEAD")).toBeNull();
		expect(resolveLinkedDocPath("/ws", "docs/../.git/config")).toBeNull();
		expect(resolveLinkedDocPath("/ws", ".GIT./config")).toBeNull();
		expect(resolveLinkedDocPath("/ws", ".ssl-studio/settings.json")).toBeNull();
		expect(resolveLinkedDocPath("/ws", "docs/../.ssl-studio/plans/a.json")).toBeNull();
		expect(resolveLinkedDocPath("/ws", ".SSL-STUDIO./settings.json")).toBeNull();
		expect(resolveLinkedDocPath("/ws", "docs/a\nb.md")).toBeNull();
		expect(resolveLinkedDocPath("/ws", "docs/a\rb.md")).toBeNull();
		expect(resolveLinkedDocPath("/ws", "\\docs\\note.md")).toBeNull();
		expect(resolveLinkedDocPath("/ws", "docs/İnfo.md")).toBe("/ws/docs/İnfo.md");

		// 3. writeTests refuses built plans containing an unsafe secondary built unit script (.git/config or traversal) before reading or calling agent
		const badBuiltPlan = setupPlanWorkspace({ built: true });
		const doc = documents.get(canonical(badBuiltPlan.planPath))!;
		const p = parsePlan(doc.model.getValue()).plan!;
		(p.built as any).units.push({ name: "LeakSecret", script: ".git/config", nodes: ["n2"], calls: [] });
		doc.model.setValue(printPlan(p));
		diskFiles.set("/ws/.git/config", "[core]\nrepositoryformatversion = 0");
		setState((s) => { s.messages = []; });
		await writeTests(badBuiltPlan.planPath);
		expect(agentAskCalls).toBe(0);
		expect(state.messages.some((m) => m.kind === "error" && /\.git\/config/i.test(m.text))).toBe(true);

		// 4. savePicture rejects .git metadata and control chars before backend.create
		const fakeSvg = {
			querySelector: () => ({
				cloneNode: () => ({
					children: [],
					setAttribute() {},
					removeAttribute() {},
					querySelectorAll: () => [],
				}),
				children: [],
				querySelectorAll: () => [],
			}),
		} as any;
		const origGetComputed = (globalThis as any).getComputedStyle;
		const origXmlSer = (globalThis as any).XMLSerializer;
		(globalThis as any).getComputedStyle = () => ({ getPropertyValue: () => "#ffffff" });
		(globalThis as any).XMLSerializer = class { serializeToString() { return "<g/>"; } };
		try {
			const createBefore = diskFiles.size;
			for (const bad of [".git/out.svg", "sub/.git/out.svg", ".GIT./out.svg", "out\x01.svg", "out\0.svg"]) {
				setState((s) => { s.messages = []; });
				await savePicture(fakeSvg, { width: 100, height: 80 }, "docs/pic.svg", {
					ask: async () => bad,
					choose: async () => null,
				});
				expect(state.messages.some((m) => m.kind === "error")).toBe(true);
			}
			expect(diskFiles.size).toBe(createBefore);
		} finally {
			(globalThis as any).getComputedStyle = origGetComputed;
			(globalThis as any).XMLSerializer = origXmlSer;
		}

		// 5. sanitizePlanStem, newPlanCommand, and importMermaidPlanCommand sanitize/reject .git, .., trailing dots, control chars, Win32 reserved names
		expect(sanitizePlanStem(".git")).toBe("");
		expect(sanitizePlanStem(".GIT.")).toBe("");
		expect(sanitizePlanStem(".git/hooks")).toBe("");
		expect(sanitizePlanStem("..")).toBe("");
		expect(sanitizePlanStem(".")).toBe("");
		expect(sanitizePlanStem("\x00\x01")).toBe("");
		expect(sanitizePlanStem("CON")).toBe("_CON");
		expect(sanitizePlanStem("nul.plan.json")).toBe("_nul");
		expect(sanitizePlanStem("COM1.foo")).toBe("_COM1.foo");
		expect(sanitizePlanStem("My Plan...  ")).toBe("My Plan");
		expect(sanitizePlanStem("Good\x07Name")).toBe("GoodName");

		writeCalls.length = 0;
		askHandler = async () => ".git";
		await newPlanCommand();
		askHandler = async () => "..";
		await newPlanCommand();
		expect(writeCalls.length).toBe(0);

		askHandler = async () => "CON";
		await newPlanCommand();
		expect(writeCalls.some((w) => w.path === "/ws/design/_CON.plan.json")).toBe(true);

		// 6. Real POSIX symlinked-ancestor filesystem coverage via realpathSync.native(mkdtempSync(...)) (C3-11)
		{
			const realBase = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-plan-sym-")));
			try {
				const realWs = join(realBase, "real", "workspace");
				const linkParent = join(realBase, "link");
				mkdirSync(join(realWs, "src"), { recursive: true });
				mkdirSync(join(realWs, "docs"), { recursive: true });
				writeFileSync(join(realWs, "src", "Calc.ssl"), ":PROCEDURE Calc;\n:ENDPROC;\n");
				writeFileSync(join(realWs, "docs", "Spec.md"), "# Spec\n");
				symlinkSync(join(realBase, "real"), linkParent);
				const symWsRoot = join(linkParent, "workspace");
				expect(resolvePlanScriptPath(symWsRoot, "src/Calc.ssl", [symWsRoot])).toBe(join(symWsRoot, "src", "Calc.ssl"));
				expect(resolvePlanScriptPath(symWsRoot, "../outside.ssl", [symWsRoot])).toBeNull();
				expect(resolvePlanScriptPath(symWsRoot, ".git/config", [symWsRoot])).toBeNull();
				expect(resolveLinkedDocPath(symWsRoot, "docs/Spec.md")).toBe(join(symWsRoot, "docs", "Spec.md"));
				expect(resolveLinkedDocPath(symWsRoot, ".git/HEAD")).toBeNull();
			} finally {
				rmSync(realBase, { recursive: true, force: true });
			}
		}
	});

	test("[C3-2][CTR-04][ERR-05][REQ-18][REQ-19][REQ-23] Mid-run and unset-to-paid model switches require fresh choose() confirmation before firing paid turns", async () => {
		// 1. refine: starts on local model -> turn 1 asks CONTEXT and switches settings.agentModel to paid -> turn 2 MUST prompt choose() and abort on decline
		const rEnv = setupPlanWorkspace({ model: "ollama/qwen3:32b", localModel: true });
		setAgent((s) => {
			s.models = [
				{ providerID: "ollama", id: "qwen3:32b", local: true } as any,
				{ providerID: "openai", id: "gpt-4o", local: false } as any,
			];
		});
		agentReplyText = '<<<CONTEXT\n[{"file":"src/SampleFlow.ssl"}]\n>>>CONTEXT';
		onAgentAskHook = () => {
			// Mid-run switch from local to paid before turn 2!
			setState((s) => { s.settings.agentModel = "openai/gpt-4o"; });
		};
		chooseAnswer = null; // Decline paid turn 2
		await refine(rEnv.planPath);
		expect(agentAskCalls).toBe(1);
		expect(chooseCalls.some((c) => c.includes("openai/gpt-4o"))).toBe(true);

		// 2. writeSpec: starts with empty agentModel ("") -> switches to paid during survey() -> MUST prompt before turn 1 and fire 0 paid turns on decline
		const sEnv = setupPlanWorkspace({ model: "", localModel: false });
		setAgent((s) => {
			s.models = [{ providerID: "openai", id: "gpt-4o", local: false } as any];
		});
		(session as any).workspaceSymbols = async () => {
			setState((s) => { s.settings.agentModel = "openai/gpt-4o"; });
			return [];
		};
		chooseAnswer = null;
		await writeSpec(sEnv.planPath);
		expect(agentAskCalls).toBe(0);
		expect(chooseCalls.some((c) => c.includes("openai/gpt-4o"))).toBe(true);
		(session as any).workspaceSymbols = async () => [];

		// 3. writeTests: starts on local model -> attempt 1 returns invalid SSL and switches to paid -> attempt 2 MUST prompt and fire 0 paid turns on decline
		const tEnv = setupPlanWorkspace({ built: true, model: "ollama/qwen3:32b", localModel: true });
		setAgent((s) => {
			s.models = [
				{ providerID: "ollama", id: "qwen3:32b", local: true } as any,
				{ providerID: "openai", id: "gpt-4o", local: false } as any,
			];
		});
		agentReplyText = "no ssl block here";
		onAgentAskHook = () => {
			setState((s) => { s.settings.agentModel = "openai/gpt-4o"; });
		};
		chooseAnswer = null;
		await writeTests(tEnv.planPath);
		expect(agentAskCalls).toBe(1);
		expect(chooseCalls.some((c) => c.includes("openai/gpt-4o"))).toBe(true);
	});

	test("[C3-3][REQ-13][REQ-09] Runtime drift/preview and PlanTextView mount safely with prototype-key node and unit names", async () => {
		const protoPlanText = JSON.stringify({
			version: 1,
			title: "Runtime Proto",
			targets: ["src/Proto.ssl"],
			groups: [{ id: "constructor", name: "Intake" }],
			nodes: [
				{ id: "start", kind: "start", text: "Start" },
				{ id: "toString", kind: "decision", text: "Check toString?", group: "constructor" },
				{ id: "__proto__", kind: "step", text: "Run proto step" },
				{ id: "end", kind: "end", text: "Done" },
			],
			edges: [
				{ from: "start", to: "toString" },
				{ from: "toString", to: "__proto__", label: "Yes" },
				{ from: "toString", to: "end", label: "No" },
				{ from: "__proto__", to: "end" },
			],
		});
		const env = setupPlanWorkspace({ planText: protoPlanText });
		const doc = documents.get(canonical(env.planPath))!;
		let p = parsePlan(doc.model.getValue()).plan!;
		p = recordBuilt(
			p,
			[
				{ name: "toString", script: "src/Proto.ssl", nodes: ["toString"], status: "passed", attempts: 1 },
				{ name: "constructor", script: "src/Proto.ssl", nodes: ["__proto__"], status: "passed", attempts: 1 },
			],
			[
				{ name: "toString", nodes: ["toString"] },
				{ name: "constructor", nodes: ["__proto__"] },
			],
		);
		doc.model.setValue(printPlan(p));
		diskFiles.set("/ws/src/Proto.ssl", ":PROCEDURE toString;\n:ENDPROC;\n:PROCEDURE constructor;\n:ENDPROC;\n");
		(session as any).supports = (cap: string) => cap === "ssl/callGraph";
		(session as any).scriptCalls = async () => ({
			name: "Proto",
			procedures: [
				{ name: "toString", line: 1 },
				{ name: "constructor", line: 3 },
			],
			edges: [],
		});

		const uri = doc.model.uri.toString();
		const items = await readDrift(uri, p);
		// Must produce zero bogus "moved" or "gone" drift from Object.prototype.toString/constructor!
		expect(items.filter((d: any) => d.kind === "moved" || d.kind === "gone")).toEqual([]);
		await openProcedure(uri, { name: "toString", script: "src/Proto.ssl", nodes: ["toString"], calls: [] });
		const prev = await readProcedurePreview(uri, { name: "toString", script: "src/Proto.ssl" });
		expect(prev === null || typeof prev.script === "string").toBe(true);

		const diags = await captureSolidDiagnostics(() => {
			const dispose = createRoot((d) => {
				PlanTextView({
					plan: p,
					selectedId: "toString",
					peekedId: null,
					onPathNodes: null,
					allPaths: { paths: [], truncated: false },
					activePathIndex: null,
					codeStateOf: () => "green",
					troubleOf: () => undefined,
					onSelectNode() {},
					onPeekNode() {},
					onShowOnChart() {},
					onStepPath() {},
					onClearPath() {},
					onHighlightPath() {},
					onAddTestCase() {},
					onUpdateTestCase() {},
					onRemoveTestCase() {},
				});
				return d;
			});
			flush();
			dispose();
		});
		expect(diags).toEqual([]);
		(session as any).supports = () => false;
	});

	test("[C3-4][REQ-13][REQ-17][REQ-18][REQ-23][REQ-24][STATE-10][CTR-07][CTR-13] Same-Primary workspaceResetEpoch() aborts in-flight plan ops and Secondary-folder plans/symbols/hits work end-to-end", async () => {
		const env = setupPlanWorkspace();
		const plan = parsePlan(documents.get(canonical(env.planPath))!.model.getValue()).plan!;

		// Helper to bump workspaceResetEpoch() with IDENTICAL Primary root & IDENTICAL workspaceKey() (same .ssl-workspace reload)
		const bumpSamePrimaryEpoch = async () => {
			const curWs = snapshot(state).workspace!;
			openWorkspaceResult = structuredClone(curWs);
			const beforeEpoch = workspaceResetEpoch();
			const beforeKey = workspaceKey();
			await openWorkspaceFile("/ws/demo.ssl-workspace");
			expect(workspaceKey()).toBe(beforeKey);
			expect(workspaceResetEpoch()).toBeGreaterThan(beforeEpoch);
		};

		// 1. survey() aborts cleanly on same-Primary workspaceResetEpoch() bump
		let surveyTripped = false;
		(session as any).workspaceSymbols = async () => {
			if (!surveyTripped) {
				surveyTripped = true;
				await bumpSamePrimaryEpoch();
			}
			return [{ name: "StaleProc", kind: 12, location: { uri: "file:///ws/src/SampleFlow.ssl", range: { start: { line: 0 }, end: { line: 2 } } } }];
		};
		const staleSurvey = await survey(plan);
		expect(staleSurvey).toBe("");
		(session as any).workspaceSymbols = async () => [];

		// 2. readContext() aborts cleanly on same-Primary workspaceResetEpoch() bump
		let ctxTripped = false;
		(session as any).workspaceSymbols = async () => {
			if (!ctxTripped) {
				ctxTripped = true;
				await bumpSamePrimaryEpoch();
			}
			return [{ name: "Calc", kind: 12, location: { uri: "file:///ws/src/SampleFlow.ssl", range: { start: { line: 0 }, end: { line: 2 } } } }];
		};
		const staleCtx = await readContext([{ procedure: "Calc" }]);
		expect(staleCtx).toBe("");
		(session as any).workspaceSymbols = async () => [];

		// 3. Multi-root Secondary-folder planAgentHandoffOptions & survey & readContext support Secondary folders while blocking .git/.ssl-studio
		setupPlanWorkspace();
		const secPlanPath = "/shared/design/Sub.plan.json";
		const secScriptPath = "/shared/src/Helper.ssl";
		const secPlan = parsePlan(
			JSON.stringify({
				version: 1,
				title: "Shared Helper Flow",
				targets: [secScriptPath],
				groups: [],
				nodes: [
					{ id: "n1", kind: "start", text: "Start" },
					{ id: "n2", kind: "step", text: "Run Helper calc" },
					{ id: "n3", kind: "end", text: "Done" },
				],
				edges: [
					{ from: "n1", to: "n2" },
					{ from: "n2", to: "n3" },
				],
			}),
		).plan!;
		diskFiles.set(secPlanPath, printPlan(secPlan));
		diskFiles.set(secScriptPath, ":PROCEDURE HelperCalc;\n:ENDPROC;\n");
		diskFiles.set("/shared/.git/config", "secret");
		diskFiles.set("/shared/.ssl-studio/cache.ssl", ":PROCEDURE Hidden;\n:ENDPROC;\n");

		const handoff = await planAgentHandoffOptions(secPlanPath, secPlan);
		expect(handoff).not.toBeNull();
		expect(handoff!.attachFiles).toContain(secPlanPath);
		expect(handoff!.attachFiles).toContain(secScriptPath);
		expect(handoff!.attachFiles.some((f) => f.includes("/ws//shared"))).toBe(false);

		(session as any).workspaceSymbols = async () => [
			{ name: "HelperCalc", kind: 12, location: { uri: "file:///shared/src/Helper.ssl", range: { start: { line: 0 }, end: { line: 1 } } } },
			{ name: "Hidden", kind: 12, location: { uri: "file:///shared/.ssl-studio/cache.ssl", range: { start: { line: 0 }, end: { line: 1 } } } },
		];
		searchScanHits.push(
			{ path: "/shared/src/Helper.ssl", line: 1, text: ":PROCEDURE HelperCalc;" },
			{ path: "/shared/.git/config", line: 1, text: "Helper secret" },
		);
		const mrSurvey = await survey(secPlan);
		expect(mrSurvey).toContain("SharedLib/src/Helper.ssl");
		expect(mrSurvey).not.toContain(".git/config");
		expect(mrSurvey).not.toContain(".ssl-studio");

		const mrCtx = await readContext([
			{ file: "SharedLib/src/Helper.ssl" },
			{ file: "SharedLib/.git/config" },
		]);
		expect(mrCtx).toContain(":PROCEDURE HelperCalc;");
		expect(mrCtx).toContain("(blocked:");
		(session as any).workspaceSymbols = async () => [];

		// A procedure asked for comes whole, and with the way to call it: the server's symbol covers its name only.
		(session as any).workspaceSymbols = async () => [{ name: "HelperCalc", kind: 12, location: { uri: "file:///shared/src/Helper.ssl", range: { start: { line: 0 }, end: { line: 0 } } } }];
		(session as any).scratchTree = async (txt: string) => [{ kind: "procedure", name: "HelperCalc", range: { start: { line: 0 }, end: { line: txt.trimEnd().split("\n").length - 1 } } }];
		const wholeCtx = await readContext([{ procedure: "HelperCalc" }]);
		expect(wholeCtx).toContain(":PROCEDURE HelperCalc;\n:ENDPROC;");
		expect(wholeCtx).toContain('Helper.HelperCalc", {...})');
		(session as any).workspaceSymbols = async () => [];

		// 4. Mounted reactive same-Primary reload proof (PlanView, PlanAssistant, NodeImplementation all react to workspaceResetTick() even when workspaceKey() is identical!)
		const reactEnv = setupPlanWorkspace({ built: true });
		const reactDoc = documents.get(canonical(reactEnv.planPath))!;
		const reactPlan = parsePlan(reactDoc.model.getValue()).plan!;
		const reactNode = reactPlan.nodes.find((n) => n.id === "n2")!;
		let previewFetches = 0;
		(session as any).scratchTree = async (txt: string) => {
			previewFetches++;
			return [{ kind: "procedure", name: "ValidateFields", range: { start: { line: 0 }, end: { line: txt.split("\n").length - 1 } } }];
		};
		const reactDiags = await captureSolidDiagnostics(async () => {
			const disposeMounted = createRoot((d) => {
				PlanView({ path: reactEnv.planPath, group: 0, mode: "chart" });
				PlanAssistant({
					path: reactEnv.planPath,
					plan: reactPlan,
					text: reactDoc.model.getValue(),
					allPaths: { paths: [], truncated: false },
					activePathIndex: null,
					onSelect() {},
					onAddTestCase() {},
					onUpdateTestCase() {},
					onRemoveTestCase() {},
				});
				NodeImplementation({
					plan: reactPlan,
					planUri: reactDoc.model.uri.toString(),
					node: reactNode,
					open: true,
					onToggle() {},
					onOpenUnit() {},
					onOpenRef() {},
					onOpenScript() {},
				});
				return d;
			});
			flush();
			await allAnswered();
			const bridge = activePlanBridge();
			expect(bridge).not.toBeNull();
			bridge!.selectNode("n2");
			flush();
			bridge!.toggleConnect();
			flush();
			expect(bridge!.linking()).toBe(true);

			const specReadsBefore = readCalls.filter((p) => p.endsWith("SampleFlow.plan.md")).length;
			const previewsBefore = previewFetches;
			expect(specReadsBefore).toBeGreaterThanOrEqual(2); // PlanView + PlanAssistant
			expect(previewsBefore).toBeGreaterThan(0);

			// Same-Primary reload: identical workspaceKey(), ONLY workspaceResetEpoch()/workspaceResetTick() increments!
			await bumpSamePrimaryEpoch();
			flush();
			await allAnswered();

			// PlanView's reactive effect MUST clear linking; PlanView & PlanAssistant MUST re-read .plan.md; NodeImplementation MUST re-fetch preview!
			expect(bridge!.linking()).toBe(false);
			const specReadsAfter = readCalls.filter((p) => p.endsWith("SampleFlow.plan.md")).length;
			expect(specReadsAfter).toBeGreaterThanOrEqual(specReadsBefore + 2);
			expect(previewFetches).toBeGreaterThan(previewsBefore);

			disposeMounted();
		});
		expect(reactDiags).toEqual([]);

		// 5. trackPlan guards workspaceResetEpoch() and disposes cleanly
		const tpModel = monaco.editor.createModel(printPlan(secPlan), "json", monaco.Uri.file("/ws/design/TrackTest.plan.json"));
		trackPlan(tpModel);
		tpModel.dispose();
		const checkSrc = readSrc("src/view/plan/check.ts");
		expect(checkSrc).toContain("workspaceResetEpoch() !== wsEpoch");
	});

	test("[C3-6][REQ-13][REQ-16][REQ-17][STATE-02][STATE-07] Peer fileChanged refreshes .plan.md & SSL previews without clobbering active pendingField / DraftAnswerInput typing", async () => {
		const env = setupPlanWorkspace();
		const companionPath = "/ws/design/SampleFlow.plan.md";

		// 1. fileChangedOnDisk on closed .plan.md bumps planDocVersion() & createPlanDocTicker
		let ticker!: () => number;
		const disposeTicker = createRoot((d) => {
			ticker = createPlanDocTicker(() => env.planPath);
			return d;
		});
		flush();
		const beforeRev = planDocVersion();
		const beforeTick = ticker();
		diskFiles.set(companionPath, "# Updated spec\n");
		await fileChangedOnDisk(companionPath);
		expect(planDocVersion()).toBeGreaterThan(beforeRev);
		expect(ticker()).toBeGreaterThan(beforeTick);

		// Live edit in open companion .plan.md Monaco model also bumps ticker
		const beforeOpenTick = ticker();
		const specModel = monaco.editor.createModel("# Spec v1", "markdown", monaco.Uri.file(companionPath));
		specModel.setValue("# Spec v2");
		flush();
		expect(ticker()).toBeGreaterThan(beforeOpenTick);
		specModel.dispose();
		disposeTicker();

		// 2. NodeImplementation refreshes preview on scriptsChanged and open SSL model edits
		const sslPath = "/ws/src/SampleFlow.ssl";
		diskFiles.set(sslPath, ":PROCEDURE ValidateFields;\n\t/* v1;\n:ENDPROC;\n");
		const envBuilt = setupPlanWorkspace({ built: true });
		let readCount = 0;
		(session as any).scratchTree = async (txt: string) => {
			readCount++;
			return [{ kind: "procedure", name: "ValidateFields", range: { start: { line: 0 }, end: { line: txt.split("\n").length - 1 } } }];
		};
		const planBuilt = parsePlan(documents.get(canonical(envBuilt.planPath))!.model.getValue()).plan!;
		const nodeBuilt = planBuilt.nodes.find((n) => n.id === "n2")!;
		const disposeImpl = createRoot((d) => {
			NodeImplementation({
				plan: planBuilt,
				planUri: documents.get(canonical(envBuilt.planPath))!.model.uri.toString(),
				node: nodeBuilt,
				open: true,
				onToggle() {},
				onOpenUnit() {},
				onOpenRef() {},
				onOpenScript() {},
			});
			return d;
		});
		flush();
		await allAnswered();
		const afterInitial = readCount;
		expect(afterInitial).toBeGreaterThan(0);
		scriptsChanged.fire(sslPath, workspaceResetEpoch());
		flush();
		await allAnswered();
		expect(readCount).toBeGreaterThan(afterInitial);
		// Live edit in open SSL Monaco model also refreshes NodeImplementation preview (zero Solid diagnostics)
		const sslModel = monaco.editor.createModel(":PROCEDURE ValidateFields;\n\t/* v2;\n:ENDPROC;\n", "ssl", monaco.Uri.file(sslPath));
		const beforeEditCount = readCount;
		sslModel.setValue(":PROCEDURE ValidateFields;\n\t/* v3;\n:ENDPROC;\n");
		flush();
		await allAnswered();
		expect(readCount).toBeGreaterThan(beforeEditCount);
		sslModel.dispose();
		disposeImpl();

		// 3. pendingField preserves active typing when external peer update changes props.value on the SAME resetKey
		const [remoteVal, setRemoteVal] = createSignal("Initial label");
		const committed: string[] = [];
		let field!: ReturnType<typeof pendingField>;
		const disposeField = createRoot((d) => {
			field = pendingField(
				{
					get value() { return remoteVal(); },
					get resetKey() { return "n2"; },
					onCommit: (v) => void committed.push(v),
				},
				{ hold: () => () => {} },
			);
			return d;
		});
		flush();
		field.type("User actively typing");
		flush();
		// Simulate peer fileChangedOnDisk updating props.value while user is still typing
		setRemoteVal("Remote peer edit");
		flush();
		expect(field.draft()).toBe("User actively typing");
		expect(committed).toEqual([]);
		// Escape reverts to latest remote value
		expect(field.revert()).toBe("Remote peer edit");
		flush();
		expect(field.draft()).toBe("Remote peer edit");
		disposeField();

		// 4. createDraftAnswer / DraftAnswerInput: real input/peer/blur/change/resetKey/escape/flush state machine (zero Solid diagnostics)
		const [ansVal, setAnsVal] = createSignal("Old answer");
		const [ansKey, setAnsKey] = createSignal("/ws/design/PlanA.plan.json#0");
		const ansCommits: string[] = [];
		const { activePath, boxOpen } = await import("../src/view/state");
		let ctl!: ReturnType<typeof createDraftAnswer>;
		const ansDiags = await captureSolidDiagnostics(() => {
			const disposeAns = createRoot((d) => {
				ctl = createDraftAnswer({
					get value() { return ansVal(); },
					get resetKey() { return ansKey(); },
					onCommit: (v) => void ansCommits.push(v),
				});
				DraftAnswerInput({
					get value() { return ansVal(); },
					get resetKey() { return ansKey(); },
					ariaLabel: "Decided answer",
					onCommit() {},
				});
				return d;
			});
			flush();

			// (a) Active typing preserved across peer props.value update on the same resetKey
			ctl.handleInput("User typing");
			flush();
			setAnsVal("Peer changed answer");
			flush();
			expect(ctl.shown()).toBe("User typing");
			expect(ctl.isDirty()).toBe(true);
			expect(ansCommits).toEqual([]);

			// With the caret in it somebody is at it, before anything is typed.
			const openIn = () => boxOpen(activePath()!);
			ctl.handleEscape();
			expect(openIn()).toBe(false);
			ctl.handleFocus();
			expect(openIn()).toBe(true);
			ctl.handleBlur({ value: "Old answer", isConnected: true });
			expect(openIn()).toBe(false);
			ctl.handleInput("User typing");

			// (b) User edits back to "Old answer" and blurs (browser skips onChange) -> handleBlur commits and clears dirtyDraft!
			ctl.handleInput("Old answer");
			flush();
			const blurEl = { value: "Old answer", isConnected: true };
			ctl.handleBlur(blurEl);
			flush();
			expect(ansCommits).toEqual(["Old answer"]);
			expect(ctl.isDirty()).toBe(false);

			// (c) Normal onChange followed by onBlur commits ONCE (never double-commits)
			ansCommits.length = 0;
			ctl.handleInput("Committed once");
			flush();
			const changeEl = { value: "Committed once", isConnected: true };
			ctl.handleChange(changeEl);
			ctl.handleBlur(changeEl);
			flush();
			expect(ansCommits).toEqual(["Committed once"]);
			expect(ctl.isDirty()).toBe(false);

			// (d) Switching plans (resetKey changes) discards uncommitted Plan A typing so it NEVER leaks into Plan B!
			ansCommits.length = 0;
			ctl.handleInput("Plan A unsaved draft");
			flush();
			setAnsKey("/ws/design/PlanB.plan.json#0");
			setAnsVal("Plan B existing answer");
			flush();
			expect(ctl.shown()).toBe("Plan B existing answer");
			expect(ctl.isDirty()).toBe(false);
			expect(ansCommits).toEqual([]);

			// (e) Escape reverts cleanly and subsequent blur does NOT commit
			ctl.handleInput("Cancelled edit");
			flush();
			expect(ctl.handleEscape()).toBe("Plan B existing answer");
			flush();
			ctl.handleBlur({ value: "Plan B existing answer", isConnected: true });
			flush();
			expect(ctl.isDirty()).toBe(false);
			expect(ansCommits).toEqual([]);

			// (f) Pending-edit flush commits unsaved typing before save/close
			ctl.handleInput("Flush before save");
			flush();
			commitPendingEdits();
			flush();
			expect(ansCommits).toEqual(["Flush before save"]);
			expect(ctl.isDirty()).toBe(false);

			disposeAns();
		});
		expect(ansDiags).toEqual([]);
	});

	test("[C3-7][REQ-20][REQ-23][REQ-24][CTR-06][ERR-09] Nested Read-Only .ssl-studio/plans and src/ enforce fail-closed notifications in buildRun.ts and disable UI controls in PlanAssistant & PlanView", () => {
		const env = setupPlanWorkspace({
			built: true,
			extraFolders: [
				{ path: "/ws/.ssl-studio/plans", name: "LockedPlans", primary: false, readOnly: true },
			],
		});
		updateAssist(env.planPath, {
			run: {
				version: 1,
				planHash: planHash(parsePlan(documents.get(canonical(env.planPath))!.model.getValue()).plan!),
				prints: nodePrints(parsePlan(documents.get(canonical(env.planPath))!.model.getValue()).plan!),
				model: "ollama/qwen3",
				status: "stopped",
				tokens: 100,
				cost: 0,
				budget: { tokens: 100_000 },
				units: [{ name: "ValidateFields", script: "src/SampleFlow.ssl", nodes: ["n2"], status: "stuck", attempts: 1, question: "Which status?" }],
				map: [],
				accepted: [],
			},
		});
		flush();

		// retryUnit, answerUnit, discardRun emit explicit RO error notifications when .ssl-studio/plans is nested RO
		setState((s) => { s.messages = []; });
		flush();
		retryUnit(env.planPath, "ValidateFields");
		flush();
		expect(state.messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

		setState((s) => { s.messages = []; });
		flush();
		answerUnit(env.planPath, "ValidateFields", "ACTIVE");
		flush();
		expect(state.messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

		setState((s) => { s.messages = []; });
		flush();
		expect(discardRun(env.planPath)).toBe(false);
		flush();
		expect(state.messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);
		expect(writeCalls.length).toBe(0);
		expect(runFile(env.planPath, "/ws")).toContain(".ssl-studio/plans/");

		// PlanAssistant & PlanView disable controls when nested RO target script folder (/ws/src) is locked
		const assistantSrc = readSrc("src/view/plan/PlanAssistant.tsx");
		expect(assistantSrc).toContain("isRunStateReadOnly()");
		expect(assistantSrc).toContain("isBuildTargetsReadOnly()");
		expect(assistantSrc).toContain("isWriteTestsReadOnly()");
		const planViewSrc = readSrc("src/view/plan/PlanView.tsx");
		const buildDisabledFn = between(planViewSrc, "const buildPlanDisabled = () => {", "const writeTestsDisabled = () => {");
		expect(buildDisabledFn).toContain("planTargetsOf(p)");
		expect(buildDisabledFn).toContain("resolvePlanScriptPath(root, s)");
	});

	test("[C3-8][C3-9][C3-10][C3-12][CTR-12][CTR-05][REQ-06][REQ-15] Narrow CSS overflow guards, IME composition guards, dynamic Cmd+/Ctrl+ hints, and NodeTests empty-state copy parity", () => {
		// C3-8: Narrow-viewport CSS rules
		const css = readSrc("src/view/plan/planCanvas.css");
		expect(css).toContain("minmax(min(240px, 100%), 1fr)");
		expect(css).not.toContain("minmax(240px, 1fr)");
		const implLocBlock = between(css, ".plan-impl-code-loc {", ".plan-impl-open {");
		expect(implLocBlock).toContain("min-width: 0");
		expect(implLocBlock).toContain("text-overflow: ellipsis");
		const implMetaBlock = between(css, ".plan-impl-meta {", ".plan-impl-meta.linked {");
		expect(implMetaBlock).toContain("min-width: 0");
		expect(implMetaBlock).toContain("text-overflow: ellipsis");
		const testHeadRowBlock = between(css, ".plan-test-head-row {", ".plan-test-add-btn {");
		expect(testHeadRowBlock).toContain("flex-wrap: wrap");
		expect(testHeadRowBlock).toContain("min-width: 0");
		const testHeadBtnsBlock = between(css, ".plan-test-head-btns {", ".plan-test-add-btn.subtle {");
		expect(testHeadBtnsBlock).toContain("flex-wrap: wrap");
		expect(testHeadBtnsBlock).toContain("min-width: 0");
		expect(css).toContain(".plan.tight .plan-float-bar");

		// C3-9: IME composition guards (isComposing || keyCode === 229) across ALL plan keyboard handlers
		const assistantSrc = readSrc("src/view/plan/PlanAssistant.tsx");
		expect(assistantSrc.match(/if \(e\.isComposing \|\| e\.keyCode === 229\) return;/g)?.length).toBeGreaterThanOrEqual(3);
		expect(readSrc("src/view/plan/PlanCodeDrilldown.tsx")).toContain("if (e.isComposing || e.keyCode === 229) return;");
		expect(readSrc("src/view/plan/PlanTextView.tsx")).toContain("if (e.isComposing || e.keyCode === 229) return;");
		expect(readSrc("src/view/panels/Palette.tsx")).toContain("if (e.isComposing || e.keyCode === 229) return;");
		const planViewSrc = readSrc("src/view/plan/PlanView.tsx");
		expect(planViewSrc.match(/if \(e\.isComposing \|\| e\.keyCode === 229\) return;/g)?.length).toBeGreaterThanOrEqual(3);

		// C3-10: Zero hardcoded Ctrl+ strings in user-facing JSX/menus of PlanView.tsx
		expect(planViewSrc).not.toContain('keys: "Ctrl+C"');
		expect(planViewSrc).not.toContain('keys: "Ctrl+V"');
		expect(planViewSrc).not.toContain("(Ctrl+F)");
		expect(planViewSrc).not.toContain("(Ctrl+C)");
		expect(planViewSrc).not.toContain("Ctrl+click");
		expect(planViewSrc).toContain("<For each={planKeysForPlatform()}>");

		// C3-12: NodeTests / PlanTests empty-state copy matches rendered button label ("Quick add" vs "Add test")
		expect(testEmptyCopy("step", false, true)).toContain("Click Quick add");
		expect(testEmptyCopy("step", false, false)).toContain("Click Add test");
		expect(testEmptyCopy("step", true, true)).not.toContain("Click");
		expect(testEmptyCopy("plan", false, true)).toContain("Click Quick add");
		expect(testEmptyCopy("plan", false, false)).toContain("Click Add test");
		expect(testEmptyCopy("plan", true, false)).not.toContain("Click");
	});

	test("[ADR-0057][REQ-17][REQ-20][REQ-23][REQ-24][CTR-04][CTR-06] startScopedBuild & updateAffectedTests enforce RO, paid prompts, unit scoping, and targeted test diff review", async () => {
		const twoStagePlanText = JSON.stringify({
			version: 1,
			title: "Two Stage Flow",
			targets: ["src/TwoStage.ssl"],
			groups: [
				{ id: "g1", name: "Intake" },
				{ id: "g2", name: "Publish" },
			],
			nodes: [
				{ id: "n1", kind: "start", text: "Start" },
				{ id: "n2", kind: "step", text: "Validate intake", group: "g1" },
				{ id: "n3", kind: "step", text: "Publish result", group: "g2" },
				{ id: "n4", kind: "end", text: "Done" },
			],
			edges: [
				{ from: "n1", to: "n2" },
				{ from: "n2", to: "n3" },
				{ from: "n3", to: "n4" },
			],
		});
		const parsedTwo = parsePlan(twoStagePlanText).plan!;
		const twoSpec = printSpec(
			"# Two Stage Flow\n## Units summary\nTwo units.",
			[
				{ name: "ValidateIntake", script: "src/TwoStage.ssl", nodes: ["n2"] },
				{ name: "PublishResult", script: "src/TwoStage.ssl", nodes: ["n3"] },
			],
			[
				{ node: "n2", becomes: "ValidateIntake" },
				{ node: "n3", becomes: "PublishResult" },
			],
			planHash(parsedTwo),
		);

		// 1. Read-Only plan refuses startScopedBuild and updateAffectedTests upfront with ZERO LLM calls
		const roEnv = setupPlanWorkspace({ readOnly: true, planText: twoStagePlanText, planDoc: twoSpec, built: true });
		await startScopedBuild(roEnv.planPath, { kind: "node", nodeId: "n2", label: "Validate intake" });
		await updateAffectedTests(roEnv.planPath, ["n2"]);
		expect(agentAskCalls).toBe(0);
		expect(state.messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

		// 2. hasScopedSpecUnits returns true for mapped node/stage and false for unmapped start node
		const env = setupPlanWorkspace({ planText: twoStagePlanText, planDoc: twoSpec, model: "openrouter/paid-pro" });
		expect(await hasScopedSpecUnits(env.planPath, { kind: "node", nodeId: "n2" })).toBe(true);
		expect(await hasScopedSpecUnits(env.planPath, { kind: "stage", groupId: "g2" })).toBe(true);
		expect(await hasScopedSpecUnits(env.planPath, { kind: "node", nodeId: "n1" })).toBe(false);

		// 3. Paid model scoped build prompts with exact scoped unit count; declining skips LLM completely
		askHandler = () => null;
		await startScopedBuild(env.planPath, { kind: "node", nodeId: "n2", label: "Validate intake" });
		expect(askDialogCalls.some((q) => q.includes("1 scoped unit") && q.includes("Validate intake"))).toBe(true);
		expect(agentAskCalls).toBe(0);

		// 4. Local model scoped build builds ONLY ValidateIntake (leaving PublishResult "kept")
		const localEnv = setupPlanWorkspace({ planText: twoStagePlanText, planDoc: twoSpec, model: "ollama/qwen3" });
		const promptsSeen: string[] = [];
		agentReplyText = "```ssl\n/* ValidateIntake.;\n:PROCEDURE ValidateIntake;\n\t:RETURN .T.;\n:ENDPROC;\n```";
		onAgentAskHook = (input: any) => {
			promptsSeen.push(String(input?.text ?? ""));
		};
		(session as any).analyze = async (text: string) => ({
			diagnostics: [],
			symbols: text.includes(":PROCEDURE ValidateIntake") ? [{ name: "ValidateIntake", kind: 11, children: [] }] : [],
			timedOut: false,
		});
		(session as any).scratchCalls = async () => [];
		(session as any).scratchTree = async () => [];
		await startScopedBuild(localEnv.planPath, { kind: "node", nodeId: "n2", label: "Validate intake" });
		const buildPrompts = promptsSeen.filter((p) => p.startsWith("PLAN STAGE: build\n"));
		expect(buildPrompts.length).toBe(1);
		expect(buildPrompts[0]).toContain("YOUR TASK: build ValidateIntake");
		expect(buildPrompts.some((p) => p.includes("YOUR TASK: build PublishResult"))).toBe(false);
		const run = latestAssistOf(localEnv.planPath).run!;
		expect(run.scope).toEqual({ kind: "node", nodeId: "n2", label: "Validate intake" });
		expect(run.units.find((u) => u.name === "ValidateIntake")?.status).toBe("passed");
		expect(run.units.find((u) => u.name === "PublishResult")?.status).toBe("kept");
		closeReview();

		// 5. updateAffectedTests reads existing <Plan>Tests.ssl, sends targeted update prompt, and opens Review
		const testEnv = setupPlanWorkspace({ built: true, model: "ollama/qwen3" });
		const existingTestsPath = "/ws/src/SampleFlowTests.ssl";
		diskFiles.set(existingTestsPath, "/* Existing tests;\n:PROCEDURE RunTests;\n\t:RETURN {};\n:ENDPROC;\n");
		const targetedPrompts: string[] = [];
		agentReplyText = "```ssl\n/* Path 1: updated;\n:PROCEDURE RunTests;\n\t:RETURN {};\n:ENDPROC;\n:PROCEDURE TestPath1;\n\t/* Path 1: validate;\n\t:RETURN .T.;\n:ENDPROC;\n```";
		onAgentAskHook = (input: any) => {
			targetedPrompts.push(String(input?.text ?? ""));
		};
		(session as any).analyze = async () => ({
			diagnostics: [],
			symbols: [
				{ name: "RunTests", kind: 11, children: [] },
				{ name: "TestPath1", kind: 11, children: [] },
			],
			timedOut: false,
		});
		(session as any).scratchTree = async () => [{ kind: "procedure", name: "ValidateFields", range: { start: { line: 0 }, end: { line: 2 } } }];
		(session as any).scratchCalls = async () => [];
		await updateAffectedTests(testEnv.planPath, ["n2"]);
		expect(targetedPrompts.length).toBe(1);
		expect(targetedPrompts[0]).toContain("PLAN STAGE: targeted test update");
		expect(targetedPrompts[0]).toContain("EXISTING TEST SCRIPT (SampleFlowTests.ssl):");
		expect(review()?.title).toBe("Tests: src/SampleFlowTests.ssl");
		closeReview();

		// 6. P1-6 ratchet: resuming a paused scoped build preserves run.scope and NEVER converts into a full-plan build
		const pausedEnv = setupPlanWorkspace({ planText: twoStagePlanText, planDoc: twoSpec, model: "ollama/qwen3" });
		const pausedScope = { kind: "stage" as const, groupId: "g1", label: "Intake" };
		updateAssist(pausedEnv.planPath, {
			run: {
				version: 1,
				planHash: planHash(parsedTwo),
				prints: nodePrints(parsedTwo),
				scope: pausedScope,
				model: "ollama/qwen3",
				status: "stopped",
				tokens: 50,
				cost: 0,
				budget: { tokens: 100_000 },
				units: [
					{ name: "ValidateIntake", script: "src/TwoStage.ssl", nodes: ["n2"], status: "pending", attempts: 0 },
					{ name: "PublishResult", script: "src/TwoStage.ssl", nodes: ["n3"], status: "kept", attempts: 0 },
				],
				map: [
					{ node: "n2", becomes: "ValidateIntake" },
					{ node: "n3", becomes: "PublishResult" },
				],
				accepted: [],
			},
		});
		const resumePrompts: string[] = [];
		agentReplyText = "```ssl\n/* ValidateIntake.;\n:PROCEDURE ValidateIntake;\n\t:RETURN .T.;\n:ENDPROC;\n```";
		onAgentAskHook = (input: any) => {
			resumePrompts.push(String(input?.text ?? ""));
		};
		(session as any).analyze = async (text: string) => ({
			diagnostics: [],
			symbols: text.includes(":PROCEDURE ValidateIntake") ? [{ name: "ValidateIntake", kind: 11, children: [] }] : [],
			timedOut: false,
		});
		(session as any).scratchCalls = async () => [];
		(session as any).scratchTree = async () => [];
		await startBuild(pausedEnv.planPath, latestAssistOf(pausedEnv.planPath).run?.scope);
		const resumedBuildPrompts = resumePrompts.filter((p) => p.startsWith("PLAN STAGE: build\n"));
		expect(resumedBuildPrompts.length).toBe(1);
		expect(resumedBuildPrompts[0]).toContain("YOUR TASK: build ValidateIntake");
		expect(latestAssistOf(pausedEnv.planPath).run?.scope).toEqual(pausedScope);
		expect(latestAssistOf(pausedEnv.planPath).run?.units.find((u) => u.name === "PublishResult")?.status).toBe("kept");
		closeReview();

		// P1-6 & P2-9 source invariants: PlanAssistant forwards activeRun.scope on Carry on / Workflow,
		// StepTests/PlanTests forward driftItems from Palette, and writeTests RO checks inspect built.tests?.script
		const assistantSrc = readSrc("src/view/plan/PlanAssistant.tsx");
		expect(assistantSrc.match(/startBuild\(props\.path,\s*activeRun && !stale\(\) \? activeRun\.scope : undefined\)/g)?.length).toBe(2);
		expect(assistantSrc).toContain("b.tests?.script");
		const planViewSrc = readSrc("src/view/plan/PlanView.tsx");
		expect(planViewSrc).toContain("b?.tests?.script");
		const planTestsSrc = readSrc("src/view/plan/PlanTests.tsx");
		expect(planTestsSrc.match(/driftItems=\{props\.driftItems\}/g)?.length).toBe(3);
		const paletteSrc = readSrc("src/view/panels/Palette.tsx");
		expect(paletteSrc.match(/driftItems=\{driftFor\(plan\.planUri\(\) \?\? ""\)\.items\}/g)?.length).toBe(2);
	});

	test("[ADR-0058][REQ-19][REQ-20][REQ-21] Build & Test stages fall back cleanly when Starter Pack skills are uninstalled, inject SSL essentials + LSP fix hints on retry, and attach Fix with Agent", async () => {
		const savedSkills = agentSkills;
		try {
			// Starter Pack NOT installed in opencode yet — neither startBuild nor writeTests should abort!
			agentSkills = [];

			// 1. startBuild injects built-in ssl-new-procedure fallback + SSL essentials guardrail + LSP rule fix hint on retry
			const env = setupPlanWorkspace({ model: "ollama/qwen3" });
			diskFiles.delete("/ws/src/SampleFlow.ssl");
			const buildPrompts: { text: string; skills: any }[] = [];
			let buildAttempt = 0;
			onAgentAskHook = (input: any) => {
				buildPrompts.push({ text: String(input?.text ?? ""), skills: input?.skills });
				buildAttempt++;
				agentReplyText =
					buildAttempt === 1
						? "```ssl\n:PROCEDURE ValidateFields;\n\tBadHelper();\n\t:RETURN .T.;\n:ENDPROC;\n```"
						: "```ssl\n/* ValidateFields.;\n:PROCEDURE ValidateFields;\n\t:RETURN .T.;\n:ENDPROC;\n```";
			};
			(session as any).analyze = async (text: string) => ({
				diagnostics: text.includes("BadHelper(")
					? [{ line: 2, severity: 1, code: "direct_procedure_call", message: "Direct call BadHelper" }]
					: [],
				symbols: text.includes(":PROCEDURE ValidateFields") ? [{ name: "ValidateFields", kind: 11, children: [] }] : [],
				timedOut: false,
			});
			(session as any).scratchCalls = async () => [];
			(session as any).scratchTree = async () => [];
			await startBuild(env.planPath);
			expect(buildPrompts.length).toBeGreaterThanOrEqual(2);
			expect(buildPrompts[0]!.skills ?? []).toEqual([]);
			expect(buildPrompts[0]!.text).toContain("STARLIMS 12 SSL NON-NEGOTIABLES");
			expect(buildPrompts[0]!.text).toContain("BUILT-IN STARTER SKILL (ssl-new-procedure)");
			// Retry prompt carries diagnosticFixHint guidance for direct_procedure_call!
			expect(buildPrompts[1]!.text).toContain("DoProc");
			expect(latestAssistOf(env.planPath).run?.units[0]?.status).toBe("passed");
			closeReview();

			// 2. writeTests falls back to built-in ssl-unit-test when uninstalled and wires non-sending onFixWithAgent when LSP findings remain
			const testEnv = setupPlanWorkspace({ built: true, model: "ollama/qwen3" });
			const testPrompts: { text: string; skills: any }[] = [];
			agentReplyText = "```ssl\n:PROCEDURE RunTests;\n\tBadHelper();\n\t:RETURN {};\n:ENDPROC;\n:PROCEDURE TestPath1;\n\t:RETURN .T.;\n:ENDPROC;\n```";
			onAgentAskHook = (input: any) => {
				testPrompts.push({ text: String(input?.text ?? ""), skills: input?.skills });
			};
			(session as any).analyze = async () => ({
				diagnostics: [{ line: 2, severity: 1, code: "direct_procedure_call", message: "Direct call BadHelper" }],
				symbols: [
					{ name: "RunTests", kind: 11, children: [] },
					{ name: "TestPath1", kind: 11, children: [] },
				],
				timedOut: false,
			});
			(session as any).scratchCalls = async () => [];
			(session as any).scratchTree = async () => [{ kind: "procedure", name: "ValidateFields", range: { start: { line: 0 }, end: { line: 2 } } }];
			await writeTests(testEnv.planPath);
			expect(testPrompts.length).toBeGreaterThanOrEqual(2);
			expect(testPrompts[0]!.skills ?? []).toEqual([]);
			expect(testPrompts[0]!.text).toContain("STARLIMS 12 SSL NON-NEGOTIABLES");
			expect(testPrompts[0]!.text).toContain("BUILT-IN STARTER SKILL (ssl-unit-test)");
			expect(testPrompts[1]!.text).toContain("DoProc");
			const testRev = review();
			expect(testRev).not.toBeNull();
			expect(typeof testRev!.onFixWithAgent).toBe("function");

			// DEF-6: Clicking onFixWithAgent for a brand-new (existing === null) test script drafts the repair prompt
			// WITHOUT attaching a phantom non-existent file chip!
			const agentMod = await import("../src/view/agent/Agent");
			testRev!.onFixWithAgent!(testRev!.proposed);
			await allAnswered();
			flush();
			const queuedDraft = agentMod.pendingAgentDraft();
			expect(queuedDraft).not.toBeNull();
			expect(queuedDraft?.text).toContain("Tests: src/SampleFlowTests.ssl");
			expect(queuedDraft?.attachFiles).toBeUndefined();
			closeReview();
		} finally {
			agentSkills = savedSkills;
		}
	});
});
