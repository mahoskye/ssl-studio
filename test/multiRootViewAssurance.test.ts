// Deterministic view-layer, LSP session, state-reconciliation, and UI-contract
// assurance tests for Multi-Root Workspaces (docs/features/multi-root-workspaces.md, ADR 0056).
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { withBrowse } from "./browseStandIn";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRoot, flush, snapshot } from "solid-js";
import type { BackendEvents, Settings, Workspace } from "../src/shared/protocol";
import { DEFAULT_SETTINGS } from "../src/shared/protocol";
import {
	relativeInWorkspace,
	workspaceDisplayName,
} from "../src/shared/workspaceFile";
import { flattenBarEntries, formatRecentFolderItem, isBarSubmenu, MENU_BAR } from "../src/shared/menuBar";
import { tabLabels } from "../src/view/editor/tabs";
import { menuEntriesFor, OPEN, RENAME, TRASH } from "../src/view/panels/explorerMenu";
import { copyProblem, moveProblem } from "../src/view/panels/explorerMoves";
import { wholeStyle } from "../src/shared/styleProfile";
import { contrast, TEXT } from "../src/shared/contrast";
import { allOklchThemes } from "../src/shared/oklchTheme";
import dark from "../src/view/themes/studio-dark.json";
import light from "../src/view/themes/studio-light.json";
import { withEdits } from "./withEdits";

// Minimal browser & Monaco shims (installed strictly inside beforeAll and saved/restored
// in afterAll for 3-OS multi-file CI isolation).
const GLOBAL_KEYS = [
	"window",
	"document",
	"self",
	"location",
	"localStorage",
	"getComputedStyle",
	"requestAnimationFrame",
	"cancelAnimationFrame",
	"ResizeObserver",
] as const;
let savedGlobals: [string, boolean, unknown][] = [];
const memStorage = new Map<string, string>();

function installBrowserShims() {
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
		addEventListener() {},
		removeEventListener() {},
		location: { protocol: "http:", host: "127.0.0.1:0", href: "http://127.0.0.1:0/" },
		matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
		open: () => null,
	};
	(globalThis as any).location = (globalThis as any).window.location;
	(globalThis as any).document = {
		title: "",
		documentElement: { dataset: {}, style: { setProperty() {}, getPropertyValue: () => "" } },
		createElement: () => ({
			id: "",
			style: { setProperty() {}, getPropertyValue: () => "" },
			dataset: {},
			textContent: "",
			setAttribute() {},
			getAttribute: () => null,
			addEventListener() {},
			removeEventListener() {},
			remove() {},
			appendChild() {},
			replaceChildren() {},
			querySelector: () => null,
			querySelectorAll: () => [],
		}),
		getElementById: () => null,
		head: { append() {}, appendChild() {} },
		body: { style: {}, children: [], appendChild() {} },
		activeElement: null,
		querySelector: () => null,
		querySelectorAll: () => [],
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
}

