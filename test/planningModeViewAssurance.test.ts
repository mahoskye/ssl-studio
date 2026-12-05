// View-layer runtime, bridge, automation, Read-Only, multi-root, paid-model,
// 27-theme WCAG AA contrast, and source-invariant assurance tests for
// Planning Mode & Flowcharts (docs/features/planning-mode-and-flowcharts.md).
import { afterAll, describe, expect, mock, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createRoot, createSignal, flush, snapshot } from "solid-js";
import { contrast, TEXT } from "../src/shared/contrast";
import { checkTables } from "../src/shared/docTables";
import { allOklchThemes } from "../src/shared/oklchTheme";
import type { Workspace } from "../src/shared/protocol";
import dark from "../src/view/themes/studio-dark.json";
import light from "../src/view/themes/studio-light.json";

// --- Save original globals for clean cross-file isolation --------------------
const origStorage = (globalThis as any).localStorage;
const origWindow = (globalThis as any).window;
const origDocument = (globalThis as any).document;
const origSelf = (globalThis as any).self;
const origLocation = (globalThis as any).location;

const storage = new Map<string, string>();
const hadLocalStorage = typeof origStorage !== "undefined";
const hadWindow = typeof origWindow !== "undefined";
const hadDocument = typeof origDocument !== "undefined";
const hadSelf = typeof origSelf !== "undefined";
const hadLocation = typeof origLocation !== "undefined";

if (!hadLocalStorage) {
	(globalThis as any).localStorage = {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => void storage.set(k, String(v)),
		removeItem: (k: string) => void storage.delete(k),
		clear: () => storage.clear(),
	};
}
if (!hadWindow) {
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
if (!hadDocument) {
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
if (!hadSelf) (globalThis as any).self = globalThis;
if (!hadLocation) (globalThis as any).location = (globalThis as any).window.location;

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
			let disposed = false;
			return {
				uri,
				getLanguageId: () => lang,
				getValue: () => value,
				setValue: (next: string) => { value = next; },
				getEOL: () => "\n",
				isDisposed: () => disposed,
				dispose: () => { disposed = true; },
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
					return [];
				},
				onDidChangeContent: () => ({ dispose() {} }),
			};
		},
		setModelMarkers() {},
		getModelMarkers: () => [],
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
const chooseCalls: string[] = [];
const askDialogCalls: string[] = [];
const writeCalls: { path: string; text: string }[] = [];
const searchScanHits: { path: string; line: number; text: string }[] = [];
const diskFiles = new Map<string, string>();
let agentAskCalls = 0;
let agentStartState = "ready";
let agentSkills: { id: string }[] = [{ id: "ssl-unit-test" }, { id: "ssl-new-procedure" }];
let agentReplyText = "";

mock.module(resolve(import.meta.dir, "../src/view/dialogs.tsx"), () => ({
	ask: async (title: string) => {
		askDialogCalls.push(title);
		return "1";
	},
	choose: async (title: string) => {
		chooseCalls.push(title);
		return chooseAnswer;
	},
	quickPick: async () => null,
	quickPickMany: async () => null,
	browseWorkspaceFile: async () => null,
}));

const { connect } = await import("../src/view/backend");
const { agent, setAgent } = await import("../src/view/agent/store");
const { closeReview, review } = await import("../src/view/editor/Review");
const { canonical, documents, setState, state } = await import("../src/view/state");
const { monaco } = await import("../src/view/editor/monaco");
const { session } = await import("../src/view/lsp/session");

