// Deterministic view-layer assurance tests for Debugger & Data Source Runner
// (docs/features/debugger-and-datasource-runner.md, ADR 0055 & ADR 0038).
// Covers Q1-Q7 view logic, BUG-1..6 view regressions, dirty-buffer launches,
// async hydration races, memory-only secret binding, breakpoint edit sync,
// multi-tab web host cleanup, ARIA/keyboard contracts, and 27-theme WCAG AA contrast.
import { realModel, realModels } from "./realEditor";
import { removeFolder } from "./removeFolder";
import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { withBrowse } from "./browseStandIn";
import { allAnswered } from "./late";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRoot, createSignal, flush, snapshot } from "solid-js";
import { dirs } from "../src/bun/paths";
import { startWebHost } from "../src/bun/web";
import { contrast, TEXT } from "../src/shared/contrast";
import { allOklchThemes } from "../src/shared/oklchTheme";
import type { DebugDbDiff, DebugSessionState } from "../src/shared/debugProtocol";
import type { BackendEvents, Settings, Workspace } from "../src/shared/protocol";
import { DEFAULT_SETTINGS } from "../src/shared/protocol";
import { ICON } from "../src/view/icons";
import dark from "../src/view/themes/studio-dark.json";
import light from "../src/view/themes/studio-light.json";

const tmpBase = mkdtempSync(join(tmpdir(), "ssl-debug-view-assurance-"));

// Save ALL original globals BEFORE installing shims so afterAll restores/deletes cleanly (3-OS CI isolation).
const GLOBAL_KEYS = [
	"window",
	"document",
	"self",
	"location",
	"localStorage",
	"navigator",
	"Element",
	"getComputedStyle",
	"requestAnimationFrame",
	"cancelAnimationFrame",
	"ResizeObserver",
] as const;
const savedGlobals: [string, boolean, unknown][] = GLOBAL_KEYS.map((k) => [k, k in globalThis, (globalThis as any)[k]]);

class FakeElement {
	tagName: string;
	className = "";
	dataset: Record<string, string> = {};
	style: Record<string, any> = { setProperty() {}, getPropertyValue: () => "" };
	children: FakeElement[] = [];
	parentElement: FakeElement | null = null;
	attrs = new Map<string, string>();
	textContent = "";
	value = "";
	disabled = false;
	constructor(tag = "div") {
		this.tagName = tag.toUpperCase();
	}
	setAttribute(k: string, v: string) {
		this.attrs.set(k, v);
		if (k === "class") this.className = v;
	}
	getAttribute(k: string) {
		if (k === "class") return this.className;
		return this.attrs.get(k) ?? null;
	}
	appendChild(child: FakeElement) {
		child.parentElement = this;
		this.children.push(child);
		return child;
	}
	removeChild(child: FakeElement) {
		const idx = this.children.indexOf(child);
		if (idx >= 0) this.children.splice(idx, 1);
		child.parentElement = null;
		return child;
	}
	matches(selector: string): boolean {
		return selector
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean)
			.some((part) => {
				if (part.startsWith(".")) return this.className.split(/\s+/).includes(part.slice(1));
				const attrM = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(part);
				if (attrM) {
					const val = this.getAttribute(attrM[1]!);
					return attrM[2] !== undefined ? val === attrM[2] : val !== null;
				}
				return this.tagName.toLowerCase() === part.toLowerCase();
			});
	}
	closest(selector: string): FakeElement | null {
		let cur: FakeElement | null = this;
		while (cur) {
			if (cur.matches(selector)) return cur;
			cur = cur.parentElement;
		}
		return null;
	}
	querySelector(selector: string): FakeElement | null {
		return this.querySelectorAll(selector)[0] ?? null;
	}
	querySelectorAll(selector: string): FakeElement[] {
		const out: FakeElement[] = [];
		const walk = (el: FakeElement) => {
			for (const c of el.children) {
				if (c.matches(selector)) out.push(c);
				walk(c);
			}
		};
		walk(this);
		return out;
	}
	addEventListener() {}
	removeEventListener() {}
	focus() {
		docActiveEl = this;
	}
	blur() {}
	scrollIntoView() {}
	contains(other: FakeElement | null): boolean {
		let cur = other;
		while (cur) {
			if (cur === this) return true;
			cur = cur.parentElement;
		}
		return false;
	}
}

const memStorage = new Map<string, string>();
const windowListeners = new Map<string, Set<(...args: any[]) => void>>();
const docBody = new FakeElement("body");
let docActiveEl: FakeElement | null = null;
let clipboardWrites: string[] = [];

(globalThis as any).Element = FakeElement;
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
	innerWidth: 1440,
	innerHeight: 900,
	addEventListener(type: string, fn: (...args: any[]) => void) {
		let set = windowListeners.get(type);
		if (!set) {
			set = new Set();
			windowListeners.set(type, set);
		}
		set.add(fn);
	},
	removeEventListener(type: string, fn: (...args: any[]) => void) {
		windowListeners.get(type)?.delete(fn);
	},
	location: { protocol: "http:", host: "127.0.0.1:0", href: "http://127.0.0.1:0/" },
	matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
	open: () => null,
};
(globalThis as any).location = (globalThis as any).window.location;
(globalThis as any).navigator = {
	platform: "Linux",
	clipboard: {
		writeText: async (text: string) => {
			clipboardWrites.push(text);
		},
		readText: async () => "",
	},
};
(globalThis as any).document = {
	title: "",
	documentElement: new FakeElement("html"),
	head: new FakeElement("head"),
	body: docBody,
	get activeElement() {
		return docActiveEl;
	},
	set activeElement(el: FakeElement | null) {
		docActiveEl = el;
	},
	createElement: (tag = "div") => new FakeElement(tag),
	getElementById: () => null,
	querySelector: (sel: string) => docBody.querySelector(sel),
	querySelectorAll: (sel: string) => docBody.querySelectorAll(sel),
	addEventListener() {},
	removeEventListener() {},
};
(globalThis as any).self = globalThis;
(globalThis as any).getComputedStyle = () => ({ getPropertyValue: () => "" });
(globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number;
(globalThis as any).cancelAnimationFrame = (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
(globalThis as any).ResizeObserver = class {
	observe() {}
	disconnect() {}
};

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
		// Mirror Monaco URI.file: normalize backslashes and lowercase Windows drive letters.
		const norm = p.replace(/\\/g, "/").replace(/^([A-Z]):/, (_, d: string) => `${d.toLowerCase()}:`);
		return new MockUri("file", norm);
	}
	static parse(raw: string) {
		if (raw.startsWith("file://")) return new MockUri("file", decodeURI(raw.slice("file://".length)));
		const idx = raw.indexOf(":");
		return idx >= 0 ? new MockUri(raw.slice(0, idx), raw.slice(idx + 1)) : new MockUri("file", raw);
	}
}

const mockModels = new Map<string, any>();
/** Those who are told of a text that is opened. */
const createdModels = new Set<(model: any) => void>();
/** The text models that the app makes for itself. */
let makeModel = (text: string, language: string, uri: MockUri): any => createMockModel(text, language, uri);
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
		pushStackElement() {},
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
		createModel: (text: string, language: string, uri: MockUri) => makeModel(text, language, uri),
		getModels: () => [...mockModels.values()],
		onDidCreateModel: (fn: (model: any) => void) => (createdModels.add(fn), { dispose: () => createdModels.delete(fn) }),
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
let browseHandler: (opts?: any) => Promise<{ path: string } | null> | { path: string } | null = () => null;
mock.module(resolve(import.meta.dir, "../src/view/dialogs.tsx"), () => withBrowse({
	Dialogs: () => null,
	ask: async (prompt: string, initial?: string, opts?: any) => askHandler(prompt, initial, opts),
	choose: async (prompt: string, options?: string[]) => chooseHandler(prompt, options),
	quickPick: async () => null,
	quickPickMany: async () => null,
	browseWorkspaceFile: async (opts?: any) => browseHandler(opts),
}));

const backendMod = await import("../src/view/backend");
const stateMod = await import("../src/view/state");
const debugStoreMod = await import("../src/view/debug/store");
const debugPanelMod = await import("../src/view/panels/Debug");
const debugConsoleMod = await import("../src/view/panels/DebugConsole");
const debugSettingsMod = await import("../src/view/settings/DebugSettingsSection");
const debugMarksMod = await import("../src/view/editor/debugMarks");
const { writeAnew } = await import("../src/view/editor/writeAnew");
const { carryUndo } = await import("../src/view/editor/carryUndo");
const commandsMod = await import("../src/view/commands");
const menuBarMod = await import("../src/view/MenuBar");

afterEach(() => {
	askHandler = () => null;
	chooseHandler = () => null;
	browseHandler = () => null;
	clipboardWrites = [];
	docBody.children.length = 0;
	docActiveEl = null;
	debugStoreMod.syncDebugWorkspace(null, null);
	debugStoreMod.clearSessionAuthSecret();
	for (const doc of [...stateMod.documents.values()]) {
		try {
			doc.model?.dispose?.();
		} catch {
			// ignore
		}
	}
	stateMod.documents.clear();
	mockModels.clear();
	stateMod.setState((s) => {
		s.workspace = null;
		s.groups = [{ tabs: [], active: null }];
		s.activeGroup = 0;
		s.dirty = {};
		s.centerView = "editors";
		s.bottomView = "problems";
		s.settings = structuredClone(DEFAULT_SETTINGS);
	});
	flush();
});

afterAll(() => {
	for (const [k, had, val] of savedGlobals) {
		if (had) (globalThis as any)[k] = val;
		else delete (globalThis as any)[k];
	}
	removeFolder(tmpBase);
});

const repoRead = (rel: string) => readFileSync(resolve(import.meta.dir, "..", rel), "utf8").replace(/\r\n/g, "\n");

