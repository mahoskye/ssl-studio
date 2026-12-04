// Deterministic view-layer, LSP session, state-reconciliation, and UI-contract
// assurance tests for Multi-Root Workspaces (docs/features/multi-root-workspaces.md, ADR 0056).
import { afterAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { flush, snapshot } from "solid-js";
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
import { contrast, TEXT } from "../src/shared/contrast";
import { allOklchThemes } from "../src/shared/oklchTheme";
import dark from "../src/view/themes/studio-dark.json";
import light from "../src/view/themes/studio-light.json";

// Minimal browser & Monaco shims (identical to test/r10bFullStackSweep.test.ts; only mocks monaco-editor/*).
const origLocation = (globalThis as any).location;
const origLocalStorage = (globalThis as any).localStorage;
const origWindowOpen = (globalThis as any).window?.open;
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
	if (!(globalThis as any).window.location) {
		(globalThis as any).window.location = { protocol: "http:", host: "127.0.0.1:0", href: "http://127.0.0.1:0/" };
	}
}
if (typeof (globalThis as any).document === "undefined") {
	(globalThis as any).document = {
		documentElement: { dataset: {}, style: { setProperty() {}, getPropertyValue: () => "" } },
		createElement: () => ({ id: "", style: {}, dataset: {}, textContent: "" }),
		getElementById: () => null,
		head: { append() {} },
		querySelector: () => null,
		querySelectorAll: () => [],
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
		pushEditOperations: (_sel: any, edits: { text: string }[]) => {
			if (edits.length) {
				value = edits[0]!.text;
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
mock.module(resolve(import.meta.dir, "../src/view/dialogs.tsx"), () => ({
	ask: async (prompt: string, initial?: string) => askHandler(prompt, initial),
	choose: async (prompt: string, options?: string[]) => chooseHandler(prompt, options),
	quickPick: async () => null,
	quickPickMany: async () => null,
	browseWorkspaceFile: async () => null,
}));

afterAll(() => {
	if (origLocation === undefined) delete (globalThis as any).location;
	else (globalThis as any).location = origLocation;
	if (origLocalStorage === undefined) delete (globalThis as any).localStorage;
	else (globalThis as any).localStorage = origLocalStorage;
	if ((globalThis as any).window) (globalThis as any).window.open = origWindowOpen;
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
					await Bun.sleep(25);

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
									{ scopeUri: "file:///ws/primary/src/a.ssl", section: "ssl" },
									{ scopeUri: "file:///ws/secondary/lib/b.ssl", section: "ssl" },
								],
							},
						}),
					);
					await Bun.sleep(15);

					const cfgReply = sentLsp.filter((m) => m.id === 99).at(-1);
					expect(cfgReply).toBeDefined();
					expect(cfgReply.result).toEqual([
						{ format: { indentStyle: "tab", indentSize: 4 } },
						{ format: { indentStyle: "space", indentSize: 2 } },
					]);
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
		const baseSettings: Settings = { ...DEFAULT_SETTINGS, fontSize: 13, ssl: { format: { indentSize: 4 } } };
		let folderBSettings: Settings = { ...DEFAULT_SETTINGS, fontSize: 18, ssl: { format: { indentSize: 2 } } };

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
					savedCalls.push(String(args[0]));
					return { mtime: 200 };
				}
				if (method === "setWorkspaceFolderOptions") {
					const [p, opts] = args as [string, { readOnly?: boolean }];
					lockCalls.push({ path: p, readOnly: opts.readOnly });
					currentWs = {
						...currentWs,
						folders: currentWs.folders!.map((f) => (f.path === p ? { ...f, ...opts } : f)),
					};
					return currentWs;
				}
				if (method === "removeWorkspaceFolder") {
					const p = String(args[0]);
					removedFolders.push(p);
					currentWs = {
						...currentWs,
						folders: currentWs.folders!.filter((f) => f.path !== p),
					};
					return currentWs;
				}
				if (method === "settings") return { user: {}, workspace: {}, folder: {}, effective: DEFAULT_SETTINGS, problems: [] };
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

					// STATE-04 (b): "Discard & Lock" reverts fileB and marks rootB read-only.
					chooseHandler = () => "Discard & Lock";
					expect(await st.setFolderReadOnly(rootB, true)).toBe(true);
					expect(st.isPathReadOnly(fileB)).toBe(true);
					expect(snapshot(st.state).dirty[st.canonical(fileB)]).toBe(false);

					// REQ-09: applyText MUST refuse to mutate a document inside a read-only folder!
					expect(st.applyText(st.canonical(fileB), "// illegal mutation")).toBe(false);
					expect(st.documents.get(st.canonical(fileB))!.model.getValue()).toBe(`// disk ${fileB}\n`);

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

					// REQ-18 / ERR-08: Browser host openNewWindow notifies clearly when pop-up is blocked.
					(globalThis as any).window.open = () => null;
					await st.openNewWindow();
					flush();
					expect(snapshot(st.state).messages.some((m) => /Pop-up blocked/i.test(m.text))).toBe(true);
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

	test("[KNOB-06][KNOB-07][KNOB-08][REQ-09][REQ-19][REQ-20][REQ-21][REQ-22] keybinding default, Git repo filter/accordion, Terminal per-root, Agent/Review/Tidy/Docs/Health/Customizations guards", async () => {
		const { DEFAULT_KEYS, commands } = await import("../src/view/commands");
		// KNOB-08: ctrl+shift+n bound to new-window.
		expect(DEFAULT_KEYS["ctrl+shift+n"]).toBe("new-window");
		for (const id of ["new-window", "add-workspace-folder", "save-workspace-as", "close-workspace", "toggle-primary-readonly", "manage-workspace-folders"]) {
			expect(commands.some((c) => c.id === id), `command ${id}`).toBe(true);
		}

		// REQ-09 / REQ-21 / REQ-22: All Phase 1 & Phase 2 view read-only guards wired.
		expect(readSrc("src/view/commands.ts")).toContain("if (isPathReadOnly(doc.path))");
		expect(readSrc("src/view/commands.ts")).toContain("if (isPrimaryReadOnly()) return notify(\"The Primary workspace folder is read-only. Unlock it to create a plan.\"");
		expect(readSrc("src/view/commands.ts")).toContain("const targetReadOnly = Boolean(target.readOnly || (target.root && isPathReadOnly(target.root)))");
		expect(readSrc("src/view/editor/Review.tsx")).toContain("const targetIsReadOnly = createMemo(");
		expect(readSrc("src/view/editor/Review.tsx")).toContain("readOnly,");
		expect(readSrc("src/view/settings/CustomizationsView.tsx")).toContain("const wsReadOnly = () => isPrimaryReadOnly()");
		expect(readSrc("src/view/panels/Docs.tsx")).toContain("const ro = isPrimaryReadOnly()");
		expect(readSrc("src/view/panels/Health.tsx")).toContain("isPrimaryReadOnly()");
		expect(readSrc("src/view/project.ts")).toContain("if (isPrimaryReadOnly())");
		expect(readSrc("src/view/projectDocs.ts")).toContain("const writablePrimary = () =>");
		expect(readSrc("src/view/templater.ts")).toContain("if (isPrimaryReadOnly())");
		expect(readSrc("src/view/App.tsx")).toContain("if (isWorkspaceSettingsReadOnly(ws))");

		// KNOB-06 / KNOB-07: Git Repositories filter and git.reposOpen storage key.
		const gitSrc = readSrc("src/view/panels/Git.tsx");
		expect(gitSrc).toContain("git.reposOpen");
		expect(gitSrc).toContain("selectedRepoRoots");
		expect(gitSrc).toContain("toggleRepoSelection");

		// REQ-19: QuickPick & WorkspaceFileBrowser show multi-root folder prefixes & root pills.
		expect(readSrc("src/view/QuickPick.tsx")).toContain("relativeInWorkspace");
		expect(readSrc("src/view/dialogs.tsx")).toContain("file-browser-root-pill");

		// REQ-20: Terminal defaults cwd to Primary and offers New Terminal in <folder> per root.
		const termSrc = readSrc("src/view/panels/Terminal.tsx");
		expect(termSrc).toContain("workspaceFolders()");
		expect(termSrc).toContain("New Terminal in");

		// REQ-22: Agent uses workspace-relative <folder>/ labels and Tidy blocks read-only paths.
		expect(readSrc("src/view/agent/Agent.tsx")).toContain("relativeInWorkspace");
		expect(readSrc("src/view/agent/tidy.ts")).toContain("isPathReadOnly");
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
				if (method === "settings") return { user: {}, workspace: {}, folder: {}, effective: DEFAULT_SETTINGS, problems: [] };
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
		const baseSettings: Settings = { ...DEFAULT_SETTINGS, fontSize: 13 };
		const secSettings: Settings = { ...DEFAULT_SETTINGS, fontSize: 18 };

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
					await Bun.sleep(20);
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

	test("[REQ-03][REQ-07][REQ-21][KNOB-05][STATE-06][CTR-06] D4, D6, D7, D9: Settings @folder shortcut exclusion, Explorer root .tree-row, Terminal/Git workspaceKey tracking, and StyleProfile RO guard", () => {
		// D4: Settings excludes shortcuts for @folder, tracks workspaceFile, and loads folder layers cleanly.
		const settingsSrc = readSrc("src/view/Settings.tsx");
		expect(settingsSrc).toMatch(/pq\.scopeFilter === "workspace"\s*\|\|\s*pq\.scopeFilter === "folder"/);
		expect(settingsSrc).toContain("state.workspace?.workspaceFile");
		expect(settingsSrc).toContain("backend.settings(targetFolder)");

		// D6: WorkspaceRootRow includes .tree-row so flex gap & narrow ellipsis prevent badge wrapping.
		expect(readSrc("src/view/panels/Explorer.tsx")).toContain('class="tree-row explorer-root"');

		// D7: Terminal & Git track workspaceKey(state.workspace) instead of state.workspace?.root so Primary switches preserve live state.
		expect(readSrc("src/view/panels/Terminal.tsx")).toContain("workspaceKey(state.workspace)");
		expect(readSrc("src/view/panels/Git.tsx")).toContain("workspaceKey(state.workspace)");

		// D9: StyleProfile renders RO banner and disables workspace controls when workspace settings are read-only.
		const spSrc = readSrc("src/view/StyleProfile.tsx");
		expect(spSrc).toContain("isWorkspaceSettingsReadOnly");
		expect(spSrc).toContain("panel-ro-banner");
		expect(spSrc).toContain('scope() === "workspace" && workspaceReadOnly()');
		expect(spSrc).toContain("disabled={scopeLocked()}");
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
				if (method === "settings") return { user: {}, workspace: {}, folder: {}, effective: DEFAULT_SETTINGS, problems: [] };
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
				if (method === "settings") return { user: {}, workspace: {}, folder: {}, effective: DEFAULT_SETTINGS, problems: [] };
				if (method === "themes") return [];
				if (method === "recent") return [];
				if (method === "unsavedCount") return undefined;
				return null;
			},
			async () => {
				const st = await import("../src/view/state");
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
				if (method === "settings") return { user: {}, workspace: {}, folder: {}, effective: DEFAULT_SETTINGS, problems: [] };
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