const origWebSocket = (globalThis as any).WebSocket;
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
					if (!diskFiles.has(p)) throw new Error(`ENOENT: no such file or directory, open '${p}'`);
					result = { path: p, text: diskFiles.get(p)!, binary: false };
				} else if (method === "write") {
					const [p, text] = [String(args[0]), String(args[1])];
					writeCalls.push({ path: p, text });
					diskFiles.set(p, text);
					result = undefined;
				} else if (method === "stat") {
					const p = String(args[0]);
					result = diskFiles.has(p) ? { exists: true, kind: "file", size: diskFiles.get(p)!.length } : { exists: false };
				} else if (method === "files") {
					result = [...diskFiles.keys()];
				} else if (method === "searchScan") {
					result = { hits: [...searchScanHits], timedOut: false };
				} else if (method === "historyKeep") {
					result = undefined;
				} else if (method === "agent") {
					const [sub] = args;
					if (sub === "skills") result = agentSkills;
					else if (sub === "ask") {
						agentAskCalls++;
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
	currentAssistEpoch,
	latestAssistOf,
	planAgentHandoffOptions,
	refine,
	resetAssists,
	stopAssist,
	survey,
	surveySaid,
	updateAssist,
	writeSpec,
} = await import("../src/view/plan/run");
const { discardRun, resetBuildRuns, reviewBuild, startBuild } = await import("../src/view/plan/buildRun");
const { writeTests } = await import("../src/view/plan/testScript");
const { resolvePlanScriptPath, scriptUri } = await import("../src/view/plan/drift") as any;
const { parsePlan, printPlan } = await import("../src/view/plan/model");
const { addQuestions, planHash, printSpec } = await import("../src/view/plan/assist");
const { recordBuilt } = await import("../src/view/plan/built");
const { activePlanBridge, builderRequests, pendingField, registerPlanBridge, requestPlanPaletteTab, planPaletteTabRequest } = await import("../src/view/plan/planBridge");
const { planTextUndoAction, resolveBuilderSaveMode } = await import("../src/view/plan/PlanTextView");
const { resolveDriftOpenAction, safeDecisionsOf } = await import("../src/view/plan/PlanAssistant");
const { flowchartSourceRows } = await import("../src/view/commands");

function setupPlanWorkspace(opts: { readOnly?: boolean; model?: string; localModel?: boolean; planText?: string; planDoc?: string; built?: boolean } = {}) {
	resetAssists();
	resetBuildRuns();
	closeReview();
	documents.clear();
	diskFiles.clear();
	writeCalls.length = 0;
	chooseCalls.length = 0;
	askDialogCalls.length = 0;
	searchScanHits.length = 0;
	agentAskCalls = 0;
	chooseAnswer = null;

	const ws: Workspace = {
		root: "/ws",
		name: "PrimaryWS",
		folders: [
			{ path: "/ws", name: "PrimaryWS", primary: true, readOnly: Boolean(opts.readOnly) },
			{ path: "/shared", name: "SharedLib", primary: false, readOnly: false },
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
	resetAssists();
	resetBuildRuns();
	closeReview();
	setState((s) => {
		s.workspace = null;
		s.project = null;
		s.centerView = "editors";
		s.groups = [{ tabs: [], active: null, pinned: [], mode: "text" }];
		s.activeGroup = 0;
	});
	setAgent((s) => {
		s.busy = false;
	});
	documents.clear();
	flush();
	(globalThis as any).WebSocket = origWebSocket;
	(session as any).workspaceSymbols = origSessionWorkspaceSymbols;
	(session as any).scriptCalls = origSessionScriptCalls;
	(session as any).analyze = origSessionAnalyze;
	(session as any).scratchCalls = origSessionScratchCalls;
	(session as any).scratchAnalyze = origSessionScratchAnalyze;
	(session as any).scratchSymbols = origSessionScratchSymbols;
	(session as any).scratchTree = origSessionScratchTree;
	(session as any).formatText = origSessionFormatText;
	(session as any).supports = origSessionSupports;
	if (!hadLocalStorage) delete (globalThis as any).localStorage;
	else (globalThis as any).localStorage = origStorage;
	if (!hadWindow) delete (globalThis as any).window;
	else (globalThis as any).window = origWindow;
	if (!hadDocument) delete (globalThis as any).document;
	else (globalThis as any).document = origDocument;
	if (!hadSelf) delete (globalThis as any).self;
	else (globalThis as any).self = origSelf;
	if (!hadLocation) delete (globalThis as any).location;
	else (globalThis as any).location = origLocation;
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

	test("[REQ-22][REQ-23][CTR-06][ERR-09] B3: reviewBuild & writeTests pass target path into openReview() and guard RO before backend.write", async () => {
		const { planPath, planObj } = setupPlanWorkspace({ readOnly: false, built: true });
		// Populate a passed build unit waiting for review
		updateAssist(planPath, {
			run: {
				planHash: planHash(planObj),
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
		// Absolute secondary POSIX & Windows paths stay untouched (never /ws//shared/...)
		expect(resolvePlanScriptPath("/ws", "/shared/Helpers/Calc.ssl")).toBe("/shared/Helpers/Calc.ssl");
		expect(resolvePlanScriptPath("C:\\ws", "D:\\shared\\Calc.ssl")).toBe("D:\\shared\\Calc.ssl");
		expect(scriptUri("/shared/Helpers/Calc.ssl", "/ws")).toBe("file:///shared/Helpers/Calc.ssl");

		const planViewSrc = readSrc("src/view/plan/PlanView.tsx");
		const showGraph = between(planViewSrc, "const showStepInGraph = async (", "const createDocForStep = async (");
		expect(showGraph).toContain("resolvePlanScriptPath(");
	});

	test("[REQ-08][REQ-24][CTR-06][ERR-09] B7: Palette linkDoc/unlinkDoc & PlanView createDocForStep guard RO and post-await workspace switch", () => {
		const paletteSrc = readSrc("src/view/panels/Palette.tsx");
		const linkBlock = between(paletteSrc, "const linkDoc = (d: DocFile) => {", "const openLinkedDoc = (item:");
		expect(linkBlock).toContain("isPathReadOnly(plan.path)");
		expect(linkBlock).toContain("if (!applyText(plan.path,");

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
		const onAccept = between(runSrc, "onAccept: async (final) => {", "setState((s) => {");
		expect(onAccept).toContain("sameText(currentDocText, original)");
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
			(src) => /flowchart\s+(TD|LR)/i.test(src),
		);
		expect(rows.some((r) => r.value.from === "text")).toBe(true);
		expect(rows.some((r) => r.value.from === "clipboard")).toBe(true);
		expect(rows.some((r) => r.value.from === "file")).toBe(true);

		// Clipboard refused & empty Markdown document rows
		const refusedRows = flowchartSourceRows({ document: { name: "empty.md", text: "# No chart", selection: "", cursorLine: 1 }, clipboard: null }, () => false);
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
		expect(planViewSrc).toContain("lineToKeep(");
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
		const applyFn = between(planViewSrc, "const apply = (next: Plan, selectId?: string | null)", "const applyEdit =");
		expect(applyFn).toContain("notifyReadOnly()");
		expect(applyFn).toContain("if (!applyText(props.path, printed)) return false");

		const revFn = between(planViewSrc, "const reverseSelectedEdge =", "const resetEdgeRoute =");
		expect(revFn).toContain("if (!apply(reverseEdge(p, e.from, e.to))) return");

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
		expect(floatPos).toContain('floatBarHalfWidth("node"');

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
