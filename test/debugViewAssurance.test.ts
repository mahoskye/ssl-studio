// Deterministic view-layer assurance tests for Debugger & Data Source Runner
// (docs/features/debugger-and-datasource-runner.md, ADR 0055 & ADR 0038).
// Covers Q1-Q7 view logic, BUG-1..6 view regressions, dirty-buffer launches,
// async hydration races, memory-only secret binding, breakpoint edit sync,
// multi-tab web host cleanup, ARIA/keyboard contracts, and 27-theme WCAG AA contrast.
import { afterAll, describe, expect, mock, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { flush, snapshot } from "solid-js";
import { dirs } from "../src/bun/paths";
import { startWebHost } from "../src/bun/web";
import { contrast, TEXT } from "../src/shared/contrast";
import { allOklchThemes } from "../src/shared/oklchTheme";
import type { BackendEvents, Workspace } from "../src/shared/protocol";
import { DEFAULT_SETTINGS } from "../src/shared/protocol";
import { ICON } from "../src/view/icons";
import dark from "../src/view/themes/studio-dark.json";
import light from "../src/view/themes/studio-light.json";

const origLocation = (globalThis as any).location;
const origLocalStorage = (globalThis as any).localStorage;
const memStorage = new Map<string, string>();
if (typeof (globalThis as any).localStorage === "undefined") {
	(globalThis as any).localStorage = {
		getItem: (k: string) => (memStorage.has(k) ? memStorage.get(k)! : null),
		setItem: (k: string, v: string) => void memStorage.set(k, String(v)),
		removeItem: (k: string) => void memStorage.delete(k),
		clear: () => memStorage.clear(),
	};
}
if (typeof (globalThis as any).window === "undefined") {
	(globalThis as any).window = {
		Error,
		Map,
		Set,
		addEventListener() {},
		removeEventListener() {},
		location: { protocol: "http:", host: "127.0.0.1:0", href: "http://127.0.0.1:0/" },
		matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
		open: () => null,
	};
} else {
	if (!(globalThis as any).window.Error) (globalThis as any).window.Error = Error;
	if (!(globalThis as any).window.Map) (globalThis as any).window.Map = Map;
	if (!(globalThis as any).window.Set) (globalThis as any).window.Set = Set;
}
if (typeof (globalThis as any).document === "undefined") {
	(globalThis as any).document = {
		documentElement: { dataset: {}, style: {} },
		createElement: () => ({ style: {} }),
		querySelector: () => null,
	};
}
if (typeof (globalThis as any).self === "undefined") {
	(globalThis as any).self = globalThis;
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
}

const mockModels = new Map<string, any>();
function createMockModel(text: string, language: string, uri: MockUri) {
	let value = text;
	let lang = language;
	let version = 1;
	let disposed = false;
	const listeners: (() => void)[] = [];
	const model = {
		uri,
		getValue: () => value,
		setValue: (next: string) => {
			value = next;
			version++;
			for (const l of listeners) l();
		},
		getLanguageId: () => lang,
		setLanguageId: (next: string) => {
			lang = next;
		},
		getVersionId: () => version,
		getAlternativeVersionId: () => version,
		getLineCount: () => value.split("\n").length,
		getLineLength: (ln: number) => (value.split("\n")[ln - 1] ?? "").length,
		getLineContent: (ln: number) => value.split("\n")[ln - 1] ?? "",
		getFullModelRange: () => new MockRange(1, 1, value.split("\n").length, 1000),
		onDidChangeContent: (fn: () => void) => {
			listeners.push(fn);
			return { dispose: () => {} };
		},
		onWillDispose: () => ({ dispose: () => {} }),
		updateOptions() {},
		detectIndentation() {},
		isDisposed: () => disposed,
		dispose: () => {
			disposed = true;
			mockModels.delete(uri.toString());
		},
	};
	mockModels.set(uri.toString(), model);
	return model;
}

const noopProxy = (extra: Record<string, any> = {}) =>
	new Proxy(extra, { get: (target, prop) => (prop in target ? target[prop as any] : () => ({ dispose() {} })) });

mock.module("monaco-editor/editor/editor.api", () => ({
	Range: MockRange,
	Selection: MockRange,
	Emitter: class {
		event = () => ({ dispose() {} });
		fire() {}
		dispose() {}
	},
	Uri: MockUri,
	MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
	KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512 },
	KeyCode: {},
	languages: noopProxy({
		getLanguages: () => [],
		SymbolKind: { Namespace: 2, Class: 4, Method: 5, Function: 11 },
	}),
	editor: noopProxy({
		EndOfLineSequence: { LF: 0, CRLF: 1 },
		TrackedRangeStickiness: { NeverGrowsWhenTypingAtEdges: 1 },
		MouseTargetType: { GUTTER_GLYPH_MARGIN: 2 },
		getEditors: () => [],
		ScrollType: { Immediate: 1 },
		createModel: (text: string, language: string, uri: MockUri) => createMockModel(text, language, uri),
		getModels: () => [...mockModels.values()],
		getModel: (uri: MockUri) => mockModels.get(uri.toString()) ?? null,
		setModelLanguage: (model: any, lang: string) => model.setLanguageId(lang),
		setModelMarkers: () => {},
		getModelMarkers: () => [],
	}),
}));
mock.module("monaco-editor/features/register.all", () => ({}));
mock.module("monaco-editor/editor/contrib/semanticTokens/browser/documentSemanticTokens", () => ({}));
mock.module("monaco-editor/editor/editor.worker?worker", () => ({ default: class {} }));
mock.module(`${resolve(import.meta.dir, "../src/view/editor/markdownLive.worker.ts")}?worker`, () => ({ default: class {} }));

let askHandler: (prompt: string, initial?: string, opts?: any) => Promise<string | null> | string | null = () => null;
let chooseHandler: (prompt: string, options?: string[]) => Promise<string | null> | string | null = () => null;
mock.module(resolve(import.meta.dir, "../src/view/dialogs.tsx"), () => ({
	ask: async (prompt: string, initial?: string, opts?: any) => askHandler(prompt, initial, opts),
	choose: async (prompt: string, options?: string[]) => chooseHandler(prompt, options),
	quickPick: async () => null,
	quickPickMany: async () => null,
	browseWorkspaceFile: async () => null,
}));

const backendMod = await import("../src/view/backend");
const stateMod = await import("../src/view/state");
const debugStoreMod = await import("../src/view/debug/store");