// Capture clean pre-file globals in beforeAll BEFORE installing shims so afterAll genuinely restores/deletes them (C2-N1).
beforeAll(() => {
	savedGlobals = GLOBAL_KEYS.map((k) => [k, k in globalThis, (globalThis as any)[k]]);
	installBrowserShims();
});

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
function createMockModel(text: string, language: string, uri: MockUri) {
	let value = text;
	let version = 1;
	let disposed = false;
	let eol = text.includes("\r\n") ? "\r\n" : "\n";
	const listeners: (() => void)[] = [];
	const model = {
		uri,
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
		setEOL: (seq: number) => {
			eol = seq === 1 ? "\r\n" : "\n";
		},
		getOptions: () => ({ tabSize: 4, insertSpaces: true }),
		getLineCount: () => value.split("\n").length,
		getLineContent: (line: number) => value.split("\n")[line - 1] ?? "",
		getLineMaxColumn: (line: number) => (value.split("\n")[line - 1]?.length ?? 0) + 1,
		getValueInRange: (r: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }) => {
			const lines = value.split("\n");
			const out: string[] = [];
			for (let i = r.startLineNumber; i <= r.endLineNumber; i++) {
				const textLine = lines[i - 1] ?? "";
				const start = i === r.startLineNumber ? r.startColumn - 1 : 0;
				const end = i === r.endLineNumber ? r.endColumn - 1 : textLine.length;
				out.push(textLine.slice(start, end));
			}
			return out.join("\n");
		},
		getFullModelRange: () => new MockRange(1, 1, value.split("\n").length, 1000),
		getPositionAt: (offset: number) => {
			const before = value.slice(0, offset).split("\n");
			return { lineNumber: before.length, column: (before.at(-1)?.length ?? 0) + 1 };
		},
		getOffsetAt: (pos: { lineNumber: number; column: number }) => {
			const lines = value.split("\n");
			let off = 0;
			for (let i = 0; i < Math.min(pos.lineNumber - 1, lines.length); i++) off += lines[i]!.length + 1;
			return off + Math.max(0, pos.column - 1);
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
		onWillDispose: () => ({ dispose: () => {} }),
		detectIndentation: () => {},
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
		CompletionItemKind: { Text: 0, Method: 1, Function: 2, Constructor: 3, Field: 4, Variable: 5, Class: 6, Interface: 7, Module: 8, Property: 9, Unit: 10, Value: 11, Enum: 12, Keyword: 13, Snippet: 14, Color: 15, File: 16, Reference: 17, Folder: 18, EnumMember: 19, Constant: 20, Struct: 21, Event: 22, Operator: 23, TypeParameter: 24 },
		CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
		FoldingRangeKind: { Comment: { value: "comment" }, Imports: { value: "imports" }, Region: { value: "region" } },
		SymbolKind: { Namespace: 2, Class: 4, Method: 5, Function: 11 },
	}),
	editor: noopProxy({
		EditorOption: { readOnly: 91 },
		EndOfLineSequence: { LF: 0, CRLF: 1 },
		getEditors: () => [],
		ScrollType: { Immediate: 1 },
		createModel: (text: string, language: string, uri: MockUri) => createMockModel(text, language, uri),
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

let askHandler: (prompt: string, initial?: string) => Promise<string | null> | string | null = () => null;
let chooseHandler: (prompt: string, options?: string[]) => Promise<string | null> | string | null = () => null;
let quickPickHandler: (opts: any) => Promise<any> | any = () => null;
mock.module(resolve(import.meta.dir, "../src/view/dialogs.tsx"), () => withBrowse({
	Dialogs: () => null,
	ask: async (prompt: string, initial?: string) => askHandler(prompt, initial),
	choose: async (prompt: string, options?: string[]) => chooseHandler(prompt, options),
	quickPick: async (opts: any) => quickPickHandler(opts),
	quickPickMany: async () => null,
	browseWorkspaceFile: async () => null,
}));

afterAll(async () => {
	askHandler = () => null;
	chooseHandler = () => null;
	quickPickHandler = () => null;
	for (const model of [...mockModels.values()]) model.dispose();
	mockModels.clear();
	memStorage.clear();
	try {
		const st = await import("../src/view/state");
		st.setState((s) => {
			s.workspace = null;
			s.groups = [{ tabs: [], active: null }];
			s.activeGroup = 0;
			s.dirty = {};
			s.conflicts = {};
			s.messages = [];
			s.project = null;
			s.info = null;
			s.lsp = { state: "stopped" } as any;
			s.settings = structuredClone(DEFAULT_SETTINGS);
		});
		flush();
	} catch {
		// Ignore if state was never loaded.
	}
	for (const [k, had, val] of savedGlobals) {
		if (had) (globalThis as any)[k] = val;
		else delete (globalThis as any)[k];
	}
});

const readSrc = (rel: string) => readFileSync(resolve(import.meta.dir, "..", rel), "utf8").replace(/\r\n/g, "\n");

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
	(globalThis as any).location = {
		protocol: "http:",
		host: `127.0.0.1:${server.port}`,
		href: `http://127.0.0.1:${server.port}/`,
	};
	try {
		const { connect } = await import("../src/view/backend");
		await connect();
		return await fn({
			push(event, payload) {
				const frame = JSON.stringify({ event, payload });
				for (const ws of clients) ws.send(frame);
			},
		});
	} finally {
		for (const ws of clients) ws.close();
		server.stop(true);
		if (prevLoc === undefined) delete (globalThis as any).location;
		else (globalThis as any).location = prevLoc;
	}
}

describe("LSP Multi-Root Initialization, Scoped SSL Settings & Rename Read-Only Guard", () => {
	test("[REQ-11][CTR-08] LspSession sends Primary-first workspaceFolders and serves per-folder sslSettingsForUri on workspace/configuration", async () => {
		const sentLsp: any[] = [];
		await withMockBackendWs(
			(method, args) => {
				if (method === "lspSend") sentLsp.push(JSON.parse(String(args[0])));
				return null;
			},
			async ({ push }) => {
				const { LspSession, session } = await import("../src/view/lsp/session");
				session.reset();
				const s = new LspSession();
				try {
					const rootA = "/ws/primary";
					const rootB = "/ws/secondary";
					s.workspaceFoldersFor = () => [
						{ path: rootB, name: "Secondary" },
						{ path: rootA, name: "Primary" },
					];
					s.sslSettingsForUri = (uri) =>
						uri?.includes("/ws/secondary")
							? { format: { indentStyle: "space", indentSize: 2 } }
							: { format: { indentStyle: "tab", indentSize: 4 } };

					s.setRoot(rootA, [
						{ path: rootB, name: "Secondary" },
						{ path: rootA, name: "Primary" },
					]);
					push("lspState", { state: "running" });
					for (let i = 0; i < 200 && !sentLsp.some((m) => m.method === "initialize"); i++) await Bun.sleep(25);

					// 1. Verify initialize.workspaceFolders puts Primary at index 0.
					const initReq = sentLsp.find((m) => m.method === "initialize");
					expect(initReq).toBeDefined();
					expect(initReq.params.rootUri).toBe("file:///ws/primary");
					expect(initReq.params.workspaceFolders).toEqual([
						{ uri: "file:///ws/primary", name: "Primary" },
						{ uri: "file:///ws/secondary", name: "Secondary" },
					]);

					// Complete initialize handshake.
					push("lsp", JSON.stringify({ jsonrpc: "2.0", id: initReq.id, result: { capabilities: {} } }));
					await Bun.sleep(15);

					// 2. Simulate server workspace/configuration request for both folders.
					sentLsp.length = 0;
					push(
						"lsp",
						JSON.stringify({
							jsonrpc: "2.0",
							id: 99,
							method: "workspace/configuration",
							params: {
								items: [
									{ scopeUri: "file:///ws/primary", section: "ssl" },
									{ scopeUri: "file:///ws/secondary", section: "ssl" },
								],
							},
						}),
					);
					for (let i = 0; i < 200 && !sentLsp.some((m) => m.id === 99); i++) await Bun.sleep(25);

					const cfgReply = sentLsp.filter((m) => m.id === 99).at(-1);
					expect(cfgReply).toBeDefined();
					// The primary folder's is what the server was started with: it holds, and is not said again. Another's
					// is given whole, since what it left out would be the primary folder's.
					expect(initReq.params.initializationOptions.ssl).toMatchObject({ format: { indentStyle: "tab", indentSize: 4 } });
					expect(cfgReply.result).toEqual([null, wholeStyle({ format: { indentStyle: "space", indentSize: 2 } })]);
				} finally {
					s.reset();
				}
			},
		);
	});
});

describe("View State: Folder Settings Activation, Local Layout Fallback, Dirty Lock/Remove & Multi-Tab Sync", () => {
	test("[REQ-17][KNOB-05][CTR-08] Folder settings apply per active file, never leak globally on save, feed session.sslSettingsForUri, and fall back locally for RO layout", async () => {
		const rootA = "/ws/app-a";
		const rootB = "/ws/lib-b";
		const fileA = `${rootA}/main.ssl`;
		const fileB = `${rootB}/helper.ssl`;
		const baseSettings: Settings = { ...structuredClone(DEFAULT_SETTINGS), fontSize: 13, ssl: { format: { indentSize: 4 } } };
		let folderBSettings: Settings = { ...structuredClone(DEFAULT_SETTINGS), fontSize: 18, ssl: { format: { indentSize: 2 } } };

		await withMockBackendWs(
			(method, args) => {
				if (method === "settings") {
					const folderRoot = args[0] as string | undefined;
					if (folderRoot === rootB) return { user: {}, workspace: {}, folder: { fontSize: folderBSettings.fontSize, ssl: folderBSettings.ssl }, effective: folderBSettings, problems: [] };
					return { user: {}, workspace: {}, folder: {}, effective: baseSettings, problems: [] };
				}
				if (method === "saveSettings") {
					const [scope, patch, folderRoot] = args as [string, Partial<Settings>, string | undefined];
					if (scope === "folder" && folderRoot === rootB) {
						folderBSettings = { ...folderBSettings, ...patch };
						return folderBSettings;
					}
					return { ...baseSettings, ...patch };
				}
				if (method === "themes") return [];
				return null;
			},
			async () => {
				const st = await import("../src/view/state");
				const { session } = await import("../src/view/lsp/session");

				const ws: Workspace = {
					id: "/ws/team.ssl-workspace",
					root: rootA,
					name: "team",
					workspaceFile: "/ws/team.ssl-workspace",
					folders: [
						{ path: rootA, name: "App A", primary: true, readOnly: false },
						{ path: rootB, name: "Lib B", primary: false, readOnly: false },
					],
				};
				st.setState((s) => {
					s.workspace = ws;
					s.groups = [{ tabs: [fileA, fileB], active: fileA }];
					s.activeGroup = 0;
				});
				flush();

				await st.loadSettings(true);
				flush();

				// Active file is in Folder A -> state.settings has Folder A's fontSize (13), NOT Folder B's (18).
				expect(snapshot(st.state).settings.fontSize).toBe(13);
				// session.sslSettingsForUri resolves Folder A vs Folder B dynamically!
				expect(session.sslSettingsForUri?.(`file://${fileA}`)).toEqual({ format: { indentSize: 4 } });
				expect(session.sslSettingsForUri?.(`file://${fileB}`)).toEqual({ format: { indentSize: 2 } });

				// Saving a Folder B setting while Folder A is active MUST NOT leak into global state.settings!
				await st.saveSetting({ fontSize: 21 }, "folder", rootB);
				flush();
				expect(snapshot(st.state).settings.fontSize).toBe(13);
				expect(st.effectiveSettingsForPath(fileB).fontSize).toBe(21);

				// Switching active tab to Folder B dynamically activates Folder B's settings (21).
				st.setState((s) => {
					s.groups[0]!.active = fileB;
				});
				flush();
				st.syncActiveFolderSettings();
				flush();
				expect(snapshot(st.state).settings.fontSize).toBe(21);

				// Switching back to Folder A restores Folder A's settings (13).
				st.setState((s) => {
					s.groups[0]!.active = fileA;
				});
				flush();
				st.syncActiveFolderSettings();
				flush();
				expect(snapshot(st.state).settings.fontSize).toBe(13);

				// Read-only workspace layout fallback: rememberLocalLayout / recallLocalLayout persists without touching disk.
				const roWs: Workspace = {
					root: rootA,
					name: "App A",
					folders: [{ path: rootA, name: "App A", primary: true, readOnly: true }],
				};
				expect(st.isWorkspaceSettingsReadOnly(roWs)).toBe(true);
				st.rememberLocalLayout(rootA, { ...DEFAULT_SETTINGS.layout, left: false, bottom: true, leftWidth: 320 });
				const recalled = st.recallLocalLayout(rootA);
				expect(recalled?.left).toBe(false);
				expect(recalled?.bottom).toBe(true);
				expect(recalled?.leftWidth).toBe(320);

				st.setState((s) => {
					s.workspace = null;
					s.groups = [{ tabs: [], active: null }];
				});
				flush();
			},
		);
	});

	test("[STATE-04][STATE-05][STATE-09][REQ-09][REQ-18][ERR-08] dirty lock/remove confirmations, remote workspaceChanged reconciliation, RO applyText block, and pop-up notice", async () => {
		const rootA = "/ws/proj-a";
		const rootB = "/ws/proj-b";
		const rootC = "/ws/other-c";
		const fileA = `${rootA}/a.ssl`;
		const fileB = `${rootB}/b.ssl`;
		const savedCalls: string[] = [];
		let elsewhere = false;
		let diskFull = false;
		const lockCalls: { path: string; readOnly?: boolean }[] = [];
		const removedFolders: string[] = [];
		let currentWs: Workspace = {
			id: rootA,
			root: rootA,
			name: "proj-a (Workspace)",
			folders: [
				{ path: rootA, name: "proj-a", primary: true, readOnly: false },
				{ path: rootB, name: "proj-b", primary: false, readOnly: false },
			],
		};

		await withMockBackendWs(
			(method, args) => {
				if (method === "read") {
					const p = String(args[0]);
					return { text: `// disk ${p}\n`, mtime: 100 };
				}
				if (method === "write") {
					if (diskFull) throw new Error("ENOSPC: no space left on device");
					savedCalls.push(String(args[0]));
					return { mtime: 200 };
				}
				if (method === "setWorkspaceFolderOptions") {
					const [p, opts] = args as [string, { readOnly?: boolean }];
					lockCalls.push({ path: p, readOnly: opts.readOnly });
					if (elsewhere) return currentWs;
					currentWs = {
						...currentWs,
						folders: currentWs.folders!.map((f) => (f.path === p ? { ...f, ...opts } : f)),
					};
					return currentWs;
				}
				if (method === "removeWorkspaceFolder") {
					if (elsewhere) return currentWs;
					const p = String(args[0]);
					removedFolders.push(p);
					currentWs = {
						...currentWs,
						folders: currentWs.folders!.filter((f) => f.path !== p),
					};
					return currentWs;
				}
				if (method === "settings") return { user: {}, workspace: {}, folder: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
				if (method === "themes") return [];
				if (method === "project") return { name: "proj-a", path: `${rootA}/.ssl-studio/project.toml`, configured: false, docs: "docs", schema: "schema", plans: "design", code: "src", tests: "tests" };
				if (method === "recent") return [];
				if (method === "lspState") return { state: "stopped" };
				if (method === "unsavedKept") return [];
				if (method === "unsavedKeep") return undefined;
				if (method === "unsavedCount") return undefined;
				if (method === "newWindow") return false;
				return null;
			},
			async () => {
				const st = await import("../src/view/state");
				try {
					st.setState((s) => {
						s.workspace = currentWs;
						s.groups = [{ tabs: [], active: null }];
						s.activeGroup = 0;
						s.dirty = {};
						s.conflicts = {};
						s.messages = [];
					});
					flush();

					await st.openFile(fileA);
					await st.openFile(fileB);
					flush();
					expect(snapshot(st.state).groups[0]!.tabs).toEqual([st.canonical(fileA), st.canonical(fileB)]);

					// Make fileB dirty!
					st.documents.get(st.canonical(fileB))!.model.setValue("// unsaved edit in B\n");
					st.setState((s) => {
						s.dirty[st.canonical(fileB)] = true;
					});
					flush();

					// STATE-04 (a): Cancel on dirty lock confirmation MUST leave folder writable.
					let seenButtons: string[] = [];
					chooseHandler = (_prompt, options) => {
						seenButtons = options ?? [];
						return null;
					};
					expect(await st.setFolderReadOnly(rootB, true)).toBe(false);
					expect(seenButtons).toEqual(["Save & Lock", "Discard & Lock"]);
					expect(lockCalls).toHaveLength(0);

					// A save that fails MUST stop what was to follow it: the folder stays writable and open, the text unsaved.
					diskFull = true;
					chooseHandler = () => "Save & Lock";
					expect(await st.setFolderReadOnly(rootB, true)).toBe(false);
					expect(lockCalls).toHaveLength(0);
					chooseHandler = () => "Save & Remove";
					expect(await st.removeWorkspaceFolder(rootB)).toBe(false);
					expect(removedFolders).toEqual([]);
					flush();
					expect(snapshot(st.state).dirty[st.canonical(fileB)]).toBe(true);
					expect(st.documents.get(st.canonical(fileB))!.model.getValue()).toBe("// unsaved edit in B\n");
					diskFull = false;

					// STATE-04 (b): "Discard & Lock" reverts fileB and marks rootB read-only.
					chooseHandler = () => "Discard & Lock";
					expect(await st.setFolderReadOnly(rootB, true)).toBe(true);
					expect(st.isPathReadOnly(fileB)).toBe(true);
					expect(snapshot(st.state).dirty[st.canonical(fileB)]).toBe(false);
					// The lock shows it: it is read aloud, and no notice lies over the window (ADR 0103).
					flush();
					expect([snapshot(st.state).mentioned, snapshot(st.state).messages.filter((m) => /marked read-only\.$/.test(m.text))]).toEqual([expect.stringMatching(/marked read-only\.$/), []]);

					// REQ-09: applyText MUST refuse to mutate a document inside a read-only folder!
					expect(st.applyText(st.canonical(fileB), "// illegal mutation")).toBe(false);
					expect(st.documents.get(st.canonical(fileB))!.model.getValue()).toBe(`// disk ${fileB}\n`);

					// Another window has the folder (ADR 0072): it stays as it was, and nothing is said to be done.
					elsewhere = true;
					expect(await st.setFolderReadOnly(rootB, false)).toBe(false);
					expect(await st.setPrimaryFolder(rootB)).toBe(false);
					expect(await st.removeWorkspaceFolder(rootB)).toBe(false);
					flush();
					expect(st.isPathReadOnly(fileB)).toBe(true);
					expect(snapshot(st.state).messages.map((m) => m.text).filter((text) => /now writable|now the Primary|^Removed/.test(text))).toEqual([]);
					elsewhere = false;

					// Unlock rootB so we can test STATE-05 removeWorkspaceFolder with a dirty file + clean auto-close!
					await st.setFolderReadOnly(rootB, false);
					st.documents.get(st.canonical(fileB))!.model.setValue("// dirty before remove\n");
					st.setState((s) => {
						s.dirty[st.canonical(fileB)] = true;
					});
					flush();

					seenButtons = [];
					chooseHandler = (_prompt, options) => {
						seenButtons = options ?? [];
						return "Discard & Remove";
					};
					expect(await st.removeWorkspaceFolder(rootB)).toBe(true);
					expect(seenButtons).toEqual(["Save & Remove", "Discard & Remove"]);
					expect(removedFolders).toEqual([rootB]);
					expect(snapshot(st.state).groups[0]!.tabs).not.toContain(st.canonical(fileB));
					expect(snapshot(st.state).groups[0]!.tabs).toContain(st.canonical(fileA));

					// STATE-09 (a): Remote full workspace switch disposes old Monaco docs and clears dirty/conflicts!
					const docABefore = st.documents.get(st.canonical(fileA))!;
					st.setState((s) => {
						s.dirty[st.canonical(fileA)] = true;
					});
					await st.handleRemoteWorkspaceChange({
						id: rootC,
						root: rootC,
						name: "other-c",
						folders: [{ path: rootC, name: "other-c", primary: true, readOnly: false }],
					});
					flush();
					expect(docABefore.model.isDisposed()).toBe(true);
					expect(snapshot(st.state).workspace?.root).toBe(rootC);
					expect(snapshot(st.state).dirty).toEqual({});
					expect(snapshot(st.state).groups[0]!.tabs).toEqual([]);

					// STATE-09 (b): Remote close clears workspace cleanly.
					await st.handleRemoteWorkspaceChange(null);
					flush();
					expect(snapshot(st.state).workspace).toBeNull();
					expect(snapshot(st.state).messages.some((m) => /closed in another tab/i.test(m.text))).toBe(true);

					// REQ-18 / ERR-08: in the browser no second tab is opened on the folder that this one has (ADR 0072), and that is said.
					let tabs = 0;
					(globalThis as any).window.open = () => ++tabs;
					await st.openNewWindow();
					flush();
					expect(tabs).toBe(0);
					expect(snapshot(st.state).messages.some((m) => /In the browser SSL Studio has one window/.test(m.text))).toBe(true);
				} finally {
					askHandler = () => null;
					chooseHandler = () => null;
				}
			},
		);
	});
});

describe("UI Contracts: Explorer, Tabs, Menus, Keybindings, Terminal, Git, Agent, Pickers & 27-Theme WCAG AA", () => {
	test("[REQ-07][REQ-08][REQ-19][CTR-02][CTR-10] Explorer menus, cross-root moves, tab disambiguation, File menu budget, and QuickPick/Browser paths", () => {
		const folders = [
			{ path: "/ws/project", name: "Project", primary: true, readOnly: false },
			{ path: "/ws/shared", name: "Shared Lib", primary: false, readOnly: true },
		];
		const wsObj: Workspace = { root: "/ws/project", name: "Project (Workspace)", folders };
		expect(workspaceDisplayName(folders)).toBe("Project (Workspace)");
		expect(workspaceDisplayName(folders, "/ws/team.ssl-workspace")).toBe("team");
		expect(formatRecentFolderItem("/ws/team.ssl-workspace").label).toBe("team (Workspace)");
		expect(relativeInWorkspace(folders, "/ws/shared/util/Date.ssl")).toBe("Shared Lib/util/Date.ssl");

		// Duplicate basenames disambiguated across roots (REQ-08).
		const labels = tabLabels(["/ws/project/src/Init.ssl", "/ws/shared/src/Init.ssl", "/ws/project/src/Unique.ssl"], wsObj);
		expect(labels.get("/ws/project/src/Init.ssl")).not.toBe(labels.get("/ws/shared/src/Init.ssl"));
		expect(labels.get("/ws/project/src/Unique.ssl")).toBe("Unique.ssl");

		// Read-only Explorer menu restricts to read/copy only (REQ-07).
		const roEntries = menuEntriesFor("file", "/ws/shared/a.ssl", ["/ws/project", "/ws/shared"], true, { readOnly: true });
		const roVals = roEntries.flatMap((e) => (typeof e === "string" ? [e] : "value" in e ? [e.value] : []));
		expect(roVals).not.toContain(RENAME);
		expect(roVals).not.toContain(TRASH);
		expect(roVals).toContain(OPEN);

		// Cross-root move/copy rules protect every root (REQ-07, CTR-02).
		expect(copyProblem("/ws/shared/a.ssl", "/ws/project", ["/ws/project", "/ws/shared"])).toBe("");
		expect(moveProblem("/ws/shared", "/ws/project", ["/ws/project", "/ws/shared"])).toContain("workspace folder itself");

		// File menu top-level budget <= 17 rows with New Window & Workspace submenu (CTR-10).
		const fileMenu = MENU_BAR.find((m) => m.name === "File")!;
		const clickableRows = fileMenu.entries.filter((r) => r !== "separator");
		expect(clickableRows.length).toBeLessThanOrEqual(17);
		const fileCmds = flattenBarEntries(fileMenu.entries).flatMap((e) => ("command" in e ? [e.command] : []));
		expect(fileCmds).toContain("new-window");
		expect(fileMenu.entries.some((r) => isBarSubmenu(r) && r.label === "Workspace")).toBe(true);
	});

	test("the list of open editors goes to the file that is open, and stays where it was scrolled to while that is the same one", async () => {
		const st = await import("../src/view/state");
		const { Explorer } = await import("../src/view/panels/Explorer");
		const asked: string[] = [];
		const before = document.querySelector;
		const follows = st.state.settings.explorerFollowsFile;
		(document as any).querySelector = (what: string) => (what.endsWith(".open-editor-row.selected") ? { scrollIntoView: () => asked.push(st.state.groups[0]!.active!) } : null);
		await withMockBackendWs(
			(method) => (method === "list" || method === "files" || method === "docs" || method === "gitRepos" ? [] : null),
			async () => {
				st.setState((s) => {
					s.workspace = { root: "/ws/many", name: "many", folders: [{ path: "/ws/many", name: "many", primary: true }] };
					s.groups = [{ tabs: Array.from({ length: 30 }, (_, i) => `/ws/many/${i}.ssl`), active: "/ws/many/29.ssl" }];
					[s.activeGroup, s.centerView] = [0, "editors"];
					// The tree's own row is looked for by another way.
					s.settings.explorerFollowsFile = false;
				});
				flush();
				const stop = createRoot((dispose) => (Explorer(), dispose));
				const later = async (change?: (s: any) => void) => {
					if (change) st.setState(change);
					flush();
					await Bun.sleep(5);
				};
				await later();
				await later((s) => void (s.dirty = { "/ws/many/3.ssl": true }));
				expect(asked).toEqual(["/ws/many/29.ssl"]);
				await later((s) => void (s.groups[0].active = "/ws/many/3.ssl"));
				expect(asked).toEqual(["/ws/many/29.ssl", "/ws/many/3.ssl"]);
				stop();
			},
		);
		(document as any).querySelector = before;
		st.setState((s) => void ((s.settings.explorerFollowsFile = follows), (s.groups = [{ tabs: [], active: null }]), (s.dirty = {})));
		flush();
	});

	test("[KNOB-06][KNOB-07][KNOB-08][REQ-09][REQ-19][REQ-20][REQ-21][REQ-22] keybinding default, live Solid 2.0.3 multi-root panel mounts (Explorer, Git, Settings, StatusBar, StyleProfile, Docs, Health, Debug), and behavioral RO command guards", async () => {
		const { DEFAULT_KEYS, commands, runCommand } = await import("../src/view/commands");
		// KNOB-08: ctrl+shift+n bound to new-window.
		expect(DEFAULT_KEYS["ctrl+shift+n"]).toBe("new-window");
		for (const id of ["new-window", "add-workspace-folder", "save-workspace-as", "close-workspace", "toggle-primary-readonly", "manage-workspace-folders"]) {
			expect(commands.some((c) => c.id === id), `command ${id}`).toBe(true);
		}

		const rootA = "/ws/live-mount-a";
		const rootB = "/ws/live-mount-b";
		const warnings: string[] = [];
		const origWarn = console.warn;
		console.warn = (...a: any[]) => warnings.push(a.map(String).join(" "));
		try {
			await withMockBackendWs(
				(method) => {
					if (method === "settings") return { user: {}, workspace: {}, folder: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
					if (method === "themes") return [];
					if (method === "recent") return [];
					if (method === "list") return [];
					if (method === "files") return [`${rootA}/Bench.ssl`, `${rootB}/Shared.ssl`];
					if (method === "docs") return [];
					if (method === "project") return { name: "A", path: `${rootA}/.ssl-studio/project.toml`, configured: true, docs: "docs", schema: "schema", plans: "design", code: "src", tests: "tests" };
					if (method === "gitRepos") return [];
					if (method === "gitStatus") return { isRepo: false, branch: "", files: [], ahead: 0, behind: 0 };
					if (method === "historyStats") return { workspaceSnapshots: 0, workspaceBytes: 0, totalSnapshots: 0, totalBytes: 0, pinnedSnapshots: 0 };
					if (method === "terminalProfiles") return [{ id: "bash", label: "Bash", isDefault: true }];
					if (method === "customizations") return { instructions: [], skills: [], agents: [], prompts: [], mcpServers: [] };
					if (method === "unsavedCount") return undefined;
					if (method === "read") return { text: "// bench\n", mtime: 1 };
					return null;
				},
				async () => {
					const st = await import("../src/view/state");
					const { Explorer } = await import("../src/view/panels/Explorer");
					const { GitPanel } = await import("../src/view/panels/Git");
					const { SettingsView } = await import("../src/view/Settings");
					const { StatusBar } = await import("../src/view/StatusBar");
					const { StyleProfile } = await import("../src/view/StyleProfile");
					const { Docs } = await import("../src/view/panels/Docs");
					const { Health } = await import("../src/view/panels/Health");
					const { DebugPanel } = await import("../src/view/panels/Debug");

					st.setState((s) => {
						s.workspace = {
							id: rootA,
							root: rootA,
							name: "live-mount-a (Workspace)",
							folders: [
								{ path: rootA, name: "Primary A", primary: true, readOnly: true },
								{ path: rootB, name: "Secondary B", primary: false, readOnly: false },
							],
						};
						s.messages = [];
					});
					flush();

					// REQ-21 behavioral guard: running `new-plan` with Read-Only Primary refuses with notice and zero prompts/writes.
					await runCommand("new-plan");
					flush();
					expect(snapshot(st.state).messages.some((m) => /read-only/i.test(m.text))).toBe(true);

					// REQ-19 / REQ-22 behavioral helper check: workspace-relative paths prefix folder display names cleanly.
					expect(st.relativeInWorkspace(`${rootB}/Shared.ssl`)).toBe("Secondary B/Shared.ssl");
					expect(st.relativeInWorkspace(`${rootA}/Bench.ssl`)).toBe("Primary A/Bench.ssl");

					// KNOB-07 behavioral persistence: git.reposOpen survives in localStorage and Git mounts cleanly under Solid 2.0.3.
					localStorage.setItem("git.reposOpen", "false");
					const disposers: (() => void)[] = [];
					try {
						for (const mount of [
							() => Explorer(),
							() => GitPanel(),
							() => SettingsView(),
							() => StatusBar(),
							() => StyleProfile(),
							() => Docs(),
							() => Health(),
							() => DebugPanel(),
						]) {
							disposers.push(
								createRoot((d) => {
									mount();
									return d;
								}),
							);
						}
						flush();
						// Exercise live reactive folder transitions (unlock Primary, promote Secondary) while all 8 panels are mounted!
						st.setState((s) => {
							s.workspace = {
								id: rootB,
								root: rootB,
								name: "Secondary B (Workspace)",
								folders: [
									{ path: rootA, name: "Primary A", primary: false, readOnly: false },
									{ path: rootB, name: "Secondary B", primary: true, readOnly: false },
								],
							};
						});
						flush();
						await Bun.sleep(25);
					} finally {
						for (const d of disposers) d();
						localStorage.removeItem("git.reposOpen");
						st.setState((s) => {
							s.workspace = null;
							s.messages = [];
						});
						flush();
					}
				},
			);
			// Zero Solid 2.0.3 [STRICT_READ_UNTRACKED] / [PRIMITIVE_IN_EFFECT_CALLBACK] warnings across all 8 mounted multi-root views!
			expect(warnings.filter((w) => w.includes("STRICT_READ_UNTRACKED"))).toEqual([]);
			expect(warnings.filter((w) => w.includes("PRIMITIVE_IN_EFFECT_CALLBACK"))).toEqual([]);
		} finally {
			console.warn = origWarn;
		}
	});

	test("[CTR-09] all 27 built-in themes meet WCAG AA (>= 4.5:1) contrast for multi-root badges, banners, and repo headers", () => {
		const parseHex = (h: string): [number, number, number] => [
			parseInt(h.slice(1, 3), 16),
			parseInt(h.slice(3, 5), 16),
			parseInt(h.slice(5, 7), 16),
		];
		const toHex = (r: number, g: number, b: number) =>
			`#${[r, g, b].map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0")).join("")}`;
		const mix = (fg: string, pct: number, bg: string) => {
			const [r1, g1, b1] = parseHex(fg);
			const [r2, g2, b2] = parseHex(bg);
			const t = pct / 100;
			return toHex(r1 * t + r2 * (1 - t), g1 * t + g2 * (1 - t), b1 * t + b2 * (1 - t));
		};

		const themes = [
			...allOklchThemes().map((t) => ({
				name: t.name,
				strongFg: t.studio.strongFg,
				sideBg: t.studio.sideBg,
				panelBg: t.studio.panelBg,
				accent: t.studio.accent,
				warning: t.studio.warning,
			})),
			...(
				[
					["Classic Dark", dark],
					["Classic Light", light],
				] as const
			).map(([name, t]) => ({
				name,
				strongFg: t.colors["tab.activeForeground"]!,
				sideBg: t.colors["sideBar.background"]!,
				panelBg: t.colors["panel.background"] ?? t.colors["sideBar.background"]!,
				accent: t.colors["focusBorder"]!,
				warning: t.colors["editorWarning.foreground"]!,
			})),
		];
		expect(themes).toHaveLength(27);

		for (const t of themes) {
			expect(contrast(t.strongFg, mix(t.accent, 16, t.sideBg)), `${t.name} .ws-badge-primary`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(t.strongFg, mix(t.warning, 16, t.sideBg)), `${t.name} .ws-badge-ro`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(t.strongFg, mix(t.warning, 12, t.sideBg)), `${t.name} .panel-ro-banner`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(t.strongFg, mix(t.accent, 16, t.panelBg)), `${t.name} .file-browser-root-pill.active`).toBeGreaterThanOrEqual(TEXT);
		}
	});
});

describe("Pass 1 QA Bug Ratchets — View, LSP Rename & Commands (Red -> Green)", () => {
	test("[CTR-03][ERR-05][STATE-07][STATE-04] D1 & D8: isPrimaryReadOnly fails closed under RO parent and setFolderReadOnly catches dirty nested child files", async () => {
		const parentDir = "/ws/parent-ro";
		const childDir = "/ws/parent-ro/nested-primary";
		const childFile = `${childDir}/dirty.ssl`;
		const ws: Workspace = {
			id: childDir,
			root: childDir,
			name: "nested-primary (Workspace)",
			folders: [
				{ path: parentDir, name: "Parent", primary: false, readOnly: true },
				{ path: childDir, name: "Nested", primary: true, readOnly: false },
			],
		};

		await withMockBackendWs(
			(method) => {
				if (method === "read") return { text: "// disk\n", mtime: 1 };
				if (method === "settings") return { user: {}, workspace: {}, folder: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
				if (method === "themes") return [];
				if (method === "recent") return [];
				if (method === "unsavedCount") return undefined;
				return null;
			},
			async () => {
				const st = await import("../src/view/state");
				try {
					// D1: Primary is nested under an RO parent -> isPrimaryReadOnly() MUST be true!
					st.setState((s) => {
						s.workspace = ws;
					});
					flush();
					expect(st.isPrimaryReadOnly()).toBe(true);

					// D8: Parent is initially writable; child has dirty file -> locking parent MUST prompt Save & Lock / Discard & Lock!
					const writableWs: Workspace = {
						...ws,
						folders: [
							{ path: parentDir, name: "Parent", primary: false, readOnly: false },
							{ path: childDir, name: "Nested", primary: true, readOnly: false },
						],
					};
					st.setState((s) => {
						s.workspace = writableWs;
						s.groups = [{ tabs: [], active: null }];
						s.activeGroup = 0;
						s.dirty = {};
					});
					flush();
					await st.openFile(childFile);
					st.documents.get(st.canonical(childFile))!.model.setValue("// unsaved nested edit\n");
					st.setState((s) => {
						s.dirty[st.canonical(childFile)] = true;
					});
					flush();

					let promptedButtons: string[] = [];
					chooseHandler = (_prompt, opts) => {
						promptedButtons = opts ?? [];
						return null; // Cancel lock
					};
					expect(await st.setFolderReadOnly(parentDir, true)).toBe(false);
					expect(promptedButtons).toEqual(["Save & Lock", "Discard & Lock"]);
				} finally {
					chooseHandler = () => null;
					st.setState((s) => {
						s.workspace = null;
						s.groups = [{ tabs: [], active: null }];
						s.dirty = {};
					});
					flush();
				}
			},
		);
	});

	test("[REQ-09][REQ-10][REQ-12][REQ-17][REQ-19][REQ-21] D2, D3, D10a, D10c: RO edit commands refuse, Secondary Git Blame & Citation work, failed save rollback preserves active folder settings", async () => {
		const rootPrimary = "/ws/primary";
		const rootSec = "/ws/secondary";
		const secSsl = `${rootSec}/src/Util.ssl`;
		const secMd = `${rootSec}/docs/Note.md`;
		const blameCalls: { path: string; line: number }[] = [];
		const clipboardTexts: string[] = [];
		let failNextSave = false;
		const baseSettings: Settings = { ...structuredClone(DEFAULT_SETTINGS), fontSize: 13 };
		const secSettings: Settings = { ...structuredClone(DEFAULT_SETTINGS), fontSize: 18 };

		await withMockBackendWs(
			(method, args) => {
				if (method === "read") {
					const p = String(args[0]);
					if (p.endsWith(".md")) return { text: "# Doc\n\n## Alpha\n\n```sql\nselect 1;\n```\n", mtime: 10 };
					return { text: ":PROCEDURE Util;\n:ENDPROC;\n", mtime: 10 };
				}
				if (method === "gitBlameLine") {
					blameCalls.push({ path: String(args[0]), line: Number(args[1]) });
					return { sha: "abc1234567890", shortSha: "abc1234", author: "Dev", date: "2026-12-01", summary: "Update Util", filename: "src/Util.ssl" };
				}
				if (method === "clipboard") {
					clipboardTexts.push(String(args[0]));
					return true;
				}
				if (method === "settings") {
					const folderRoot = args[0] as string | undefined;
					if (folderRoot === rootSec) return { user: {}, workspace: {}, folder: { fontSize: 18 }, effective: secSettings, problems: [] };
					return { user: {}, workspace: {}, folder: {}, effective: baseSettings, problems: [] };
				}
				if (method === "saveSettings") {
					if (failNextSave) throw new Error("simulated write failure");
					return baseSettings;
				}
				if (method === "themes") return [];
				if (method === "recent") return [];
				if (method === "unsavedCount") return undefined;
				return null;
			},
			async () => {
				const st = await import("../src/view/state");
				const { runCommand } = await import("../src/view/commands");
				const { runMonacoMarkdownAction } = await import("../src/view/editor/markdownKeys");
				const { insertMermaidInMd, insertSnippet, insertTableInMd, insertTemplate } = await import("../src/view/panels/Palette");
				const { insertMarkdownTemplate, insertCalloutInteractive, insertImageInteractive, manageTemplates } = await import("../src/view/templater");

				const ws: Workspace = {
					id: "/ws/team.ssl-workspace",
					root: rootPrimary,
					name: "team",
					workspaceFile: "/ws/team.ssl-workspace",
					folders: [
						{ path: rootPrimary, name: "Primary", primary: true, readOnly: true },
						{ path: rootSec, name: "Shared", primary: false, readOnly: true },
					],
				};
				try {
					st.setState((s) => {
						s.workspace = ws;
						s.groups = [{ tabs: [], active: null }];
						s.activeGroup = 0;
						s.messages = [];
						s.dirty = {};
					});
					flush();

					await st.loadSettings(true);
					await st.openFile(secSsl);
					await st.openFile(secMd);
					flush();
					expect(st.activePath()).toBe(st.canonical(secMd));
					expect(st.activeDoc()?.path).toBe(st.canonical(secMd));
					st.syncActiveFolderSettings();
					flush();

					// D2: Programmatic RO edits on secMd MUST refuse and keep model unchanged!
					const mdDoc = st.documents.get(st.canonical(secMd))!;
					const originalMd = mdDoc.model.getValue();
					let execCalled = 0;
					const fakeEditor: any = {
						getModel: () => mdDoc.model,
						getSelection: () => new MockRange(1, 1, 1, 5),
						getPosition: () => ({ lineNumber: 5, column: 2 }),
						setSelection: () => {},
						setPosition: () => {},
						revealPositionInCenterIfOutsideViewport: () => {},
						pushUndoStop: () => {},
						executeEdits: () => {
							execCalled++;
							return true;
						},
						focus: () => {},
						getDomNode: () => ({ offsetParent: {} }),
						getContribution: () => ({
							insert: () => {
								execCalled++;
							},
						}),
					};
					expect(runMonacoMarkdownAction(fakeEditor, "md-bold")).toBe(false);
					expect(execCalled).toBe(0);

					st.setState((s) => {
						s.messages = [];
					});
					insertTemplate({ label: "Test", body: () => "INSERTED" } as any);
					expect(mdDoc.model.getValue()).toBe(originalMd);
					expect(snapshot(st.state).messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

					st.setState((s) => {
						s.messages = [];
					});
					flush();
					expect(await insertTableInMd()).toBe(false);
					flush();
					expect(mdDoc.model.getValue()).toBe(originalMd);
					expect(snapshot(st.state).messages.map((m) => `${m.kind}:${m.text}`).join(" | ")).toMatch(/error:.*read-only/i);

					st.setState((s) => {
						s.messages = [];
					});
					expect(await insertMermaidInMd()).toBe(false);
					expect(mdDoc.model.getValue()).toBe(originalMd);
					expect(snapshot(st.state).messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

					st.setState((s) => {
						s.messages = [];
					});
					await insertSnippet({ path: "/ws/primary/s.ssl", name: "s.ssl", rel: "s.ssl" } as any, async () => "SNIPPET");
					expect(mdDoc.model.getValue()).toBe(originalMd);
					expect(snapshot(st.state).messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

					st.setState((s) => {
						s.messages = [];
					});
					runCommand("md-toc");
					await Bun.sleep(20);
					expect(mdDoc.model.getValue()).toBe(originalMd);
					expect(snapshot(st.state).messages.some((m) => /Updated table of contents/i.test(m.text))).toBe(false);

					st.setState((s) => {
						s.messages = [];
					});
					runCommand("md-format-code-block");
					await Bun.sleep(20);
					expect(mdDoc.model.getValue()).toBe(originalMd);
					expect(snapshot(st.state).messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

					st.setState((s) => {
						s.messages = [];
					});
					await insertMarkdownTemplate({ id: "t1", name: "T1", description: "", group: "general", content: "BODY" } as any);
					expect(mdDoc.model.getValue()).toBe(originalMd);
					expect(snapshot(st.state).messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

					st.setState((s) => {
						s.messages = [];
					});
					await insertCalloutInteractive("note");
					expect(mdDoc.model.getValue()).toBe(originalMd);
					expect(snapshot(st.state).messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

					st.setState((s) => {
						s.messages = [];
					});
					await insertImageInteractive();
					expect(snapshot(st.state).messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

					st.setState((s) => {
						s.messages = [];
					});
					await manageTemplates();
					expect(snapshot(st.state).messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

					// D3: Secondary-folder Git Blame MUST invoke backend.gitBlameLine (never "Open a workspace file first.")!
					st.setState((s) => {
						s.groups[0]!.active = st.canonical(secSsl);
						s.messages = [];
					});
					flush();
					runCommand("git-blame-line");
					await Bun.sleep(25);
					expect(blameCalls.some((c) => c.path === st.canonical(secSsl))).toBe(true);
					expect(snapshot(st.state).messages.some((m) => /Open a workspace file first/i.test(m.text))).toBe(false);

					// D10c: copy-code-citation on Secondary file MUST label with <folder>/ path (not ../secondary/...)!
					clipboardTexts.length = 0;
					runCommand("copy-code-citation");
					await Bun.sleep(25);
					expect(clipboardTexts.length).toBeGreaterThan(0);
					expect(clipboardTexts.at(-1)!).toContain("Shared/src/Util.ssl");
					expect(clipboardTexts.at(-1)!).not.toContain("..");

					// D10a: Failed saveSetting rollback MUST preserve active folder override (18), NOT overwrite with workspace base (13)!
					st.syncActiveFolderSettings();
					flush();
					expect(snapshot(st.state).settings.fontSize).toBe(18);
					failNextSave = true;
					await st.saveSetting({ fontSize: 22 }, "user");
					flush();
					expect(snapshot(st.state).settings.fontSize).toBe(18);
				} finally {
					failNextSave = false;
					st.setState((s) => {
						s.workspace = null;
						s.groups = [{ tabs: [], active: null }];
					});
					flush();
				}
			},
		);
	});

	test("[REQ-11][CTR-08] cross-file textDocument/rename aborts cleanly when any returned edit targets a read-only folder", async () => {
		const sentLsp: any[] = [];
		let registeredRenameProvider: any = null;
		const { monaco } = await import("../src/view/editor/monaco");
		const origRegRename = (monaco.languages as any).registerRenameProvider;
		(monaco.languages as any).registerRenameProvider = (_lang: string, provider: any) => {
			registeredRenameProvider = provider;
			return { dispose() {} };
		};
		try {
			await withMockBackendWs(
				(method, args) => {
					if (method === "lspSend") sentLsp.push(JSON.parse(String(args[0])));
					return null;
				},
				async ({ push }) => {
					const { registerProviders, session } = await import("../src/view/lsp/session");
					const notices: string[] = [];
					registerProviders((msg) => notices.push(msg));
					expect(registeredRenameProvider).toBeDefined();

					const prevReadOnly = session.isPathReadOnly;
					session.reset();
					session.isPathReadOnly = (fsPath) => fsPath.startsWith("/ws/ro-lib");
					session.setRoot("/ws/primary", [
						{ path: "/ws/primary", name: "Primary" },
						{ path: "/ws/ro-lib", name: "RO Lib" },
					]);
					push("lspState", { state: "running" });
					for (let i = 0; i < 200 && !sentLsp.some((m) => m.method === "initialize"); i++) await Bun.sleep(20);
					const initReq = sentLsp.find((m) => m.method === "initialize");
					push("lsp", JSON.stringify({ jsonrpc: "2.0", id: initReq.id, result: { capabilities: { renameProvider: true } } }));
					await Bun.sleep(15);

					const primaryModel = createMockModel(":PROCEDURE Foo;\n:ENDPROC;\n", "ssl", MockUri.file("/ws/primary/app.ssl"));
					const renamePromise = registeredRenameProvider.provideRenameEdits(primaryModel, { lineNumber: 1, column: 12 }, "Bar");
					await Bun.sleep(15);
					const renameReq = sentLsp.find((m) => m.method === "textDocument/rename");
					expect(renameReq).toBeDefined();
					// Server returns edits touching BOTH writable primary AND read-only secondary!
					push(
						"lsp",
						JSON.stringify({
							jsonrpc: "2.0",
							id: renameReq.id,
							result: {
								changes: {
									"file:///ws/primary/app.ssl": [{ range: { start: { line: 0, character: 11 }, end: { line: 0, character: 14 } }, newText: "Bar" }],
									"file:///ws/ro-lib/ref.ssl": [{ range: { start: { line: 2, character: 0 }, end: { line: 2, character: 3 } }, newText: "Bar" }],
								},
							},
						}),
					);

					const res = await renamePromise;
					expect(res.edits).toEqual([]);
					expect(res.rejectReason).toMatch(/read-only/i);
					expect(notices.some((n) => /read-only/i.test(n))).toBe(true);

					session.isPathReadOnly = prevReadOnly;
					session.reset();
					primaryModel.dispose();
				},
			);
		} finally {
			(monaco.languages as any).registerRenameProvider = origRegRename;
		}
	});

	test("[REQ-03][REQ-07][REQ-21][KNOB-05][STATE-06][CTR-06] D4, D6, D7, D9: Settings @folder schema filtering, workspaceKey stability across Primary switch, and RO workspace settings guard", async () => {
		const { parseSettingsQuery, settingMatchesQuery, SETTINGS_SCHEMA } = await import("../src/shared/settingsSchema");
		const st = await import("../src/view/state");

		// D4 behavioral: `@folder` filter parses cleanly and filters to folder-overridable settings (excluding user-only settings).
		const pq = parseSettingsQuery("@folder");
		expect(pq.scopeFilter).toBe("folder");
		const folderMatches = SETTINGS_SCHEMA.filter((s) =>
			settingMatchesQuery(s, pq, { user: {}, workspace: {}, folder: { fontSize: 16 } }, "folder", () => 1),
		);
		expect(folderMatches.length).toBeGreaterThan(0);
		expect(folderMatches.every((s) => s.scope !== "user")).toBe(true);

		// D7 behavioral: workspaceKey stays stable across Primary switch on a saved .ssl-workspace file.
		const wsFile = "/ws/team.ssl-workspace";
		const before: Workspace = {
			id: wsFile,
			root: "/ws/a",
			name: "team",
			workspaceFile: wsFile,
			folders: [
				{ path: "/ws/a", name: "A", primary: true, readOnly: false },
				{ path: "/ws/b", name: "B", primary: false, readOnly: false },
			],
		};
		const afterPrimarySwitch: Workspace = {
			...before,
			root: "/ws/b",
			folders: [
				{ path: "/ws/a", name: "A", primary: false, readOnly: false },
				{ path: "/ws/b", name: "B", primary: true, readOnly: false },
			],
		};
		expect(st.workspaceKey(before)).toBe(wsFile);
		expect(st.workspaceKey(afterPrimarySwitch)).toBe(wsFile);

		// D9 behavioral: isWorkspaceSettingsReadOnly locks workspace StyleProfile/settings when .ssl-workspace is inside an RO folder.
		const lockedFileWs: Workspace = {
			id: "/ws/a/team.ssl-workspace",
			root: "/ws/a",
			name: "team",
			workspaceFile: "/ws/a/team.ssl-workspace",
			folders: [
				{ path: "/ws/a", name: "A", primary: true, readOnly: true },
				{ path: "/ws/b", name: "B", primary: false, readOnly: false },
			],
		};
		expect(st.isWorkspaceSettingsReadOnly(lockedFileWs)).toBe(true);
		expect(st.isWorkspaceSettingsReadOnly(before)).toBe(false);
	});
});

describe("Pass 2 QA Bug Ratchets — N1, N2, N3, N4 (Red -> Green)", () => {
	test("[REQ-09][ERR-05] N3: renameHeadingAcrossWorkspace and recordDocApproval refuse Secondary RO Markdown files without prompting or corrupting Primary docs", async () => {
		const rootPrimary = "/ws/primary";
		const rootSec = "/ws/secondary-ro";
		const primaryRefMd = `${rootPrimary}/docs/Guide.md`;
		const secRoMd = `${rootSec}/docs/RefGuide.md`;
		const writeCalls: { path: string; text: string }[] = [];
		const askPrompts: string[] = [];
		const choosePrompts: string[] = [];

		await withMockBackendWs(
			(method, args) => {
				if (method === "read") {
					const p = String(args[0]);
					if (p === secRoMd) return { text: "# Reference\n\n## Old Heading\n\nDetails.\n", mtime: 10 };
					if (p === primaryRefMd) return { text: "# Guide\n\nSee [[RefGuide#Old Heading]].\n", mtime: 10 };
					return { text: "", mtime: 10 };
				}
				if (method === "write") {
					writeCalls.push({ path: String(args[0]), text: String(args[1]) });
					return { mtime: 11 };
				}
				if (method === "gitLog") return [];
				if (method === "settings") return { user: {}, workspace: {}, folder: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
				if (method === "themes") return [];
				if (method === "recent") return [];
				if (method === "unsavedCount") return undefined;
				return null;
			},
			async () => {
				const st = await import("../src/view/state");
				const { renameHeadingAcrossWorkspace, recordDocApproval } = await import("../src/view/projectDocs");
				const prevAsk = askHandler;
				const prevChoose = chooseHandler;
				askHandler = (q) => {
					askPrompts.push(q);
					return "Renamed Heading";
				};
				chooseHandler = (q, opts) => {
					choosePrompts.push(q);
					return opts?.[0] ?? null;
				};
				try {
					st.setState((s) => {
						s.workspace = {
							id: "/ws/team.ssl-workspace",
							root: rootPrimary,
							name: "team",
							workspaceFile: "/ws/team.ssl-workspace",
							folders: [
								{ path: rootPrimary, name: "Primary", primary: true, readOnly: false },
								{ path: rootSec, name: "Ref Lib", primary: false, readOnly: true },
							],
						};
						s.project = { configured: true, name: "team", docs: "docs", schema: "schema", tests: "tests", code: "src" } as any;
						s.groups = [{ tabs: [], active: null }];
						s.activeGroup = 0;
						s.messages = [];
					});
					flush();

					await st.openFile(primaryRefMd);
					await st.openFile(secRoMd);
					flush();

					// Rename heading on Secondary RO file while Primary is writable -> MUST refuse immediately with 0 prompts and 0 writes!
					await renameHeadingAcrossWorkspace(secRoMd, 3);
					flush();
					expect(askPrompts).toEqual([]);
					expect(choosePrompts).toEqual([]);
					expect(writeCalls).toEqual([]);
					expect(st.documents.get(st.canonical(secRoMd))!.model.getValue()).toContain("## Old Heading");
					expect(st.documents.get(st.canonical(primaryRefMd))!.model.getValue()).toContain("[[RefGuide#Old Heading]]");
					expect(snapshot(st.state).messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

					// Record approval on Secondary RO file while Primary is writable -> MUST refuse immediately with 0 prompts and 0 writes!
					st.setState((s) => {
						s.messages = [];
					});
					flush();
					await recordDocApproval(secRoMd);
					flush();
					expect(askPrompts).toEqual([]);
					expect(choosePrompts).toEqual([]);
					expect(writeCalls).toEqual([]);
					expect(snapshot(st.state).messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);
				} finally {
					askHandler = prevAsk;
					chooseHandler = prevChoose;
					st.setState((s) => {
						s.workspace = null;
						s.project = null;
						s.groups = [{ tabs: [], active: null }];
					});
					flush();
				}
			},
		);
	});

	test("[CTR-03][REQ-07][REQ-08][STATE-07] N4: readOnlyFolderForPath resolves enclosing RO ancestor, Explorer root menu disables writes & unlocks ancestor, and saveWorkspaceAs skips locked nested child", async () => {
		const wf = await import("../src/shared/workspaceFile");
		const parentRo = { path: "/ws/parent", name: "Parent Locked", primary: false, readOnly: true };
		const nestedChild = { path: "/ws/parent/child", name: "Nested Child", primary: false, readOnly: false };
		const nestedChildAlsoRo = { path: "/ws/parent/child", name: "Nested Child", primary: false, readOnly: true };
		const writableRoot = { path: "/ws/writable", name: "Writable Root", primary: false, readOnly: false };

		// 1. readOnlyFolderForPath returns enclosing RO parent for nested writable child (and outermost RO ancestor if both are locked).
		expect(typeof (wf as any).readOnlyFolderForPath).toBe("function");
		expect((wf as any).readOnlyFolderForPath([parentRo, nestedChild, writableRoot], "/ws/parent/child/app.ssl")?.path).toBe("/ws/parent");
		expect((wf as any).readOnlyFolderForPath([parentRo, nestedChildAlsoRo, writableRoot], "/ws/parent/child/app.ssl")?.path).toBe("/ws/parent");
		expect((wf as any).readOnlyFolderForPath([parentRo, nestedChild, writableRoot], "/ws/writable/app.ssl")).toBeNull();

		// 2. Explorer root menu for nested child inside RO parent omits New File / New Folder / Paste and labels unlock with enclosing blocker name.
		const entries = menuEntriesFor("dir", nestedChild.path, [parentRo.path, nestedChild.path], true, {
			readOnly: true,
			workspaceFolder: { primary: false, readOnly: false, readOnlyBlockerName: parentRo.name, canRemove: true } as any,
		});
		const labels = entries.filter((e): e is Exclude<typeof e, string> => typeof e === "object" && e !== null).map((e) => e.label);
		expect(labels).not.toContain("New file…");
		expect(labels).not.toContain("New folder…");
		expect(labels).not.toContain("Paste");
		expect(labels.some((l) => /Unlock.*Parent Locked/i.test(l))).toBe(true);

		// 3. saveWorkspaceAs browser default path skips nested child beneath RO parent and chooses truly writable root!
		const askedDefaults: string[] = [];
		await withMockBackendWs(
			(method) => {
				if (method === "settings") return { user: {}, workspace: {}, folder: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
				if (method === "themes") return [];
				if (method === "recent") return [];
				if (method === "unsavedCount") return undefined;
				return null;
			},
			async () => {
				const st = await import("../src/view/state");
				const prevInfo = snapshot(st.state).info;
				const prevAsk = askHandler;
				askHandler = (_q, def) => {
					askedDefaults.push(def ?? "");
					return null;
				};
				try {
					st.setState((s) => {
						s.info = { host: "web" } as any;
						s.workspace = {
							id: "/ws/parent/child",
							root: "/ws/parent/child",
							name: "nested-ws",
							folders: [
								{ path: "/ws/parent", name: "Parent Locked", primary: false, readOnly: true },
								{ path: "/ws/parent/child", name: "Nested Child", primary: true, readOnly: false },
								{ path: "/ws/writable", name: "Writable Root", primary: false, readOnly: false },
							],
						};
					});
					flush();

					await st.saveWorkspaceAs();
					expect(askedDefaults.length).toBe(1);
					expect(askedDefaults[0]!.startsWith("/ws/writable/")).toBe(true);
				} finally {
					askHandler = prevAsk;
					st.setState((s) => {
						s.info = prevInfo;
						s.workspace = null;
					});
					flush();
				}
			},
		);

		// 4. Unlock pills, RO notices, and nested-RO display use readOnlyFolderForPath / isPathReadOnly (never dead folderForPath / raw f.readOnly).
		expect(readSrc("src/view/editor/EditorGroup.tsx")).toContain("readOnlyFolderForPath");
		expect(readSrc("src/view/StatusBar.tsx")).toContain("readOnlyFolderForPath");
		expect(readSrc("src/view/editor/TableView.tsx")).toContain("readOnlyFolderForPath");
		expect(readSrc("src/view/blocks/BlocksView.tsx")).toContain("readOnlyFolderForPath");
		expect(readSrc("src/view/panels/Explorer.tsx")).toContain("readOnlyFolderForPath");
		expect(readSrc("src/view/dialogs.tsx")).toContain("isPathReadOnly(folder.path)");
		expect(readSrc("src/view/commands.ts")).toContain("readOnlyFolderForPath");
	});

	test("[REQ-09][REQ-21][ERR-05] N1 & N2: Objects Outline and MarkdownInspector guard every Read-Only Markdown edit surface", async () => {
		const rootSec = "/ws/ro-sec";
		const roMd = `${rootSec}/RefGuide.md`;
		await withMockBackendWs(
			(method) => {
				if (method === "settings") return { user: {}, workspace: {}, folder: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
				if (method === "themes") return [];
				if (method === "recent") return [];
				if (method === "unsavedCount") return undefined;
				return null;
			},
			async () => {
				const st = await import("../src/view/state");
				const objectsMod = await import("../src/view/panels/Objects");
				const model = createMockModel("# Guide\n\n## Alpha\n\n## Beta\n", "markdown", MockUri.file(roMd));
				try {
					st.setState((s) => {
						s.workspace = {
							id: rootSec,
							root: rootSec,
							name: "ro-sec",
							folders: [{ path: rootSec, name: "RO Sec", primary: true, readOnly: true }],
						};
					});
					flush();
					// Behavioral N1 ratchet: applyMinimalModelEdit MUST refuse RO file models without mutating text.
					expect(typeof (objectsMod as any).applyMinimalModelEdit).toBe("function");
					expect((objectsMod as any).applyMinimalModelEdit(model, "# Guide\n\n## Beta\n\n## Alpha\n")).toBe(false);
					expect(model.getValue()).toBe("# Guide\n\n## Alpha\n\n## Beta\n");
				} finally {
					model.dispose();
					st.setState((s) => {
						s.workspace = null;
					});
					flush();
				}
			},
		);

		// N1 contract checks in Objects.tsx: RO disables drag reorder, section transform, and Outline menu write items.
		const objSrc = readSrc("src/view/panels/Objects.tsx");
		expect(objSrc).toContain("isPathReadOnly");
		expect(objSrc).toMatch(/canReorder\s*=\s*\(\)\s*=>.*!isPathReadOnly/);
		expect(objSrc).toContain("disabled: isRo || !canMoveUp");
		expect(objSrc).toContain("disabled: isRo || !canPromote");

		// N2 contract checks in MarkdownInspector.tsx: applyDocTextUpdate, linkifyUnlinkedMention, and Link button respect isPathReadOnly.
		const inspSrc = readSrc("src/view/panels/MarkdownInspector.tsx");
		expect(inspSrc).toContain("if (!d || isPathReadOnly(d.path)) return;");
		expect(inspSrc).toContain("if (isPathReadOnly(mention.path))");
		expect(inspSrc).toContain("disabled={isPathReadOnly(m.path)}");
	});
});

describe("Cycle 2 Adversarial QA Bug Ratchets — View & Solid 2.0.3 Live Mounts (D1, D2, D4, D5, D6, D7, D9, D10)", () => {
	test("[STATE-09][REQ-18][REQ-16][REQ-04][CTR-06] C2-D1: remote overlapping reset runs full reset without clobbering target Debug/Agent stores, remote Save Workspace As migrates tabs, and local mutations suppress self-echo", async () => {
		const rootA = "/ws/c2-a";
		const rootB = "/ws/c2-b";
		const rootC = "/ws/c2-c";
		const ws1File = "/ws/ws1.ssl-workspace";
		const ws2File = "/ws/ws2.ssl-workspace";
		const savedWsFile = "/ws/saved-remote.ssl-workspace";
		const ws1: Workspace = {
			id: ws1File,
			root: rootA,
			name: "ws1",
			workspaceFile: ws1File,
			folders: [
				{ path: rootA, name: "A", primary: true, readOnly: false },
				{ path: rootB, name: "B", primary: false, readOnly: false },
			],
		};
		const ws2: Workspace = {
			id: ws2File,
			root: rootA,
			name: "ws2",
			workspaceFile: ws2File,
			folders: [
				{ path: rootA, name: "A", primary: true, readOnly: false },
				{ path: rootC, name: "C", primary: false, readOnly: false },
			],
		};
		const debugSaves: { wsId?: string; state: any }[] = [];
		const debugLoads: string[] = [];
		let globalSettingsCalls = 0;

		const keptTabs = new Map<string, string>();
		await withMockBackendWs(
			(method, args) => {
				if (method === "read") return { text: "// ssl file\n", mtime: 100 };
				if (method === "settings") {
					if (args.length === 0 || args[0] === undefined) globalSettingsCalls++;
					return { user: {}, workspace: {}, folder: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
				}
				if (method === "themes") return [];
				if (method === "project") return { name: "A", path: `${rootA}/.ssl-studio/project.toml`, configured: false, docs: "docs", schema: "schema", plans: "design", code: "src", tests: "tests" };
				if (method === "recent") return [];
				if (method === "lspState") return { state: "stopped" };
				if (method === "unsavedKept") return [];
				if (method === "tabsKeep") keptTabs.set(String(args[0]), String(args[1]));
				if (method === "tabsKept") return keptTabs.get(String(args[0])) ?? null;
				if (method === "unsavedKeep") return undefined;
				if (method === "unsavedCount") return undefined;
				if (method === "debugPersistedLoad") {
					debugLoads.push(String(args[0] ?? ""));
					return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
				}
				if (method === "debugPersistedSave") {
					debugSaves.push({ wsId: args[1] as string | undefined, state: args[0] });
					return undefined;
				}
				if (method === "debugSetBreakpoints") return [];
				if (method === "agentThreadsList") return [];
				if (method === "setWorkspaceFolderOptions") {
					return {
						...ws1,
						folders: ws1.folders!.map((f) => (f.path === args[0] ? { ...f, ...(args[1] as any) } : f)),
					};
				}
				return null;
			},
			async ({ push }) => {
				const st = await import("../src/view/state");
				const dbg = await import("../src/view/debug/store");
				let fullResets = 0;
				const stopReset = st.onWorkspaceFullReset(() => {
					fullResets++;
				});
				try {
					st.setState((s) => {
						s.workspace = ws1;
						s.groups = [{ tabs: [], active: null }];
						s.activeGroup = 0;
						s.dirty = {};
						s.conflicts = {};
						s.messages = [];
					});
					flush();
					await st.openFile(`${rootA}/a.ssl`);
					await st.openFile(`${rootB}/b.ssl`);
					// Seed ws1 debug state with a watch and flush so we PROVE debugPersistedSave/Load mocks are genuinely wired (C3-9)!
					dbg.syncDebugWorkspace(st.canonical(ws1File), rootA, false, ws1File);
					// Until the store is loaded nothing of it is written, and on a busy machine that takes a while.
					const until = async (ready: () => boolean) => {
						for (let i = 0; i < 250 && !ready(); i++) await Bun.sleep(20);
					};
					await until(() => debugLoads.includes(ws1File));
					dbg.addWatch("nWs1Only");
					for (let i = 0; i < 250 && !debugSaves.some((d) => d.wsId === ws1File); i++) {
						await Bun.sleep(20);
						await dbg.flushDebugPersistedState();
					}
					flush();
					expect(debugLoads).toContain(ws1File);
					expect(debugSaves.some((d) => d.wsId === ws1File)).toBe(true);
					debugSaves.length = 0;

					// (a) Overlapping remote full workspace switch ([A, B] -> [A, C]) with reason: "reset"
					// MUST run full resets, load ws2's store, and MUST NOT overwrite ws2's DebugStateStore with ws1's watches!
					await (st.handleRemoteWorkspaceChange as any)(ws2, "reset");
					flush();
					await until(() => debugLoads.includes(ws2File));
					await Bun.sleep(40);
					expect(fullResets).toBe(1);
					expect(debugLoads).toContain(ws2File);
					expect(debugSaves.some((d) => d.wsId === ws2File)).toBe(false);
					expect(snapshot(st.state).workspace?.workspaceFile).toBe(ws2File);

					// (b) Remote Save Workspace As… (reason: "mutation") MUST migrate persisted tabs to savedWsFile so reload keeps them!
					await st.openFile(`${rootA}/keep1.ssl`);
					await st.openFile(`${rootC}/keep2.ssl`);
					flush();
					const savedRemoteWs: Workspace = {
						...ws2,
						id: savedWsFile,
						workspaceFile: savedWsFile,
						name: "saved-remote",
					};
					await (st.handleRemoteWorkspaceChange as any)(savedRemoteWs, "mutation");
					flush();
					for (let i = 0; i < 250 && !keptTabs.has(savedWsFile); i++) await Bun.sleep(20);
					const savedTabsRaw = keptTabs.get(savedWsFile);
					expect(savedTabsRaw!).toContain("keep1.ssl");
					expect(savedTabsRaw!).toContain("keep2.ssl");

					// (c) Local live mutation suppresses self-echoed workspaceChanged(reason: "mutation") so it doesn't double-run.
					globalSettingsCalls = 0;
					const updated = {
						...ws1,
						folders: [
							{ path: rootA, name: "A", primary: true, readOnly: false },
							{ path: rootB, name: "B-Local", primary: false, readOnly: false },
						],
					};
					st.setState((s) => {
						s.workspace = ws1;
					});
					flush();
					// Simulate server broadcasting workspaceChanged(reason: "mutation") during local renameWorkspaceFolder!
					const renamePromise = st.renameWorkspaceFolder(rootB, "B-Local");
					push("workspaceChanged", { workspace: updated, reason: "mutation" });
					expect(await renamePromise).toBe(true);
					await Bun.sleep(25);
					// Only applyLiveWorkspaceChange should have triggered loadSettings() (1 top-level backend.settings(), NOT 2).
					expect(globalSettingsCalls).toBe(1);
				} finally {
					stopReset();
					st.setState((s) => {
						s.workspace = null;
						s.groups = [{ tabs: [], active: null }];
						s.dirty = {};
					});
					flush();
				}
			},
		);
	});

	test("[REQ-03][KNOB-02][KNOB-03][ERR-05] C2-D2: addWorkspaceFolder(path, { readOnly: true, name }) from Welcome preserves readOnly and name without calling openFolder", async () => {
		const refPath = "/ws/c2-ref";
		const openFolderCalls: string[] = [];
		const addCalls: any[] = [];
		await withMockBackendWs(
			(method, args) => {
				if (method === "openFolder") {
					openFolderCalls.push(String(args[0]));
					return { id: refPath, root: refPath, name: "c2-ref", folders: [{ path: refPath, name: "c2-ref", primary: true, readOnly: false }] };
				}
				if (method === "addWorkspaceFolder") {
					addCalls.push(args);
					const [p, opts] = args as [string, { readOnly?: boolean; name?: string } | undefined];
					return {
						id: p,
						root: p,
						name: opts?.name ?? "c2-ref",
						folders: [{ path: p, name: opts?.name ?? "c2-ref", primary: true, readOnly: Boolean(opts?.readOnly) }],
					};
				}
				if (method === "settings") return { user: {}, workspace: {}, folder: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
				if (method === "themes") return [];
				if (method === "project") return { name: "Ref", path: `${refPath}/.ssl-studio/project.toml`, configured: false, docs: "docs", schema: "schema", plans: "design", code: "src", tests: "tests" };
				if (method === "recent") return [];
				if (method === "info") return { app: "0.1.0-test", host: "browser", lsp: { ok: false, message: "off" } };
				if (method === "lspState") return { state: "stopped" };
				if (method === "unsavedKept") return [];
				if (method === "unsavedCount") return undefined;
				if (method === "debugPersistedLoad") return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
				if (method === "agentThreadsList") return [];
				return null;
			},
			async () => {
				const st = await import("../src/view/state");
				try {
					st.setState((s) => {
						s.workspace = null;
						s.groups = [{ tabs: [], active: null }];
					});
					flush();

					const result = await st.addWorkspaceFolder(refPath, { readOnly: true, name: "Ref" });
					flush();
					expect(openFolderCalls).toEqual([]);
					expect(addCalls.length).toBe(1);
					expect(result?.folders?.[0]).toEqual({ path: refPath, name: "Ref", primary: true, readOnly: true });
					expect(snapshot(st.state).workspace?.folders?.[0]).toEqual({ path: refPath, name: "Ref", primary: true, readOnly: true });
					expect(st.isPathReadOnly(`${refPath}/script.ssl`)).toBe(true);
				} finally {
					st.setState((s) => {
						s.workspace = null;
					});
					flush();
				}
			},
		);
	});

	test("[REQ-16] C2-D4: resolveLiveWorkspaceFixtures discovers and preserves Secondary-folder SQL fixtures", async () => {
		const rootA = "/ws/dbg-primary";
		const rootB = "/ws/dbg-secondary";
		const fixA = `${rootA}/schema/database/01_primary.sql`;
		const fixB = `${rootB}/schema/database/02_secondary_seed.sql`;
		await withMockBackendWs(
			(method, args) => {
				if (method === "list") {
					const dir = String(args[0]);
					if (dir === `${rootA}/schema` || dir === `${rootB}/schema`) return [{ path: `${dir}/database`, name: "database", kind: "dir" }, { path: `${dir}/tables.sql`, name: "tables.sql", kind: "file" }, { path: `${dir}/notes.md`, name: "notes.md", kind: "file" }];
					if (dir === `${rootA}/schema/database`) return [{ path: fixA, name: "01_primary.sql", kind: "file" }];
					if (dir === `${rootB}/schema/database`) return [{ path: fixB, name: "02_secondary_seed.sql", kind: "file" }];
					return [];
				}
				return null;
			},
			async () => {
				const st = await import("../src/view/state");
				const dbg = await import("../src/view/debug/store");
				try {
					st.setState((s) => {
						s.workspace = {
							id: rootA,
							root: rootA,
							name: "dbg-primary (Workspace)",
							folders: [
								{ path: rootA, name: "Primary", primary: true, readOnly: false },
								{ path: rootB, name: "Secondary", primary: false, readOnly: false },
							],
						};
						s.project = { name: "Primary", description: "", path: `${rootA}/.ssl-studio/project.toml`, configured: true, docs: "docs", schema: "schema", plans: "design", code: "src", tests: "tests" };
					});
					flush();

					const resolved = await dbg.resolveLiveWorkspaceFixtures([fixB, fixA]);
					expect(resolved).toEqual([fixA, fixB]);
					// The panel lists what a run takes: every .sql file of the schema folders, not those of `database` alone.
					expect(await dbg.discoverLiveWorkspaceFixtures(st.state.workspace, "schema")).toEqual([fixA, `${rootA}/schema/tables.sql`, `${rootB}/schema/tables.sql`, fixB]);
				} finally {
					st.setState((s) => {
						s.workspace = null;
						s.project = null;
					});
					flush();
				}
			},
		);
	});

	test("[REQ-03][REQ-05] C2-D5: live Solid 2.0.3 mount of Search() preserves active results across Save Workspace As… and clears on full workspace reset", async () => {
		const rootA = "/ws/search-a";
		const rootB = "/ws/search-b";
		const savedFile = "/ws/saved-search.ssl-workspace";
		const fileA = `${rootA}/Bench.ssl`;
		const warnings: string[] = [];
		const origWarn = console.warn;
		console.warn = (...a: any[]) => warnings.push(a.map(String).join(" "));

		await withMockBackendWs(
			(method) => {
				if (method === "searchScan") {
					return {
						hits: [{ path: fileA, line: 2, column: 1, length: 9, text: "BenchUnit := 'EQ-01';" }],
						timedOut: false,
						marks: { [fileA]: "m1" },
					};
				}
				if (method === "read") return { text: "// bench\nBenchUnit := 'EQ-01';\n", mtime: 1 };
				if (method === "settings") return { user: {}, workspace: {}, folder: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
				if (method === "themes") return [];
				if (method === "recent") return [];
				if (method === "unsavedCount") return undefined;
				return null;
			},
			async () => {
				const st = await import("../src/view/state");
				const searchMod = await import("../src/view/panels/Search");
				let dispose = () => {};
				try {
					searchMod.resetSearchState();
					st.setState((s) => {
						s.workspace = {
							id: rootA,
							root: rootA,
							name: "search-a (Workspace)",
							folders: [
								{ path: rootA, name: "A", primary: true, readOnly: false },
								{ path: rootB, name: "B", primary: false, readOnly: false },
							],
						};
					});
					flush();

					const fakeInput = { value: "", isConnected: false, focus() {}, select() {} } as unknown as HTMLInputElement;
					createRoot((d) => {
						dispose = d;
						searchMod.Search({ initialInputEl: fakeInput });
					});
					flush();

					// Run an active search and confirm hits are populated.
					searchMod.searchFor("BenchUnit");
					flush();
					for (const end = Date.now() + 5000; !searchMod.stepSearchResult(1) && Date.now() < end; ) await Bun.sleep(5);
					expect(searchMod.stepSearchResult(1)).toBe(true);

					// Simulate Save Workspace As… transitioning workspace.id from rootA -> savedFile (same live folders!).
					st.setState((s) => {
						s.workspace = {
							id: savedFile,
							root: rootA,
							name: "saved-search",
							workspaceFile: savedFile,
							folders: [
								{ path: rootA, name: "A", primary: true, readOnly: false },
								{ path: rootB, name: "B", primary: false, readOnly: false },
							],
						};
					});
					flush();
					// Search results MUST survive Save Workspace As…!
					expect(searchMod.stepSearchResult(1)).toBe(true);

					// Switching to an unrelated workspace clears active search results cleanly.
					st.setState((s) => {
						s.workspace = {
							id: "/ws/unrelated",
							root: "/ws/unrelated",
							name: "unrelated",
							folders: [{ path: "/ws/unrelated", name: "unrelated", primary: true, readOnly: false }],
						};
					});
					flush();
					expect(searchMod.stepSearchResult(1)).toBe(false);
					expect(warnings.filter((w) => w.includes("STRICT_READ_UNTRACKED"))).toEqual([]);
					expect(warnings.filter((w) => w.includes("PRIMITIVE_IN_EFFECT_CALLBACK"))).toEqual([]);
				} finally {
					console.warn = origWarn;
					dispose();
					searchMod.resetSearchState();
					st.setState((s) => {
						s.workspace = null;
					});
					flush();
				}
			},
		);
	});

	test("[REQ-14][REQ-21] C2-D6: live Solid 2.0.3 mount of StorageLimitsSection reloads stats on secondary folder add/remove with zero STRICT_READ_UNTRACKED warnings and enables Clear Unpinned when any root is writable", async () => {
		const rootA = "/ws/hist-a";
		const rootB = "/ws/hist-b";
		let statsCalls = 0;
		const warnings: string[] = [];
		const origWarn = console.warn;
		console.warn = (...a: any[]) => warnings.push(a.map(String).join(" "));

		await withMockBackendWs(
			(method) => {
				if (method === "historyStats") {
					statsCalls++;
					return { workspaceSnapshots: 5, workspaceBytes: 1024, totalSnapshots: 5, totalBytes: 1024, pinnedSnapshots: 1 };
				}
				return null;
			},
			async () => {
				const st = await import("../src/view/state");
				const { areAllWorkspaceFoldersReadOnly, StorageLimitsSection } = await import("../src/view/settings/StorageLimitsSection");
				let dispose = () => {};
				try {
					st.setState((s) => {
						s.workspace = {
							id: rootA,
							root: rootA,
							name: "hist-a",
							folders: [{ path: rootA, name: "A", primary: true, readOnly: true }],
						};
					});
					flush();

					createRoot((d) => {
						dispose = d;
						StorageLimitsSection({
							scope: "user",
							layers: { user: {}, workspace: {} },
							limits: DEFAULT_SETTINGS.limits,
							showLimits: false,
							onSave: async () => true,
						});
					});
					flush();
					await Bun.sleep(25);
					const callsAfterSingleRo = statsCalls;
					expect(callsAfterSingleRo).toBeGreaterThanOrEqual(1);
					// Single-root RO Primary: all folders are RO -> Clear Unpinned disabled!
					expect(areAllWorkspaceFoldersReadOnly()).toBe(true);

					// Add writable Secondary folder: stats MUST reload AND Clear Unpinned MUST become enabled!
					st.setState((s) => {
						s.workspace = {
							id: rootA,
							root: rootA,
							name: "hist-a (Workspace)",
							folders: [
								{ path: rootA, name: "A", primary: true, readOnly: true },
								{ path: rootB, name: "B", primary: false, readOnly: false },
							],
						};
					});
					flush();
					await Bun.sleep(25);
					expect(statsCalls).toBeGreaterThan(callsAfterSingleRo);
					expect(areAllWorkspaceFoldersReadOnly()).toBe(false);

					// Lock Secondary folder too: stats reload and Clear Unpinned disables again!
					const callsBeforeLockAll = statsCalls;
					st.setState((s) => {
						s.workspace = {
							id: rootA,
							root: rootA,
							name: "hist-a (Workspace)",
							folders: [
								{ path: rootA, name: "A", primary: true, readOnly: true },
								{ path: rootB, name: "B", primary: false, readOnly: true },
							],
						};
					});
					flush();
					await Bun.sleep(25);
					expect(statsCalls).toBeGreaterThan(callsBeforeLockAll);
					expect(areAllWorkspaceFoldersReadOnly()).toBe(true);

					// Zero Solid 2.0.3 [STRICT_READ_UNTRACKED] / [PRIMITIVE_IN_EFFECT_CALLBACK] warnings!
					expect(warnings.filter((w) => w.includes("STRICT_READ_UNTRACKED"))).toEqual([]);
					expect(warnings.filter((w) => w.includes("PRIMITIVE_IN_EFFECT_CALLBACK"))).toEqual([]);
				} finally {
					console.warn = origWarn;
					dispose();
					st.setState((s) => {
						s.workspace = null;
					});
					flush();
				}
			},
		);
	});

	test("[REQ-09][REQ-17][ERR-05] C2-D7: async Read-Only lock races mid-format (languages.ts, sslIndent.ts) and mid-debounce layout save (App.tsx) produce zero mutations and zero error toasts", async () => {
		const rootA = "/ws/race-a";
		const mdPath = `${rootA}/Note.md`;
		const jsonPath = `${rootA}/data.json`;
		const sslPath = `${rootA}/Bench.ssl`;
		let resolveFormat!: (val: any) => void;
		const saveSettingsCalls: any[] = [];

		await withMockBackendWs(
			(method, args) => {
				if (method === "formatDocument") {
					return new Promise((res) => {
						resolveFormat = res;
					});
				}
				if (method === "saveSettings") {
					saveSettingsCalls.push(args);
					throw new Error("read-only folder");
				}
				if (method === "settings") return { user: {}, workspace: {}, folder: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
				if (method === "themes") return [];
				if (method === "recent") return [];
				if (method === "unsavedCount") return undefined;
				return null;
			},
			async () => {
				const st = await import("../src/view/state");
				const langs = await import("../src/view/editor/languages");
				const { installFormatterIndent } = await import("../src/view/editor/sslIndent");
				const { session } = await import("../src/view/lsp/session");
				const appMod = await import("../src/view/shellEffects");
				const mdModel = createMockModel("# Doc\n\n```json\n{\"a\":1}\n```\n", "markdown", MockUri.file(mdPath));
				const jsonModel = createMockModel("{\"a\":1}", "json", MockUri.file(jsonPath));
				const sslModel = createMockModel(":IF x;\n\t:ENDIF;", "ssl", MockUri.file(sslPath));

				const prevSettings = structuredClone(snapshot(st.state).settings);
				const prevLsp = structuredClone(snapshot(st.state).lsp);
				const origFormatText = session.formatText.bind(session);
				try {
					st.setState((s) => {
						s.workspace = {
							id: rootA,
							root: rootA,
							name: "race-a",
							folders: [{ path: rootA, name: "A", primary: true, readOnly: false }],
						};
						s.messages = [];
						s.settings = { ...structuredClone(DEFAULT_SETTINGS), indentOnType: true };
						s.lsp = { state: "running" } as any;
					});
					flush();

					// 1. formatFenceInModel: folder locked while backend.formatDocument is in flight -> MUST NOT edit model!
					const fencePromise = langs.formatFenceInModel(mdModel as any, 4);
					await Bun.sleep(10);
					st.setState((s) => {
						s.workspace = {
							id: rootA,
							root: rootA,
							name: "race-a",
							folders: [{ path: rootA, name: "A", primary: true, readOnly: true }],
						};
					});
					flush();
					resolveFormat({ ok: true, text: "{\n  \"a\": 1\n}\n" });
					expect(await fencePromise).toBe("unchanged");
					expect(mdModel.getValue()).toBe("# Doc\n\n```json\n{\"a\":1}\n```\n");

					// 2. formatNonSslModel: unlock, start format, lock mid-flight -> MUST NOT edit model!
					st.setState((s) => {
						s.workspace = {
							id: rootA,
							root: rootA,
							name: "race-a",
							folders: [{ path: rootA, name: "A", primary: true, readOnly: false }],
						};
					});
					flush();
					const docFmtPromise = langs.formatNonSslModel(jsonModel as any);
					await Bun.sleep(10);
					st.setState((s) => {
						s.workspace = {
							id: rootA,
							root: rootA,
							name: "race-a",
							folders: [{ path: rootA, name: "A", primary: true, readOnly: true }],
						};
					});
					flush();
					resolveFormat({ ok: true, text: "{\n  \"a\": 1\n}\n" });
					expect(await docFmtPromise).toBe("unchanged");
					expect(jsonModel.getValue()).toBe("{\"a\":1}");

					// 3. sslIndent: unlock, type ';', lock mid-flight while session.formatText awaits -> MUST NOT call executeEdits!
					st.setState((s) => {
						s.workspace = {
							id: rootA,
							root: rootA,
							name: "race-a",
							folders: [{ path: rootA, name: "A", primary: true, readOnly: false }],
						};
					});
					flush();
					let resolveIndent!: (v: string) => void;
					Object.defineProperty(session, "answering", { value: true, configurable: true });
					(session as any).formatText = () =>
						new Promise<string>((res) => {
							resolveIndent = res;
						});
					let changeListener: ((ev: any) => void) | null = null;
					const executedEdits: any[] = [];
					const fakeEditor: any = {
						getModel: () => sslModel,
						hasTextFocus: () => true,
						getOption: () => false,
						getSelections: () => [{
							isEmpty: () => true,
							getPosition: () => ({ lineNumber: 2, column: 9 }),
							selectionStartLineNumber: 2,
							selectionStartColumn: 9,
							positionLineNumber: 2,
							positionColumn: 9,
						}],
						executeEdits: (_src: string, edits: any[]) => {
							executedEdits.push(...edits);
						},
						onDidChangeModelContent: (fn: (ev: any) => void) => {
							changeListener = fn;
							return { dispose() {} };
						},
					};
					const indentDisp = installFormatterIndent(fakeEditor);
					changeListener!({ isUndoing: false, isRedoing: false, isFlush: false, changes: [{ text: ";", rangeLength: 0 }] });
					await Bun.sleep(10);
					// Lock folder while LSP formatText is in flight!
					st.setState((s) => {
						s.workspace = {
							id: rootA,
							root: rootA,
							name: "race-a",
							folders: [{ path: rootA, name: "A", primary: true, readOnly: true }],
						};
					});
					flush();
					resolveIndent(":IF x;\n:ENDIF;");
					await Bun.sleep(20);
					indentDisp.dispose();
					expect(executedEdits).toEqual([]);

					// 4. App.tsx useLayoutPersistence: a panel made wider is kept on this computer, and never goes into the project.
					expect(typeof appMod.useLayoutPersistence).toBe("function");
					const layoutWs: Workspace = {
						id: rootA,
						root: rootA,
						name: "race-a",
						folders: [{ path: rootA, name: "A", primary: true, readOnly: false }],
					};
					// Open workspace cleanly so isTabsReady() becomes true before mutating layout.
					await st.handleRemoteWorkspaceChange(null, "reset");
					await st.handleRemoteWorkspaceChange(layoutWs, "reset");
					flush();
					expect(st.isTabsReady()).toBe(true);
					const stopLayout = createRoot((d) => {
						appMod.useLayoutPersistence(() => false);
						return d;
					});
					try {
						flush();
						st.setState((s) => {
							s.settings = { ...s.settings, layout: { ...s.settings.layout, leftWidth: 312 } };
						});
						flush();
						expect(saveSettingsCalls).toEqual([]);
						expect(snapshot(st.state).messages.filter((m) => m.kind === "error")).toEqual([]);
						expect(st.recallLocalLayout(rootA)?.leftWidth).toBe(312);
					} finally {
						stopLayout();
					}
				} finally {
					delete (session as any).answering;
					(session as any).formatText = origFormatText;
					mdModel.dispose();
					jsonModel.dispose();
					sslModel.dispose();
					st.setState((s) => {
						s.workspace = null;
						s.settings = prevSettings;
						s.lsp = prevLsp;
					});
					flush();
				}
			},
		);
	});

	test("[CTR-03][STATE-07][REQ-09][REQ-21] C2-D9: nested Read-Only docs folder inside writable Primary disables Health and Docs write controls without prompting", async () => {
		const primary = "/ws/nested-proj";
		const nestedRoDocs = `${primary}/docs`;
		const nestedTicket = `${nestedRoDocs}/tickets/T-1.md`;
		const nestedImg = `${nestedRoDocs}/attachments/unused.png`;

		await withMockBackendWs(
			(method) => {
				if (method === "settings") return { user: {}, workspace: {}, folder: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
				if (method === "themes") return [];
				if (method === "recent") return [];
				if (method === "docs") {
					return [{ path: nestedTicket, name: "T-1.md", group: "tickets", ticket: "T-1", title: "Locked Ticket", status: "open", exists: true }];
				}
				if (method === "unsavedCount") return undefined;
				return null;
			},
			async () => {
				const st = await import("../src/view/state");
				const docsMod = (await import("../src/view/panels/Docs")) as any;
				const healthMod = (await import("../src/view/panels/Health")) as any;
				try {
					st.setState((s) => {
						s.workspace = {
							id: primary,
							root: primary,
							name: "nested-proj (Workspace)",
							folders: [
								{ path: primary, name: "Proj", primary: true, readOnly: false },
								{ path: nestedRoDocs, name: "Locked Docs", primary: false, readOnly: true },
							],
						};
						s.project = { name: "Proj", description: "", path: `${primary}/.ssl-studio/project.toml`, configured: true, docs: "docs", schema: "schema", plans: "design", code: "src", tests: "tests" };
					});
					flush();

					// Primary itself is writable, but nested docs/ folder is read-only!
					expect(st.isPrimaryReadOnly()).toBe(false);
					expect(st.isPathReadOnly(nestedTicket)).toBe(true);
					expect(st.isPathReadOnly(nestedImg)).toBe(true);

					// Both Docs and Health MUST fail closed for file/dir write gates targeting nestedRoDocs!
					expect(typeof docsMod.isDocTargetReadOnly).toBe("function");
					expect(typeof healthMod.isHealthPathReadOnly).toBe("function");
					expect(docsMod.isDocTargetReadOnly(nestedTicket)).toBe(true);
					expect(docsMod.isDocTargetReadOnly(nestedRoDocs)).toBe(true);
					expect(docsMod.isDocTargetReadOnly(`${primary}/README.md`)).toBe(false);
					expect(healthMod.isHealthPathReadOnly(nestedTicket)).toBe(true);
					expect(healthMod.isHealthPathReadOnly(nestedImg)).toBe(true);
					expect(healthMod.isHealthPathReadOnly(`${primary}/README.md`)).toBe(false);

					// editDocFrontMatter must reject without prompting or writing.
					await expect(docsMod.editDocFrontMatter(nestedTicket, "status", () => "changed")).rejects.toThrow(/read-only/i);
				} finally {
					st.setState((s) => {
						s.workspace = null;
						s.project = null;
					});
					flush();
				}
			},
		);
	});

	test("[CTR-03][STATE-07][REQ-21] C2-N2: nested RO docs/tickets subfolder blocks pre-prompt creation (0 ask() calls) and Health checkFixReadOnly/Docs catalog-update gates fail closed", async () => {
		const primary = "/ws/nested-sub-proj";
		const docsDir = `${primary}/docs`;
		const nestedRoTickets = `${docsDir}/tickets`;
		const nestedRoCatalog = `${nestedRoTickets}/INDEX.md`;
		let askCalls = 0;
		const prevAsk = askHandler;
		askHandler = () => {
			askCalls++;
			return "SHOULD-NOT-PROMPT";
		};

		await withMockBackendWs(
			(method) => {
				if (method === "docs") return [];
				if (method === "unsavedCount") return undefined;
				return null;
			},
			async () => {
				const st = await import("../src/view/state");
				const projectDocs = await import("../src/view/projectDocs");
				const projectMod = await import("../src/view/project");
				const templaterMod = await import("../src/view/templater");
				const docsMod = (await import("../src/view/panels/Docs")) as any;
				const healthMod = (await import("../src/view/panels/Health")) as any;
				try {
					st.setState((s) => {
						s.workspace = {
							id: primary,
							root: primary,
							name: "nested-sub-proj (Workspace)",
							folders: [
								{ path: primary, name: "Proj", primary: true, readOnly: false },
								{ path: nestedRoTickets, name: "Locked Tickets", primary: false, readOnly: true },
							],
						};
						s.project = { name: "Proj", description: "", path: `${primary}/.ssl-studio/project.toml`, configured: true, docs: "docs", schema: "schema", plans: "design", code: "src", tests: "tests" };
						s.messages = [];
					});
					flush();

					// Primary and primary/docs are writable, ONLY primary/docs/tickets is nested RO!
					expect(st.isPrimaryReadOnly()).toBe(false);
					expect(st.isPathReadOnly(docsDir)).toBe(false);
					expect(st.isPathReadOnly(nestedRoTickets)).toBe(true);

					// 1) newTicket() must refuse immediately with a read-only notice and 0 ask() prompts!
					await projectDocs.newTicket();
					expect(askCalls).toBe(0);
					expect(st.state.messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

					// 2) newDocIn("docs/tickets") must also refuse with 0 ask() prompts!
					st.setState((s) => { s.messages = []; });
					const created = await projectMod.newDocIn("docs/tickets");
					expect(created).toBe(false);
					expect(askCalls).toBe(0);
					expect(st.state.messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

					// 3) Health checkFixReadOnly must treat BOTH "ticket" and nested-RO "catalogs" fixes as read-only!
					expect(typeof healthMod.isCheckFixReadOnly).toBe("function");
					expect(
						healthMod.isCheckFixReadOnly(
							{ level: "note", text: "EQ-02 missing", path: `${docsDir}/specs/spec.md`, fix: { kind: "ticket", key: "EQ-02" } },
							docsDir,
						),
					).toBe(true);
					expect(
						healthMod.isCheckFixReadOnly(
							{ level: "warn", text: "Tickets catalog stale", path: nestedRoCatalog, fix: { kind: "catalogs" } },
							docsDir,
						),
					).toBe(true);
					// A catalog check targeting a writable sibling folder (docs/specs/INDEX.md) stays writable!
					expect(
						healthMod.isCheckFixReadOnly(
							{ level: "warn", text: "Specs catalog stale", path: `${docsDir}/specs/INDEX.md`, fix: { kind: "catalogs" } },
							docsDir,
						),
					).toBe(false);

					// 4) Docs stale-catalog Update helper & full nested-RO docs/ creation guards
					expect(typeof docsMod.canUpdateCatalogIssues).toBe("function");
					expect(docsMod.canUpdateCatalogIssues([{ level: "warn", text: "stale", path: nestedRoCatalog, fix: { kind: "catalogs" } }])).toBe(false);
					expect(docsMod.canUpdateCatalogIssues([{ level: "warn", text: "stale", path: `${docsDir}/specs/INDEX.md`, fix: { kind: "catalogs" } }])).toBe(true);

					// Lock entire docs/ subfolder -> newSpec / newKnowledge / newRegistry / newDoc / manageTemplates all fail closed with 0 prompts!
					st.setState((s) => {
						s.workspace = {
							id: primary,
							root: primary,
							name: "nested-sub-proj (Workspace)",
							folders: [
								{ path: primary, name: "Proj", primary: true, readOnly: false },
								{ path: docsDir, name: "Locked Docs", primary: false, readOnly: true },
							],
						};
					});
					flush();
					for (const run of [
						() => projectDocs.newSpec(),
						() => projectDocs.newKnowledge("decisions"),
						() => projectDocs.newRegistry(),
						() => projectMod.newDoc(),
						() => templaterMod.manageTemplates(),
					]) {
						st.setState((s) => { s.messages = []; });
						await run();
						expect(askCalls).toBe(0);
						expect(st.state.messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);
					}
				} finally {
					askHandler = prevAsk;
					st.setState((s) => {
						s.workspace = null;
						s.project = null;
						s.messages = [];
					});
					flush();
				}
			},
		);
	});

	test("[REQ-20][CTR-03][STATE-07] C2-D10: live Solid 2.0.3 mount of TerminalHeaderActions labels nested writable child inside RO parent as '(Read-Only)'", async () => {
		const parent = "/ws/term-parent";
		const child = `${parent}/child`;
		const warnings: string[] = [];
		const origWarn = console.warn;
		console.warn = (...a: any[]) => warnings.push(a.map(String).join(" "));

		await withMockBackendWs(
			(method) => {
				if (method === "terminalProfiles") return [{ id: "bash", label: "Bash", isDefault: true }];
				return null;
			},
			async () => {
				const st = await import("../src/view/state");
				const { TerminalHeaderActions, terminalFolderMenuLabel } = await import("../src/view/panels/Terminal");
				let dispose = () => {};
				try {
					st.setState((s) => {
						s.workspace = {
							id: parent,
							root: parent,
							name: "term-parent (Workspace)",
							folders: [
								{ path: parent, name: "Parent", primary: true, readOnly: true },
								{ path: child, name: "Child", primary: false, readOnly: false },
							],
						};
					});
					flush();

					// Mount real TerminalHeaderActions inside Solid 2.0.3 createRoot -> zero TDZ / zero STRICT_READ_UNTRACKED warnings.
					createRoot((d) => {
						dispose = d;
						TerminalHeaderActions();
					});
					flush();

					// Both Parent and nested Child (readOnly: false, inside RO Parent) MUST receive "(Read-Only)" label!
					expect(terminalFolderMenuLabel({ path: parent, name: "Parent" })).toBe("New Terminal in Parent (Read-Only)");
					expect(terminalFolderMenuLabel({ path: child, name: "Child" })).toBe("New Terminal in Child (Read-Only)");
					// When Parent is unlocked, Child label returns to normal.
					st.setState((s) => {
						s.workspace = {
							id: parent,
							root: parent,
							name: "term-parent (Workspace)",
							folders: [
								{ path: parent, name: "Parent", primary: true, readOnly: false },
								{ path: child, name: "Child", primary: false, readOnly: false },
							],
						};
					});
					flush();
					expect(terminalFolderMenuLabel({ path: child, name: "Child" })).toBe("New Terminal in Child");
					expect(warnings.filter((w) => w.includes("STRICT_READ_UNTRACKED"))).toEqual([]);
					expect(warnings.filter((w) => w.includes("PRIMITIVE_IN_EFFECT_CALLBACK"))).toEqual([]);
				} finally {
					console.warn = origWarn;
					dispose();
					st.setState((s) => {
						s.workspace = null;
					});
					flush();
				}
			},
		);
	});
});

describe("Cycle 3 Adversarial QA View Ratchets (C3-1, C3-2, C3-6, C3-7, C3-8, C3-10)", () => {
	test("[STATE-06][STATE-09][REQ-16][CTR-06] C3-1: same-Primary full resets ([A, B] -> [A] and [A, B] -> [A, C]) purge removed-folder Debug state and never push removed-folder breakpoints to backend", async () => {
		const rootA = "/ws/c3-dbg-a";
		const rootB = "/ws/c3-dbg-b";
		const rootC = "/ws/c3-dbg-c";
		const fileA = `${rootA}/a.ssl`;
		const fileB = `${rootB}/b.ssl`;
		const fixA = `${rootA}/schema/database/01_a.sql`;
		const fixB = `${rootB}/schema/database/02_b.sql`;
		const wsAB: Workspace = {
			id: rootA,
			root: rootA,
			name: "c3-dbg-a (Workspace)",
			folders: [
				{ path: rootA, name: "A", primary: true, readOnly: false },
				{ path: rootB, name: "B", primary: false, readOnly: false },
			],
		};
		const wsA: Workspace = {
			id: rootA,
			root: rootA,
			name: "c3-dbg-a",
			folders: [{ path: rootA, name: "A", primary: true, readOnly: false }],
		};
		const wsAC: Workspace = {
			id: rootA,
			root: rootA,
			name: "c3-dbg-a (Workspace)",
			folders: [
				{ path: rootA, name: "A", primary: true, readOnly: false },
				{ path: rootC, name: "C", primary: false, readOnly: false },
			],
		};
		const pushedBpPaths: string[] = [];
		const persistedSnapshot = {
			breakpoints: [
				{ id: "bp-a", path: fileA, line: 3, enabled: true },
				{ id: "bp-b", path: fileB, line: 7, enabled: true },
			],
			watches: ["nRet"],
			recentParams: {
				[fileA]: [{ name: "nA", value: "1", type: "number" }],
				[fileB]: [{ name: "nB", value: "2", type: "number" }],
			},
			selectedFixtures: [fixA, fixB],
		};

		await withMockBackendWs(
			(method, args) => {
				if (method === "openFolder") return wsA;
				if (method === "settings") return { user: {}, workspace: {}, folder: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
				if (method === "themes") return [];
				if (method === "project") return { name: "A", path: `${rootA}/.ssl-studio/project.toml`, configured: false, docs: "docs", schema: "schema", plans: "design", code: "src", tests: "tests" };
				if (method === "recent") return [];
				if (method === "info") return { app: "0.1.0-test", host: "browser", lsp: { ok: false, message: "off" } };
				if (method === "lspState") return { state: "stopped" };
				if (method === "unsavedKept") return [];
				if (method === "unsavedKeep") return undefined;
				if (method === "unsavedCount") return undefined;
				if (method === "agentThreadsList") return [];
				if (method === "debugPersistedLoad") return structuredClone(persistedSnapshot);
				if (method === "debugPersistedSave") return undefined;
				if (method === "debugSetBreakpoints") {
					pushedBpPaths.push(String(args[0] ?? ""));
					return Array.isArray(args[1]) ? args[1] : [];
				}
				return null;
			},
			async () => {
				const st = await import("../src/view/state");
				const dbg = await import("../src/view/debug/store");
				const seedTransientBState = () => {
					dbg.setDebug((s) => {
						s.breakpoints = [
							{ id: "bp-a", path: fileA, line: 3, enabled: true },
							{ id: "bp-b", path: fileB, line: 7, enabled: true },
						];
						s.selectedFixtures = [fixA, fixB];
						s.pinnedTarget = fileB;
						s.selectedProcedure = "ProcB";
						s.selectedProcedurePath = fileB;
						s.selectedProcedureTopLevelPath = fileB;
						s.consoleEntries = [{ kind: "stdout", text: "from-B", ts: 1 } as any];
						s.sqlEvents = [{ sql: "SELECT 1", rows: 1, ms: 2, ts: 1 } as any];
						s.result = { ok: true, value: "stale-B" } as any;
						s.dbDiff = { tables: [] } as any;
					});
					flush();
				};

				try {
					// Start in untitled [A, B] (workspaceKey === rootA).
					st.setState((s) => {
						s.workspace = wsAB;
						s.groups = [{ tabs: [], active: null }];
						s.activeGroup = 0;
						s.dirty = {};
						s.conflicts = {};
						s.messages = [];
					});
					flush();
					dbg.syncDebugWorkspace(st.canonical(rootA), rootA, false, rootA);
					// What was kept of both folders is sent first: it is not to be counted below.
					for (let i = 0; i < 200 && !pushedBpPaths.includes(fileB); i++) await Bun.sleep(25);
					expect(pushedBpPaths).toContain(fileB);
					seedTransientBState();
					pushedBpPaths.length = 0;

					// (a) Local openFolder(A): same Primary rootA ([A, B] -> [A]).
					await st.openFolder(rootA);
					flush();
					await Bun.sleep(35);
					const afterLocal = snapshot(dbg.debug);
					expect(afterLocal.breakpoints.map((b) => b.path)).toEqual([fileA]);
					expect(afterLocal.selectedFixtures).toEqual([fixA]);
					expect(afterLocal.pinnedTarget).toBeNull();
					expect(afterLocal.selectedProcedurePath).toBeNull();
					expect(afterLocal.consoleEntries).toEqual([]);
					expect(afterLocal.sqlEvents).toEqual([]);
					expect(afterLocal.result).toBeNull();
					expect(afterLocal.dbDiff).toBeNull();
					expect(Object.keys(afterLocal.recentParams).some((k) => k.includes(rootB))).toBe(false);
					expect(pushedBpPaths).toContain(fileA);
					expect(pushedBpPaths.some((p) => p.includes(rootB))).toBe(false);

					// (b) Remote same-Primary reset ([A, B] -> [A, C]).
					st.setState((s) => {
						s.workspace = wsAB;
					});
					flush();
					seedTransientBState();
					pushedBpPaths.length = 0;

					await st.handleRemoteWorkspaceChange(wsAC, "reset");
					flush();
					await Bun.sleep(35);
					const afterRemote = snapshot(dbg.debug);
					expect(afterRemote.breakpoints.map((b) => b.path)).toEqual([fileA]);
					expect(afterRemote.selectedFixtures).toEqual([fixA]);
					expect(afterRemote.pinnedTarget).toBeNull();
					expect(afterRemote.selectedProcedurePath).toBeNull();
					expect(afterRemote.consoleEntries).toEqual([]);
					expect(afterRemote.sqlEvents).toEqual([]);
					expect(afterRemote.result).toBeNull();
					expect(afterRemote.dbDiff).toBeNull();
					expect(pushedBpPaths).toContain(fileA);
					expect(pushedBpPaths.some((p) => p.includes(rootB))).toBe(false);
				} finally {
					dbg.syncDebugWorkspace(null, null);
					st.setState((s) => {
						s.workspace = null;
						s.groups = [{ tabs: [], active: null }];
						s.dirty = {};
					});
					flush();
				}
			},
		);
	});

	test("[STATE-05][STATE-06][STATE-09][REQ-15][REQ-17][CTR-05][CTR-06] C3-2 & C3-10: stale async openFile, refreshFolderSettingsCache, restoreTabs, and same-Primary useLayoutPersistence abort cleanly with zero STRICT_READ_UNTRACKED warnings", async () => {
		const rootA = "/ws/c3-race-a";
		const rootB = "/ws/c3-race-b";
		const rootC = "/ws/c3-race-c";
		const fileB = `${rootB}/slow.ssl`;
		const fileC = `${rootC}/fresh.ssl`;
		const wsFile = `${rootA}/team.ssl-workspace`;
		const wsAB: Workspace = {
			id: rootA,
			root: rootA,
			name: "c3-race-a (Workspace)",
			folders: [
				{ path: rootA, name: "A", primary: true, readOnly: false },
				{ path: rootB, name: "B", primary: false, readOnly: false },
			],
		};
		const wsAC: Workspace = {
			id: rootA,
			root: rootA,
			name: "c3-race-a (Workspace)",
			folders: [
				{ path: rootA, name: "A", primary: true, readOnly: false },
				{ path: rootC, name: "C", primary: false, readOnly: false },
			],
		};
		const wsABC: Workspace = {
			id: rootA,
			root: rootA,
			name: "c3-race-a (Workspace)",
			folders: [
				{ path: rootA, name: "A", primary: true, readOnly: false },
				{ path: rootB, name: "B", primary: false, readOnly: false },
				{ path: rootC, name: "C", primary: false, readOnly: false },
			],
		};
		const wsFileBacked: Workspace = {
			id: wsFile,
			root: rootA,
			name: "team",
			workspaceFile: wsFile,
			folders: [{ path: rootA, name: "A", primary: true, readOnly: false }],
		};

		let resolveSlowRead: ((v: { text: string; mtime: number }) => void) | null = null;
		let deferReadPath: string | null = null;
		let deferSettingsB = false;
		const keptTabs = new Map<string, string>();
		let resolveSlowSettingsB: ((v: any) => void) | null = null;
		const saveSettingsCalls: any[] = [];
		const warnings: string[] = [];
		const origWarn = console.warn;
		console.warn = (...a: any[]) => warnings.push(a.map(String).join(" "));

		try {
			await withMockBackendWs(
				(method, args) => {
					if (method === "read") {
						const p = String(args[0]);
						if (deferReadPath && p === deferReadPath) {
							return new Promise<{ text: string; mtime: number }>((res) => {
								resolveSlowRead = res;
							});
						}
						return { text: `// ${p}\n`, mtime: 10 };
					}
					if (method === "settings") {
						const folder = args[0] as string | undefined;
						if (folder === rootB && deferSettingsB) {
							deferSettingsB = false;
							return new Promise((res) => {
								resolveSlowSettingsB = res;
							});
						}
						if (folder === rootC) {
							return { user: {}, workspace: {}, folder: { fontSize: 19 }, effective: { ...structuredClone(DEFAULT_SETTINGS), fontSize: 19 }, problems: [] };
						}
						return { user: {}, workspace: {}, folder: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
					}
					if (method === "saveSettings") {
						saveSettingsCalls.push(args);
						return structuredClone(DEFAULT_SETTINGS);
					}
					if (method === "themes") return [];
					if (method === "project") return { name: "A", path: `${rootA}/.ssl-studio/project.toml`, configured: false, docs: "docs", schema: "schema", plans: "design", code: "src", tests: "tests" };
					if (method === "recent") return [];
					if (method === "lspState") return { state: "stopped" };
					if (method === "unsavedKept") return [];
					if (method === "tabsKeep") keptTabs.set(String(args[0]), String(args[1]));
					if (method === "tabsKept") return keptTabs.get(String(args[0])) ?? null;
					if (method === "unsavedKeep") return undefined;
					if (method === "unsavedCount") return undefined;
					if (method === "debugPersistedLoad") return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
					if (method === "agentThreadsList") return [];
					return null;
				},
				async () => {
					const st = await import("../src/view/state");
					const appMod = await import("../src/view/shellEffects");
					try {
						// (a) openFile(fileB) mid-flight when workspace switches [A, B] -> [A, C] (same Primary rootA)
						// MUST NOT open tab for fileB and MUST dispose its Monaco model.
						st.setState((s) => {
							s.workspace = wsAB;
							s.groups = [{ tabs: [], active: null }];
							s.activeGroup = 0;
							s.dirty = {};
							s.messages = [];
						});
						flush();
						deferReadPath = fileB;
						const openPromise = st.openFile(fileB);
						await Bun.sleep(15);
						await st.handleRemoteWorkspaceChange(wsAC, "reset");
						flush();
						deferReadPath = null;
						resolveSlowRead!({ text: "// late B\n", mtime: 10 });
						await openPromise;
						flush();
						expect(snapshot(st.state).groups[0]!.tabs).not.toContain(st.canonical(fileB));
						expect(st.documents.has(st.canonical(fileB))).toBe(false);

						// (b) Overlapping loadSettings/refreshFolderSettingsCache on [A, B] -> [A, B, C] (same key rootA):
						// earlier slow settings(B) resolves AFTER newer settings(C) -> MUST NOT wipe C's cached fontSize=19!
						st.setState((s) => {
							s.workspace = wsAB;
						});
						flush();
						deferSettingsB = true;
						const slowLoad = st.loadSettings(false);
						await Bun.sleep(15);
						st.setState((s) => {
							s.workspace = wsABC;
						});
						flush();
						await st.loadSettings(false);
						expect(st.effectiveSettingsForPath(fileC, wsABC).fontSize).toBe(19);
						// Now resolve the stale earlier settings(B) with fontSize=11; newer cache for C MUST survive!
						resolveSlowSettingsB!({
							user: {},
							workspace: {},
							folder: { fontSize: 11 },
							effective: { ...structuredClone(DEFAULT_SETTINGS), fontSize: 11 },
							problems: [],
						});
						await slowLoad;
						expect(st.effectiveSettingsForPath(fileC, wsABC).fontSize).toBe(19);

						// (c) Overlapping restoreTabs on same-Primary [A, B] -> [A, C] reset:
						// earlier restoreTabs awaiting read(fileB) resolves AFTER reset -> MUST NOT open fileB!
						keptTabs.set(rootA, JSON.stringify({ groups: [{ tabs: [fileB], active: fileB }], activeGroup: 0 }));
						st.setState((s) => {
							s.workspace = wsAB;
							s.groups = [{ tabs: [], active: null }];
						});
						flush();
						deferReadPath = fileB;
						const staleRestore = st.restoreTabs();
						await Bun.sleep(15);
						keptTabs.set(rootA, JSON.stringify({ groups: [{ tabs: [fileC], active: fileC }], activeGroup: 0 }));
						deferReadPath = null;
						await st.handleRemoteWorkspaceChange(wsAC, "reset");
						resolveSlowRead!({ text: "// stale restore B\n", mtime: 10 });
						await staleRestore;
						flush();
						expect(snapshot(st.state).groups[0]!.tabs).toEqual([st.canonical(fileC)]);
						expect(st.documents.has(st.canonical(fileB))).toBe(false);

						// (d) useLayoutPersistence: what is kept for [A, C] is not taken for team.ssl-workspace, and nothing is saved in either.
						saveSettingsCalls.length = 0;
						const stopLayout = createRoot((d) => {
							appMod.useLayoutPersistence(() => false);
							return d;
						});
						try {
							flush();
							st.setState((s) => {
								s.settings = { ...snapshot(s.settings), layout: { ...snapshot(s.settings.layout), leftWidth: 344 } };
							});
							flush();
							expect(st.recallLocalLayout(st.workspaceKey(snapshot(st.state).workspace)!)?.leftWidth).toBe(344);
							// The same folder opened as a workspace file is another project to look at: it does not take the width over.
							await st.handleRemoteWorkspaceChange(wsFileBacked, "reset");
							flush();
							expect(st.recallLocalLayout(st.workspaceKey(snapshot(st.state).workspace)!)?.leftWidth).not.toBe(344);
							expect(saveSettingsCalls).toEqual([]);
							expect(warnings.filter((w) => w.includes("STRICT_READ_UNTRACKED"))).toEqual([]);
						} finally {
							stopLayout();
						}
					} finally {
						st.setState((s) => {
							s.workspace = null;
							s.groups = [{ tabs: [], active: null }];
							s.dirty = {};
							s.messages = [];
						});
						flush();
					}
				},
			);
		} finally {
			console.warn = origWarn;
		}
	});

	test("[STATE-04][STATE-05][REQ-03][REQ-07][STATE-09] C3-6: removeWorkspaceFolder flushes pending edits, modal prompts cancel on mid-prompt reset, and folder removal prunes recentFiles & closedTabs", async () => {
		const rootA = "/ws/c3-rm-a";
		const rootB = "/ws/c3-rm-b";
		const rootC = "/ws/c3-rm-c";
		const fileA = `${rootA}/keep.ssl`;
		const fileB = `${rootB}/table.csv`;
		const wsAB: Workspace = {
			id: rootA,
			root: rootA,
			name: "c3-rm-a (Workspace)",
			folders: [
				{ path: rootA, name: "A", primary: true, readOnly: false },
				{ path: rootB, name: "B", primary: false, readOnly: false },
			],
		};
		const wsA: Workspace = {
			id: rootA,
			root: rootA,
			name: "c3-rm-a",
			folders: [{ path: rootA, name: "A", primary: true, readOnly: false }],
		};
		const wsAC: Workspace = {
			id: rootA,
			root: rootA,
			name: "c3-rm-a (Workspace)",
			folders: [
				{ path: rootA, name: "A", primary: true, readOnly: false },
				{ path: rootC, name: "C", primary: false, readOnly: false },
			],
		};
		const backendCalls: string[] = [];

		await withMockBackendWs(
			(method, args) => {
				if (method === "read") return { text: "col1,col2\n1,2\n", mtime: 10 };
				if (method === "removeWorkspaceFolder") {
					backendCalls.push(`remove:${args[0]}`);
					return wsA;
				}
				if (method === "setWorkspaceFolderOptions") {
					backendCalls.push(`opts:${args[0]}`);
					return wsAB;
				}
				if (method === "saveWorkspaceAs") {
					backendCalls.push(`saveAs:${args[0]}`);
					return { ...wsAB, id: String(args[0]), workspaceFile: String(args[0]) };
				}
				if (method === "settings") return { user: {}, workspace: {}, folder: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
				if (method === "themes") return [];
				if (method === "project") return { name: "A", path: `${rootA}/.ssl-studio/project.toml`, configured: false, docs: "docs", schema: "schema", plans: "design", code: "src", tests: "tests" };
				if (method === "recent") return [];
				if (method === "lspState") return { state: "stopped" };
				if (method === "unsavedKept") return [];
				if (method === "unsavedKeep") return undefined;
				if (method === "unsavedCount") return undefined;
				if (method === "debugPersistedLoad") return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
				if (method === "agentThreadsList") return [];
				return null;
			},
			async () => {
				const st = await import("../src/view/state");
				const prevChoose = chooseHandler;
				const prevAsk = askHandler;
				let unregPending = () => {};
				try {
					st.setState((s) => {
						s.workspace = wsAB;
						s.groups = [{ tabs: [], active: null }];
						s.activeGroup = 0;
						s.dirty = {};
						s.messages = [];
					});
					flush();
					await st.openFile(fileA);
					await st.openFile(fileB);
					flush();

					// (a) Register an uncommitted inline edit in fileB (e.g. TableView cell) without marking dirty yet.
					// removeWorkspaceFolder(rootB) MUST call commitPendingEdits() first and show Save & Remove / Discard & Remove!
					let pendingFlushed = false;
					unregPending = st.holdsPendingEdit(() => {
						pendingFlushed = true;
						st.documents.get(st.canonical(fileB))?.model.setValue("col1,col2\n1,EDITED\n");
						st.setState((s) => {
							s.dirty[st.canonical(fileB)] = true;
						});
						flush();
					});
					let resolveChoice: ((v: string | null) => void) | null = null;
					let promptedOptions: string[] = [];
					chooseHandler = (_msg, opts) => {
						promptedOptions = opts ?? [];
						return new Promise<string | null>((res) => {
							resolveChoice = res;
						});
					};
					const removeWithResetPromise = st.removeWorkspaceFolder(rootB);
					await Bun.sleep(15);
					expect(pendingFlushed).toBe(true);
					expect(promptedOptions).toEqual(["Save & Remove", "Discard & Remove"]);

					// (b) Workspace resets while modal is open -> confirming "Discard & Remove" MUST abort without backend RPC!
					await st.handleRemoteWorkspaceChange(wsAC, "reset");
					resolveChoice!("Discard & Remove");
					expect(await removeWithResetPromise).toBe(false);
					expect(backendCalls).toEqual([]);

					// Also verify saveWorkspaceAs cancels cleanly when workspace resets while ask() is pending.
					let resolveAsk: ((v: string | null) => void) | null = null;
					askHandler = () =>
						new Promise<string | null>((res) => {
							resolveAsk = res;
						});
					const saveAsPromise = st.saveWorkspaceAs();
					await Bun.sleep(15);
					await st.handleRemoteWorkspaceChange(wsAB, "reset");
					resolveAsk!(`${rootA}/stale.ssl-workspace`);
					expect(await saveAsPromise).toBeNull();
					expect(backendCalls).toEqual([]);

					// (c) Removing rootB prunes rootB files from recentFiles() AND closedTabs!
					unregPending();
					unregPending = () => {};
					chooseHandler = () => null;
					await st.openFile(fileA);
					await st.openFile(fileB);
					await st.closeTab(st.canonical(fileB), 0);
					flush();
					expect(st.recentFiles()).toContain(st.canonical(fileB));
					expect(st.hasClosedTabs()).toBe(true);

					expect(await st.removeWorkspaceFolder(rootB)).toBe(true);
					flush();
					expect(st.recentFiles()).toContain(st.canonical(fileA));
					expect(st.recentFiles()).not.toContain(st.canonical(fileB));
					expect(st.hasClosedTabs()).toBe(false);
				} finally {
					unregPending();
					chooseHandler = prevChoose;
					askHandler = prevAsk;
					st.setState((s) => {
						s.workspace = null;
						s.groups = [{ tabs: [], active: null }];
						s.dirty = {};
						s.messages = [];
					});
					flush();
				}
			},
		);
	});

	test("[STATE-06][STATE-09][REQ-14][REQ-17][REQ-21][KNOB-05] C3-7: Settings, SettingsJsonEditor, CustomizationsView, and StorageLimitsSection react to same-Primary full resets and cancel stale clearUnpinned", async () => {
		const rootA = "/ws/c3-set-a";
		const rootB = "/ws/c3-set-b";
		const rootC = "/ws/c3-set-c";
		const wsAB: Workspace = {
			id: rootA,
			root: rootA,
			name: "c3-set-a (Workspace)",
			folders: [
				{ path: rootA, name: "A", primary: true, readOnly: false },
				{ path: rootB, name: "B", primary: false, readOnly: false },
			],
		};
		const wsAC: Workspace = {
			id: rootA,
			root: rootA,
			name: "c3-set-a (Workspace)",
			folders: [
				{ path: rootA, name: "A", primary: true, readOnly: false },
				{ path: rootC, name: "C", primary: false, readOnly: false },
			],
		};
		let settingsCalls = 0;
		let settingsFileCalls = 0;
		let customizationsCalls = 0;
		let historyClearCalls = 0;
		const warnings: string[] = [];
		const origWarn = console.warn;
		console.warn = (...a: any[]) => warnings.push(a.map(String).join(" "));

		try {
			await withMockBackendWs(
				(method) => {
					if (method === "settings") {
						settingsCalls++;
						return { user: {}, workspace: {}, folder: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
					}
					if (method === "settingsFile") {
						settingsFileCalls++;
						return { path: `${rootA}/.ssl-studio/settings.json`, exists: true, inWorkspace: true, readOnly: false, text: "{}\n" };
					}
					if (method === "customizations") {
						customizationsCalls++;
						return { instructions: [], skills: [], agents: [], prompts: [], mcpServers: [] };
					}
					if (method === "historyStats") {
						return { workspaceSnapshots: 4, workspaceBytes: 1024, totalSnapshots: 4, totalBytes: 1024, pinnedSnapshots: 0 };
					}
					if (method === "historyClear") {
						historyClearCalls++;
						return 4;
					}
					if (method === "themes") return [];
					if (method === "project") return { name: "A", path: `${rootA}/.ssl-studio/project.toml`, configured: false, docs: "docs", schema: "schema", plans: "design", code: "src", tests: "tests" };
					if (method === "recent") return [];
					if (method === "lspState") return { state: "stopped" };
					if (method === "unsavedKept") return [];
					if (method === "unsavedCount") return undefined;
					if (method === "debugPersistedLoad") return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
					if (method === "agentThreadsList") return [];
					return null;
				},
				async () => {
					const st = await import("../src/view/state");
					const { SettingsWorkspace } = await import("../src/view/Settings");
					const { useSettingsJsonState } = await import("../src/view/settings/SettingsJsonEditor");
					const { CustomizationsWorkspace } = await import("../src/view/settings/CustomizationsView");
					const { useStorageLimitsState } = await import("../src/view/settings/StorageLimitsSection");
					const prevChoose = chooseHandler;
					const disposers: (() => void)[] = [];
					try {
						st.setState((s) => {
							s.workspace = wsAB;
							s.centerView = "settings";
						});
						flush();

						let storageCtrl!: ReturnType<typeof useStorageLimitsState>;
						createRoot((d) => {
							disposers.push(d);
							SettingsWorkspace({ embedded: true });
							useSettingsJsonState({ scope: "workspace", onSaved: () => {} });
							storageCtrl = useStorageLimitsState();
						});
						st.setState((s) => {
							s.centerView = "customizations";
						});
						createRoot((d) => {
							disposers.push(d);
							CustomizationsWorkspace({ embedded: true });
						});
						flush();
						await Bun.sleep(30);

						// Snapshot call counts BEFORE same-Primary [A, B] -> [A, C] reset (keep centerView on settings for Settings check, then customizations).
						st.setState((s) => {
							s.centerView = "settings";
						});
						flush();
						await Bun.sleep(20);
						const beforeSettings = settingsCalls;
						const beforeJson = settingsFileCalls;
						await st.handleRemoteWorkspaceChange(wsAC, "reset");
						st.setState((s) => {
							s.centerView = "settings";
						});
						flush();
						await Bun.sleep(30);
						expect(settingsCalls).toBeGreaterThan(beforeSettings);
						expect(settingsFileCalls).toBeGreaterThan(beforeJson);

						st.setState((s) => {
							s.centerView = "customizations";
						});
						flush();
						await Bun.sleep(20);
						const beforeCustom = customizationsCalls;
						await st.handleRemoteWorkspaceChange(wsAB, "reset");
						st.setState((s) => {
							s.centerView = "customizations";
						});
						flush();
						await Bun.sleep(30);
						expect(customizationsCalls).toBeGreaterThan(beforeCustom);

						// clearUnpinned modal confirmation race on same-Primary [A, B] -> [A, C] reset:
						// confirming "Clear unpinned" AFTER reset MUST cancel without calling backend.historyClear!
						let resolveClearChoice: ((v: string | null) => void) | null = null;
						chooseHandler = () =>
							new Promise<string | null>((res) => {
								resolveClearChoice = res;
							});
						const clearPromise = storageCtrl.clearUnpinned();
						await Bun.sleep(15);
						await st.handleRemoteWorkspaceChange(wsAC, "reset");
						resolveClearChoice!("Clear unpinned");
						await clearPromise;
						expect(historyClearCalls).toBe(0);

						expect(warnings.filter((w) => w.includes("STRICT_READ_UNTRACKED"))).toEqual([]);
						expect(warnings.filter((w) => w.includes("PRIMITIVE_IN_EFFECT_CALLBACK"))).toEqual([]);
					} finally {
						chooseHandler = prevChoose;
						for (const d of disposers) d();
						st.setState((s) => {
							s.workspace = null;
							s.centerView = "editors";
							s.messages = [];
						});
						flush();
					}
				},
			);
		} finally {
			console.warn = origWarn;
		}
	});

	test("[REQ-07][REQ-12][KNOB-03][KNOB-04][STATE-05][STATE-09] C3-8: Git stage/unstage/commit/showChange, commands.ts manageWorkspaceFolders, and Explorer RENAME_FOLDER_LABEL abort cleanly on concurrent reset/mutation", async () => {
		const rootA = "/ws/c3-git-a";
		const rootB = "/ws/c3-git-b";
		const rootC = "/ws/c3-git-c";
		const fileB = `${rootB}/mod.ssl`;
		const wsAB: Workspace = {
			id: rootA,
			root: rootA,
			name: "c3-git-a (Workspace)",
			folders: [
				{ path: rootA, name: "A", primary: true, readOnly: false },
				{ path: rootB, name: "B", primary: false, readOnly: false },
			],
		};
		const wsABC: Workspace = {
			id: rootA,
			root: rootA,
			name: "c3-git-a (Workspace)",
			folders: [
				{ path: rootA, name: "A", primary: true, readOnly: false },
				{ path: rootB, name: "B", primary: false, readOnly: false },
				{ path: rootC, name: "C", primary: false, readOnly: false },
			],
		};
		const wsAC: Workspace = {
			id: rootA,
			root: rootA,
			name: "c3-git-a (Workspace)",
			folders: [
				{ path: rootA, name: "A", primary: true, readOnly: false },
				{ path: rootC, name: "C", primary: false, readOnly: false },
			],
		};
		let resolveStage: (() => void) | null = null;
		let resolveGitBase: ((v: string) => void) | null = null;
		const reorderCalls: string[][] = [];
		const renameCalls: [string, any][] = [];
		let gitRefreshCalls = 0;
		const warnings: string[] = [];
		const origWarn = console.warn;
		console.warn = (...a: any[]) => warnings.push(a.map(String).join(" "));

		try {
			await withMockBackendWs(
				(method, args) => {
					if (method === "gitStage") {
						return new Promise<void>((res) => {
							resolveStage = res;
						});
					}
					if (method === "gitBase") {
						return new Promise<string>((res) => {
							resolveGitBase = res;
						});
					}
					if (method === "gitRepos") {
						gitRefreshCalls++;
						return [];
					}
					if (method === "reorderWorkspaceFolders") {
						reorderCalls.push(args[0] as string[]);
						return wsAB;
					}
					if (method === "setWorkspaceFolderOptions") {
						renameCalls.push([String(args[0]), args[1]]);
						return wsAB;
					}
					if (method === "settings") return { user: {}, workspace: {}, folder: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
					if (method === "themes") return [];
					if (method === "project") return { name: "A", path: `${rootA}/.ssl-studio/project.toml`, configured: false, docs: "docs", schema: "schema", plans: "design", code: "src", tests: "tests" };
					if (method === "recent") return [];
					if (method === "lspState") return { state: "stopped" };
					if (method === "unsavedKept") return [];
					if (method === "unsavedCount") return undefined;
					if (method === "debugPersistedLoad") return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
					if (method === "agentThreadsList") return [];
					return null;
				},
				async () => {
					const st = await import("../src/view/state");
					const gitMod = await import("../src/view/git");
					const reviewMod = await import("../src/view/editor/Review");
					const cmdMod = await import("../src/view/commands");
					const expMod = await import("../src/view/panels/Explorer");
					const prevQp = quickPickHandler;
					const prevAsk = askHandler;
					try {
						// (a) git.stage() mid-flight when workspace resets [A, B] -> [A, C]:
						// MUST NOT refresh git or fire stale dirty-stage toast, and zero STRICT_READ_UNTRACKED!
						st.setState((s) => {
							s.workspace = wsAB;
							s.dirty = { [st.canonical(fileB)]: true };
							s.messages = [];
						});
						flush();
						gitRefreshCalls = 0;
						const stagePromise = gitMod.stage([{ path: fileB, staged: null, unstaged: "modified" }]);
						await Bun.sleep(15);
						await st.handleRemoteWorkspaceChange(wsAC, "reset");
						resolveStage!();
						await stagePromise;
						expect(gitRefreshCalls).toBe(0);
						expect(snapshot(st.state).messages.some((m) => m.text.includes("what is staged"))).toBe(false);

						// (b) git.showChange() mid-flight when folder B is removed via live mutation -> MUST NOT open review!
						st.setState((s) => {
							s.workspace = wsAB;
						});
						flush();
						reviewMod.closeReview();
						const showPromise = gitMod.showChange({ path: fileB, staged: null, unstaged: "modified" }, false);
						await Bun.sleep(15);
						st.setState((s) => {
							s.workspace = { ...wsAB, folders: [{ path: rootA, name: "A", primary: true, readOnly: false }] };
						});
						flush();
						resolveGitBase!("// old\n");
						await showPromise;
						expect(reviewMod.review()).toBeNull();

						// (c) commands.ts manageWorkspaceFoldersCommand reorder cancels if another tab adds folder C mid-QuickPick!
						st.setState((s) => {
							s.workspace = wsAB;
						});
						flush();
						let qpStep = 0;
						let resolveActionQp: ((v: string | null) => void) | null = null;
						quickPickHandler = () => {
							qpStep++;
							if (qpStep === 1) return rootA; // Pick folder A
							return new Promise<string | null>((res) => {
								resolveActionQp = res;
							});
						};
						const managePromise = cmdMod.manageWorkspaceFoldersCommand();
						await Bun.sleep(15);
						// Another tab adds folder C while action QuickPick is open!
						st.setState((s) => {
							s.workspace = wsABC;
						});
						flush();
						resolveActionQp!("down");
						await managePromise;
						expect(reorderCalls).toEqual([]);

						// (d) Explorer RENAME_FOLDER_LABEL cancels if workspace resets while ask() is pending!
						st.setState((s) => {
							s.workspace = wsAB;
						});
						flush();
						let resolveRenameAsk: ((v: string | null) => void) | null = null;
						askHandler = () =>
							new Promise<string | null>((res) => {
								resolveRenameAsk = res;
							});
						const renamePromise = expMod.renameFolderLabel(rootB);
						await Bun.sleep(15);
						await st.handleRemoteWorkspaceChange(wsAC, "reset");
						resolveRenameAsk!("New Name For Gone B");
						await renamePromise;
						expect(renameCalls).toEqual([]);

						expect(warnings.filter((w) => w.includes("STRICT_READ_UNTRACKED"))).toEqual([]);
						expect(warnings.filter((w) => w.includes("PRIMITIVE_IN_EFFECT_CALLBACK"))).toEqual([]);
					} finally {
						quickPickHandler = prevQp;
						askHandler = prevAsk;
						reviewMod.closeReview();
						st.setState((s) => {
							s.workspace = null;
							s.dirty = {};
							s.messages = [];
						});
						flush();
					}
				},
			);
		} finally {
			console.warn = origWarn;
		}
	});

	test("[REQ-03][REQ-18][STATE-06][STATE-09][ERR-09] C3-P2-1: view addWorkspaceFolder, setPrimaryFolder, renameWorkspaceFolder, and reorderWorkspaceFolders abort cleanly on mid-prompt/mid-flush/mid-RPC workspace reset", async () => {
		const rootA = "/ws/c3-p2-a";
		const rootB = "/ws/c3-p2-b";
		const rootC = "/ws/c3-p2-c";
		const wsAB: Workspace = {
			id: rootA,
			root: rootA,
			name: "c3-p2-a (Workspace)",
			folders: [
				{ path: rootA, name: "A", primary: true, readOnly: false },
				{ path: rootB, name: "B", primary: false, readOnly: false },
			],
		};
		const wsOther: Workspace = {
			id: rootC,
			root: rootC,
			name: "c3-p2-c",
			folders: [{ path: rootC, name: "C", primary: true, readOnly: false }],
		};

		const addCalls: any[] = [];
		const optCalls: any[] = [];
		let resolveDebugSave: (() => void) | null = null;
		let deferDebugSave = false;
		let resolveRenameRpc: ((v: Workspace) => void) | null = null;
		let resolveReorderRpc: ((v: Workspace) => void) | null = null;

		await withMockBackendWs(
			(method, args) => {
				if (method === "addWorkspaceFolder") {
					addCalls.push(args);
					return wsAB;
				}
				if (method === "setWorkspaceFolderOptions") {
					optCalls.push(args);
					if ((args[1] as any)?.name) {
						return new Promise<Workspace>((res) => {
							resolveRenameRpc = res;
						});
					}
					return wsAB;
				}
				if (method === "reorderWorkspaceFolders") {
					return new Promise<Workspace>((res) => {
						resolveReorderRpc = res;
					});
				}
				if (method === "debugPersistedSave") {
					if (deferDebugSave) {
						deferDebugSave = false;
						return new Promise<void>((res) => {
							resolveDebugSave = res;
						});
					}
					return undefined;
				}
				if (method === "debugPersistedLoad") return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
				if (method === "settings") return { user: {}, workspace: {}, folder: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
				if (method === "themes") return [];
				if (method === "project") return { name: "C", path: `${rootC}/.ssl-studio/project.toml`, configured: false, docs: "docs", schema: "schema", plans: "design", code: "src", tests: "tests" };
				if (method === "recent") return [];
				if (method === "lspState") return { state: "stopped" };
				if (method === "unsavedKept") return [];
				if (method === "unsavedCount") return undefined;
				if (method === "agentThreadsList") return [];
				return null;
			},
			async () => {
				const st = await import("../src/view/state");
				const dbg = await import("../src/view/debug/store");
				const prevAsk = askHandler;
				try {
					// (a) Browser addWorkspaceFolder() with deferred ask() + mid-prompt reset -> returns null, 0 RPCs, wsOther intact!
					st.setState((s) => {
						s.workspace = wsAB;
						s.messages = [];
					});
					flush();
					let resolveAddAsk: ((v: string | null) => void) | null = null;
					askHandler = () =>
						new Promise<string | null>((res) => {
							resolveAddAsk = res;
						});
					const addPromise = st.addWorkspaceFolder();
					await Bun.sleep(15);
					await st.handleRemoteWorkspaceChange(wsOther, "reset");
					resolveAddAsk!("/ws/late-folder");
					expect(await addPromise).toBeNull();
					expect(addCalls).toEqual([]);
					expect(snapshot(st.state).workspace?.root).toBe(rootC);

					// (b) setPrimaryFolder(rootB) with mid-flush reset -> returns false, 0 setWorkspaceFolderOptions RPCs!
					st.setState((s) => {
						s.workspace = wsAB;
					});
					flush();
					dbg.syncDebugWorkspace(st.canonical(rootA), rootA, false, rootA);
					await Bun.sleep(20);
					dbg.addWatch("nPending");
					deferDebugSave = true;
					const primaryPromise = st.setPrimaryFolder(rootB);
					await Bun.sleep(15);
					await st.handleRemoteWorkspaceChange(wsOther, "reset");
					resolveDebugSave?.();
					expect(await primaryPromise).toBe(false);
					expect(optCalls).toEqual([]);
					expect(snapshot(st.state).workspace?.root).toBe(rootC);

					// (c) renameWorkspaceFolder & reorderWorkspaceFolders mid-RPC reset -> return false and NEVER clobber wsOther!
					st.setState((s) => {
						s.workspace = wsAB;
					});
					flush();
					const renamePromise = st.renameWorkspaceFolder(rootB, "StaleB");
					await Bun.sleep(15);
					await st.handleRemoteWorkspaceChange(wsOther, "reset");
					resolveRenameRpc!({
						...wsAB,
						folders: [
							{ path: rootA, name: "A", primary: true, readOnly: false },
							{ path: rootB, name: "StaleB", primary: false, readOnly: false },
						],
					});
					expect(await renamePromise).toBe(false);
					expect(snapshot(st.state).workspace?.root).toBe(rootC);

					st.setState((s) => {
						s.workspace = wsAB;
					});
					flush();
					const reorderPromise = st.reorderWorkspaceFolders([rootB, rootA]);
					await Bun.sleep(15);
					await st.handleRemoteWorkspaceChange(wsOther, "reset");
					resolveReorderRpc!({
						...wsAB,
						folders: [
							{ path: rootB, name: "B", primary: false, readOnly: false },
							{ path: rootA, name: "A", primary: true, readOnly: false },
						],
					});
					expect(await reorderPromise).toBe(false);
					expect(snapshot(st.state).workspace?.root).toBe(rootC);
				} finally {
					askHandler = prevAsk;
					dbg.syncDebugWorkspace(null, null);
					st.setState((s) => {
						s.workspace = null;
						s.messages = [];
					});
					flush();
				}
			},
		);
	});

	test("[REQ-17][STATE-09] C3-P2-2: saveSetting and SettingsJsonEditor.saveJson ignore stale resolutions/rejections across same-Primary full resets ([A, B] -> [A, C])", async () => {
		const rootA = "/ws/c3-save-a";
		const rootB = "/ws/c3-save-b";
		const rootC = "/ws/c3-save-c";
		const fileB = `${rootB}/old.ssl`;
		const wsAB: Workspace = {
			id: rootA,
			root: rootA,
			name: "c3-save-a (Workspace)",
			folders: [
				{ path: rootA, name: "A", primary: true, readOnly: false },
				{ path: rootB, name: "B", primary: false, readOnly: false },
			],
		};
		const wsAC: Workspace = {
			id: rootA,
			root: rootA,
			name: "c3-save-a (Workspace)",
			folders: [
				{ path: rootA, name: "A", primary: true, readOnly: false },
				{ path: rootC, name: "C", primary: false, readOnly: false },
			],
		};

		let currentDiskFontSize = 13;
		let settingsReadsAfterReset = 0;
		let countingReads = false;
		let resolveSaveSetting: ((v: Settings) => void) | null = null;
		let rejectSaveSetting: ((e: Error) => void) | null = null;
		let resolveSaveJsonFile: ((v: { strippedUserOnly: string[] }) => void) | null = null;
		let saveSettingMode: "resolve" | "reject" = "resolve";

		await withMockBackendWs(
			(method) => {
				if (method === "saveSettings") {
					return new Promise<Settings>((res, rej) => {
						if (saveSettingMode === "resolve") resolveSaveSetting = res;
						else rejectSaveSetting = rej;
					});
				}
				if (method === "saveSettingsFile") {
					return new Promise<{ strippedUserOnly: string[] }>((res) => {
						resolveSaveJsonFile = res;
					});
				}
				if (method === "settingsFile") {
					return { path: `${rootB}/.ssl-studio/settings.json`, exists: true, inWorkspace: true, readOnly: false, text: "{\n  \"fontSize\": 18\n}\n" };
				}
				if (method === "settings") {
					if (countingReads) settingsReadsAfterReset++;
					return {
						user: {},
						workspace: { fontSize: currentDiskFontSize },
						folder: {},
						effective: { ...structuredClone(DEFAULT_SETTINGS), fontSize: currentDiskFontSize },
						problems: [],
					};
				}
				if (method === "themes") return [];
				if (method === "project") return { name: "A", path: `${rootA}/.ssl-studio/project.toml`, configured: false, docs: "docs", schema: "schema", plans: "design", code: "src", tests: "tests" };
				if (method === "recent") return [];
				if (method === "lspState") return { state: "stopped" };
				if (method === "unsavedKept") return [];
				if (method === "unsavedCount") return undefined;
				if (method === "debugPersistedLoad") return { breakpoints: [], watches: [], recentParams: {}, selectedFixtures: null };
				if (method === "agentThreadsList") return [];
				return null;
			},
			async () => {
				const st = await import("../src/view/state");
				const { useSettingsJsonState } = await import("../src/view/settings/SettingsJsonEditor");
				const prevSettings = structuredClone(snapshot(st.state).settings);
				let disposeJson = () => {};
				try {
					// (a) Stale folder saveSetting({ fontSize: 18 }, "folder", rootB) resolves AFTER same-Primary reset [A, B] -> [A, C]:
					// MUST NOT cache removed rootB or alter wsAC's fontSize (13)!
					st.setState((s) => {
						s.workspace = wsAB;
						s.messages = [];
					});
					flush();
					saveSettingMode = "resolve";
					const staleFolderSave = st.saveSetting({ fontSize: 18 }, "folder", rootB);
					await Bun.sleep(15);
					currentDiskFontSize = 13;
					await st.handleRemoteWorkspaceChange(wsAC, "reset");
					flush();
					resolveSaveSetting!({ ...structuredClone(DEFAULT_SETTINGS), fontSize: 18 });
					await staleFolderSave;
					flush();
					expect(st.effectiveSettingsForPath(fileB, wsAB).fontSize).toBe(13);
					expect(snapshot(st.state).settings.fontSize).toBe(13);

					// (b) Stale rejected workspace saveSetting in [A, B] rejects AFTER same-Primary reset to [A, C] (fontSize: 15):
					// MUST NOT flip settingFailed or trigger a rollback read against wsAC!
					st.setState((s) => {
						s.workspace = wsAB;
					});
					flush();
					saveSettingMode = "reject";
					const staleFailedSave = st.saveSetting({ fontSize: 22 }, "workspace");
					await Bun.sleep(15);
					currentDiskFontSize = 15;
					await st.handleRemoteWorkspaceChange(wsAC, "reset");
					flush();
					settingsReadsAfterReset = 0;
					countingReads = true;
					rejectSaveSetting!(new Error("simulated stale write error"));
					await staleFailedSave;
					countingReads = false;
					expect(settingsReadsAfterReset).toBe(0);
					expect(snapshot(st.state).settings.fontSize).toBe(15);

					// (c) SettingsJsonEditor.saveJson for folder rootB resolves AFTER same-Primary reset [A, B] -> [A, C]:
					// MUST NOT invoke onSaved or emit a stale "Saved Folder settings.json." toast into wsAC!
					st.setState((s) => {
						s.workspace = wsAB;
						s.messages = [];
					});
					flush();
					let onSavedCalls = 0;
					let jsonCtrl!: ReturnType<typeof useSettingsJsonState>;
					createRoot((d) => {
						disposeJson = d;
						jsonCtrl = useSettingsJsonState({
							scope: "folder",
							folderRoot: rootB,
							onSaved: () => {
								onSavedCalls++;
							},
						});
					});
					flush();
					await Bun.sleep(25);
					const saveJsonPromise = jsonCtrl.saveJson();
					await Bun.sleep(15);
					await st.handleRemoteWorkspaceChange(wsAC, "reset");
					st.setState((s) => {
						s.messages = [];
					});
					flush();
					resolveSaveJsonFile!({ strippedUserOnly: [] });
					await saveJsonPromise;
					expect(onSavedCalls).toBe(0);
					expect(snapshot(st.state).messages.some((m) => m.text.includes("Saved Folder settings.json"))).toBe(false);
				} finally {
					disposeJson();
					st.setState((s) => {
						s.workspace = null;
						s.settings = prevSettings;
						s.messages = [];
					});
					flush();
				}
			},
		);
	});

	test("[REQ-03][STATE-09] C3-P3-1: openFile still opens external paths outside workspaceFolders while aborting in-workspace paths whose folder was removed mid-read", async () => {
		const rootA = "/ws/c3-ext-a";
		const rootB = "/ws/c3-ext-b";
		const fileB = `${rootB}/dropped.ssl`;
		const externalFile = "/external/symlink-target.ssl";
		const wsAB: Workspace = {
			id: rootA,
			root: rootA,
			name: "c3-ext-a (Workspace)",
			folders: [
				{ path: rootA, name: "A", primary: true, readOnly: false },
				{ path: rootB, name: "B", primary: false, readOnly: false },
			],
		};
		const wsA: Workspace = {
			id: rootA,
			root: rootA,
			name: "c3-ext-a",
			folders: [{ path: rootA, name: "A", primary: true, readOnly: false }],
		};

		let resolveSlowB: ((v: { text: string; mtime: number }) => void) | null = null;
		await withMockBackendWs(
			(method, args) => {
				if (method === "read") {
					const p = String(args[0]);
					if (p === fileB) {
						return new Promise<{ text: string; mtime: number }>((res) => {
							resolveSlowB = res;
						});
					}
					return { text: `// ${p}\n`, mtime: 42 };
				}
				if (method === "settings") return { user: {}, workspace: {}, folder: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
				if (method === "themes") return [];
				if (method === "recent") return [];
				if (method === "unsavedCount") return undefined;
				return null;
			},
			async () => {
				const st = await import("../src/view/state");
				try {
					st.setState((s) => {
						s.workspace = wsAB;
						s.groups = [{ tabs: [], active: null }];
						s.activeGroup = 0;
						s.dirty = {};
						s.messages = [];
					});
					flush();

					// (a) External path (not inside startWs) opens normally when no workspace reset occurred.
					await st.openFile(externalFile);
					flush();
					expect(snapshot(st.state).groups[0]!.tabs).toContain(st.canonical(externalFile));
					expect(st.documents.has(st.canonical(externalFile))).toBe(true);
					await st.closeTab(st.canonical(externalFile), 0, { discard: true, pinned: true });

					// (b) In-workspace fileB whose owning folder B is removed via live mutation mid-read MUST abort and dispose its model
					// while surviving folder A tabs stay open!
					const fileA = `${rootA}/keep.ssl`;
					await st.openFile(fileA);
					flush();
					const openBPromise = st.openFile(fileB);
					await Bun.sleep(15);
					await st.handleRemoteWorkspaceChange(wsA, "mutation");
					flush();
					resolveSlowB!({ text: "// dropped B\n", mtime: 42 });
					await openBPromise;
					flush();
					expect(snapshot(st.state).groups[0]!.tabs).not.toContain(st.canonical(fileB));
					expect(st.documents.has(st.canonical(fileB))).toBe(false);
					expect(snapshot(st.state).groups[0]!.tabs).toContain(st.canonical(fileA));
				} finally {
					await st.closeTab(st.canonical(`${rootA}/keep.ssl`), 0, { discard: true, pinned: true });
					st.setState((s) => {
						s.workspace = null;
						s.groups = [{ tabs: [], active: null }];
						s.dirty = {};
						s.messages = [];
					});
					flush();
				}
			},
		);
	});
});