/** Waits for what the view does with several answers in a row. How long that takes is the machine's affair, and no test's. */
async function until(what: () => boolean, ms = 5000) {
	for (const end = Date.now() + ms; !what() && Date.now() < end; ) await Bun.sleep(5);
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
		const wsRoot = join(tmpBase, "dbg-q1");
		const sqlFile = join(wsRoot, "query.sql");
		const sslFile = join(wsRoot, "Main.ssl");
		const sqlDs = join(wsRoot, "Outages.ds");
		const sslDs = join(wsRoot, "Holidays.ds");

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
				const root = join(tmpBase, "dbg-dirty");
				const sqlDs = join(root, "Banner.ds");
				const sslDs = join(root, "SslOnly.ds");
				const sslScript = join(root, "Calc.ssl");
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
					s.pinnedTarget = join(tmpBase, "removed-root", "Gone.ssl");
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
				const wsFile = join(tmpBase, "mr-view.ssl-workspace");
				const dirA = join(tmpBase, "mr-view-a");
				const dirB = join(tmpBase, "mr-view-b");
				const fileA = join(dirA, "A.ssl");
				const fileB = join(dirB, "B.ssl");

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
				await until(() => persistedLoads.at(-1) === wsFile);
				expect(persistedLoads.at(-1)).toBe(wsFile);

				await debugStoreMod.toggleBreakpoint(fileB, 5);
				debugStoreMod.addWatch("localWatch");
				releaseHydrate({
					breakpoints: [{ id: "old_a", path: fileA, line: 2, enabled: true }],
					watches: ["persistedWatch"],
					recentParams: {
						[`${fileA}::Main`]: [{ name: "sId", type: "string", value: "S-1" }],
						[`${fileB}::Helper`]: [{ name: "sOther", type: "string", value: "S-2" }],
					},
					selectedFixtures: [join(dirA, "schema", "database", "01.sql"), join(dirB, "schema", "database", "02.sql")],
				});
				hydratePromise = null;
				await until(() => snapshot(debugStoreMod.debug).watches.length === 2 && persistedSaves.at(-1)?.expectedRoot === wsFile);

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
				// The watches are asked for last, after the scopes and their variables.
				await until(() => Boolean(snapshot(debugStoreMod.debug).watchResults["localWatch"]));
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
				await until(() => snapshot(debugStoreMod.debug).session.phase === "failed");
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
				expect(afterPrune.selectedFixtures).toEqual([join(dirA, "schema", "database", "01.sql")]);
				expect(Object.keys(afterPrune.recentParams)).toEqual([`${stateMod.canonical(fileA)}::Main`]);

				// Cleanup
				stateMod.setState((s) => {
					s.settings.debugServerUrl = undefined;
					s.settings.debugServerAuthMode = undefined;
				});
				debugStoreMod.clearSessionAuthSecret();
			},
		);
	});

	test("[STATE-12] [C2-D9] browser host keeps live DAP session alive for multi-tab reload adoption and stops immediately when the last tab disconnects", async () => {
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
		const openWs = async () => {
			const wsUrl = `ws://127.0.0.1:${host.server.port}/backend?token=test-tok-123`;
			const sock = new WebSocket(wsUrl, {
				headers: { Origin: `http://127.0.0.1:${host.server.port}` },
			} as any);
			await new Promise<void>((res, rej) => {
				sock.addEventListener("open", () => res(), { once: true });
				sock.addEventListener("error", (e) => rej(e), { once: true });
			});
			return sock;
		};
		let tab1: WebSocket | undefined;
		let tab2: WebSocket | undefined;
		let tab2Reloaded: WebSocket | undefined;
		try {
			await host.backend.ready;
			await host.backend.api.saveSettings("user", {
				debugAdapterCommand: process.execPath,
				debugAdapterArgs: [fakeAdapter],
			});
			tab1 = await openWs();
			tab2 = await openWs();

			// Launch paused DAP session while two browser tabs are connected
			await host.backend.api.debugLaunch({
				backend: "dap-stdio",
				targetKind: "script",
				path: scriptFile,
				parameters: [],
				stopOnEntry: true,
			});
			const dl1 = Date.now() + 10_000;
			while (Date.now() < dl1 && (await host.backend.api.debugState()).phase !== "paused") await Bun.sleep(15);
			expect((await host.backend.api.debugState()).phase).toBe("paused");

			// Reload Tab 2 while Tab 1 stays connected -> session remains paused and reloading tab adopts it!
			tab2.close();
			await Bun.sleep(40);
			expect((await host.backend.api.debugState()).phase).toBe("paused");
			tab2Reloaded = await openWs();
			const adoptedState = await host.backend.api.debugState();
			expect(adoptedState.phase).toBe("paused");
			expect(adoptedState.targetPath).toBe(scriptFile);

			// Disconnect BOTH remaining tabs -> web host sees 0 tabs and immediately stops DAP -> phase returns to "idle"!
			tab1.close();
			tab2Reloaded.close();
			const dl2 = Date.now() + 10_000;
			while (Date.now() < dl2 && (await host.backend.api.debugState()).phase !== "idle") await Bun.sleep(20);
			expect((await host.backend.api.debugState()).phase).toBe("idle");
		} finally {
			tab1?.close();
			tab2?.close();
			tab2Reloaded?.close();
			host.stop();
			dirs.config = prevDirs.config;
			dirs.data = prevDirs.data;
			dirs.state = prevDirs.state;
			removeFolder(wsDir);
			removeFolder(xdgBase);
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
		const keysSrc = repoRead("src/view/keys.ts");
		expect(keysSrc).toContain('"ctrl+shift+f5": "debug-run"');
		expect(keysSrc).toContain('"ctrl+f9": "debug-toggle-breakpoint"');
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
	test("what a run gave is in front when it is over: its rows, what it changed when it gave none, or the console when it failed", async () => {
		const root = join(tmpBase, "dbg-in-front");
		const file = join(root, "src", "Mend.sql");
		const nothing = { columns: [], rows: [], rowCount: 0 };
		const rows = { columns: ["WELL"], rows: [["W-01"], ["W-03"]], rowCount: 2 };
		const changed = { changed: true, tables: [{ table: "WELLS", columns: ["WELL"], inserted: [], deleted: [["W-02"]], beforeCount: 3, afterCount: 2 }] };
		const same = { changed: false, tables: [] };
		let gives: { result?: typeof rows | typeof nothing; diff?: DebugDbDiff; error?: string; wrote?: number } = {};
		let kind: "sql" | "script" = "sql";
		let during = () => {};
		let runs = 0;
		let push!: <K extends keyof BackendEvents>(event: K, payload: BackendEvents[K]) => void;
		await withMockBackendWs(
			(method) => {
				if (method === "debugPersistedLoad") return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
				if (method !== "debugLaunch") return null;
				const state = (phase: DebugSessionState["phase"], more = {}): DebugSessionState => ({ sessionId: `run_${runs}`, phase, backend: "local-sql", targetPath: file, targetKind: kind, frames: [], ...more });
				runs++;
				push("debug", { type: "state", state: state("launching") });
				push("debug", { type: "state", state: state("running") });
				during();
				if (gives.wrote !== undefined) push("debug", { type: "sql", event: { id: 1, sql: "UPDATE WELLS SET NAME = 'Mill'", rowCount: gives.wrote } });
				if (gives.result) push("debug", { type: "result", result: gives.result });
				if (gives.diff) push("debug", { type: "dbDiff", diff: gives.diff });
				push("debug", { type: "output", entry: { category: gives.error ? "stderr" : "stdout", text: gives.error ?? "Completed.", timestamp: 1 } });
				const end = state(gives.error ? "failed" : "stopped", gives.error ? { error: gives.error } : {});
				push("debug", { type: "state", state: end });
				return end;
			},
			async (backendSide) => {
				push = backendSide.push;
				stateMod.setState((s) => {
					s.workspace = { root, name: "wells", id: root, folders: [{ path: root, name: "wells", primary: true }] };
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(root), root);
				await Bun.sleep(15);
				const after = async (what: typeof gives, meanwhile = () => {}) => {
					[gives, during] = [what, meanwhile];
					expect(await debugStoreMod.launchDebug({ path: file, targetKind: kind, backend: "local-sql", parameters: [] })).toBe(true);
					await until(() => ["stopped", "failed"].includes(snapshot(debugStoreMod.debug).session.phase) && snapshot(debugStoreMod.debug).session.sessionId === `run_${runs}`);
					flush();
					return [snapshot(debugStoreMod.debug).consoleTab, debugConsoleMod.gridSays()];
				};
				const CHANGED = "The run gave no rows. What it changed is under DB Diff.";
				expect(await after({ result: nothing, diff: changed })).toEqual(["diff", CHANGED]);
				// The next run begins at the grid again, whatever the one before gave.
				expect(await after({ result: nothing, diff: same, wrote: 0 })).toEqual(["result", "The run gave no rows and changed none."]);
				// What is not known is not said: of a large table not every row is compared, and a bridge may send no difference.
				const TRACE = "The run gave no rows. What each statement did is under SQL Trace.";
				expect(await after({ result: nothing, diff: same, wrote: 1 })).toEqual(["result", TRACE]);
				expect(await after({ result: nothing, wrote: 1 })).toEqual(["result", TRACE]);
				const partly = { tables: ["LEVELS", "WELLS"], rows: 5000 };
				expect([same, { ...same, partly }, changed, { ...changed, partly }].map((diff) => debugConsoleMod.diffSays(diff))).toEqual([
					"No database rows were inserted, updated, or deleted.",
					"No row that was compared differs. Only the first 5,000 rows of LEVELS and WELLS are compared. What each statement did is under SQL Trace.",
					"",
					"Only the first 5,000 rows of LEVELS and WELLS are compared. What each statement did is under SQL Trace.",
				]);
				expect(await after({ result: nothing })).toEqual(["result", "The run gave no rows."]);
				expect((await after({ result: rows, diff: changed }))[0]).toBe("result");
				expect(await after({ error: "There is no table WELL in this run." })).toEqual(["console", "The run failed. The console says why."]);
				// Who looks at the trace while it runs stays there, but for a failure.
				const trace = () => debugStoreMod.setDebug((s) => void (s.consoleTab = "sql"));
				expect(await after({ result: nothing, diff: changed }, trace)).toEqual(["sql", CHANGED]);
				expect((await after({ error: "Cancelled." }, trace))[0]).toBe("console");
				// A script begins on the console, and what it changed takes its place there too.
				kind = "script";
				expect((await after({ diff: same }))[0]).toBe("console");
				expect((await after({ diff: changed, wrote: 1 }))[0]).toBe("diff");
				expect((await after({ diff: changed }, trace))[0]).toBe("sql");
				expect((await after({ result: rows, diff: changed }))[0]).toBe("result");
			},
		);
	});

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
				const root = join(tmpBase, "dbg-state02");
				const sqlFile = join(root, "q.sql");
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
				const root = join(tmpBase, "dbg-d1-view");
				const offlineDs = join(root, "Outages.ds");
				const pinnedDs = join(root, "FindItems.ds");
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
				const dirA = join(tmpBase, "dbg-d23-a");
				const dirB = join(tmpBase, "dbg-d23-b");
				const wsFile = join(tmpBase, "dbg-d23-saved.ssl-workspace");
				const fileA = join(dirA, "A.ssl");
				const fileB = join(dirB, "B.ssl");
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
					s.selectedFixtures = [join(dirA, "schema", "database", "a.sql"), join(dirB, "schema", "database", "b.sql")];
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
				expect(afterRemove.selectedFixtures).toEqual([join(dirB, "schema", "database", "b.sql")]);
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

		// D4 + C2-D12: Breakpoints row shows filename + dirHint (preventing narrow-sidebar filename clipping),
		// Call Stack shows relLabel(path), and Breakpoints title always includes relLabel(bp().path)
		expect(debugPanelSrc).toContain('<span class="debug-bp-file">{baseName(bp().path)}</span>');
		expect(debugPanelSrc).toContain('<span class="debug-bp-dir">{d()}</span>');
		expect(debugPanelSrc).toContain("{fr.path ? relLabel(fr.path) : \"external\"}:{fr.line}");
		expect(debugPanelSrc).toMatch(/bp\(\)\.condition[\s\S]{0,120}\$\{relLabel\(bp\(\)\.path\)\}:\$\{bp\(\)\.line\}/);

		// D6: Parameter handlers use functional setParams((prev) => ...) (no stale pre-flush params().map/filter reads)
		expect(debugPanelSrc).not.toContain("const next = params().map(");
		expect(debugPanelSrc).not.toContain("const next = params().filter(");
		expect(debugPanelSrc).toMatch(/const updateParamById[\s\S]{0,120}setParams\(\(prev\)/);
		expect(debugPanelSrc).toMatch(/const removeParamById[\s\S]{0,120}setParams\(\(prev\)/);
		expect(debugPanelSrc).toMatch(/const addParam[\s\S]{0,120}setParams\(\(prev\)/);

		// D5: Narrow bottom subtabs wrap instead of silently clipping SQL Trace / DB Diff, and param type select has >=72px width
		expect(styleCss).toMatch(/@container bottom \(max-width:\s*3[36]\.[89]em\)[\s\S]{0,400}flex-wrap:\s*wrap/);
		expect(styleCss).toMatch(/\.debug-param-row[\s\S]{0,160}minmax\(7[2-9]px/);
	});

	test("[STATE-08] [STATE-10] [STATE-11] [REQ-14] [REQ-20] [REQ-24] [P2-D1] [P2-D2] mid-hydration key migration does not deadlock persistence and pruning does not leak bpPendingCount", async () => {
		const persistedSaves: { payload: any; expectedRoot?: string }[] = [];
		let releaseDirALoad!: (val: any) => void;
		let releaseWsFileLoad!: (val: any) => void;
		let releaseSurvivingSetBp!: (val: any) => void;
		let holdSetBpOnce = false;

		const dirA = join(tmpBase, "p2-d12-a");
		const dirB = join(tmpBase, "p2-d12-b");
		const wsFile = join(tmpBase, "p2-d12-saved.ssl-workspace");
		const fileA = join(dirA, "Surviving.ssl");
		const fileB = join(dirB, "Removed.ssl");

		await withMockBackendWs(
			(method, args) => {
				if (method === "debugPersistedLoad") {
					const expected = args[0] as string | undefined;
					if (expected === dirA) {
						return new Promise((res) => {
							releaseDirALoad = res;
						});
					}
					if (expected === wsFile) {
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
					if (holdSetBpOnce && args[0] === fileA) {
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
				await until(() => snapshot(debugStoreMod.debug).watches.includes("migratedFromDb"));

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

describe("Cycle 2 Live Solid 2.0.3 Mounts & Behavioral Ratchets (C2-D1, C2-D5, C2-D6, C2-D8, C2-D11, C2-D12)", () => {
	/** Begins to keep what the console is warned of, and gives what ends that. */
	function keepWarnings(warnings: string[]) {
		const [origWarn, origErr] = [console.warn, console.error];
		console.warn = console.error = (...args: unknown[]) => void warnings.push(args.map(String).join(" "));
		return () => void ([console.warn, console.error] = [origWarn, origErr]);
	}
	function captureSolidWarnings<T>(fn: () => T): { result: T; warnings: string[] } {
		const warnings: string[] = [];
		const end = keepWarnings(warnings);
		try {
			return { result: fn(), warnings };
		} finally {
			end();
		}
	}

	test("[REQ-05] [REQ-24] [KNOB-12] [C2-D1] workspaceFixtureDirs identifies Primary by f.primary/ws.root even when Primary is not at index 0", () => {
		const secDir = join(tmpBase, "c2d1-sec");
		const primDir = join(tmpBase, "c2d1-prim");
		const wsReordered: Workspace = {
			root: primDir,
			name: "reordered",
			id: join(tmpBase, "reordered.ssl-workspace"),
			folders: [
				{ path: secDir, name: "Shared" },
				{ path: primDir, name: "Bench App", primary: true },
			],
		};
		const dirsOut = debugStoreMod.workspaceFixtureDirs(wsReordered, "custom");
		const canonDirs = dirsOut.map((d) => stateMod.canonical(d));
		// Secondary at index 0 MUST include both `custom` and fallback `schema`
		expect(canonDirs).toContain(stateMod.canonical(join(secDir, "custom")));
		expect(canonDirs).toContain(stateMod.canonical(join(secDir, "schema")));
		// Primary at index 1 MUST include `custom` and MUST NOT scan stale `schema`
		expect(canonDirs).toContain(stateMod.canonical(join(primDir, "custom")));
		expect(canonDirs).not.toContain(stateMod.canonical(join(primDir, "schema")));
	});

	test("[REQ-16] [REQ-17] [REQ-18] [REQ-22] [REQ-24] [CTR-01] [CTR-13] [C2-D5] [C2-D6] [C2-D11] [C2-D12] real Solid 2.0.3 createRoot mounts of DebugPanel, DebugConsole, and DebugSettingsSection emit zero TDZ/STRICT_READ_UNTRACKED warnings and disambiguate multi-root labels", async () => {
		const dirA = join(tmpBase, "c2-mount-a");
		const dirB = join(tmpBase, "c2-mount-b");
		const dirC = join(tmpBase, "c2-mount-c");
		const ws1File = join(tmpBase, "ws1.ssl-workspace");
		const ws2File = join(tmpBase, "ws2.ssl-workspace");
		const scriptA = join(dirA, "src", "Bench", "Calc.ssl");
		const scriptB = join(dirB, "src", "Ref", "Calc.ssl");

		await withMockBackendWs(
			(method, args) => {
				if (method === "debugPersistedLoad") {
					if (args[0] === ws2File) {
						return {
							breakpoints: [],
							watches: ["ws2Watch"],
							recentParams: { [`${stateMod.canonical(scriptA)}::`]: [{ name: "sUnit", type: "string", value: "EQ-02" }] },
							selectedFixtures: null,
						};
					}
					return {
						breakpoints: [
							{ id: "bp1", path: scriptA, line: 2, enabled: true, condition: "nVal > 0" },
							{ id: "bp2", path: scriptB, line: 5, enabled: true, logMessage: "Unit={sUnit}" },
						],
						watches: ["nVal"],
						recentParams: { [`${stateMod.canonical(scriptA)}::`]: [{ name: "sUnit", type: "string", value: "EQ-01" }] },
						selectedFixtures: null,
					};
				}
				if (method === "debugPersistedSave") return;
				if (method === "debugSetBreakpoints") return args[1];
				if (method === "list") return [];
				if (method === "read") return { text: ":PARAMETERS sUnit;\n:RETURN sUnit;\n", mtime: 1 };
				return null;
			},
			async () => {
				const ws1: Workspace = {
					root: dirA,
					name: "ws1",
					id: ws1File,
					workspaceFile: ws1File,
					folders: [
						{ path: dirA, name: "Bench App", primary: true },
						{ path: dirB, name: "Reference RO", readOnly: true },
					],
				};
				const modelA = createMockModel(":PARAMETERS sUnit;\n:RETURN sUnit;\n", "ssl", MockUri.file(scriptA));
				stateMod.documents.set(stateMod.canonical(scriptA), {
					path: stateMod.canonical(scriptA),
					model: modelA,
					savedVersion: 1,
					savedText: ":PARAMETERS sUnit;\n:RETURN sUnit;\n",
					mtime: 1,
				} as any);
				stateMod.setState((s) => {
					s.workspace = ws1;
					s.groups = [{ tabs: [stateMod.canonical(scriptA)], active: stateMod.canonical(scriptA) }];
					s.activeGroup = 0;
					s.settings.debugServerUrl = "http://127.0.0.1:8787";
					s.settings.debugAdapterCommand = "my-dap";
					s.settings.debugAdapterArgs = ["--stdio"];
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(ws1File), dirA, false, ws1File);
				await Bun.sleep(25);

				// Populate rich paused state, scopes, variables, console output, >200-row Result Grid, SQL trace, and DB diff
				debugStoreMod.setDebug((s) => {
					s.session = {
						sessionId: "dbg_live_mount",
						phase: "paused",
						backend: "dap-stdio",
						targetPath: scriptA,
						targetKind: "script",
						frames: [
							{ id: 1, name: "Main", path: scriptA, line: 2 },
							{ id: 2, name: "Helper", path: scriptB, line: 5 },
						],
						capabilities: { supportsStepBack: true },
					};
					s.activeFrameId = 1;
					s.scopes = [{ name: "Locals", variablesReference: 100, expensive: false }];
					s.expandedRefs = { 100: true };
					s.variables = {
						100: [
							{ name: "sUnit", value: '"EQ-01"', type: "string", variablesReference: 0 },
							{ name: "oMeta", value: "{...}", type: "object", variablesReference: 101 },
						],
						101: [{ name: "status", value: '"ACTIVE"', type: "string", variablesReference: 0 }],
					};
					s.consoleEntries = [
						{ id: 1, category: "console", text: "[Logpoint] Unit=EQ-01", path: scriptA, line: 2, timestamp: 1 },
						{ id: 2, category: "console", text: "[Logpoint] Ref", path: scriptB, line: 5, timestamp: 2 },
					];
					s.result = {
						columns: ["UNIT_CODE", "LAST_NOTE"],
						rows: Array.from({ length: 205 }, (_, i) => [`EQ-${String(i + 1).padStart(3, "0")}`, i === 0 ? "" : "OK"]),
						nullCells: Array.from({ length: 205 }, (_, i) => [false, i === 0]),
						rowCount: 205,
						nullAsBlank: true,
						elapsedMs: 1.5,
					};
					s.sqlEvents = [{ id: 1, sql: "SELECT UNIT_CODE, LAST_NOTE FROM LAB_UNITS", elapsedMs: 1.2, rowCount: 205 }];
					s.dbDiff = {
						changed: true,
						tables: [
							{
								table: "LAB_UNITS",
								columns: ["UNIT_CODE", "STATUS"],
								inserted: [["EQ-01", "CALIBRATED"]],
								deleted: [["EQ-01", "ACTIVE"]],
								beforeCount: 3,
								afterCount: 3,
							},
						],
					};
				});
				flush();

				// C2-D11: Multi-root console jump labels disambiguate identical filenames across roots
				expect(debugConsoleMod.debugConsoleSourceLabel(scriptA)).toBe("Bench App/Calc.ssl");
				expect(debugConsoleMod.debugConsoleSourceLabel(scriptB)).toBe("Reference RO/Calc.ssl");

				// C2-D12: Debug panel filename + dirHint keeps filename unclipped while providing folder context
				expect(debugPanelMod.debugDirHint(scriptA, stateMod.relativeInWorkspace(scriptA))).toBe("Bench App/src/Bench");
				expect(debugPanelMod.debugDirHint(scriptB, stateMod.relativeInWorkspace(scriptB))).toBe("Reference RO/src/Ref");
				expect(debugPanelMod.debugDirHint(join(dirA, "Root.ssl"), "Root.ssl")).toBe("");

				const allDebugKeys = new Set<keyof Settings>([
					"debugDefaultBackend",
					"debugServerUrl",
					"debugServerAuthMode",
					"debugAdapterCommand",
					"debugAdapterArgs",
				]);
				const layers = {
					effective: snapshot(stateMod.state).settings,
					user: { debugServerUrl: "http://127.0.0.1:8787" } as Partial<Settings>,
					workspace: {},
					folder: {},
				};

				const { warnings } = captureSolidWarnings(() => {
					const disposes: (() => void)[] = [];
					try {
						// Mount DebugPanel, DebugConsole, DebugConsoleHeaderActions, and DebugSettingsSection across all 3 scopes!
						disposes.push(
							createRoot((d) => {
								debugPanelMod.DebugPanel();
								return d;
							}),
						);
						disposes.push(
							createRoot((d) => {
								debugConsoleMod.DebugConsoleHeaderActions();
								debugConsoleMod.DebugConsole();
								return d;
							}),
						);
						for (const scope of ["user", "workspace", "folder"] as const) {
							disposes.push(
								createRoot((d) => {
									debugSettingsMod.DebugSettingsSection({
										scope,
										layers,
										visibleKeys: allDebugKeys,
										onSaveUser: async () => true,
										onSwitchToUser: () => {},
									});
									return d;
								}),
							);
						}
						flush();

						// Exercise reactive subtab transitions inside mounted DebugConsole
						for (const tab of ["result", "sql", "diff", "console"] as const) {
							debugStoreMod.setDebug((s) => {
								s.consoleTab = tab;
							});
							flush();
						}

						// C2-D6: Switch from ws1 ([dirA, dirB]) to ws2 ([dirA, dirC]) sharing the SAME Primary dirA!
						const ws2: Workspace = {
							root: dirA,
							name: "ws2",
							id: ws2File,
							workspaceFile: ws2File,
							folders: [
								{ path: dirA, name: "Bench App", primary: true },
								{ path: dirC, name: "Extra" },
							],
						};
						stateMod.setState((s) => {
							s.workspace = ws2;
						});
						debugStoreMod.syncDebugWorkspace(stateMod.canonical(ws2File), dirA, false, ws2File);
						flush();
					} finally {
						for (const d of disposes) d();
					}
				});

				await until(() => snapshot(debugStoreMod.debug).watches.includes("ws2Watch"));
				// Confirm ws2 hydration completed cleanly after shared-Primary switch
				expect(snapshot(debugStoreMod.debug).watches).toEqual(["ws2Watch"]);
				expect(snapshot(debugStoreMod.debug).recentParams[`${stateMod.canonical(scriptA)}::`]?.[0]?.value).toBe("EQ-02");
				// Zero Solid 2.0.3 STRICT_READ_UNTRACKED or TDZ warnings across all mounted components & transitions!
				expect(warnings.filter((w) => w.includes("STRICT_READ_UNTRACKED") || w.includes("ReferenceError"))).toEqual([]);
			},
		);
	});

	describe("The breakpoints of the open scripts", () => {
		type Script = {
			model: any;
			/** The breakpoints as they are drawn beside the lines: the line's number, its words, and the kind. */
			marks(): unknown[];
			/** Where the store has them. */
			stored(): unknown[];
			/** Another program writes the file. */
			elsewhere(text: string): void;
			/** Something is typed: a step of its own. */
			type(at: [number, number, number, number], text: string): void;
		};
		const asScript = (path: string, model: any): Script => {
			const sorted = (all: [number, ...unknown[]][]) => all.sort((a, b) => a[0] - b[0]);
			return {
				model,
				marks: () =>
					sorted(
						model
							.getAllMarginDecorations()
							.filter((each: any) => each.options.glyphMarginClassName)
							.map((each: any) => [each.range.startLineNumber, model.getLineContent(each.range.startLineNumber).trim(), each.options.glyphMarginClassName.replace("debug-bp-glyph", "").trim()]),
					),
				stored: () => {
					debugMarksMod.flushActiveDebugMarks();
					flush();
					return sorted(snapshot(debugStoreMod.debug).breakpoints.filter((bp) => stateMod.canonical(bp.path) === path).map((bp) => [bp.line, bp.id]));
				},
				elsewhere: (next) => writeAnew(model, next, []),
				type: ([startLineNumber, startColumn, endLineNumber, endColumn], next) => {
					model.pushStackElement();
					model.pushEditOperations([], [{ range: { startLineNumber, startColumn, endLineNumber, endColumn }, text: next }], () => null);
					model.pushStackElement();
				},
			};
		};
		/** Opens scripts in the editor's own text models, with one editor on the first of them. */
		async function withScripts(name: string, texts: Record<string, string>, run: (open: Record<string, Script>, setBreakpoints: (all: any[]) => void, exec: () => any[], make: Awaited<ReturnType<typeof realModels>>) => Promise<void> | void) {
			const make = await realModels();
			const root = join(tmpBase, name);
			await withMockBackendWs(
				(method, args) => {
					if (method === "debugPersistedLoad") return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
					if (method === "debugPersistedSave") return;
					if (method === "debugSetBreakpoints") return args[1];
					if (method === "write") return { mtime: 2, encoding: "utf-8" };
					return null;
				},
				async () => {
					stateMod.setState((s) => {
						s.workspace = { root, name, id: root, folders: [{ path: root, name, primary: true }] };
					});
					debugStoreMod.syncDebugWorkspace(stateMod.canonical(root), root);
					await Bun.sleep(15);
					const open: Record<string, Script> = {};
					const models: any[] = [];
					let exec: any[] = [];
					const nothing = () => ({ dispose() {} });
					const editor: any = {
						createDecorationsCollection: () => ({ set: (next: any[]) => (exec = next), clear: () => (exec = []) }),
						getModel: () => models[0],
						onDidChangeModel: nothing,
						onDidChangeModelLanguage: nothing,
						onMouseDown: nothing,
						onContextMenu: nothing,
					};
					const [active] = createSignal<string | null>(join(root, Object.keys(texts)[0]!));
					const warnings: string[] = [];
					const end = keepWarnings(warnings);
					try {
						for (const [file, text] of Object.entries(texts)) {
							const path = stateMod.canonical(join(root, file));
							const model = make(text, "ssl", MockUri.file(path));
							models.push(model);
							stateMod.documents.set(path, { path, model, savedVersion: model.getAlternativeVersionId(), savedText: text, mtime: 1 } as any);
							open[file] = asScript(path, model);
						}
						const dispose = createRoot((d) => {
							debugMarksMod.useDebugMarks(editor, active);
							return d;
						});
						// The first editor is long there when these are opened.
						for (const model of models) for (const told of createdModels) told(model);
						await Promise.resolve();
						try {
							await run(
								open,
								(all) => {
									debugStoreMod.setDebug((s) => {
										s.breakpoints = all.map((bp) => ({ enabled: true, ...bp, path: join(root, bp.path) }));
									});
									flush();
								},
								() => exec,
								make,
							);
						} finally {
							dispose();
							for (const model of models) {
								stateMod.documents.delete(stateMod.canonical(model.uri.fsPath));
								if (!model.isDisposed()) model.dispose();
							}
						}
					} finally {
						end();
					}
					expect(warnings.filter((w) => w.includes("STRICT_READ_UNTRACKED"))).toEqual([]);
				},
			);
		}
		const swapped = { was: ":PROCEDURE One;\nnSum := 1;\n:ENDPROC;\n\n:PROCEDURE Two;\nnLots := 2;\n:ENDPROC;\n", now: ":PROCEDURE Two;\nnLots := 2;\n:ENDPROC;\n\n:PROCEDURE One;\nnSum := 1;\n:ENDPROC;\n" };

		test("[REQ-14] [REQ-15] [C2-D5] are drawn beside their lines, go along when lines come in above, and stay where they are when all of the text is written over", async () => {
			await withScripts("c2-marks", { "Script.ssl": "line1\nline2\nline3\nline4\nline5\n" }, ({ "Script.ssl": script }, setBreakpoints, exec) => {
				setBreakpoints([
					{ id: "bp_norm", path: "Script.ssl", line: 2 },
					{ id: "bp_cond", path: "Script.ssl", line: 3, condition: "a > 1" },
					{ id: "bp_log", path: "Script.ssl", line: 4, logMessage: "hit" },
					{ id: "bp_dis", path: "Script.ssl", line: 5, enabled: false },
				]);
				debugStoreMod.setDebug((s) => {
					const path = snapshot(s).breakpoints[0]!.path;
					s.session = { sessionId: "dbg_m1", phase: "paused", backend: "dap-stdio", targetPath: path, targetKind: "script", frames: [{ id: 1, name: "Main", path, line: 3 }] };
				});
				flush();
				expect(script!.marks()).toEqual([[2, "line2", ""], [3, "line3", "conditional"], [4, "line4", "logpoint"], [5, "line5", "disabled"]]);
				expect(exec().map((each) => [each.range.startLineNumber, each.options.className])).toEqual([[3, "debug-exec-line"]]);

				script!.type([1, 1, 1, 1], "insA\ninsB\n");
				expect(script!.marks()).toEqual([[4, "line2", ""], [5, "line3", "conditional"], [6, "line4", "logpoint"], [7, "line5", "disabled"]]);
				expect(script!.stored()).toEqual([[4, "bp_norm"], [5, "bp_cond"], [6, "bp_log"], [7, "bp_dis"]]);

				// As a formatter may give it: every line is written again, and all the marks would fall on the first.
				script!.type([1, 1, 8, 1], "INSA\nINSB\nLINE1\nLINE2\nLINE3\nLINE4\nLINE5\n");
				expect(script!.marks()).toEqual([[4, "LINE2", ""], [5, "LINE3", "conditional"], [6, "LINE4", "logpoint"], [7, "LINE5", "disabled"]]);
				expect(script!.stored()).toEqual([[4, "bp_norm"], [5, "bp_cond"], [6, "bp_log"], [7, "bp_dis"]]);
				script!.model.undo();
				expect(script!.marks()).toEqual([[4, "line2", ""], [5, "line3", "conditional"], [6, "line4", "logpoint"], [7, "line5", "disabled"]]);

				// Another program moves "line2" to the end, puts an `:IF` around "line3" and "line4", and takes "line5" out:
				// each goes with its line, and that of the one that is gone stays there.
				script!.elsewhere("insA\ninsB\nline1\n:IF x;\n\tline3\n\tline4\n:ENDIF;\nline2\n");
				expect(script!.stored()).toEqual([[5, "bp_cond"], [6, "bp_log"], [7, "bp_dis"], [8, "bp_norm"]]);

				// One alone does not go to the first line either when everything is written over.
				setBreakpoints([{ id: "only", path: "Script.ssl", line: 3 }]);
				script!.type([1, 1, script!.model.getLineCount(), 1], "a;\nb;\nc;\nd;\n");
				expect([script!.marks(), script!.stored()]).toEqual([[[3, "c;", ""]], [[3, "only"]]]);
			});
		});

		test("[REQ-14] go with their lines too when git or the agent writes a script that is behind another tab", async () => {
			await withScripts("behind", { "Front.ssl": "a;\n", "Behind.ssl": "/* One;\n/* Two;\nx := 1;\ny := 2;\n" }, ({ "Front.ssl": front, "Behind.ssl": behind }, setBreakpoints) => {
				setBreakpoints([{ id: "front", path: "Front.ssl", line: 1 }, { id: "x", path: "Behind.ssl", line: 3 }, { id: "y", path: "Behind.ssl", line: 4 }]);
				behind!.elsewhere("x := 1;\n:IF x > 0;\n\ty := 2;\n:ENDIF;\n");
				expect(behind!.stored()).toEqual([[1, "x"], [3, "y"]]);
				expect(behind!.marks()).toEqual([[1, "x := 1;", ""], [3, "y := 2;", ""]]);
				// And what is replaced in all the files at once.
				behind!.type([1, 1, 1, 1], "z := 0;\n");
				expect(behind!.stored()).toEqual([[2, "x"], [4, "y"]]);
				expect(front!.stored()).toEqual([[1, "front"]]);
			});
		});

		test("[REQ-14] are back at their lines when Undo takes back what another program moved, and go along again with Redo", async () => {
			await withScripts("undone", { "Swap.ssl": swapped.was }, ({ "Swap.ssl": script }, setBreakpoints) => {
				setBreakpoints([{ id: "one", path: "Swap.ssl", line: 2 }, { id: "two", path: "Swap.ssl", line: 6 }]);
				script!.elsewhere(swapped.now);
				expect(script!.stored()).toEqual([[2, "two"], [6, "one"]]);
				for (let times = 0; times < 2; times++) {
					script!.model.undo();
					expect(script!.model.getValue()).toBe(swapped.was);
					expect(script!.stored()).toEqual([[2, "one"], [6, "two"]]);
					script!.model.redo();
					expect(script!.model.getValue()).toBe(swapped.now);
					expect(script!.stored()).toEqual([[2, "two"], [6, "one"]]);
				}
				expect(script!.marks()).toEqual([[2, "nLots := 2;", ""], [6, "nSum := 1;", ""]]);
				// One that is set after such a change goes along with its line when that is undone.
				script!.elsewhere(`/* First;\n${swapped.now}`);
				setBreakpoints([{ id: "one", path: "Swap.ssl", line: 7 }, { id: "two", path: "Swap.ssl", line: 3 }, { id: "new", path: "Swap.ssl", line: 4 }]);
				script!.model.undo();
				expect(script!.stored()).toEqual([[2, "two"], [3, "new"], [6, "one"]]);
			});
		});

		test("[REQ-14] go with a line that is deleted, and come back with it by Undo, as they were", async () => {
			await withScripts("deleted", { "Cut.ssl": "a;\nb;\nc;\nd;\n" }, ({ "Cut.ssl": script }, setBreakpoints) => {
				setBreakpoints([{ id: "b", path: "Cut.ssl", line: 2, condition: "n > 3" }, { id: "c", path: "Cut.ssl", line: 3 }, { id: "d", path: "Cut.ssl", line: 4 }]);
				script!.type([2, 1, 3, 1], "");
				expect(script!.marks()).toEqual([[2, "c;", ""], [3, "d;", ""]]);
				expect(script!.stored()).toEqual([[2, "c"], [3, "d"]]);
				script!.model.undo();
				expect(script!.marks()).toEqual([[2, "b;", "conditional"], [3, "c;", ""], [4, "d;", ""]]);
				expect(script!.stored()).toEqual([[2, "b"], [3, "c"], [4, "d"]]);
				expect(snapshot(debugStoreMod.debug).breakpoints[0]!.condition).toBe("n > 3");
				script!.model.redo();
				expect(script!.stored()).toEqual([[2, "c"], [3, "d"]]);
				// Taken away by hand, it does not come back, and nor does it before the store was told of the line.
				setBreakpoints([{ id: "d", path: "Cut.ssl", line: 3 }]);
				script!.type([3, 1, 4, 1], "");
				script!.model.undo();
				expect(script!.stored()).toEqual([[3, "d"]]);
				script!.model.undo();
				expect(script!.stored()).toEqual([[2, "b"], [4, "d"]]);
				// A line that is joined to the one above is not deleted.
				script!.type([3, 3, 4, 1], "");
				expect(script!.stored()).toEqual([[2, "b"], [3, "d"]]);
			});
		});

		test("[REQ-14] go along to another name, with the lines that Undo brings back there, and stay with the first file after Save as", async () => {
			await withScripts("renamed", { "Was.ssl": "a;\nb;\nc;\nd;\n" }, async ({ "Was.ssl": was }, setBreakpoints, _, make) => {
				const path = (file: string) => stateMod.canonical(join(tmpBase, "renamed", file));
				makeModel = (text, language, uri) => {
					const model = make(text, language, uri as any);
					for (const told of createdModels) told(model);
					return model;
				};
				try {
					setBreakpoints([{ id: "b", path: "Was.ssl", line: 2, condition: "n > 3" }, { id: "d", path: "Was.ssl", line: 4 }]);
					// A line that goes before the rename, and one that comes in right before it, of which the store has not heard.
					was!.type([2, 1, 3, 1], "");
					expect(was!.stored()).toEqual([[3, "d"]]);
					was!.type([1, 1, 1, 1], "top;\n");
					stateMod.fileRenamed(path("Was.ssl"), path("Now.ssl"));
					flush();
					const now = asScript(path("Now.ssl"), stateMod.documents.get(path("Now.ssl"))!.model);
					expect([now.stored(), was!.stored(), now.marks()]).toEqual([[[4, "d"]], [], [[4, "d;", ""]]]);
					now.model.undo();
					expect([now.stored(), now.marks()]).toEqual([[[3, "d"]], [[3, "d;", ""]]]);
					now.model.undo();
					expect([now.stored(), now.marks()]).toEqual([[[2, "b"], [4, "d"]], [[2, "b;", "conditional"], [4, "d;", ""]]]);
					// And one that goes after it.
					now.type([4, 1, 5, 1], "");
					expect(now.stored()).toEqual([[2, "b"]]);
					now.model.undo();
					expect(now.stored()).toEqual([[2, "b"], [4, "d"]]);

					// The new file has the steps of the first one after "Save as", and none of its breakpoints.
					now.type([2, 1, 3, 1], "");
					expect(now.stored()).toEqual([[3, "d"]]);
					const copy = asScript(path("Copy.ssl"), makeModel(now.model.getValue(), "ssl", MockUri.file(path("Copy.ssl"))));
					stateMod.documents.set(path("Copy.ssl"), { ...stateMod.documents.get(path("Now.ssl"))!, path: path("Copy.ssl"), model: copy.model });
					expect(carryUndo(now.model, copy.model)).toBe(true);
					await Promise.resolve();
					copy.model.undo();
					expect([copy.model.getValue(), copy.stored(), now.stored()]).toEqual(["a;\nb;\nc;\nd;\n", [], [[3, "d"]]]);
					setBreakpoints([{ id: "c", path: "Copy.ssl", line: 3 }]);
					copy.model.redo();
					expect(copy.stored()).toEqual([[2, "c"]]);
					copy.model.undo();
					expect(copy.stored()).toEqual([[3, "c"]]);
				} finally {
					makeModel = createMockModel;
					for (const file of ["Now.ssl", "Copy.ssl"]) stateMod.documents.get(path(file))?.model.dispose(), stateMod.documents.delete(path(file));
				}
			});
		});

		const lines = ":PROCEDURE A;\n\tx := 1;\n\ty := 2;\n\tz := 3;\n:ENDPROC;\n\n:PROCEDURE B;\n\tw := 4;\n:ENDPROC;\n";

		test("[REQ-14] a line that another program takes out does not cost the next one its breakpoint, and both are back with it", async () => {
			await withScripts("taken-out", { "Out.ssl": lines }, ({ "Out.ssl": script }, setBreakpoints) => {
				setBreakpoints([{ id: "x", path: "Out.ssl", line: 2 }, { id: "y", path: "Out.ssl", line: 3, condition: "y > 1" }, { id: "w", path: "Out.ssl", line: 8 }]);
				const all = [[2, "x := 1;", ""], [3, "y := 2;", "conditional"], [8, "w := 4;", ""]];
				const without = lines.replace("\tx := 1;\n", "");
				script!.elsewhere(without);
				expect([script!.marks(), script!.stored()]).toEqual([[[2, "y := 2;", "conditional"], [7, "w := 4;", ""]], [[2, "y"], [7, "w"]]]);
				// By Undo, and as git writes it when one goes to another branch and back.
				script!.model.undo();
				expect([script!.marks(), script!.stored()]).toEqual([all, [[2, "x"], [3, "y"], [8, "w"]]]);
				for (let times = 0; times < 2; times++) {
					script!.elsewhere(without);
					expect(script!.stored()).toEqual([[2, "y"], [7, "w"]]);
					script!.elsewhere(lines);
					expect([script!.marks(), script!.stored()]).toEqual([all, [[2, "x"], [3, "y"], [8, "w"]]]);
				}
				// A step that moves none of them is known too: Undo of it, and of the one before.
				setBreakpoints([{ id: "x", path: "Out.ssl", line: 2 }]);
				script!.elsewhere(lines.replace("\tz := 3;\n", ""));
				script!.elsewhere(`/* top;\n${lines.replace("\tz := 3;\n", "")}`);
				expect(script!.stored()).toEqual([[3, "x"]]);
				for (const _ of [1, 2]) script!.model.undo();
				expect(script!.stored()).toEqual([[2, "x"]]);
				// Words changed and no line moved, and then git brings that text again, or the one before.
				for (const again of [lines.replace("4", "44"), lines]) {
					script!.elsewhere(lines.replace("4", "44"));
					script!.type([2, 1, 3, 1], "");
					expect(script!.stored()).toEqual([]);
					script!.elsewhere(again);
					expect(script!.stored()).toEqual([[2, "x"]]);
				}
				// Alone, it goes to the next line when its own is taken out by others.
				script!.elsewhere(without);
				expect(script!.stored()).toEqual([[2, "x"]]);
				expect(script!.marks()).toEqual([[2, "y := 2;", ""]]);
			});
		});

		test("[REQ-14] go with their lines when these are moved past each other or sorted, and are never two on one line", async () => {
			await withScripts("moved", { "Move.ssl": lines }, ({ "Move.ssl": script }, setBreakpoints) => {
				const step = (...edits: [number[], string][]) => {
					script!.model.pushStackElement();
					script!.model.pushEditOperations([], edits.map(([[startLineNumber, startColumn, endLineNumber, endColumn], text]) => ({ range: { startLineNumber, startColumn, endLineNumber, endColumn }, text })), () => null);
					script!.model.pushStackElement();
				};
				setBreakpoints([{ id: "x", path: "Move.ssl", line: 2 }, { id: "y", path: "Move.ssl", line: 3 }]);
				// As the editor moves "x" down: the line below is taken out there and put in above it. And up again.
				step([[2, 9, 3, 9], ""], [[2, 1, 2, 1], "\ty := 2;\n"]);
				expect([script!.model.getLineContent(2), script!.marks(), script!.stored()]).toEqual(["\ty := 2;", [[2, "y := 2;", ""], [3, "x := 1;", ""]], [[2, "y"], [3, "x"]]]);
				script!.model.undo();
				expect(script!.stored()).toEqual([[2, "x"], [3, "y"]]);
				step([[2, 1, 4, 9], "\tz := 3;\n\ty := 2;\n\tx := 1;"]);
				expect(script!.stored()).toEqual([[3, "y"], [4, "x"]]);
				script!.model.undo();
				// Both written over by one line: one of them is on it, and Undo brings the other.
				step([[2, 1, 3, 9], "\tq := 0;"]);
				expect(script!.stored()).toEqual([[2, "x"]]);
				script!.model.undo();
				expect(script!.stored()).toEqual([[2, "x"], [3, "y"]]);
				// Joined: it is the line of the first.
				step([[2, 9, 3, 2], " "]);
				expect([script!.model.getLineContent(2), script!.stored()]).toEqual(["\tx := 1; y := 2;", [[2, "x"]]]);
				script!.model.undo();
				expect(script!.stored()).toEqual([[2, "x"], [3, "y"]]);
				// One that comes back is of the same file as before, written the same way.
				expect(new Set(snapshot(debugStoreMod.debug).breakpoints.map((bp) => bp.path)).size).toBe(1);
				// In whatever order they were set.
				setBreakpoints([{ id: "y", path: "Move.ssl", line: 3 }, { id: "x", path: "Move.ssl", line: 2 }]);
				step([[2, 9, 3, 2], " "]);
				expect(script!.stored()).toEqual([[2, "x"]]);
			});
		});

		test("[REQ-14] are at the lines of the file again when what was typed above them is given up with its tab", async () => {
			await withScripts("given-up", { "Closed.ssl": "a;\nb;\n", "Saved.ssl": "a;\nb;\n" }, async (open, setBreakpoints) => {
				setBreakpoints([{ id: "closed", path: "Closed.ssl", line: 2 }, { id: "saved", path: "Saved.ssl", line: 2 }]);
				const paths = Object.values(open).map(({ model }) => stateMod.canonical(model.uri.fsPath));
				for (const { type } of Object.values(open)) type([1, 1, 1, 1], "z;\n");
				expect(Object.values(open).map(({ stored }) => stored())).toEqual([[[3, "closed"]], [[3, "saved"]]]);
				stateMod.documents.get(paths[1]!)!.savedText = "z;\na;\nb;\n";
				stateMod.setState((s) => {
					s.groups = [{ tabs: paths, active: paths[0]! }];
					s.activeGroup = 0;
					s.dirty = { [paths[0]!]: true, [paths[1]!]: false };
				});
				flush();
				for (const path of paths) expect(await stateMod.closeTab(path, 0, { discard: true })).toBe(true);
				flush();
				expect([paths.map((path) => stateMod.documents.has(path)), open["Closed.ssl"]!.stored(), open["Saved.ssl"]!.stored()]).toEqual([[false, false], [[2, "closed"]], [[3, "saved"]]]);
			});
		});

		test("[REQ-14] stay where the lines of the file are when what was typed in it is saved as another one", async () => {
			await withScripts("saved-as", { "Mine.ssl": lines, "Copy.ssl": "a;\n\tw := 4;\n" }, async (open, setBreakpoints) => {
				setBreakpoints([{ id: "w", path: "Mine.ssl", line: 8 }, { id: "theirs", path: "Copy.ssl", line: 2 }]);
				const [mine, copy] = Object.values(open).map(({ model }) => stateMod.canonical(model.uri.fsPath)) as [string, string];
				open["Mine.ssl"]!.type([1, 1, 1, 1], "/* mine;\n");
				expect(open["Mine.ssl"]!.stored()).toEqual([[9, "w"]]);
				stateMod.setState((s) => {
					s.groups = [{ tabs: [mine, copy], active: mine }];
					s.activeGroup = 0;
					s.dirty = { [mine]: true };
				});
				flush();
				askHandler = () => copy;
				chooseHandler = () => "Overwrite";
				expect(await stateMod.save(mine, { as: true, format: false })).toBe(true);
				flush();
				// The open one that was written over has its breakpoint at its line too.
				expect([snapshot(stateMod.state).groups[0]!.tabs, open["Mine.ssl"]!.stored(), open["Copy.ssl"]!.stored()]).toEqual([[copy], [[8, "w"]], [[9, "theirs"]]]);
			});
		});

		test("[REQ-14] come back when a line of the saved text that was deleted is given up, and go to their lines when the file is another one by then", async () => {
			await withScripts("closed-meanwhile", { "Shut.ssl": lines }, async ({ "Shut.ssl": script }, setBreakpoints) => {
				setBreakpoints([{ id: "x", path: "Shut.ssl", line: 2 }, { id: "w", path: "Shut.ssl", line: 8, condition: "w > 1" }]);
				const path = stateMod.canonical(script!.model.uri.fsPath);
				script!.type([1, 1, 1, 1], "/* mine;\n");
				script!.type([3, 1, 4, 1], "");
				expect(script!.stored()).toEqual([[8, "w"]]);
				stateMod.setState((s) => {
					s.groups = [{ tabs: [path], active: path }];
					s.activeGroup = 0;
					s.dirty = { [path]: true };
				});
				flush();
				expect(await stateMod.closeTab(path, 0, { discard: true })).toBe(true);
				flush();
				expect(script!.stored()).toEqual([[2, "x"], [8, "w"]]);
				// Another program puts a line above while it is closed. It is seen when the script is opened.
				const text = `/* theirs;\n${lines}`;
				const model = await realModel(text, { language: "ssl", uri: MockUri.file(path) });
				stateMod.documents.set(path, { path, model, savedVersion: model.getAlternativeVersionId(), savedText: text, mtime: 2 } as any);
				try {
					for (const told of createdModels) told(model);
					await Promise.resolve();
					flush();
					expect(script!.stored()).toEqual([[3, "x"], [9, "w"]]);
				} finally {
					stateMod.documents.delete(path);
					model.dispose();
				}
			});
		});
	});

	test("[REQ-19] [KNOB-15] [C2-D8] commands.ts context-aware active-debug F-keys route while paused and stand down for idle, mouse-opened menus, Terminal, Settings, and user overrides", async () => {
		const root = join(tmpBase, "c2-keys");
		const file = join(root, "Step.ssl");
		const rpcCalls: string[] = [];

		await withMockBackendWs(
			(method) => {
				rpcCalls.push(method);
				if (method === "debugPersistedLoad") return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
				if (method === "debugPersistedSave") return;
				return null;
			},
			async () => {
				const ws: Workspace = { root, name: "keys", id: root, folders: [{ path: root, name: "keys", primary: true }] };
				stateMod.setState((s) => {
					s.workspace = ws;
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(root), root);
				await Bun.sleep(15);

				// Install window keydown handler once and grab the main keydown listener (registered after installRecentTabs)
				const beforeListeners = new Set(windowListeners.get("keydown") ?? []);
				commandsMod.installKeys();
				const addedListeners = [...(windowListeners.get("keydown") ?? [])].filter((fn) => !beforeListeners.has(fn));
				const keyListener = addedListeners.at(-1)!;
				expect(typeof keyListener).toBe("function");

				const editorEl = new FakeElement("textarea");
				editorEl.className = "monaco-editor inputarea";
				const termEl = new FakeElement("div");
				termEl.className = "term-xterm";

				const fireKey = (key: string, opts: { shiftKey?: boolean; target?: FakeElement } = {}) => {
					let prevented = false;
					const ev = {
						key,
						code: key,
						ctrlKey: false,
						metaKey: false,
						altKey: false,
						shiftKey: Boolean(opts.shiftKey),
						isComposing: false,
						keyCode: 0,
						target: opts.target ?? editorEl,
						getModifierState: () => false,
						preventDefault: () => {
							prevented = true;
						},
						stopPropagation: () => {},
					};
					keyListener(ev);
					return prevented;
				};

				// 1. Idle session: F5/F10/F11 MUST NOT fire any debug stepping RPCs (Sublime / Menu Bar keys stay intact)
				rpcCalls.length = 0;
				expect(fireKey("F5")).toBe(false);
				fireKey("F10");
				fireKey("F11");
				fireKey("F5", { shiftKey: true });
				await Bun.sleep(15);
				expect(rpcCalls).toEqual([]);

				// 2. Running session (not paused): stepping keys do NOT fire, while Shift+F5 calls debugStop
				debugStoreMod.setDebug((s) => {
					s.session = {
						sessionId: "dbg_run",
						phase: "running",
						backend: "dap-stdio",
						targetPath: file,
						targetKind: "script",
						frames: [],
					};
				});
				flush();
				rpcCalls.length = 0;
				fireKey("F10");
				fireKey("F11");
				await Bun.sleep(15);
				expect(rpcCalls).toEqual([]);
				expect(fireKey("F5", { shiftKey: true })).toBe(true);
				await Bun.sleep(15);
				expect(rpcCalls).toContain("debugStop");

				// 3. Paused session on Monaco editor: F5/F10/F11/Shift+F11/Shift+F5 route to debug RPCs!
				debugStoreMod.setDebug((s) => {
					s.session = {
						sessionId: "dbg_k1",
						phase: "paused",
						backend: "dap-stdio",
						targetPath: file,
						targetKind: "script",
						frames: [{ id: 1, name: "Main", path: file, line: 1 }],
					};
				});
				flush();
				rpcCalls.length = 0;

				expect(fireKey("F10")).toBe(true);
				expect(fireKey("F11")).toBe(true);
				expect(fireKey("F11", { shiftKey: true })).toBe(true);
				expect(fireKey("F5")).toBe(true);
				expect(fireKey("F5", { shiftKey: true })).toBe(true);
				await until(() => ["debugStepOver", "debugStepInto", "debugStepOut", "debugContinue", "debugStop"].every((call) => rpcCalls.includes(call)));
				expect(rpcCalls).toContain("debugStepOver");
				expect(rpcCalls).toContain("debugStepInto");
				expect(rpcCalls).toContain("debugStepOut");
				expect(rpcCalls).toContain("debugContinue");
				expect(rpcCalls).toContain("debugStop");

				// 4. C2-D8: Mouse-opened top-bar MenuBar dropdown (.menu-pop in DOM while focus stays in editor) MUST block debug F-keys!
				rpcCalls.length = 0;
				const menuPop = new FakeElement("div");
				menuPop.className = "menu-pop";
				docBody.appendChild(menuPop);
				fireKey("F10");
				expect(fireKey("F5")).toBe(false);
				expect(fireKey("F5", { shiftKey: true })).toBe(false);
				await Bun.sleep(15);
				expect(rpcCalls).toEqual([]);
				docBody.removeChild(menuPop);

				// 5. Inside Terminal (.term-xterm): MUST block debug F-keys
				rpcCalls.length = 0;
				fireKey("F10", { target: termEl });
				expect(fireKey("F5", { target: termEl })).toBe(false);
				expect(fireKey("F5", { shiftKey: true, target: termEl })).toBe(false);
				await Bun.sleep(15);
				expect(rpcCalls).toEqual([]);

				// 6. Inside Settings view: MUST block debug F-keys
				rpcCalls.length = 0;
				stateMod.setState((s) => {
					s.centerView = "settings";
				});
				flush();
				fireKey("F10");
				expect(fireKey("F5")).toBe(false);
				await Bun.sleep(15);
				expect(rpcCalls).toEqual([]);
				stateMod.setState((s) => {
					s.centerView = "editors";
				});
				flush();

				// 7. Explicit non-empty user key override on F10: MUST NOT steal F10 for debug-step-over
				rpcCalls.length = 0;
				stateMod.setState((s) => {
					s.settings.keys = { f10: "find" };
				});
				flush();
				fireKey("F10");
				await Bun.sleep(15);
				expect(rpcCalls).not.toContain("debugStepOver");

				// Remove registered listeners so subsequent tests never accumulate handlers
				for (const fn of addedListeners) windowListeners.get("keydown")?.delete(fn);
			},
		);
	});

	test("[REQ-21] [STATE-11] [P2-D2] startWorkspaceHydration canonicalizes Windows-cased recentParams keys and filters out-of-workspace keys", async () => {
		const winRoot = "C:\\Work\\App";
		const winFileUpper = "C:\\Work\\App\\src\\New.ssl";
		const winOutside = "C:\\Other\\Outside.ssl";

		await withMockBackendWs(
			(method) => {
				if (method === "debugPersistedLoad") {
					return {
						breakpoints: [],
						watches: [],
						recentParams: {
							[`${winFileUpper}::Main`]: [{ name: "sUnit", type: "string", value: "EQ-01" }],
							[`${winOutside}::Run`]: [{ name: "sLeak", type: "string", value: "BAD" }],
						},
						selectedFixtures: null,
					};
				}
				if (method === "debugPersistedSave") return;
				return null;
			},
			async () => {
				const ws: Workspace = {
					root: winRoot,
					name: "App",
					id: winRoot,
					folders: [{ path: winRoot, name: "App", primary: true }],
				};
				stateMod.setState((s) => {
					s.workspace = ws;
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(winRoot), winRoot, false, winRoot);
				await until(() => Object.keys(snapshot(debugStoreMod.debug).recentParams).length > 0);

				const hydrated = snapshot(debugStoreMod.debug).recentParams;
				const expectedKey = `${stateMod.canonical(winFileUpper)}::Main`;
				expect(expectedKey).not.toBe(`${winFileUpper}::Main`);
				expect(hydrated[expectedKey]).toEqual([{ name: "sUnit", type: "string", value: "EQ-01" }]);
				expect(Object.keys(hydrated)).toEqual([expectedKey]);
			},
		);
	});
});

describe("Cycle 3 QA Ratchets (C3-D1, C3-D2, C3-D5, C3-D6, C3-D7, C3-D8)", () => {
	test("[CTR-03] [CTR-04] [CTR-13] [ERR-03] [C3-D1] async bridge confirm/auth modals abort on URL swap and slow 401/403 never wipes a newly switched server secret", async () => {
		const wsRoot = join(tmpBase, "c3-d1-ws");
		const scriptPath = join(wsRoot, "Run.ssl");
		const rpcCalls: { method: string; args: unknown[] }[] = [];
		let releaseSlowHealth!: (val: any) => void;
		let releaseSlowLaunch!: (err: Error) => void;
		let healthMode: "normal" | "slow-401" = "normal";
		let launchMode: "normal" | "slow-401" = "normal";

		await withMockBackendWs(
			(method, args) => {
				rpcCalls.push({ method, args });
				if (method === "debugPersistedLoad") return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
				if (method === "debugPersistedSave") return;
				if (method === "debugState") return { sessionId: null, phase: "idle", backend: null, targetPath: null, targetKind: null, frames: [] };
				if (method === "debugHealth") {
					if (healthMode === "slow-401") {
						return new Promise((res) => {
							releaseSlowHealth = res;
						});
					}
					return { ok: true, backend: "starlims-http", production: false, environment: "DEV" };
				}
				if (method === "debugLaunch") {
					if (launchMode === "slow-401") {
						return new Promise((_res, rej) => {
							releaseSlowLaunch = rej;
						});
					}
					return { sessionId: "s1", phase: "stopped", backend: "starlims-http", targetPath: scriptPath, targetKind: "script", frames: [] };
				}
				return null;
			},
			async () => {
				const ws: Workspace = {
					root: wsRoot,
					name: "c3-d1",
					id: wsRoot,
					folders: [{ path: wsRoot, name: "c3-d1", primary: true }],
				};
				stateMod.setState((s) => {
					s.workspace = ws;
					s.settings.debugServerUrl = "https://dev-a.example/bridge";
					s.settings.debugServerAuthMode = "bearer";
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(wsRoot), wsRoot, false, wsRoot);
				await Bun.sleep(15);

				// 1. Mutating debugServerUrl while non-prod confirmation modal is open aborts before credential prompt & RPC
				let askCalled = 0;
				chooseHandler = async () => {
					stateMod.setState((s) => {
						s.settings.debugServerUrl = "https://dev-b.example/bridge";
					});
					return "Confirm Dev Server";
				};
				askHandler = async () => {
					askCalled++;
					return "SECRET_SHOULD_NOT_BE_ASKED";
				};
				rpcCalls.length = 0;
				const okAfterConfirmSwap = await debugStoreMod.launchDebug({
					path: scriptPath,
					targetKind: "script",
					backend: "starlims-http",
					parameters: [],
				});
				expect(okAfterConfirmSwap).toBe(false);
				expect(askCalled).toBe(0);
				expect(rpcCalls.some((c) => c.method === "debugLaunch")).toBe(false);
				expect(debugStoreMod.hasSessionAuthSecret()).toBe(false);

				// 2. Mutating debugServerUrl while secret prompt is open aborts launchDebug & testDebugHealth without caching or sending
				stateMod.setState((s) => {
					s.settings.debugServerUrl = "http://127.0.0.1:8781";
					s.settings.debugServerAuthMode = "bearer";
				});
				const seenAskOpts: any[] = [];
				askHandler = async (_prompt, _initial, opts) => {
					seenAskOpts.push(opts);
					stateMod.setState((s) => {
						s.settings.debugServerUrl = "http://127.0.0.1:8782";
					});
					return "SECRET_FOR_8781";
				};
				rpcCalls.length = 0;
				const okAfterAskSwap = await debugStoreMod.launchDebug({
					path: scriptPath,
					targetKind: "script",
					backend: "starlims-http",
					parameters: [],
				});
				expect(okAfterAskSwap).toBe(false);
				expect(seenAskOpts.at(-1)?.secret).toBe(true);
				expect(rpcCalls.some((c) => c.method === "debugLaunch")).toBe(false);
				expect(debugStoreMod.hasSessionAuthSecret()).toBe(false);

				stateMod.setState((s) => {
					s.settings.debugServerUrl = "http://127.0.0.1:8783";
				});
				askHandler = async (_prompt, _initial, opts) => {
					seenAskOpts.push(opts);
					stateMod.setState((s) => {
						s.settings.debugServerUrl = "http://127.0.0.1:8784";
					});
					return "SECRET_FOR_8783";
				};
				rpcCalls.length = 0;
				const healthSwap = await debugStoreMod.testDebugHealth("starlims-http");
				expect(healthSwap).toBeNull();
				expect(seenAskOpts.at(-1)?.secret).toBe(true);
				expect(rpcCalls.some((c) => c.method === "debugHealth")).toBe(false);
				expect(debugStoreMod.hasSessionAuthSecret()).toBe(false);

				// 3. Slow 401 from Server A resolving AFTER switching to Server B with a valid secret preserves Server B's secret
				stateMod.setState((s) => {
					s.settings.debugServerUrl = "http://127.0.0.1:8791";
					s.settings.debugServerAuthMode = "bearer";
				});
				debugStoreMod.setSessionAuthSecret("SECRET_A", "http://127.0.0.1:8791", "bearer");
				healthMode = "slow-401";
				const pendingHealthA = debugStoreMod.testDebugHealth("starlims-http");
				await Bun.sleep(10);
				// Switch to Server B and cache Server B's token while Server A's health request is still in flight
				stateMod.setState((s) => {
					s.settings.debugServerUrl = "http://127.0.0.1:8792";
				});
				debugStoreMod.setSessionAuthSecret("SECRET_B", "http://127.0.0.1:8792", "bearer");
				expect(debugStoreMod.hasSessionAuthSecret()).toBe(true);
				releaseSlowHealth({ ok: false, backend: "starlims-http", message: "Bridge /health returned HTTP 401: bad token" });
				expect(await pendingHealthA).toBeNull();
				expect(debugStoreMod.hasSessionAuthSecret()).toBe(true);
				expect(snapshot(debugStoreMod.debug).health).toBeNull();

				// 4. Slow 401 rejection from launchDebug on Server A also preserves Server B's freshly cached secret
				stateMod.setState((s) => {
					s.settings.debugServerUrl = "http://127.0.0.1:8793";
				});
				debugStoreMod.setSessionAuthSecret("SECRET_A2", "http://127.0.0.1:8793", "bearer");
				launchMode = "slow-401";
				const pendingLaunchA = debugStoreMod.launchDebug({
					path: scriptPath,
					targetKind: "script",
					backend: "starlims-http",
					parameters: [],
				});
				await Bun.sleep(15);
				stateMod.setState((s) => {
					s.settings.debugServerUrl = "http://127.0.0.1:8794";
				});
				debugStoreMod.setSessionAuthSecret("SECRET_B2", "http://127.0.0.1:8794", "bearer");
				releaseSlowLaunch(new Error("Bridge /run-script returned HTTP 401 Unauthorized"));
				expect(await pendingLaunchA).toBe(false);
				expect(debugStoreMod.hasSessionAuthSecret()).toBe(true);
			},
		);
	});

	test("[STATE-11] [REQ-14] [REQ-16] [REQ-24] [C3-D2] stale Remove All Breakpoints, Add Watch, Target Picker, and Edit Condition modals abort across workspace switch, close, and same-Primary reset", async () => {
		const dirA = join(tmpBase, "c3-d2-a");
		const dirB = join(tmpBase, "c3-d2-b");
		const dirC = join(tmpBase, "c3-d2-c");
		const fileA = join(dirA, "Alpha.ssl");
		const fileB = join(dirB, "Beta.ssl");
		const persistedSaves: any[] = [];

		await withMockBackendWs(
			(method, args) => {
				if (method === "debugPersistedLoad") return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
				if (method === "debugPersistedSave") {
					persistedSaves.push(args);
					return;
				}
				if (method === "debugSetBreakpoints") return args[1];
				if (method === "debugState") return { sessionId: null, phase: "idle", backend: null, targetPath: null, targetKind: null, frames: [] };
				if (method === "read") return { text: ":RETURN 1;\n", binary: false, mtime: 1 };
				return null;
			},
			async () => {
				const wsAB: Workspace = {
					root: dirA,
					name: "A (Workspace)",
					id: dirA,
					folders: [
						{ path: dirA, name: "A", primary: true },
						{ path: dirB, name: "B" },
					],
				};
				const wsB: Workspace = {
					root: dirB,
					name: "B",
					id: dirB,
					folders: [{ path: dirB, name: "B", primary: true }],
				};
				const wsAC: Workspace = {
					root: dirA,
					name: "A (Workspace)",
					id: dirA,
					folders: [
						{ path: dirA, name: "A", primary: true },
						{ path: dirC, name: "C" },
					],
				};

				// 1. confirmClearAllBreakpoints across WS A -> WS B switch must NOT wipe WS B's breakpoints
				stateMod.setState((s) => {
					s.workspace = wsAB;
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(dirA), dirA, false, dirA);
				await Bun.sleep(15);
				await debugStoreMod.toggleBreakpoint(fileA, 3);
				expect(snapshot(debugStoreMod.debug).breakpoints).toHaveLength(1);

				let releaseConfirm!: (v: string | null) => void;
				chooseHandler = () =>
					new Promise<string | null>((res) => {
						releaseConfirm = res;
					});
				const pendingClearSwitch = debugStoreMod.confirmClearAllBreakpoints();
				await Bun.sleep(5);

				// Switch to Workspace B and set a breakpoint in B while the confirmation modal is open
				stateMod.setState((s) => {
					s.workspace = wsB;
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(dirB), dirB, false, dirB);
				await Bun.sleep(15);
				await debugStoreMod.toggleBreakpoint(fileB, 7);
				persistedSaves.length = 0;

				// Clicking "Remove All" on the stale Workspace A modal must abort cleanly!
				releaseConfirm("Remove All");
				expect(await pendingClearSwitch).toBe(false);
				expect(snapshot(debugStoreMod.debug).breakpoints.map((b) => [b.path, b.line])).toEqual([[fileB, 7]]);
				expect(persistedSaves).toHaveLength(0);

				// 2. confirmClearAllBreakpoints across same-Primary reset [A, B] -> [A, C] must NOT wipe reset workspace's breakpoints
				stateMod.setState((s) => {
					s.workspace = wsAB;
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(dirA), dirA, true, dirA);
				await Bun.sleep(15);
				await debugStoreMod.toggleBreakpoint(fileA, 4);
				let releaseSamePrimaryConfirm!: (v: string | null) => void;
				chooseHandler = () =>
					new Promise<string | null>((res) => {
						releaseSamePrimaryConfirm = res;
					});
				const pendingClearReset = debugStoreMod.confirmClearAllBreakpoints();
				await Bun.sleep(5);
				stateMod.setState((s) => {
					s.workspace = wsAC;
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(dirA), dirA, true, dirA);
				await Bun.sleep(15);
				await debugStoreMod.toggleBreakpoint(fileA, 9);
				persistedSaves.length = 0;
				releaseSamePrimaryConfirm("Remove All");
				expect(await pendingClearReset).toBe(false);
				expect(snapshot(debugStoreMod.debug).breakpoints.map((b) => b.line)).toEqual([9]);
				expect(persistedSaves).toHaveLength(0);

				// 3. promptAddWatch across close-to-Welcome must NOT inject a stale watch when workspace is null
				let releaseWatch!: (v: string | null) => void;
				askHandler = () =>
					new Promise<string | null>((res) => {
						releaseWatch = res;
					});
				const pendingWatch = debugStoreMod.promptAddWatch();
				await Bun.sleep(5);
				stateMod.setState((s) => {
					s.workspace = null;
				});
				debugStoreMod.syncDebugWorkspace(null, null);
				releaseWatch("sStaleWatch");
				expect(await pendingWatch).toBe(false);
				expect(snapshot(debugStoreMod.debug).watches).toEqual([]);

				// 4. pickDebugTargetFile across same-Primary reset [A, B] -> [A, C] must NOT pin a stale file
				stateMod.setState((s) => {
					s.workspace = wsAB;
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(dirA), dirA, true, dirA);
				await Bun.sleep(15);
				let releaseBrowse!: (v: { path: string } | null) => void;
				browseHandler = () =>
					new Promise<{ path: string } | null>((res) => {
						releaseBrowse = res;
					});
				const pendingPick = debugPanelMod.pickDebugTargetFile();
				await Bun.sleep(5);
				// Trigger same-Primary full reset while target browser is open
				stateMod.setState((s) => {
					s.workspace = wsAC;
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(dirA), dirA, true, dirA);
				await Bun.sleep(15);
				releaseBrowse({ path: fileA });
				expect(await pendingPick).toBe(false);
				expect(snapshot(debugStoreMod.debug).pinnedTarget).toBeNull();

				// 5. editBreakpointDetails across same-Primary reset must NOT mutate breakpoints in reset workspace
				let releaseCond!: (v: string | null) => void;
				askHandler = () =>
					new Promise<string | null>((res) => {
						releaseCond = res;
					});
				const pendingCond = debugStoreMod.editBreakpointDetails(fileA, 5, "condition");
				await Bun.sleep(5);
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(dirA), dirA, true, dirA);
				await Bun.sleep(15);
				releaseCond("n > 10");
				await pendingCond;
				expect(snapshot(debugStoreMod.debug).breakpoints).toEqual([]);

				// 6. Gutter context menu choice after same-Primary reset must abort cleanly (C3-D2)
				await debugStoreMod.toggleBreakpoint(fileA, 6);
				const bpBefore = snapshot(debugStoreMod.debug).breakpoints[0]!;
				const startWsEpoch = stateMod.workspaceResetEpoch();
				const startDbgEpoch = debugStoreMod.debugWorkspaceEpoch();
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(dirA), dirA, true, dirA);
				await Bun.sleep(15);
				await debugStoreMod.toggleBreakpoint(fileA, 6);
				const applied = debugMarksMod.applyGutterBreakpointChoice({
					choice: "remove",
					path: fileA,
					line: 6,
					existingId: bpBefore.id,
					startWsKey: dirA,
					startWsEpoch,
					startDbgEpoch,
				});
				expect(applied).toBe(false);
				expect(snapshot(debugStoreMod.debug).breakpoints.map((b) => b.line)).toEqual([6]);
			},
		);
	});

	test("[STATE-11] [REQ-16] [REQ-17] [REQ-24] [C3-D5] createDebugParamsController resets locallyEditedKeys on same-Primary reset and rollback clears watchResults", async () => {
		const dirA = join(tmpBase, "c3-d5-a");
		const dirB = join(tmpBase, "c3-d5-b");
		const dirC = join(tmpBase, "c3-d5-c");
		const scriptA = join(dirA, "Check.ssl");
		let phase: "ab" | "ac" = "ab";

		await withMockBackendWs(
			(method) => {
				if (method === "debugPersistedLoad") {
					return {
						breakpoints: [],
						watches: [],
						recentParams: {
							[`${stateMod.canonical(scriptA)}::`]: [
								{ name: "sUnit", type: "string", value: phase === "ab" ? "EQ-AB" : "EQ-AC" },
							],
						},
						selectedFixtures: null,
					};
				}
				if (method === "debugPersistedSave") return;
				if (method === "debugState") return { sessionId: null, phase: "idle", backend: null, targetPath: null, targetKind: null, frames: [] };
				return null;
			},
			async () => {
				const wsAB: Workspace = {
					root: dirA,
					name: "A (Workspace)",
					id: dirA,
					folders: [
						{ path: dirA, name: "A", primary: true },
						{ path: dirB, name: "B" },
					],
				};
				const wsAC: Workspace = {
					root: dirA,
					name: "A (Workspace)",
					id: dirA,
					folders: [
						{ path: dirA, name: "A", primary: true },
						{ path: dirC, name: "C" },
					],
				};
				stateMod.setState((s) => {
					s.workspace = wsAB;
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(dirA), dirA, true, dirA);
				await Bun.sleep(20);

				let ctrl!: ReturnType<typeof debugPanelMod.createDebugParamsController>;
				const dispose = createRoot((d) => {
					ctrl = debugPanelMod.createDebugParamsController({
						wsKey: () => stateMod.state.workspace?.id ?? stateMod.state.workspace?.root ?? "",
						targetPath: () => scriptA,
						isTargetOpenInTabs: () => true,
						symbolsReady: () => true,
						targetParamKey: () => `${stateMod.canonical(scriptA)}::`,
						procedures: () => [],
						topLevelParams: () => ["sUnit"],
						closedPinnedSql: () => null,
						docEditTick: () => 0,
					});
					return d;
				});
				try {
					flush();
					expect(ctrl.params().map((p) => [p.name, p.value])).toEqual([["sUnit", "EQ-AB"]]);

					// User edits sUnit locally in [A, B], marking key in locallyEditedKeys
					ctrl.updateParamById(ctrl.params()[0]!.id, { value: "USER_EDIT_AB" });
					flush();
					expect(ctrl.params()[0]!.value).toBe("USER_EDIT_AB");

					// Perform same-Primary full reset [A, B] -> [A, C] (wsKey stays dirA!)
					phase = "ac";
					stateMod.setState((s) => {
						s.workspace = wsAC;
					});
					debugStoreMod.syncDebugWorkspace(stateMod.canonical(dirA), dirA, true, dirA);
					flush();
					await until(() => {
						flush();
						return ctrl.params()[0]?.value === "EQ-AC";
					});

					// Parameter form MUST drop stale locallyEditedKeys and hydrate cleanly to EQ-AC!
					expect(ctrl.params().map((p) => [p.name, p.value])).toEqual([["sUnit", "EQ-AC"]]);
				} finally {
					dispose();
				}

				// 2. syncDebugWorkspace(..., "rollback") must clear stale watchResults from the rolled-back session
				debugStoreMod.setDebug((s) => {
					s.watchResults = { sUnit: { value: '"EQ-AC"', type: "string" } };
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(dirA), dirA, "rollback", dirA);
				expect(snapshot(debugStoreMod.debug).watchResults).toEqual({});
			},
		);
	});

	test("[REQ-21] [CTR-08] [C3-D6] pathChanges.renamed serializes breakpoint clear before set and pathChanges.gone prunes all view debug state", async () => {
		const wsRoot = join(tmpBase, "c3-d6-view");
		const oldFile = join(wsRoot, "old.ssl");
		const newFile = join(wsRoot, "OldRenamed.ssl");
		const oldFix = join(wsRoot, "schema", "database", "old.sql");
		const newFix = join(wsRoot, "schema", "database", "OldRenamed.sql");
		const bpEventsOrder: string[] = [];
		let releaseClear!: () => void;

		await withMockBackendWs(
			(method, args) => {
				if (method === "debugPersistedLoad") return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
				if (method === "debugPersistedSave") return;
				if (method === "debugState") return { sessionId: null, phase: "idle", backend: null, targetPath: null, targetKind: null, frames: [] };
				if (method === "debugSetBreakpoints") {
					const [p, list] = args as [string, any[]];
					bpEventsOrder.push(`start:${p}:${list.length}`);
					if (p === oldFile && list.length === 0) {
						return new Promise((res) => {
							releaseClear = () => {
								bpEventsOrder.push(`end:${p}:0`);
								res([]);
							};
						});
					}
					bpEventsOrder.push(`end:${p}:${list.length}`);
					return list;
				}
				return null;
			},
			async () => {
				const ws: Workspace = {
					root: wsRoot,
					name: "c3-d6-view",
					id: wsRoot,
					folders: [{ path: wsRoot, name: "c3-d6-view", primary: true }],
				};
				stateMod.setState((s) => {
					s.workspace = ws;
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(wsRoot), wsRoot, false, wsRoot);
				// What was kept is read and sent first: sent later, it would stand between the two that are asked about.
				await Bun.sleep(process.platform === "win32" ? 400 : 60);

				await debugStoreMod.toggleBreakpoint(oldFile, 6);
				debugStoreMod.saveRecentParams(`${stateMod.canonical(oldFile)}::Main`, [{ name: "n", type: "number", value: "1" }], true);
				debugStoreMod.setSelectedFixtures([oldFix]);
				debugStoreMod.setCachedDebugSymbols(stateMod.canonical(oldFile), [{ name: "Main" }]);
				debugStoreMod.setDebug((s) => {
					s.pinnedTarget = oldFile;
					s.selectedProcedure = "Main";
					s.selectedProcedurePath = stateMod.canonical(oldFile);
				});
				bpEventsOrder.length = 0;

				// Trigger view pathChanges.renamed for oldFile -> newFile and oldFix -> newFix
				const oldCanon = stateMod.canonical(oldFile);
				const oldFixCanon = stateMod.canonical(oldFix);
				for (const fn of stateMod.pathChanges.renamed) {
					fn((p) => (p === oldCanon ? newFile : p === oldFixCanon ? newFix : p));
				}
				for (let i = 0; i < 500 && bpEventsOrder.length < 1; i++) await Bun.sleep(10);
				await Bun.sleep(20);

				// Old clear MUST start first, and new set MUST wait until old clear settles!
				expect(bpEventsOrder).toEqual([`start:${oldFile}:0`]);
				releaseClear();
				for (let i = 0; i < 500 && bpEventsOrder.length < 4; i++) await Bun.sleep(10);
				expect(bpEventsOrder).toEqual([
					`start:${oldFile}:0`,
					`end:${oldFile}:0`,
					`start:${newFile}:1`,
					`end:${newFile}:1`,
				]);

				const afterRename = snapshot(debugStoreMod.debug);
				expect(afterRename.breakpoints.map((b) => [b.path, b.line])).toEqual([[newFile, 6]]);
				expect(Object.keys(afterRename.recentParams)).toEqual([`${stateMod.canonical(newFile)}::Main`]);
				expect(afterRename.selectedFixtures).toEqual([newFix]);
				expect(afterRename.pinnedTarget).toBe(newFile);
				expect(afterRename.selectedProcedurePath).toBe(stateMod.canonical(newFile));
				expect(debugStoreMod.getCachedDebugSymbols(stateMod.canonical(newFile))).toEqual([{ name: "Main" }]);

				// Trigger pathChanges.gone for newFile and newFix -> all references pruned cleanly
				const newCanon = stateMod.canonical(newFile);
				const newFixCanon = stateMod.canonical(newFix);
				bpEventsOrder.length = 0;
				for (const fn of stateMod.pathChanges.gone) {
					fn((p) => p === newCanon || p === newFixCanon);
				}
				for (let i = 0; i < 500 && !bpEventsOrder.includes(`start:${newFile}:0`); i++) await Bun.sleep(10);
				const afterGone = snapshot(debugStoreMod.debug);
				expect(afterGone.breakpoints).toEqual([]);
				expect(afterGone.recentParams).toEqual({});
				expect(afterGone.selectedFixtures).toEqual([]);
				expect(afterGone.pinnedTarget).toBeNull();
				expect(afterGone.selectedProcedure).toBe("");
				expect(afterGone.selectedProcedurePath).toBeNull();
				expect(debugStoreMod.getCachedDebugSymbols(newCanon)).toBeUndefined();
				expect(bpEventsOrder).toContain(`start:${newFile}:0`);
			},
		);
	});

	test("[STATE-12] [STATE-10] [C3-D7] second-tab hydration does not clobber live DAP breakpoints, idle clears acceptedSessionId, and web.ts cancels in-flight local-sql when last tab closes", async () => {
		const wsRoot = join(tmpBase, "c3-d7-view");
		const fileA = join(wsRoot, "Run.ssl");
		let setBpCalls = 0;
		let backendLiveState: any = {
			sessionId: "dap_live_1",
			phase: "paused",
			backend: "dap-stdio",
			targetPath: fileA,
			targetKind: "script",
			frames: [{ id: 1, name: "Main", path: fileA, line: 12 }],
		};

		await withMockBackendWs(
			(method) => {
				if (method === "debugPersistedLoad") {
					return {
						breakpoints: [{ id: "bp-sql-5", path: fileA, line: 5, enabled: true }],
						watches: [],
						recentParams: {},
						selectedFixtures: null,
					};
				}
				if (method === "debugState") return backendLiveState;
				if (method === "debugSetBreakpoints") {
					setBpCalls++;
					return [];
				}
				if (method === "debugScopes") return [];
				if (method === "read") return { text: ":RETURN 1;\n".repeat(15), binary: false, mtime: 1 };
				return null;
			},
			async ({ push }) => {
				const ws: Workspace = {
					root: wsRoot,
					name: "c3-d7",
					id: wsRoot,
					folders: [{ path: wsRoot, name: "c3-d7", primary: true }],
				};
				stateMod.setState((s) => {
					s.workspace = ws;
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(wsRoot), wsRoot, false, wsRoot);
				await debugStoreMod.hydrateActiveDebugSession();
				await Bun.sleep(25);

				// Tab 2 adopted live session WITHOUT clobbering live DAP breakpoints via debugSetBreakpoints!
				expect(snapshot(debugStoreMod.debug).session.sessionId).toBe("dap_live_1");
				expect(snapshot(debugStoreMod.debug).session.phase).toBe("paused");
				expect(setBpCalls).toBe(0);

				// Receiving an idle state push from another tab stopping the session must clear acceptedSessionId
				push("debug", {
					type: "state",
					state: { sessionId: null, phase: "idle", backend: null, targetPath: null, targetKind: null, frames: [] },
				});
				await Bun.sleep(15);
				expect(snapshot(debugStoreMod.debug).session.phase).toBe("idle");

				// A subsequent live session with a brand-new sessionId can now be adopted cleanly via hydrateActiveDebugSession()
				backendLiveState = {
					sessionId: "dap_live_2",
					phase: "paused",
					backend: "dap-stdio",
					targetPath: fileA,
					targetKind: "script",
					frames: [{ id: 2, name: "Next", path: fileA, line: 4 }],
				};
				await debugStoreMod.hydrateActiveDebugSession();
				expect(snapshot(debugStoreMod.debug).session.sessionId).toBe("dap_live_2");
				expect(snapshot(debugStoreMod.debug).session.phase).toBe("paused");
			},
		);

		// Multi-tab web.ts cancellation of an in-flight local-sql run when the last tab closes
		const wsDir = mkdtempSync(join(tmpdir(), "ssl-web-sql-c3-"));
		const xdgBase = mkdtempSync(join(tmpdir(), "ssl-web-sql-xdg-"));
		const prevDirs = { config: dirs.config, data: dirs.data, state: dirs.state };
		dirs.config = join(xdgBase, "config");
		dirs.data = join(xdgBase, "data");
		dirs.state = join(xdgBase, "state");
		const slowSql = join(wsDir, "Slow.sql");
		writeFileSync(
			slowSql,
			"WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 50000000) SELECT COUNT(*) AS N FROM c;\n",
		);
		const host = startWebHost({ port: 0, folder: wsDir, token: "sql-tok-c3" });
		const openWs = async () => {
			const sock = new WebSocket(`ws://127.0.0.1:${host.server.port}/backend?token=sql-tok-c3`, {
				headers: { Origin: `http://127.0.0.1:${host.server.port}` },
			} as any);
			await new Promise<void>((res, rej) => {
				sock.addEventListener("open", () => res(), { once: true });
				sock.addEventListener("error", (e) => rej(e), { once: true });
			});
			return sock;
		};
		let tab1: WebSocket | undefined;
		let tab2: WebSocket | undefined;
		try {
			await host.backend.ready;
			tab1 = await openWs();
			tab2 = await openWs();

			// Start heavy local-sql run (will stay running in subprocess worker)
			const runPromise = host.backend.api
				.debugLaunch({
					backend: "local-sql",
					targetKind: "sql",
					path: slowSql,
					parameters: [],
					fixtures: [],
					timeoutMs: 15_000,
				})
				.catch(() => null);

			const dlStart = Date.now() + 10_000;
			while (Date.now() < dlStart && (await host.backend.api.debugState()).phase !== "running") await Bun.sleep(15);
			expect((await host.backend.api.debugState()).phase).toBe("running");

			// Closing Tab 2 while Tab 1 remains open MUST NOT cancel Tab 1's SQL run
			tab2.close();
			await Bun.sleep(40);
			expect((await host.backend.api.debugState()).phase).toBe("running");

			// Closing the last remaining tab (Tab 1) MUST immediately stop & SIGKILL the SQL worker
			tab1.close();
			const dlStop = Date.now() + 10_000;
			while (Date.now() < dlStop && (await host.backend.api.debugState()).phase !== "idle") await Bun.sleep(20);
			expect((await host.backend.api.debugState()).phase).toBe("idle");
			await runPromise;
		} finally {
			tab1?.close();
			tab2?.close();
			host.stop();
			dirs.config = prevDirs.config;
			dirs.data = prevDirs.data;
			dirs.state = prevDirs.state;
			removeFolder(wsDir);
			removeFolder(xdgBase);
		}
	});

	test("[REQ-18] [REQ-21] [REQ-22] [CTR-13] [C3-D8] behavioral verification of REPL/CSV/JSON/caps, MenuBar.debugCommandWhy, DebugSettingsSection commits, and keyboard nav helpers", async () => {
		const wsRoot = join(tmpBase, "c3-d8-behav");
		const scriptFile = join(wsRoot, "Main.ssl");
		const evalCalls: [string, number | null | undefined, string | undefined][] = [];

		await withMockBackendWs(
			(method, args) => {
				if (method === "debugPersistedLoad") return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
				if (method === "debugPersistedSave") return;
				if (method === "debugState") return { sessionId: null, phase: "idle", backend: null, targetPath: null, targetKind: null, frames: [] };
				if (method === "debugEvaluate") {
					evalCalls.push(args as [string, number | undefined, string | undefined]);
					if (args[0] === "badExpr") return { result: "Unknown identifier", type: "error" };
					if (args[1] === null || args[1] === undefined) {
						return { result: "Pause or replay a debug session to evaluate expressions.", type: "note" };
					}
					return { result: "42", type: "number" };
				}
				return null;
			},
			async ({ push }) => {
				const ws: Workspace = {
					root: wsRoot,
					name: "c3-d8",
					id: wsRoot,
					folders: [{ path: wsRoot, name: "c3-d8", primary: true }],
				};
				stateMod.setState((s) => {
					s.workspace = ws;
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(wsRoot), wsRoot, false, wsRoot);
				await Bun.sleep(15);

				// 1. REQ-18: evaluateRepl while idle echoes prompt and renders backend guidance note cleanly
				await debugStoreMod.evaluateRepl("nCount");
				expect(evalCalls).toEqual([["nCount", null, "repl"]]);
				expect(snapshot(debugStoreMod.debug).consoleEntries.some((e) => e.category === "console" && e.text === "> nCount")).toBe(true);
				expect(snapshot(debugStoreMod.debug).consoleEntries.some((e) => e.category === "stdout" && /Pause or replay/i.test(e.text))).toBe(true);

				// REQ-18: evaluateRepl while paused evaluates in active frame, logs type/error categories, and enforces 500-entry caps
				evalCalls.length = 0;
				debugStoreMod.setDebug((s) => {
					s.session = {
						sessionId: "s-repl",
						phase: "paused",
						backend: "dap-stdio",
						targetPath: scriptFile,
						targetKind: "script",
						frames: [{ id: 7, name: "Main", path: scriptFile, line: 3 }],
						capabilities: { supportsStepBack: true },
					};
					s.activeFrameId = 7;
				});
				await debugStoreMod.evaluateRepl("nCount");
				await debugStoreMod.evaluateRepl("badExpr");
				expect(evalCalls).toEqual([
					["nCount", 7, "repl"],
					["badExpr", 7, "repl"],
				]);
				expect(snapshot(debugStoreMod.debug).consoleEntries.some((e) => e.category === "stdout" && e.text === "42  (number)")).toBe(true);
				expect(snapshot(debugStoreMod.debug).consoleEntries.some((e) => e.category === "stderr" && e.text === "Unknown identifier")).toBe(true);

				for (let i = 0; i < 520; i++) {
					push("debug", { type: "output", entry: { category: "stdout", text: `line-${i}`, timestamp: i } });
					push("debug", { type: "sql", event: { id: i, sql: `SELECT ${i}`, timestamp: i } });
				}
				const capDeadline = Date.now() + 10_000;
				while (
					Date.now() < capDeadline &&
					(snapshot(debugStoreMod.debug).consoleEntries.at(-1)?.text !== "line-519" ||
						snapshot(debugStoreMod.debug).sqlEvents.at(-1)?.id !== 519)
				) {
					await Bun.sleep(10);
				}
				expect(snapshot(debugStoreMod.debug).consoleEntries).toHaveLength(500);
				expect(snapshot(debugStoreMod.debug).consoleEntries.at(-1)?.text).toBe("line-519");
				expect(snapshot(debugStoreMod.debug).sqlEvents).toHaveLength(500);
				expect(snapshot(debugStoreMod.debug).sqlEvents.at(-1)?.id).toBe(519);

				// REQ-18: CSV escaping, duplicate-column JSON keys, and 200-row page size
				expect(debugConsoleMod.GRID_PAGE_SIZE).toBe(200);
				const sampleResult = {
					columns: ["ID", "ID", "NOTE"],
					rows: [
						[1, 2, 'Hello, "world"\nline2'],
						[3, null, "ok"],
					],
					rowCount: 2,
				};
				const csv = debugConsoleMod.resultToCsv(sampleResult);
				expect(csv).toBe('ID,ID,NOTE\n1,2,"Hello, ""world""\nline2"\n3,,ok\n');
				expect(debugConsoleMod.uniqueColumnKeys(["ID", "ID", ""])).toEqual(["ID", "ID_2", "col_3"]);
				const parsedJson = JSON.parse(debugConsoleMod.resultToJson(sampleResult));
				expect(parsedJson).toEqual([
					{ ID: 1, ID_2: 2, NOTE: 'Hello, "world"\nline2' },
					{ ID: 3, ID_2: null, NOTE: "ok" },
				]);

				// 2. REQ-21: MenuBar.debugCommandWhy across paused/replaying/running/idle states
				const hasFolder = { folder: true, file: true, text: true };
				expect(menuBarMod.debugCommandWhy("debug-continue", hasFolder)).toBe("");
				expect(menuBarMod.debugCommandWhy("debug-step-back", hasFolder)).toBe("");
				expect(menuBarMod.debugCommandWhy("debug-pause", hasFolder)).toContain("running");
				expect(menuBarMod.debugCommandWhy("debug-clear-breakpoints", hasFolder)).toContain("No breakpoints");
				// Disable supportsStepBack -> Step Back disabled cleanly
				debugStoreMod.setDebug((s) => {
					s.session.capabilities = { supportsStepBack: false };
				});
				expect(menuBarMod.debugCommandWhy("debug-step-back", hasFolder)).toContain("Step Back");
				// Replay index 0 disables Step Back; replay index 2 enables it
				debugStoreMod.setDebug((s) => {
					s.session.phase = "replaying";
					s.session.replayIndex = 0;
				});
				expect(menuBarMod.debugCommandWhy("debug-step-back", hasFolder)).toContain("first trace step");
				debugStoreMod.setDebug((s) => {
					s.session.replayIndex = 2;
				});
				expect(menuBarMod.debugCommandWhy("debug-step-back", hasFolder)).toBe("");
				// Running DAP allows Pause; running local-sql disables Pause
				debugStoreMod.setDebug((s) => {
					s.session.phase = "running";
					s.session.backend = "dap-stdio";
				});
				expect(menuBarMod.debugCommandWhy("debug-pause", hasFolder)).toBe("");
				debugStoreMod.setDebug((s) => {
					s.session.backend = "local-sql";
				});
				expect(menuBarMod.debugCommandWhy("debug-pause", hasFolder)).toContain("DAP");
				// Idle disables Stop and stepping
				debugStoreMod.setDebug((s) => {
					s.session.phase = "idle";
				});
				expect(menuBarMod.debugCommandWhy("debug-stop", hasFolder)).toContain("No active");
				expect(menuBarMod.debugCommandWhy("debug-step-over", hasFolder)).toContain("Pause or replay");

				// 3. REQ-22: DebugSettingsSection scope locks, URL validation/normalization, auth mode clear, and args parsing
				expect(debugSettingsMod.isDebugSettingsScopeLocked("user")).toBe(false);
				expect(debugSettingsMod.isDebugSettingsScopeLocked("workspace")).toBe(true);
				expect(debugSettingsMod.isDebugSettingsScopeLocked("folder")).toBe(true);
				expect(debugSettingsMod.parseDebugAdapterArgsInput(" dap , --stdio , ")).toEqual(["dap", "--stdio"]);
				expect(debugSettingsMod.parseDebugAdapterArgsInput(" ,  ")).toBeNull();

				const savedSettings: [string, unknown][] = [];
				const onSaveUser = async (k: any, v: any) => {
					savedSettings.push([k, v]);
					return true;
				};
				stateMod.setState((s) => {
					s.settings.debugServerUrl = "https://old.example/bridge";
					s.settings.debugServerAuthMode = "bearer";
				});
				debugStoreMod.setSessionAuthSecret("TOK_OLD", "https://old.example/bridge", "bearer");
				expect(debugStoreMod.hasSessionAuthSecret()).toBe(true);

				// Reject invalid non-loopback HTTP URL without calling onSaveUser or clearing valid secret
				const badOk = await debugSettingsMod.commitDebugServerUrlSetting("http://evil.example/bridge", "https://old.example/bridge", onSaveUser);
				expect(badOk).toBe(false);
				expect(savedSettings).toEqual([]);
				expect(debugStoreMod.hasSessionAuthSecret()).toBe(true);

				// Valid HTTPS URL normalizes trailing slash, saves, and clears old cached secret
				const goodOk = await debugSettingsMod.commitDebugServerUrlSetting("https://dev.example/bridge/", "https://old.example/bridge", onSaveUser);
				expect(goodOk).toBe(true);
				expect(savedSettings).toEqual([["debugServerUrl", "https://dev.example/bridge"]]);
				expect(debugStoreMod.hasSessionAuthSecret()).toBe(false);

				// Auth mode commit clears cached secret and maps "none" -> null
				stateMod.setState((s) => {
					s.settings.debugServerUrl = "https://dev.example/bridge";
					s.settings.debugServerAuthMode = "bearer";
				});
				debugStoreMod.setSessionAuthSecret("TOK_NEW", "https://dev.example/bridge", "bearer");
				expect(await debugSettingsMod.commitDebugAuthModeSetting("none", onSaveUser)).toBe(true);
				expect(savedSettings.at(-1)).toEqual(["debugServerAuthMode", null]);
				expect(debugStoreMod.hasSessionAuthSecret()).toBe(false);

				// 4. CTR-13: Keyboard navigation helpers (subtabs, result grid, variable tree)
				expect(debugConsoleMod.nextConsoleTabForKey("console", "ArrowRight")).toBe("result");
				expect(debugConsoleMod.nextConsoleTabForKey("console", "ArrowLeft")).toBe("diff");
				expect(debugConsoleMod.nextConsoleTabForKey("sql", "Home")).toBe("console");
				expect(debugConsoleMod.nextConsoleTabForKey("console", "End")).toBe("diff");
				expect(debugConsoleMod.nextResultGridCell(0, 0, 3, 4, "ArrowUp")).toEqual([0, 0]);
				expect(debugConsoleMod.nextResultGridCell(0, 0, 3, 4, "ArrowDown")).toEqual([1, 0]);
				expect(debugConsoleMod.nextResultGridCell(1, 2, 3, 4, "End")).toEqual([1, 3]);
				expect(debugConsoleMod.nextResultGridCell(1, 2, 3, 4, "Home")).toEqual([1, 0]);
				expect(debugPanelMod.nextVarTreeFocusIndex(0, 5, "up")).toBe(0);
				expect(debugPanelMod.nextVarTreeFocusIndex(2, 5, "down")).toBe(3);
				expect(debugPanelMod.nextVarTreeFocusIndex(2, 5, "home")).toBe(0);
				expect(debugPanelMod.nextVarTreeFocusIndex(2, 5, "end")).toBe(4);
			},
		);
	});

	test("[ERR-03] [CTR-03] [C3-D1] [P2-D1] returned-failed 401/403 clears cached secret and same-URL token replacement is never wiped by a late 401 health check", async () => {
		const wsRoot = join(tmpBase, "c3-p2-d1");
		const scriptPath = join(wsRoot, "Run.ssl");
		let releaseSlowHealth!: (val: any) => void;
		let launchCount = 0;
		const seenSecrets: (string | undefined)[] = [];

		await withMockBackendWs(
			(method, args) => {
				if (method === "debugPersistedLoad") return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
				if (method === "debugPersistedSave") return;
				if (method === "debugState") return { sessionId: null, phase: "idle", backend: null, targetPath: null, targetKind: null, frames: [] };
				if (method === "debugHealth") {
					return new Promise((res) => {
						releaseSlowHealth = res;
					});
				}
				if (method === "debugLaunch") {
					launchCount++;
					seenSecrets.push((args[0] as any)?.authSecret);
					if (launchCount === 1) {
						// Resolves (does NOT throw) with phase: "failed" and HTTP 401 error
						return {
							sessionId: "s-fail-401",
							phase: "failed",
							backend: "starlims-http",
							targetPath: scriptPath,
							targetKind: "script",
							frames: [],
							error: "Bridge returned HTTP 401 Unauthorized",
						};
					}
					return {
						sessionId: "s-ok",
						phase: "stopped",
						backend: "starlims-http",
						targetPath: scriptPath,
						targetKind: "script",
						frames: [],
					};
				}
				return null;
			},
			async () => {
				const ws: Workspace = {
					root: wsRoot,
					name: "c3-p2-d1",
					id: wsRoot,
					folders: [{ path: wsRoot, name: "c3-p2-d1", primary: true }],
				};
				const urlA = "http://127.0.0.1:8797";
				stateMod.setState((s) => {
					s.workspace = ws;
					s.settings.debugServerUrl = urlA;
					s.settings.debugServerAuthMode = "bearer";
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(wsRoot), wsRoot, false, wsRoot);
				await Bun.sleep(15);

				// 1. Returned-failed 401 in launchDebug must clear the rejected cached secret
				debugStoreMod.setSessionAuthSecret("STALE_TOKEN", urlA, "bearer");
				expect(debugStoreMod.hasSessionAuthSecret()).toBe(true);
				await debugStoreMod.launchDebug({
					path: scriptPath,
					targetKind: "script",
					backend: "starlims-http",
					parameters: [],
				});
				expect(seenSecrets).toEqual(["STALE_TOKEN"]);
				expect(debugStoreMod.hasSessionAuthSecret()).toBe(false);

				// 2. Slow 401 testDebugHealth on Server A after replacing token for the SAME Server A must preserve GOOD_TOKEN & not overwrite debug.health
				debugStoreMod.setSessionAuthSecret("BAD_TOKEN", urlA, "bearer");
				const pendingHealth = debugStoreMod.testDebugHealth("starlims-http");
				await Bun.sleep(10);
				// User clears BAD_TOKEN and caches GOOD_TOKEN for the exact same urlA while health check is still in flight
				debugStoreMod.clearSessionAuthSecret();
				debugStoreMod.setSessionAuthSecret("GOOD_TOKEN", urlA, "bearer");
				expect(debugStoreMod.hasSessionAuthSecret()).toBe(true);

				releaseSlowHealth({ ok: false, backend: "starlims-http", message: "Bridge /health returned HTTP 401: invalid token" });
				expect(await pendingHealth).toBeNull();
				expect(debugStoreMod.hasSessionAuthSecret()).toBe(true);
				expect(snapshot(debugStoreMod.debug).health).toBeNull();
				expect(snapshot(debugStoreMod.debug).checkingHealth).toBe(false);

				// Follow-up launch uses GOOD_TOKEN without re-prompting
				await debugStoreMod.launchDebug({
					path: scriptPath,
					targetKind: "script",
					backend: "starlims-http",
					parameters: [],
				});
				expect(seenSecrets).toEqual(["STALE_TOKEN", "GOOD_TOKEN"]);
			},
		);
	});

	test("[REQ-21] [STATE-11] [CTR-08] [C3-D6] [P2-D2] pathChanges.renamed aborts on workspace switch, preserves concurrent edits on newPath, and chains lastBpSyncPromise before launch", async () => {
		const dirA = join(tmpBase, "c3-p2-d2-a");
		const dirB = join(tmpBase, "c3-p2-d2-b");
		const oldFile = join(dirA, "old.ssl");
		const newFile = join(dirA, "new.ssl");
		const oldFile2 = join(dirA, "old2.ssl");
		const newFile2 = join(dirA, "new2.ssl");
		const oldFile3 = join(dirA, "old3.ssl");
		const newFile3 = join(dirA, "new3.ssl");
		const bpCalls: { path: string; lines: number[] }[] = [];
		const launchOrder: string[] = [];
		let releaseClear!: () => void;

		await withMockBackendWs(
			(method, args) => {
				if (method === "debugPersistedLoad") return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
				if (method === "debugPersistedSave") return;
				if (method === "debugState") return { sessionId: null, phase: "idle", backend: null, targetPath: null, targetKind: null, frames: [] };
				if (method === "debugSetBreakpoints") {
					const [p, list] = args as [string, { line: number }[]];
					const lines = list.map((b) => b.line);
					bpCalls.push({ path: p, lines });
					if ((p === oldFile || p === oldFile2 || p === oldFile3) && lines.length === 0) {
						return new Promise((res) => {
							releaseClear = () => {
								launchOrder.push(`clear-done:${p}`);
								res([]);
							};
						});
					}
					launchOrder.push(`set-done:${p}:${lines.join(",")}`);
					return list;
				}
				if (method === "debugLaunch") {
					launchOrder.push("launch");
					return { sessionId: "s-ren", phase: "stopped", backend: "local-sql", targetPath: newFile3, targetKind: "sql", frames: [] };
				}
				return null;
			},
			async () => {
				const wsA: Workspace = { root: dirA, name: "A", id: dirA, folders: [{ path: dirA, name: "A", primary: true }] };
				const wsB: Workspace = { root: dirB, name: "B", id: dirB, folders: [{ path: dirB, name: "B", primary: true }] };

				// 1. Workspace switch during oldFile clear MUST abort before sending newFile breakpoints
				stateMod.setState((s) => {
					s.workspace = wsA;
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(dirA), dirA, false, dirA);
				await allAnswered();
				await debugStoreMod.toggleBreakpoint(oldFile, 6);
				bpCalls.length = 0;

				const oldCanon = stateMod.canonical(oldFile);
				for (const fn of stateMod.pathChanges.renamed) fn((p) => (p === oldCanon ? newFile : p));
				await until(() => bpCalls.length > 0);
				expect(bpCalls).toEqual([{ path: oldFile, lines: [] }]);

				// Switch to wsB while oldFile clear is still in flight
				stateMod.setState((s) => {
					s.workspace = wsB;
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(dirB), dirB, false, dirB);
				releaseClear();
				await allAnswered();
				expect(bpCalls.some((c) => c.path === newFile)).toBe(false);

				// 2. Concurrent toggleBreakpoint on newFile2 during oldFile2 clear MUST NOT be overwritten back to [6]
				stateMod.setState((s) => {
					s.workspace = wsA;
				});
				debugStoreMod.syncDebugWorkspace(stateMod.canonical(dirA), dirA, false, dirA);
				await allAnswered();
				await debugStoreMod.toggleBreakpoint(oldFile2, 6);
				bpCalls.length = 0;

				const old2Canon = stateMod.canonical(oldFile2);
				for (const fn of stateMod.pathChanges.renamed) fn((p) => (p === old2Canon ? newFile2 : p));
				await until(() => bpCalls.length > 0);
				// User toggles line 12 on newFile2 while oldFile2 clear is still in flight
				await debugStoreMod.toggleBreakpoint(newFile2, 12);
				releaseClear();
				await until(() => bpCalls.some((c) => c.path === newFile2));
				await allAnswered();
				expect(snapshot(debugStoreMod.debug).breakpoints.filter((b) => b.path === newFile2).map((b) => b.line)).toEqual([6, 12]);
				expect(bpCalls.filter((c) => c.path === newFile2).map((c) => c.lines)).toEqual([[6, 12]]);

				// 3. launchDebug awaits lastBpSyncPromise across the full rename clear + set sequence
				await debugStoreMod.toggleBreakpoint(oldFile3, 4);
				launchOrder.length = 0;
				const old3Canon = stateMod.canonical(oldFile3);
				bpCalls.length = 0;
				for (const fn of stateMod.pathChanges.renamed) fn((p) => (p === old3Canon ? newFile3 : p));
				await until(() => bpCalls.length > 0);
				const launchPromise = debugStoreMod.launchDebug({
					path: newFile3,
					targetKind: "sql",
					backend: "local-sql",
					parameters: [],
					fixtures: [],
				});
				await Bun.sleep(10);
				expect(launchOrder).toEqual([]);
				releaseClear();
				expect(await launchPromise).toBe(true);
				expect(launchOrder).toEqual([`clear-done:${oldFile3}`, `set-done:${newFile3}:4`, "launch"]);
			},
		);
	});
});