afterAll(() => {
	if (origLocation === undefined) delete (globalThis as any).location;
	else (globalThis as any).location = origLocation;
	if (origLocalStorage === undefined) delete (globalThis as any).localStorage;
	else (globalThis as any).localStorage = origLocalStorage;
});

const repoRead = (rel: string) => readFileSync(resolve(import.meta.dir, "..", rel), "utf8").replace(/\r\n/g, "\n");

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
				try {
					const result = await handler(call.method, call.args);
					ws.send(JSON.stringify({ id: call.id, result }));
				} catch (err: any) {
					ws.send(JSON.stringify({ id: call.id, error: String(err?.message ?? err) }));
				}
			},
		},
	});
	const prevLoc = (globalThis as any).location;
	(globalThis as any).location = { protocol: "http:", host: `127.0.0.1:${server.port}` };
	if ((globalThis as any).window) (globalThis as any).window.location = (globalThis as any).location;
	try {
		await backendMod.connect();
		const push = <K extends keyof BackendEvents>(event: K, payload: BackendEvents[K]) => {
			const msg = JSON.stringify({ event, payload });
			for (const ws of clients) ws.send(msg);
		};
		return await fn({ push });
	} finally {
		for (const ws of clients) {
			try {
				ws.close();
			} catch {
				// ignore
			}
		}
		server.stop(true);
		(globalThis as any).location = prevLoc;
		if ((globalThis as any).window) (globalThis as any).window.location = prevLoc;
	}
}

describe("View-layer regressions, smart Auto fallback, multi-root sync & dirty-buffer launches", () => {
	test("[KNOB-01] [KNOB-06] [Q1] autoDebugBackend falls back cleanly when debugDefaultBackend is incompatible and honors backendChoice override", () => {
		const wsRoot = "/tmp/dbg-q1";
		const sqlFile = `${wsRoot}/query.sql`;
		const sslFile = `${wsRoot}/Main.ssl`;
		const sqlDs = `${wsRoot}/Outages.ds`;
		const sslDs = `${wsRoot}/Holidays.ds`;

		const sqlDsModel = createMockModel("SELECT 1;", "sql", MockUri.file(sqlDs));
		const sslDsModel = createMockModel(":DECLARE a;\n:RETURN a;", "ssl", MockUri.file(sslDs));
		stateMod.documents.set(stateMod.canonical(sqlDs), { path: stateMod.canonical(sqlDs), model: sqlDsModel, savedVersion: 1, savedText: "SELECT 1;", mtime: 1 } as any);
		stateMod.documents.set(stateMod.canonical(sslDs), { path: stateMod.canonical(sslDs), model: sslDsModel, savedVersion: 1, savedText: "", mtime: 1 } as any);

		stateMod.setState((s) => {
			s.settings.debugDefaultBackend = "starlims-http";
			s.settings.debugServerUrl = "https://dev.example/bridge";
			s.settings.debugAdapterCommand = "";
		});
		debugStoreMod.setDebug((s) => {
			s.backendChoice = null;
		});
		flush();
		expect(debugStoreMod.autoDebugBackend(sqlFile)).toBe("local-sql");
		expect(debugStoreMod.autoDebugBackend(sqlDs)).toBe("starlims-http");
		expect(debugStoreMod.autoDebugBackend(sslDs)).toBe("starlims-http");
		expect(debugStoreMod.autoDebugBackend(sslFile)).toBe("starlims-http");
		expect(debugStoreMod.effectiveDebugBackend(sqlFile)).toBe("local-sql");

		// Explicit panel backendChoice overrides Auto
		debugStoreMod.setDebug((s) => {
			s.backendChoice = "dap-stdio";
		});
		flush();
		expect(debugStoreMod.effectiveDebugBackend(sqlFile)).toBe("dap-stdio");
		debugStoreMod.setDebug((s) => {
			s.backendChoice = null;
		});
		flush();

		stateMod.setState((s) => {
			s.settings.debugDefaultBackend = "local-sql";
			s.settings.debugServerUrl = "";
			s.settings.debugAdapterCommand = "/usr/bin/my-dap";
		});
		flush();
		expect(debugStoreMod.autoDebugBackend(sqlFile)).toBe("local-sql");
		expect(debugStoreMod.autoDebugBackend(sqlDs)).toBe("local-sql");
		expect(debugStoreMod.autoDebugBackend(sslFile)).toBe("dap-stdio");
		expect(debugStoreMod.autoDebugBackend(sslDs)).toBe("dap-stdio");

		stateMod.setState((s) => {
			s.settings.debugDefaultBackend = undefined;
			s.settings.debugServerUrl = undefined;
			s.settings.debugAdapterCommand = undefined;
		});
		stateMod.documents.delete(stateMod.canonical(sqlDs));
		stateMod.documents.delete(stateMod.canonical(sslDs));
		sqlDsModel.dispose();
		sslDsModel.dispose();
	});

	test("[REQ-23] [KNOB-07] [KNOB-08] [BUG-3] [BUG-6] launchDebug handles dirty buffers, passes sqlStartLine, ignores out-of-workspace pinnedTarget, and runs cold Ctrl+Shift+F5 top-level", async () => {
		const launches: any[] = [];
		let allowWrite = true;
		await withMockBackendWs(
			(method, args) => {
				if (method === "debugPersistedLoad") return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
				if (method === "debugPersistedSave") return;
				if (method === "debugSetBreakpoints") return args[1];
				if (method === "read") return { text: ":RETURN 1;", mtime: 1 };
				if (method === "write") {
					if (!allowWrite) throw new Error("read-only folder");
					return { mtime: 99 };
				}
				if (method === "debugLaunch") {
					launches.push(args[0]);
					return { sessionId: "dbg_l", phase: "stopped", backend: (args[0] as any).backend, targetPath: (args[0] as any).path, targetKind: (args[0] as any).targetKind, frames: [] };
				}
				return null;
			},
			async () => {
				const root = "/tmp/dbg-dirty";
				const sqlDs = `${root}/Banner.ds`;
				const sslDs = `${root}/SslOnly.ds`;
				const sslScript = `${root}/Calc.ssl`;
				const ws: Workspace = { root, name: "dbg-dirty", id: root, folders: [{ path: root, name: "dbg-dirty", primary: true }] };
				stateMod.setState((s) => {
					s.workspace = ws;
					s.settings.debugServerUrl = "http://127.0.0.1:8787";
					s.settings.debugServerAuthMode = "none";
					s.settings.debugDefaultBackend = undefined;
					s.groups = [{ tabs: [stateMod.canonical(sslScript)], active: stateMod.canonical(sslScript) }];
					s.activeGroup = 0;
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(root), root);
				await Bun.sleep(15);

				// 1. Open dirty SQL .ds with sqlBodyLine = 2 -> local-sql gets unsaved text + sqlStartLine: 2
				const sqlDsModel = createMockModel("/* SQL Banner;\n:NULLASBLANK := true;\nSELECT 99;", "sql", MockUri.file(sqlDs));
				stateMod.documents.set(stateMod.canonical(sqlDs), {
					path: stateMod.canonical(sqlDs),
					model: sqlDsModel,
					savedVersion: 0,
					savedText: "OLD",
					mtime: 1,
					sqlBodyLine: 2,
				} as any);
				stateMod.setState((s) => {
					s.dirty[stateMod.canonical(sqlDs)] = true;
				});
				await debugStoreMod.launchDebug({ path: sqlDs, targetKind: "datasource", backend: "local-sql", parameters: [] });
				expect(launches.at(-1)?.source).toContain("SELECT 99;");
				expect(launches.at(-1)?.sqlStartLine).toBe(2);

				// 2. Open LSP-confirmed SSL-mode .ds (sqlBodyChecked: true, sqlBodyLine undefined, language "ssl") -> local-sql gets sqlStartLine: null
				const sslDsModel = createMockModel(":DECLARE a;\n:RETURN 1;", "ssl", MockUri.file(sslDs));
				stateMod.documents.set(stateMod.canonical(sslDs), {
					path: stateMod.canonical(sslDs),
					model: sslDsModel,
					savedVersion: 1,
					savedText: ":DECLARE a;\n:RETURN 1;",
					mtime: 1,
					sqlBodyChecked: true,
				} as any);
				await debugStoreMod.launchDebug({ path: sslDs, targetKind: "datasource", backend: "local-sql", parameters: [] });
				expect(launches.at(-1)?.sqlStartLine).toBeNull();

				// 3. Dirty .ssl under starlims-http sends unsaved source; under dap-stdio aborts if save fails on RO
				const sslModel = createMockModel(":PROCEDURE Main;\n:RETURN 2;\n:ENDPROC;", "ssl", MockUri.file(sslScript));
				stateMod.documents.set(stateMod.canonical(sslScript), {
					path: stateMod.canonical(sslScript),
					model: sslModel,
					savedVersion: 0,
					savedText: ":RETURN 1;",
					mtime: 1,
				} as any);
				stateMod.setState((s) => {
					s.dirty[stateMod.canonical(sslScript)] = true;
				});
				await debugStoreMod.launchDebug({ path: sslScript, targetKind: "script", backend: "starlims-http", parameters: [] });
				expect(launches.at(-1)?.source).toContain(":RETURN 2;");

				allowWrite = false;
				const beforeCount = launches.length;
				const dapOk = await debugStoreMod.launchDebug({ path: sslScript, targetKind: "script", backend: "dap-stdio", parameters: [] });
				expect(dapOk).toBe(false);
				expect(launches.length).toBe(beforeCount);

				// 4. Out-of-workspace pinnedTarget falls back to activePath() on cold Ctrl+Shift+F5 with procedure: undefined (Q6b + BUG-3)
				debugStoreMod.setDebug((s) => {
					s.pinnedTarget = "/tmp/removed-root/Gone.ssl";
					s.selectedProcedure = "";
					s.selectedProcedurePath = null;
				});
				await debugStoreMod.runActiveFileInDebugger();
				expect(launches.at(-1)?.path).toBe(stateMod.canonical(sslScript));
				expect(launches.at(-1)?.procedure).toBeUndefined();

				// Cleanup
				stateMod.documents.delete(stateMod.canonical(sqlDs));
				stateMod.documents.delete(stateMod.canonical(sslDs));
				stateMod.documents.delete(stateMod.canonical(sslScript));
				sqlDsModel.dispose();
				sslDsModel.dispose();
				sslModel.dispose();
			},
		);
	});

	test("[REQ-14] [REQ-15] [REQ-24] [CTR-03] [STATE-04] [STATE-07] [STATE-08] [STATE-09] [STATE-11] [ERR-03] hydration race merge, secret binding, scope/watch inspection, BP edit sync, and multi-root pruning", async () => {
		const persistedLoads: (string | undefined)[] = [];
		const persistedSaves: { payload: any; expectedRoot?: string }[] = [];
		let releaseHydrate!: (val: any) => void;
		let hydratePromise: Promise<any> | null = null;
		let healthStatus: any = { ok: false, backend: "starlims-http", message: "Bridge /health returned HTTP 401: Unauthorized" };

		await withMockBackendWs(
			(method, args) => {
				if (method === "debugPersistedLoad") {
					persistedLoads.push(args[0] as string | undefined);
					if (hydratePromise) return hydratePromise;
					return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
				}
				if (method === "debugPersistedSave") {
					persistedSaves.push({ payload: args[0], expectedRoot: args[1] as string | undefined });
					return;
				}
				if (method === "debugSetBreakpoints") return args[1];
				if (method === "debugHealth") return healthStatus;
				if (method === "debugScopes") {
					return [
						{ name: "Locals", variablesReference: 10, expensive: false },
						{ name: "Session", variablesReference: 20, expensive: true },
					];
				}
				if (method === "debugVariables") {
					return args[0] === 10
						? [{ name: "nVal", value: "7", type: "number", variablesReference: 0 }]
						: [{ name: "sUser", value: '"qa"', type: "string", variablesReference: 0 }];
				}
				if (method === "debugEvaluate") {
					return { result: "7", type: "number", variablesReference: 0 };
				}
				if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), user: {}, workspace: {} };
				return null;
			},
			async ({ push }) => {
				const wsFile = "/tmp/mr-view.ssl-workspace";
				const dirA = "/tmp/mr-view-a";
				const dirB = "/tmp/mr-view-b";
				const fileA = `${dirA}/A.ssl`;
				const fileB = `${dirB}/B.ssl`;

				const wsInitial: Workspace = {
					root: dirA,
					name: "mr-view",
					id: wsFile,
					workspaceFile: wsFile,
					folders: [
						{ path: dirA, name: "a", primary: true },
						{ path: dirB, name: "b" },
					],
				};
				stateMod.setState((s) => {
					s.workspace = wsInitial;
				});
				flush();

				// STATE-08: Hold SQLite hydration open while user adds BP & watch locally; verify merge keeps local edits!
				hydratePromise = new Promise((r) => {
					releaseHydrate = r;
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(wsFile), dirA, false, wsFile);
				await Bun.sleep(10);
				expect(persistedLoads.at(-1)).toBe(wsFile);

				await debugStoreMod.toggleBreakpoint(fileB, 5);
				debugStoreMod.addWatch("localWatch");
				releaseHydrate({
					breakpoints: [{ id: "old_a", path: fileA, line: 2, enabled: true }],
					watches: ["persistedWatch"],
					recentParams: { [`${fileA}::Main`]: [{ name: "sId", type: "string", value: "S-1" }] },
					selectedFixtures: [`${dirA}/schema/database/01.sql`, `${dirB}/schema/database/02.sql`],
				});
				hydratePromise = null;
				await Bun.sleep(30);

				const merged = snapshot(debugStoreMod.debug);
				expect(merged.breakpoints.map((b) => `${b.path}:${b.line}`).sort()).toEqual([`${fileA}:2`, `${fileB}:5`].sort());
				expect(merged.watches).toEqual(["localWatch", "persistedWatch"]);
				expect(persistedSaves.at(-1)?.expectedRoot).toBe(wsFile);

				// REQ-14 & REQ-15: editBreakpointDetails (condition & logpoint) + syncBreakpointLinesForFile shift & delete
				askHandler = () => "nVal > 0";
				await debugStoreMod.editBreakpointDetails(fileA, 2, "condition");
				expect(snapshot(debugStoreMod.debug).breakpoints.find((b) => b.path === fileA)?.condition).toBe("nVal > 0");
				const bpAId = snapshot(debugStoreMod.debug).breakpoints.find((b) => b.path === fileA)!.id;
				await debugStoreMod.syncBreakpointLinesForFile(fileA, new Map([[bpAId, 9]]), 50);
				expect(snapshot(debugStoreMod.debug).breakpoints.find((b) => b.id === bpAId)?.line).toBe(9);

				// STATE-04: Paused state push auto-expands non-expensive Locals, leaves expensive Session collapsed until toggled, refreshes watches
				push("debug", {
					type: "state",
					state: {
						sessionId: "dbg_p1",
						phase: "paused",
						backend: "dap-stdio",
						targetPath: fileA,
						targetKind: "script",
						frames: [{ id: 1, name: "Main", path: fileA, line: 9 }],
						capabilities: { supportsStepBack: true },
					},
				});
				await Bun.sleep(40);
				const pausedSnap = snapshot(debugStoreMod.debug);
				expect(pausedSnap.scopes).toHaveLength(2);
				expect(pausedSnap.expandedRefs[10]).toBe(true);
				expect(pausedSnap.expandedRefs[20]).toBeUndefined();
				expect(pausedSnap.watchResults["localWatch"]?.value).toBe("7");

				await debugStoreMod.toggleVariableExpand(20);
				expect(snapshot(debugStoreMod.debug).variables[20]?.[0]?.name).toBe("sUser");

				// STATE-07: Failed state dismiss resets to idle
				push("debug", {
					type: "state",
					state: { sessionId: "dbg_p1", phase: "failed", backend: "dap-stdio", targetPath: fileA, targetKind: "script", frames: [], error: "Boom" },
				});
				await Bun.sleep(20);
				expect(snapshot(debugStoreMod.debug).session.phase).toBe("failed");
				debugStoreMod.dismissDebugError();
				expect(snapshot(debugStoreMod.debug).session.phase).toBe("idle");

				// CTR-03 & ERR-03: Memory-only secret bound to (url, authMode), cleared on URL/mode change or HTTP 401, never persisted
				stateMod.setState((s) => {
					s.settings.debugServerUrl = "https://dev-a.example/bridge";
					s.settings.debugServerAuthMode = "bearer";
				});
				debugStoreMod.setSessionAuthSecret("MemSecret999");
				expect(debugStoreMod.hasSessionAuthSecret()).toBe(true);
				// Never present in persisted SQLite payloads!
				expect(JSON.stringify(persistedSaves)).not.toContain("MemSecret999");
				// HTTP 401 clears cached secret automatically
				await debugStoreMod.testDebugHealth("starlims-http");
				expect(debugStoreMod.hasSessionAuthSecret()).toBe(false);

				// Changing URL invalidates previously bound secret
				debugStoreMod.setSessionAuthSecret("MemSecret888");
				expect(debugStoreMod.hasSessionAuthSecret()).toBe(true);
				stateMod.setState((s) => {
					s.settings.debugServerUrl = "https://dev-b.example/bridge";
				});
				expect(debugStoreMod.hasSessionAuthSecret()).toBe(false);

				// BUG-2: Switch Primary to dirB (same workspace.id wsFile) -> saves still pass wsFile!
				const wsSwitchedPrimary: Workspace = {
					...wsInitial,
					root: dirB,
					folders: [
						{ path: dirA, name: "a" },
						{ path: dirB, name: "b", primary: true },
					],
				};
				stateMod.setState((s) => {
					s.workspace = wsSwitchedPrimary;
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(wsFile), dirB, false, wsFile);
				debugStoreMod.addWatch("afterSwitch");
				await debugStoreMod.flushDebugPersistedState();
				expect(persistedSaves.at(-1)?.expectedRoot).toBe(wsFile);

				// BUG-3: Remove dirB -> pruneDebugStateForWorkspace removes B's BP, pinnedTarget, and B's fixture
				debugStoreMod.setDebug((s) => {
					s.pinnedTarget = fileB;
				});
				const wsRemovedB: Workspace = {
					...wsInitial,
					root: dirA,
					folders: [{ path: dirA, name: "a", primary: true }],
				};
				stateMod.setState((s) => {
					s.workspace = wsRemovedB;
				});
				debugStoreMod.pruneDebugStateForWorkspace(wsRemovedB);
				const afterPrune = snapshot(debugStoreMod.debug);
				expect(afterPrune.breakpoints.some((b) => b.path === fileB)).toBe(false);
				expect(afterPrune.breakpoints.some((b) => b.path === fileA)).toBe(true);
				expect(afterPrune.pinnedTarget).toBeNull();
				expect(afterPrune.selectedFixtures).toEqual([`${dirA}/schema/database/01.sql`]);

				// Cleanup
				stateMod.setState((s) => {
					s.settings.debugServerUrl = undefined;
					s.settings.debugServerAuthMode = undefined;
				});
				debugStoreMod.clearSessionAuthSecret();
			},
		);
	});

	test("[STATE-12] browser host stops active DAP session when the last WebSocket tab disconnects", async () => {
		const wsDir = mkdtempSync(join(tmpdir(), "ssl-web-dbg-"));
		const xdgBase = mkdtempSync(join(tmpdir(), "ssl-web-xdg-"));
		const prevDirs = { config: dirs.config, data: dirs.data, state: dirs.state };
		dirs.config = join(xdgBase, "config");
		dirs.data = join(xdgBase, "data");
		dirs.state = join(xdgBase, "state");
		const scriptFile = join(wsDir, "Demo.ssl");
		writeFileSync(scriptFile, ":PROCEDURE Main;\n:RETURN 1;\n:ENDPROC;\n");
		const fakeAdapter = resolve(import.meta.dir, "fake-dap-adapter.ts");
		const host = startWebHost({ port: 0, folder: wsDir, token: "test-tok-123" });
		try {
			await host.backend.ready;
			await host.backend.api.saveSettings("user", {
				debugAdapterCommand: process.execPath,
				debugAdapterArgs: [fakeAdapter],
			});
			const wsUrl = `ws://127.0.0.1:${host.server.port}/backend?token=test-tok-123`;
			const client = new WebSocket(wsUrl, {
				headers: { Origin: `http://127.0.0.1:${host.server.port}` },
			} as any);
			await new Promise<void>((res, rej) => {
				client.addEventListener("open", () => res(), { once: true });
				client.addEventListener("error", (e) => rej(e), { once: true });
			});

			// Launch paused DAP session while tab is connected
			await host.backend.api.debugLaunch({
				backend: "dap-stdio",
				targetKind: "script",
				path: scriptFile,
				parameters: [],
				stopOnEntry: true,
			});
			const dl1 = Date.now() + 2000;
			while (Date.now() < dl1 && (await host.backend.api.debugState()).phase !== "paused") await Bun.sleep(15);
			expect((await host.backend.api.debugState()).phase).toBe("paused");

			// Disconnect the last tab -> web host automatically calls debugStop() -> phase returns to "idle"!
			client.close();
			const dl2 = Date.now() + 2000;
			while (Date.now() < dl2 && (await host.backend.api.debugState()).phase !== "idle") await Bun.sleep(20);
			expect((await host.backend.api.debugState()).phase).toBe("idle");
		} finally {
			host.stop();
			dirs.config = prevDirs.config;
			dirs.data = prevDirs.data;
			dirs.state = prevDirs.state;
			rmSync(wsDir, { recursive: true, force: true });
			rmSync(xdgBase, { recursive: true, force: true });
		}
	});

	test("[REQ-16] [REQ-18] [REQ-19] [REQ-21] [REQ-22] [KNOB-15] [CTR-01] [CTR-05] [CTR-12] [CTR-13] [BUG-1] [BUG-4] [BUG-5] UI wiring, Folder lock, WCAG AA contrast, ARIA, keys & clean-room invariants", () => {
		// BUG-1: DebugSettingsSection locks User-only settings in BOTH workspace and folder scopes
		const settingsSecSrc = repoRead("src/view/settings/DebugSettingsSection.tsx");
		expect(settingsSecSrc).not.toContain('props.scope === "workspace"');
		expect(settingsSecSrc).toContain('props.scope !== "user"');

		// BUG-4 & Q2: Debug panel uses relativeInWorkspace, exposes DAP Step Back, keeps ARIA tree & no data-autofocus on Run
		const debugPanelSrc = repoRead("src/view/panels/Debug.tsx");
		expect(debugPanelSrc).toContain("relativeInWorkspace(");
		expect(debugPanelSrc).toContain("supportsStepBack");
		expect(debugPanelSrc).toContain('role="tree"');
		expect(debugPanelSrc).toContain('role="treeitem"');
		expect(debugPanelSrc).not.toMatch(/class="debug-run-btn"[\s\S]{0,80}data-autofocus/);

		// BUG-3 & Q2: MenuBar guards pinnedTarget inside workspace and enables Step Back for capable DAP
		const menuSrc = repoRead("src/view/MenuBar.tsx");
		expect(menuSrc).toContain("supportsStepBack");
		expect(menuSrc).toContain("isInsideWorkspace(snap.pinnedTarget)");

		// BUG-5: state.ts prunes removed roots and flushes before close/migration
		const stateSrc = repoRead("src/view/state.ts");
		expect(stateSrc).toContain("pruneDebugStateForWorkspace(");
		expect(stateSrc).toMatch(/closeRequested[\s\S]{0,400}flushDebugPersistedState\(/);

		// REQ-18 & CTR-13: DebugConsole subtabs, tabpanels, roving grid cells, CSV/JSON copy, password prompt
		const consoleSrc = repoRead("src/view/panels/DebugConsole.tsx");
		expect(consoleSrc).toContain('role="tablist"');
		expect(consoleSrc).toContain('role="tabpanel"');
		expect(consoleSrc).toContain("GRID_PAGE_SIZE = 200");
		expect(consoleSrc).toContain("Copy Result Grid as CSV");
		expect(consoleSrc).toContain("Copy Result Grid as JSON");
		const dialogsSrc = repoRead("src/view/dialogs.tsx");
		expect(dialogsSrc).toContain('request.secret ? "password" : "text"');

		// REQ-19 & KNOB-15: Context-aware debug keys do not steal Sublime keys when idle or inside terminal/settings/menus
		const cmdSrc = repoRead("src/view/commands.ts");
		expect(cmdSrc).toContain('"ctrl+shift+f5": "debug-run"');
		expect(cmdSrc).toContain('"ctrl+f9": "debug-toggle-breakpoint"');
		expect(cmdSrc).toContain("if (isDebugSessionActive() && !targetEl?.closest(\".term-xterm\"))");

		// CTR-05: Zero private conformance runtime references
		for (const f of [
			"src/shared/debugProtocol.ts",
			"src/bun/debug.ts",
			"src/bun/debugStore.ts",
			"src/bun/localSqlRunner.ts",
			"src/view/debug/store.ts",
			"src/view/panels/Debug.tsx",
			"src/view/panels/DebugConsole.tsx",
			"src/view/settings/DebugSettingsSection.tsx",
		]) {
			const lower = repoRead(f).toLowerCase();
			expect(lower).not.toContain("ssl-cs");
			expect(lower).not.toContain("ssl_runner");
		}

		// CTR-12: 27-theme WCAG AA contrast (>= 4.5:1) + Codicons sorted
		const keys = Object.keys(ICON);
		expect(keys).toEqual([...keys].sort((a, b) => a.localeCompare(b)));
		const allThemes = [
			...allOklchThemes().map((t) => ({ name: t.name, s: t.studio })),
			...([["Classic Dark", dark], ["Classic Light", light]] as const).map(([name, t]) => ({
				name,
				s: {
					bg: t.colors["editor.background"]!,
					sideBg: t.colors["sideBar.background"]!,
					strongFg: t.colors["tab.activeForeground"]!,
					buttonBg: t.colors["button.background"]!,
					buttonFg: t.colors["button.foreground"]!,
					ok: t.colors["testing.iconPassed"]!,
					error: t.colors["editorError.foreground"]!,
				},
			})),
		];
		expect(allThemes).toHaveLength(27);
		for (const { name, s } of allThemes) {
			expect(contrast(s.buttonFg, s.buttonBg), `${name} Run button`).toBeGreaterThanOrEqual(TEXT);
		}
	});
});

describe("Pass 1 QA Ratchets (D1, D2, D3, D4, D5, D6, D7)", () => {
	test("[STATE-02] [D7] launchPending serializes overlapping launches and clears prior console, SQL, result, diff, and watch values", async () => {
		let releaseLaunch!: (val: any) => void;
		let launchCalls = 0;
		await withMockBackendWs(
			(method) => {
				if (method === "debugPersistedLoad") return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
				if (method === "debugPersistedSave") return;
				if (method === "debugLaunch") {
					launchCalls++;
					return new Promise((res) => {
						releaseLaunch = res;
					});
				}
				return null;
			},
			async () => {
				const root = "/tmp/dbg-state02";
				const sqlFile = `${root}/q.sql`;
				const ws: Workspace = { root, name: "dbg-state02", id: root, folders: [{ path: root, name: "dbg-state02", primary: true }] };
				stateMod.setState((s) => {
					s.workspace = ws;
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(root), root);
				await Bun.sleep(15);

				// Seed stale output/result/diff/watch values from a previous run
				debugStoreMod.setDebug((s) => {
					s.consoleEntries = [{ id: 1, category: "stdout", text: "stale line", timestamp: 1 }];
					s.sqlEvents = [{ id: 1, sql: "SELECT 0", elapsedMs: 1, rowCount: 1 }];
					s.result = { columns: ["OLD"], rows: [[1]], rowCount: 1, elapsedMs: 1 };
					s.dbDiff = { changed: true, tables: [] };
					s.watchResults = { x: { value: "old" } };
				});
				flush();

				// Start first launch (remains pending until releaseLaunch)
				const p1 = debugStoreMod.launchDebug({ path: sqlFile, targetKind: "sql", backend: "local-sql", parameters: [] });
				await Bun.sleep(15);
				expect(debugStoreMod.isDebugLaunchPending()).toBe(true);
				expect(launchCalls).toBe(1);

				// Prior run data MUST have been cleared on launch!
				const mid = snapshot(debugStoreMod.debug);
				expect(mid.consoleEntries).toEqual([]);
				expect(mid.sqlEvents).toEqual([]);
				expect(mid.result).toBeNull();
				expect(mid.dbDiff).toBeNull();
				expect(mid.watchResults).toEqual({});

				// Overlapping second launch while pending MUST be rejected immediately without spawning another RPC
				const p2Ok = await debugStoreMod.launchDebug({ path: sqlFile, targetKind: "sql", backend: "local-sql", parameters: [] });
				expect(p2Ok).toBe(false);
				expect(launchCalls).toBe(1);

				releaseLaunch({ sessionId: "dbg_s2", phase: "stopped", backend: "local-sql", targetPath: sqlFile, targetKind: "sql", frames: [] });
				const p1Ok = await p1;
				expect(p1Ok).toBe(true);
				expect(debugStoreMod.isDebugLaunchPending()).toBe(false);
			},
		);
	});

	test("[REQ-04] [REQ-17] [ERR-04] [D1] offline/pre-LSP SQL .ds does not send sqlStartLine: null, and closed pinned SQL .ds retains cached sqlStartLine", async () => {
		const launches: any[] = [];
		await withMockBackendWs(
			(method, args) => {
				if (method === "debugPersistedLoad") return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
				if (method === "debugPersistedSave") return;
				if (method === "debugLaunch") {
					launches.push(args[0]);
					return { sessionId: "dbg_d1", phase: "stopped", backend: "local-sql", targetPath: (args[0] as any).path, targetKind: "datasource", frames: [] };
				}
				return null;
			},
			async () => {
				const root = "/tmp/dbg-d1-view";
				const offlineDs = `${root}/Outages.ds`;
				const pinnedDs = `${root}/FindItems.ds`;
				const ws: Workspace = { root, name: "d1", id: root, folders: [{ path: root, name: "d1", primary: true }] };
				stateMod.setState((s) => {
					s.workspace = ws;
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(root), root);
				await Bun.sleep(15);

				// 1. Offline / pre-LSP open SQL .ds (language still "ssl", sqlBodyLine undefined, sqlBodyChecked undefined) -> MUST send sqlStartLine: undefined!
				const offModel = createMockModel(":NULLASBLANK := true;\nSELECT 1;", "ssl", MockUri.file(offlineDs));
				stateMod.documents.set(stateMod.canonical(offlineDs), {
					path: stateMod.canonical(offlineDs),
					model: offModel,
					savedVersion: 1,
					savedText: ":NULLASBLANK := true;\nSELECT 1;",
					mtime: 1,
				} as any);
				await debugStoreMod.launchDebug({ path: offlineDs, targetKind: "datasource", backend: "local-sql", parameters: [] });
				expect(launches.at(-1)?.sqlStartLine).toBeUndefined();

				// 2. Open SQL .ds with SSL banner (sqlBodyLine: 2), inspect via isSqlDataSourcePath, then close tab -> cached sqlStartLine: 2 survives!
				const pinModel = createMockModel("/* Banner;\n:NULLASBLANK := true;\nSELECT ?sStatus?, @dCutoff;", "sql", MockUri.file(pinnedDs));
				stateMod.documents.set(stateMod.canonical(pinnedDs), {
					path: stateMod.canonical(pinnedDs),
					model: pinModel,
					savedVersion: 1,
					savedText: "/* Banner;\n:NULLASBLANK := true;\nSELECT ?sStatus?, @dCutoff;",
					mtime: 1,
					sqlBodyLine: 2,
					sqlBodyChecked: true,
				} as any);
				expect(debugStoreMod.isSqlDataSourcePath(pinnedDs)).toBe(true);
				stateMod.documents.delete(stateMod.canonical(pinnedDs));
				pinModel.dispose();

				expect((debugStoreMod as any).cachedDataSourceSqlStartLine(pinnedDs)).toBe(2);
				await debugStoreMod.launchDebug({ path: pinnedDs, targetKind: "datasource", backend: "local-sql", parameters: [] });
				expect(launches.at(-1)?.sqlStartLine).toBe(2);

				// P2-D4: knownDataSourceSqlStartLine remaps on pathChanges.renamed and evicts on pathChanges.gone
				const renamedDs = `${root}/FindItemsRenamed.ds`;
				for (const fn of stateMod.pathChanges.renamed) {
					fn((p) => (p === stateMod.canonical(pinnedDs) ? stateMod.canonical(renamedDs) : p));
				}
				expect((debugStoreMod as any).cachedDataSourceSqlStartLine(pinnedDs)).toBeUndefined();
				expect((debugStoreMod as any).cachedDataSourceSqlStartLine(renamedDs)).toBe(2);
				for (const fn of stateMod.pathChanges.gone) {
					fn((p) => p === stateMod.canonical(renamedDs));
				}
				expect((debugStoreMod as any).cachedDataSourceSqlStartLine(renamedDs)).toBeUndefined();

				stateMod.documents.delete(stateMod.canonical(offlineDs));
				offModel.dispose();
			},
		);
	});

	test("[REQ-20] [REQ-24] [STATE-11] [D2] [D3] migrateDebugWorkspaceKey preserves live UI debug state across Save As and untitled Primary removal resets removed-root session", async () => {
		const persistedSaves: { payload: any; expectedRoot?: string }[] = [];
		const setBpCalls: { path: string; count: number }[] = [];
		await withMockBackendWs(
			(method, args) => {
				if (method === "debugPersistedLoad") return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
				if (method === "debugPersistedSave") {
					persistedSaves.push({ payload: args[0], expectedRoot: args[1] as string | undefined });
					return;
				}
				if (method === "debugSetBreakpoints") {
					setBpCalls.push({ path: String(args[0]), count: Array.isArray(args[1]) ? args[1].length : 0 });
					return args[1];
				}
				return null;
			},
			async () => {
				const dirA = "/tmp/dbg-d23-a";
				const dirB = "/tmp/dbg-d23-b";
				const wsFile = "/tmp/dbg-d23-saved.ssl-workspace";
				const fileA = `${dirA}/A.ssl`;
				const fileB = `${dirB}/B.ssl`;
				const wsUntitled: Workspace = {
					root: dirA,
					name: "a (Workspace)",
					id: dirA,
					folders: [
						{ path: dirA, name: "a", primary: true },
						{ path: dirB, name: "b" },
					],
				};
				stateMod.setState((s) => {
					s.workspace = wsUntitled;
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(dirA), dirA, false, dirA);
				await Bun.sleep(15);

				// Populate live UI state across both roots + active session on dirA
				await debugStoreMod.toggleBreakpoint(fileA, 3);
				await debugStoreMod.toggleBreakpoint(fileB, 5);
				debugStoreMod.addWatch("keepWatch");
				debugStoreMod.setDebug((s) => {
					s.pinnedTarget = fileB;
					s.selectedFixtures = [`${dirA}/schema/database/a.sql`, `${dirB}/schema/database/b.sql`];
					s.session = {
						sessionId: "dbg_active",
						phase: "paused",
						backend: "dap-stdio",
						targetPath: fileA,
						targetKind: "script",
						frames: [{ id: 1, name: "Main", path: fileA, line: 3 }],
					};
				});
				flush();

				// D2a: Save Workspace As -> migrateDebugWorkspaceKey keeps ALL live UI state & persists under wsFile!
				const wsSaved: Workspace = { ...wsUntitled, id: wsFile, workspaceFile: wsFile };
				stateMod.setState((s) => {
					s.workspace = wsSaved;
				});
				await (debugStoreMod as any).migrateDebugWorkspaceKey(stateMod.canonical(wsFile), dirA, wsFile);
				const afterSaveAs = snapshot(debugStoreMod.debug);
				expect(afterSaveAs.watches).toEqual(["keepWatch"]);
				expect(afterSaveAs.breakpoints).toHaveLength(2);
				expect(afterSaveAs.pinnedTarget).toBe(fileB);
				expect(persistedSaves.at(-1)?.expectedRoot).toBe(wsFile);

				// D2b + D3: Remove Primary dirA -> prune dirA BPs/fixtures & active session first, then migrate key to dirB (exact state.ts order)!
				const wsOnlyB: Workspace = { root: dirB, name: "b", id: dirB, folders: [{ path: dirB, name: "b", primary: true }] };
				stateMod.setState((s) => {
					s.workspace = wsOnlyB;
				});
				debugStoreMod.pruneDebugStateForWorkspace(wsOnlyB, false);
				await (debugStoreMod as any).migrateDebugWorkspaceKey(stateMod.canonical(dirB), dirB, dirB);
				await debugStoreMod.flushDebugPersistedState();
				const afterRemove = snapshot(debugStoreMod.debug);
				expect(afterRemove.breakpoints.map((b) => b.path)).toEqual([fileB]);
				expect(afterRemove.selectedFixtures).toEqual([`${dirB}/schema/database/b.sql`]);
				expect(afterRemove.session.phase).toBe("idle");
				expect(afterRemove.session.frames).toEqual([]);
				expect(persistedSaves.at(-1)?.expectedRoot).toBe(dirB);
				expect(persistedSaves.at(-1)?.payload.breakpoints.map((b: any) => b.path)).toEqual([fileB]);
			},
		);
	});

	test("[REQ-16] [REQ-17] [REQ-18] [REQ-24] [D4] [D5] [D6] Breakpoints/Stack use relLabel, narrow CSS avoids clipping, and param updates use Solid functional updaters", () => {
		const debugPanelSrc = repoRead("src/view/panels/Debug.tsx");
		const styleCss = repoRead("src/view/style.css");

		// D4: Breakpoints row & Call Stack show relLabel(path), and Breakpoints title always includes relLabel(bp().path)
		expect(debugPanelSrc).toContain('<span class="debug-bp-file">{relLabel(bp().path)}</span>');
		expect(debugPanelSrc).not.toContain('<span class="debug-bp-file">{baseName(bp().path)}</span>');
		expect(debugPanelSrc).toContain("{fr.path ? relLabel(fr.path) : \"external\"}:{fr.line}");
		expect(debugPanelSrc).toMatch(/bp\(\)\.condition[\s\S]{0,120}\$\{relLabel\(bp\(\)\.path\)\}:\$\{bp\(\)\.line\}/);

		// D6: Parameter handlers use functional setParams((prev) => ...) (no stale pre-flush params().map/filter reads)
		expect(debugPanelSrc).not.toContain("const next = params().map(");
		expect(debugPanelSrc).not.toContain("const next = params().filter(");
		expect(debugPanelSrc).toMatch(/const updateParamById[\s\S]{0,120}setParams\(\(prev\)/);
		expect(debugPanelSrc).toMatch(/const removeParamById[\s\S]{0,120}setParams\(\(prev\)/);
		expect(debugPanelSrc).toMatch(/const addParam[\s\S]{0,120}setParams\(\(prev\)/);

		// D5: Narrow bottom subtabs wrap instead of silently clipping SQL Trace / DB Diff, and param type select has >=72px width
		expect(styleCss).toMatch(/@container bottom \(max-width:\s*4[48]0px\)[\s\S]{0,400}flex-wrap:\s*wrap/);
		expect(styleCss).toMatch(/\.debug-param-row[\s\S]{0,160}minmax\(7[2-9]px/);
	});

	test("[STATE-08] [STATE-10] [STATE-11] [REQ-14] [REQ-20] [REQ-24] [P2-D1] [P2-D2] mid-hydration key migration does not deadlock persistence and pruning does not leak bpPendingCount", async () => {
		const persistedSaves: { payload: any; expectedRoot?: string }[] = [];
		let releaseDirALoad!: (val: any) => void;
		let releaseWsFileLoad!: (val: any) => void;
		let releaseSurvivingSetBp!: (val: any) => void;
		let holdSetBpOnce = false;

		await withMockBackendWs(
			(method, args) => {
				if (method === "debugPersistedLoad") {
					const expected = args[0] as string | undefined;
					if (expected === "/tmp/p2-d12-a") {
						return new Promise((res) => {
							releaseDirALoad = res;
						});
					}
					if (expected === "/tmp/p2-d12-saved.ssl-workspace") {
						return new Promise((res) => {
							releaseWsFileLoad = res;
						});
					}
					return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
				}
				if (method === "debugPersistedSave") {
					persistedSaves.push({ payload: args[0], expectedRoot: args[1] as string | undefined });
					return;
				}
				if (method === "debugSetBreakpoints") {
					if (holdSetBpOnce && args[0] === "/tmp/p2-d12-a/Surviving.ssl") {
						holdSetBpOnce = false;
						return new Promise((res) => {
							releaseSurvivingSetBp = res;
						});
					}
					return args[1];
				}
				return null;
			},
			async ({ push }) => {
				const dirA = "/tmp/p2-d12-a";
				const dirB = "/tmp/p2-d12-b";
				const wsFile = "/tmp/p2-d12-saved.ssl-workspace";
				const fileA = `${dirA}/Surviving.ssl`;
				const fileB = `${dirB}/Removed.ssl`;
				const wsInitial: Workspace = {
					root: dirA,
					name: "a",
					id: dirA,
					folders: [
						{ path: dirA, name: "a", primary: true },
						{ path: dirB, name: "b" },
					],
				};
				stateMod.setState((s) => {
					s.workspace = wsInitial;
				});

				// P2-D1: Start hydration on dirA (stays unresolved), then migrate key to wsFile mid-hydration!
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(dirA), dirA, false, dirA);
				await Bun.sleep(15);
				debugStoreMod.addWatch("localEditDuringHydrate");

				const wsSaved: Workspace = { ...wsInitial, id: wsFile, workspaceFile: wsFile };
				stateMod.setState((s) => {
					s.workspace = wsSaved;
				});
				await (debugStoreMod as any).migrateDebugWorkspaceKey(stateMod.canonical(wsFile), dirA, wsFile);
				await Bun.sleep(15);

				// Resolve stale dirA load first, then resolve migrated wsFile load
				releaseDirALoad({ breakpoints: [], watches: ["staleShouldIgnore"], recentParams: {}, selectedFixtures: null });
				await Bun.sleep(15);
				releaseWsFileLoad({ breakpoints: [], watches: ["migratedFromDb"], recentParams: {}, selectedFixtures: null });
				await Bun.sleep(25);

				// Hydrating MUST have unblocked, merged both watches, and persisted subsequent edits under wsFile!
				expect(snapshot(debugStoreMod.debug).watches).toEqual(["localEditDuringHydrate", "migratedFromDb"]);
				debugStoreMod.addWatch("afterMigration");
				await debugStoreMod.flushDebugPersistedState();
				const lastSave = persistedSaves.at(-1);
				expect(lastSave?.expectedRoot).toBe(wsFile);
				expect(lastSave?.payload.watches).toContain("afterMigration");

				// P2-D2: Keep debugSetBreakpoints(fileA) in flight while pruning removed dirB (which has a BP)
				await debugStoreMod.toggleBreakpoint(fileB, 4);
				holdSetBpOnce = true;
				const inFlightToggle = debugStoreMod.toggleBreakpoint(fileA, 7);
				await Bun.sleep(15);

				const wsOnlyA: Workspace = { root: dirA, name: "a", id: wsFile, workspaceFile: wsFile, folders: [{ path: dirA, name: "a", primary: true }] };
				stateMod.setState((s) => {
					s.workspace = wsOnlyA;
				});
				debugStoreMod.pruneDebugStateForWorkspace(wsOnlyA);
				releaseSurvivingSetBp([{ id: "bpA", path: fileA, line: 7, enabled: true, verified: false }]);
				await inFlightToggle;
				await Bun.sleep(15);

				// Backend-pushed DAP verified/snapped breakpoint event for surviving fileA MUST NOT be silenced by leaked bpPendingCount!
				push("debug", {
					type: "breakpoints",
					path: fileA,
					breakpoints: [{ id: "bpA", path: fileA, line: 12, enabled: true, verified: true }],
				});
				await Bun.sleep(15);
				const fileABps = snapshot(debugStoreMod.debug).breakpoints.filter((b) => b.path === fileA);
				expect(fileABps).toHaveLength(1);
				expect(fileABps[0]?.line).toBe(12);
				expect(fileABps[0]?.verified).toBe(true);
			},
		);
	});
});
