// Deterministic view-layer, Solid 2.0.3 live-mount reactivity, multi-root Settings/StyleProfile/Customizations,
// saveSetting rollback, theme security, and 27-theme WCAG AA assurance tests for Settings, Themes & Customizations
// (docs/features/settings-themes-and-customizations.md).
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { withBrowse } from "./browseStandIn";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createEffect, createMemo, createRoot, createSignal, flush, snapshot } from "solid-js";
import { contrast, TEXT } from "../src/shared/contrast";
import { allOklchThemes } from "../src/shared/oklchTheme";
import { DEFAULT_SETTINGS, type HistoryStats, type KeptText, type Settings, type SettingsScope, type Workspace } from "../src/shared/protocol";
import { type DialogOverlay, DialogQueue } from "../src/view/dialogQueue";
import dark from "../src/view/themes/studio-dark.json";
import light from "../src/view/themes/studio-light.json";

const makeSettings = (overrides: Partial<Settings> = {}): Settings => ({
	...structuredClone(DEFAULT_SETTINGS),
	...overrides,
});

const FULL_HISTORY_STATS: HistoryStats = {
	fileSnapshots: 0,
	fileRawBytes: 0,
	fileStoredBytes: 0,
	workspaceFiles: 2,
	workspaceSnapshots: 4,
	workspaceRawBytes: 2048,
	workspaceStoredBytes: 1024,
	dbBytes: 4096,
};

// Capture ALL original globals BEFORE installing shims so afterAll restores/deletes cleanly (3-OS CI isolation; DEF-8).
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
const savedGlobals: [string, boolean, unknown][] = GLOBAL_KEYS.map((k) => [k, k in globalThis, (globalThis as any)[k]]);

const memStorage = new Map<string, string>();
const cssProps = new Map<string, string>();
const mediaListeners = new Set<(e: { matches: boolean }) => void>();
let mockMediaMatches = false;

function makeMockDocument() {
	return {
		title: "",
		activeElement: null,
		documentElement: {
			dataset: {} as Record<string, string>,
			style: {
				colorScheme: "",
				setProperty(k: string, v: string) {
					cssProps.set(k, v);
				},
				getPropertyValue(k: string) {
					return cssProps.get(k) ?? "";
				},
			},
		},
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
		body: { style: {}, children: [], appendChild() {}, querySelectorAll: () => [] },
		querySelector: () => null,
		querySelectorAll: () => [],
		addEventListener() {},
		removeEventListener() {},
	};
}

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
		matchMedia: () => ({
			get matches() {
				return mockMediaMatches;
			},
			addEventListener: (_type: string, cb: (e: { matches: boolean }) => void) => mediaListeners.add(cb),
			removeEventListener: (_type: string, cb: (e: { matches: boolean }) => void) => mediaListeners.delete(cb),
		}),
		open: () => null,
	};
	(globalThis as any).location = (globalThis as any).window.location;
	(globalThis as any).document = makeMockDocument();
	(globalThis as any).self = globalThis;
	(globalThis as any).getComputedStyle = () => ({ getPropertyValue: () => "" });
	(globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number;
	(globalThis as any).cancelAnimationFrame = (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
	(globalThis as any).ResizeObserver = class {
		observe() {}
		disconnect() {}
	};
}

installBrowserShims();

const definedThemes: Record<string, any> = {};
const noopProxy = (extra: Record<string, any> = {}) =>
	new Proxy(extra, { get: (target, prop) => (prop in target ? target[prop as any] : () => ({ dispose() {} })) });

mock.module("monaco-editor/editor/editor.api", () => ({
	Range: class {
		constructor(
			public startLineNumber: number,
			public startColumn: number,
			public endLineNumber: number,
			public endColumn: number,
		) {}
	},
	Emitter: class {
		event = () => ({ dispose() {} });
		fire() {}
		dispose() {}
	},
	Uri: { file: (p: string) => ({ toString: () => `file://${p}`, fsPath: p }) },
	MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
	KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512, WinCtrl: 256, chord: (a: number, b: number) => (a << 16) | b },
	KeyCode: {},
	languages: noopProxy(),
	editor: noopProxy({
		defineTheme: (id: string, def: any) => {
			definedThemes[id] = def;
		},
		setTheme: () => {},
		colorize: async (text: string) => `<span>${text}</span>`,
		getEditors: () => [],
		getModels: () => [],
	}),
}));
mock.module("monaco-editor/features/register.all", () => ({}));
mock.module("monaco-editor/editor/contrib/semanticTokens/browser/documentSemanticTokens", () => ({}));
mock.module("monaco-editor/editor/editor.worker?worker", () => ({ default: class {} }));
mock.module(`${resolve(import.meta.dir, "../src/view/editor/markdownLive.worker.ts")}?worker`, () => ({ default: class {} }));
mock.module(resolve(import.meta.dir, "../src/view/editor/schemaHover.ts"), () => ({ registerSchemaHoverProviders() {} }));
for (const lang of [
	"markdown", "sql", "yaml", "xml", "ini", "shell", "powershell", "bat",
	"javascript", "typescript", "html", "css", "scss", "less", "csharp", "vb",
	"razor", "pgsql", "mysql", "python", "java", "cpp", "php", "dockerfile",
	"graphql", "r", "perl", "ruby", "go", "rust", "fsharp",
]) {
	mock.module(`monaco-editor/languages/definitions/${lang}/register`, () => ({}));
}

// Isolate dialogs.tsx against other test files' mock.module("../src/view/dialogs.tsx") stubs
// using the real FIFO DialogQueue so cross-file alphabetical CI order stays deterministic across OSes.
const [settingsDialogOverlay, setSettingsDialogOverlay] = createSignal<DialogOverlay | null>(null);
const settingsDialogQueue = DialogQueue.unified(setSettingsDialogOverlay);
const currentDialogOverlay = () => settingsDialogOverlay();
const finishDialogOverlay = (overlay: DialogOverlay, value: any) => settingsDialogQueue.finishOverlay(overlay, value);
function installSettingsDialogsMock() {
	mock.module(resolve(import.meta.dir, "../src/view/dialogs.tsx"), () => withBrowse({
		currentDialogOverlay,
		finishDialogOverlay,
		ask: (title: string, value = "", options?: { secret?: boolean }) => settingsDialogQueue.ask(title, value, options),
		choose: (title: string, buttons: string[], options: { danger?: string; details?: Record<string, string> } = {}) =>
			settingsDialogQueue.choose(title, buttons, options),
		quickPick: (options: any) => (options?.canPickMany ? settingsDialogQueue.quickPickMany(options) : settingsDialogQueue.quickPick(options)),
		quickPickMany: (options: any) => settingsDialogQueue.quickPickMany(options),
		browseWorkspaceFile: (options: any) => settingsDialogQueue.browseWorkspaceFile({ ...options, exclude: new Set(options?.exclude ?? []) }),
		Dialogs: () => null,
		FileBrowserModal: () => null,
	}));
}
installSettingsDialogsMock();

const { loadGrammar } = await import("../src/view/editor/textmate");
const { applyEditorKeys, baseEditorKeys } = await import("../src/view/editor/editorKeys");
const { closeReview } = await import("../src/view/editor/Review");
const { LspSession, session } = await import("../src/view/lsp/session");
const { disconnectForTest } = await import("../src/view/backend");
const { formatWorkspaceStorageSummary } = await import("../src/view/panels/historyTimeline");
const settingsMod = await import("../src/view/Settings");
const {
	clampNumericSetting,
	diffUserJsonSideEffects,
	importThemeAction,
	scopeDisplayedSettings,
	SettingsDialog,
	SettingsView,
	SettingsWorkspace,
	themeSelectValueFor,
	validateWorkspaceFolderSetting,
} = settingsMod;
const styleProfileMod = await import("../src/view/StyleProfile");
const { hasSeparateStyleFolderLayer, higherLayerStyleOverride, openStyleProfile, StyleProfile, useStyleProfileState } = styleProfileMod;
const { AgentSettingsSection } = await import("../src/view/settings/AgentSettingsSection");
const {
	applyStructuredFields,
	buildMcpConfigFromForm,
	bumpCustomizationsVersion,
	CustomizationsHost,
	customizationsVersion,
	CustomizationsView,
	CustomizationsWorkspace,
	isCustomizationTargetReadOnly,
	isMcpFormTargetReadOnly,
	isStarterPackWorkspaceReadOnly,
	openCustomizationsHub,
	parseDrawerFields,
	runSslMcpSetupFlow,
	runStarterPackInstallFlow,
} = await import("../src/view/settings/CustomizationsView");
const { SettingsJsonEditor, useSettingsJsonState } = await import("../src/view/settings/SettingsJsonEditor");
const { areAllWorkspaceFoldersReadOnly, parseLimitInput, StorageLimitsSection, useStorageLimitsState } = await import(
	"../src/view/settings/StorageLimitsSection"
);
const { applyTheme, resolveTheme, sanitizeFontStyle, sanitizeTokenColors, themeVersion } = await import(
	"../src/view/themes/themes"
);
const { openSettings, shouldLetLocalTextareaHandleSave, updateScopedSetting } = await import("../src/view/commands");
const {
	applySqlDialectForPath,
	documents,
	effectiveSettingsForPath,
	fileChangedOnDisk,
	folderSettingsNonce,
	handleRemoteWorkspaceChange,
	historyChanged,
	isFolderSettingsReadOnly,
	isWorkspaceSettingsFile,
	isWorkspaceSettingsReadOnly,
	keepUnsavedOnLeave,
	loadSettings,
	save,
	saveSetting,
	setHouseIndentEverywhere,
	setState,
	state,
	syncActiveFolderSettings,
	syncLivePreviewMode,
	focusRequest,
} = await import("../src/view/state");

function drainDialogQueue() {
	for (let i = 0; i < 32; i++) {
		const active = currentDialogOverlay();
		if (!active) break;
		finishDialogOverlay(active, null);
		flush();
	}
}

function resetViewState() {
	drainDialogQueue();
	closeReview();
	documents.clear();
	memStorage.clear();
	cssProps.clear();
	mediaListeners.clear();
	mockMediaMatches = false;
	setState((s) => {
		s.workspace = null;
		s.project = null;
		s.settings = structuredClone(DEFAULT_SETTINGS);
		s.themes = [];
		s.messages = [];
		s.groups = [{ tabs: [], active: null }];
		s.activeGroup = 0;
		s.centerView = "editors";
		s.mdViewMode = "live";
		s.lsp = { state: "stopped" };
	});
	flush();
}

beforeAll(async () => {
	const origFetch = globalThis.fetch;
	const wasmBytes = readFileSync(resolve(import.meta.dir, "../src/view/public/onig.wasm"));
	const grammarJson = readFileSync(resolve(import.meta.dir, "../src/view/public/grammar/ssl.tmLanguage.json"), "utf8");
	(globalThis as any).fetch = async (url: string) => {
		if (String(url).includes("onig.wasm")) return new Response(wasmBytes);
		if (String(url).includes("ssl.tmLanguage.json")) return new Response(grammarJson, { headers: { "Content-Type": "application/json" } });
		return origFetch(url as any);
	};
	try {
		await loadGrammar();
	} finally {
		globalThis.fetch = origFetch;
	}
});

beforeEach(() => {
	installSettingsDialogsMock();
	resetViewState();
});

afterAll(() => {
	resetViewState();
	disconnectForTest();
	for (const [k, existed, val] of savedGlobals) {
		if (existed) (globalThis as any)[k] = val;
		else delete (globalThis as any)[k];
	}
});

const readSrc = (rel: string) => readFileSync(resolve(import.meta.dir, "..", rel), "utf8").replace(/\r\n/g, "\n");

function mixSrgb(fg: string, pct: number, bg: string): string {
	const parse = (h: string) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)] as const;
	const [r1, g1, b1] = parse(fg);
	const [r2, g2, b2] = parse(bg);
	const t = pct / 100;
	const ch = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
	return `#${ch(r1 * t + r2 * (1 - t))}${ch(g1 * t + g2 * (1 - t))}${ch(b1 * t + b2 * (1 - t))}`;
}

async function withMockBackendWs<T>(
	handler: (method: string, args: unknown[]) => unknown | Promise<unknown>,
	fn: (controls: { push: (event: string, payload: unknown) => void }) => Promise<T>,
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
			push: (event, payload) => {
				const text = JSON.stringify({ event, payload });
				for (const ws of clients) ws.send(text);
			},
		});
	} finally {
		disconnectForTest();
		for (const ws of clients) ws.close();
		server.stop(true);
		if (prevLoc === undefined) delete (globalThis as any).location;
		else (globalThis as any).location = prevLoc;
	}
}

/** Captures console warnings during live Solid 2.0.3 createRoot mounts to enforce zero dev diagnostics. */
async function captureSolidWarnings(fn: () => Promise<void> | void): Promise<string[]> {
	const warnings: string[] = [];
	const origWarn = console.warn;
	console.warn = (...args: unknown[]) => {
		const msg = args.map(String).join(" ");
		if (msg.includes("STRICT_READ_UNTRACKED") || msg.includes("REACTIVE_WRITE_IN_OWNED_SCOPE") || msg.includes("Solid")) {
			warnings.push(msg);
		}
	};
	try {
		await fn();
	} finally {
		console.warn = origWarn;
	}
	return warnings;
}

const MULTI_WS: Workspace = {
	id: "/ws/bench.ssl-workspace",
	root: "/ws/bench-primary",
	name: "bench",
	workspaceFile: "/ws/bench.ssl-workspace",
	folders: [
		{ path: "/ws/archive-ro", name: "Archive RO", readOnly: true },
		{ path: "/ws/bench-primary", name: "Bench Primary", primary: true },
	],
};

/** Waits for what the view does with an answer. How long that takes is the machine's affair, and no test's. */
const until = async (holds: () => boolean) => {
	for (const end = Date.now() + 5000; !holds() && Date.now() < end; flush()) await new Promise((r) => setTimeout(r, 5));
};

describe("Solid 2.0.3 Live createRoot Mounts & Reactivity Audit [DEF-3][DEF-4][DEF-7][REQ-02][REQ-06][REQ-11][REQ-12][REQ-13][REQ-16][STATE-01][STATE-02][STATE-06][STATE-07]", () => {
	test("[DEF-4][DEF-7][REQ-02][REQ-11][REQ-12][REQ-13][REQ-16][STATE-01][STATE-02] real createRoot mounts of all 6 Settings/StyleProfile/Customizations components + App sync effects emit zero TDZ errors and zero [STRICT_READ_UNTRACKED] warnings", async () => {
		const rpcCalls: { method: string; args: unknown[] }[] = [];
		await withMockBackendWs(
			(method, args) => {
				rpcCalls.push({ method, args });
				if (method === "settings") {
					return {
						user: { fontSize: 13, minimap: false },
						workspace: { fontSize: 14, minimap: true },
						folder: { fontSize: 16 },
						effective: makeSettings({ fontSize: args[0] ? 16 : 14, minimap: true }),
					};
				}
				if (method === "settingsFile") {
					const sc = args[0] as SettingsScope;
					return {
						path: sc === "user" ? "/cfg/settings.json" : "/ws/bench.ssl-workspace",
						text: '{\n  "fontSize": 14\n}\n',
						exists: true,
						inWorkspace: false,
						readOnly: false,
					};
				}
				if (method === "customizations") {
					return {
						instructions: [],
						skills: [],
						agents: [],
						prompts: [],
						mcpServers: [],
						paths: { userDir: "/cfg", userMcp: "/cfg/mcp.json", workspaceDir: "/ws/bench-primary/.agents", workspaceMcp: "/ws/bench-primary/.ssl-studio/mcp.json" },
					};
				}
				if (method === "historyStats") {
					return { ...FULL_HISTORY_STATS };
				}
				if (method === "themes") return [];
				return null;
			},
			async () => {
				const warnings = await captureSolidWarnings(async () => {
					const dispose = createRoot((d) => {
						// Mount all 6 real Solid components (including inner SettingsWorkspace & CustomizationsWorkspace) under Solid 2.0.3 dev diagnostics
						SettingsDialog();
						SettingsView();
						SettingsWorkspace({ embedded: true });
						StyleProfile();
						CustomizationsHost();
						CustomizationsView();
						CustomizationsWorkspace({ embedded: true });
						const [jsonScope, setJsonScope] = createSignal<SettingsScope>("workspace");
						SettingsJsonEditor({
							get scope() {
								return jsonScope();
							},
							onSaved: () => {},
							onSwitchToUi: () => {},
						});
						AgentSettingsSection({
							scope: "workspace",
							layers: { user: { agentModel: "ollama/qwen2.5-coder:14b" }, workspace: {}, folder: {} },
							visibleKeys: new Set<keyof Settings>(["agentModel", "agentOwnModels", "agentServerUrl", "agentServerConfig"]),
							onSaveUser: async () => true,
							onSwitchToUser: () => {},
						});
						StorageLimitsSection({
							scope: "workspace",
							layers: { user: {}, workspace: { limits: { bytes: 40000, codeLines: 300, historyEntries: 2 } }, folder: {} },
							limits: { bytes: 40000, codeLines: 300, historyEntries: 2 },
							showLimits: true,
							onSave: async () => true,
						});

						// Also mount the exact App.tsx reactive sync effects that previously emitted [STRICT_READ_UNTRACKED]
						createEffect(
							() => [state.groups[state.activeGroup]?.active ?? null, state.workspace?.root ?? "", state.workspace?.workspaceFile ?? "", folderSettingsNonce()] as const,
							() => {
								syncActiveFolderSettings();
							},
						);
						createEffect(
							() => JSON.stringify(state.settings.editorKeys ?? {}),
							() => {
								applyEditorKeys();
							},
						);
						return { d, setJsonScope };
					});

					try {
						flush();
						// Transition: Welcome (STATE-01) -> Multi-root workspace open (STATE-02) -> open Settings & Customizations & StyleProfile
						setState((s) => {
							s.workspace = structuredClone(MULTI_WS);
						});
						flush();
						// Each asks for the keyboard once it is in front: what is typed next goes into its search box.
						const keyboardWentTo: string[] = [];
						const stopListening = focusRequest.listen((target) => void keyboardWentTo.push(`${target} ${snapshot(state).centerView}`));
						openSettings("minimap");
						flush();
						expect(snapshot(state).centerView).toBe("settings");

						openCustomizationsHub("mcp");
						flush();
						expect(snapshot(state).centerView).toBe("customizations");
						stopListening();
						expect(keyboardWentTo).toEqual(["editor settings", "editor customizations"]);
						bumpCustomizationsVersion();
						flush();

						openStyleProfile();
						flush();

						// Drive reactive updates: external settings change, editorKeys change, historyChanged, scope change, workspace close
						setState((s) => {
							s.settings.fontSize = 18;
							s.settings.editorKeys = { "ctrl+shift+j": "editor.action.joinLines" };
						});
						flush();
						historyChanged.fire("");
						flush();
						dispose.setJsonScope("user");
						flush();

						// Workspace close returns cleanly without throwing or warning
						setState((s) => {
							s.workspace = null;
						});
						flush();
						await new Promise((r) => setTimeout(r, 25));
					} finally {
						dispose.d();
					}
				});

				expect(warnings).toEqual([]);
				expect(rpcCalls.some((c) => c.method === "settings")).toBe(true);
				expect(rpcCalls.some((c) => c.method === "settingsFile")).toBe(true);
				expect(rpcCalls.some((c) => c.method === "customizations")).toBe(true);
				expect(rpcCalls.some((c) => c.method === "historyStats")).toBe(true);
			},
		);
	});

	test("[DEF-3][REQ-06][STATE-06] SettingsJsonEditor reloads when workspaceFile changes (Save Workspace As…) and live-syncs when external settings change", async () => {
		let fileReads = 0;
		const seenScopes: string[] = [];
		await withMockBackendWs(
			(method, args) => {
				if (method === "settingsFile") {
					fileReads++;
					seenScopes.push(String(args[0]));
					const wsFile = snapshot(state).workspace?.workspaceFile;
					return {
						path: wsFile ?? "/ws/bench-primary/.ssl-studio/settings.json",
						text: wsFile ? '{\n  "fontSize": 19\n}\n' : '{\n  "fontSize": 14\n}\n',
						exists: true,
						inWorkspace: !wsFile,
						readOnly: false,
					};
				}
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = {
						id: "/ws/bench-primary",
						root: "/ws/bench-primary",
						name: "Bench Primary",
						folders: [{ path: "/ws/bench-primary", name: "Bench Primary", primary: true }],
					};
				});
				flush();

				const dispose = createRoot((d) => {
					SettingsJsonEditor({
						scope: "workspace",
						onSaved: () => {},
						onSwitchToUi: () => {},
					});
					return d;
				});
				try {
					flush();
					await new Promise((r) => setTimeout(r, 25));
					const afterInit = fileReads;
					expect(afterInit).toBeGreaterThanOrEqual(1);

					// 1. Save Workspace As… changes workspaceFile while keeping root identical -> MUST reload JSON editor!
					setState((s) => {
						if (s.workspace) {
							s.workspace.workspaceFile = "/ws/bench.ssl-workspace";
							s.workspace.id = "/ws/bench.ssl-workspace";
						}
					});
					flush();
					await new Promise((r) => setTimeout(r, 25));
					expect(fileReads).toBeGreaterThan(afterInit);

					// 2. External settings change (e.g. StyleProfile or command) triggers live JSON sync!
					const beforeExternal = fileReads;
					setState((s) => {
						s.settings.fontSize = 21;
					});
					flush();
					await new Promise((r) => setTimeout(r, 25));
					expect(fileReads).toBeGreaterThan(beforeExternal);
				} finally {
					dispose();
				}
			},
		);
	});

	test("[N-1][REQ-06][STATE-06] SettingsJsonEditor scope switches (clean & dirty) and mid-reload external sync never strand loading()=true or bleed dirty drafts across scopes", async () => {
		let userText = '{\n  "minimap": false,\n  "fontSize": 13\n}\n';
		let wsText = '{\n  "fontSize": 16\n}\n';
		let holdNextReload: (() => void) | null = null;
		let pauseNext = false;

		await withMockBackendWs(
			async (method, args) => {
				if (method === "settingsFile") {
					if (pauseNext) {
						pauseNext = false;
						await new Promise<void>((r) => {
							holdNextReload = r;
						});
					}
					const sc = args[0] as SettingsScope;
					return {
						path: sc === "user" ? "/cfg/settings.json" : "/ws/bench.ssl-workspace",
						text: sc === "user" ? userText : wsText,
						exists: true,
						inWorkspace: false,
						readOnly: false,
					};
				}
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = structuredClone(MULTI_WS);
				});
				flush();

				const warnings = await captureSolidWarnings(async () => {
					const ctx = createRoot((dispose) => {
						const [scope, setScope] = createSignal<SettingsScope>("workspace");
						const ctrl = useSettingsJsonState({
							get scope() {
								return scope();
							},
							onSaved: () => {},
						});
						return { dispose, scope, setScope, ctrl };
					});

					try {
						flush();
						await until(() => !ctx.ctrl.loading() && ctx.ctrl.filePath() === "/ws/bench.ssl-workspace");
						expect(ctx.ctrl.loading()).toBe(false);
						expect(ctx.ctrl.filePath()).toBe("/ws/bench.ssl-workspace");
						expect(ctx.ctrl.draft()).toBe(wsText);
						expect(ctx.ctrl.externalChanged()).toBe(false);

						// 1. Clean scope switch: Workspace -> User -> Workspace must NEVER strand loading()=true!
						ctx.setScope("user");
						flush();
						await until(() => !ctx.ctrl.loading() && ctx.ctrl.filePath() === "/cfg/settings.json");
						expect(ctx.ctrl.loading()).toBe(false);
						expect(ctx.ctrl.filePath()).toBe("/cfg/settings.json");
						expect(ctx.ctrl.draft()).toBe(userText);
						expect(ctx.ctrl.externalChanged()).toBe(false);

						// 2. Dirty scope switch: edit User draft -> switch to Workspace must load Workspace text, unmarked, and keep loading()=false!
						ctx.ctrl.updateDraft('{\n  "minimap": false,\n  "fontSize": 19\n}\n');
						flush();
						expect(ctx.ctrl.dirty()).toBe(true);

						ctx.setScope("workspace");
						flush();
						await until(() => !ctx.ctrl.loading() && ctx.ctrl.filePath() === "/ws/bench.ssl-workspace");
						expect(ctx.ctrl.loading()).toBe(false);
						expect(ctx.ctrl.filePath()).toBe("/ws/bench.ssl-workspace");
						expect(ctx.ctrl.draft()).toBe(wsText);
						expect(ctx.ctrl.dirty()).toBe(false);
						expect(ctx.ctrl.externalChanged()).toBe(false);

						// 3. External sync firing WHILE a scope reload is in flight must NEVER strand loading()=true and must catch up after reload!
						pauseNext = true;
						ctx.setScope("user");
						flush();
						await until(() => Boolean(holdNextReload));
						expect(ctx.ctrl.loading()).toBe(true);
						userText = '{\n  "minimap": true,\n  "fontSize": 24\n}\n';
						setState((s) => {
							s.settings.fontSize = 24;
						});
						flush();
						holdNextReload?.();
						holdNextReload = null;
						// What was typed for the User before is there again, and it is said that the file is another by now.
						await until(() => !ctx.ctrl.loading() && ctx.ctrl.externalChanged());
						expect(ctx.ctrl.loading()).toBe(false);
						expect(ctx.ctrl.externalChanged()).toBe(true);
						expect(ctx.ctrl.draft()).toBe('{\n  "minimap": false,\n  "fontSize": 19\n}\n');
						expect(ctx.ctrl.dirty()).toBe(true);
						ctx.ctrl.revertDraft();
						flush();
						await until(() => !ctx.ctrl.loading() && ctx.ctrl.draft() === userText);
						expect(ctx.ctrl.externalChanged()).toBe(false);

						// 4. External disk change while user has a dirty draft on the SAME scope flags externalChanged without clobbering user's edits!
						ctx.ctrl.updateDraft('{\n  "minimap": true,\n  "fontSize": 27\n}\n');
						flush();
						userText = '{\n  "minimap": true,\n  "fontSize": 30\n}\n';
						setState((s) => {
							s.settings.fontSize = 30;
						});
						flush();
						await until(() => ctx.ctrl.externalChanged());
						expect(ctx.ctrl.loading()).toBe(false);
						expect(ctx.ctrl.draft()).toBe('{\n  "minimap": true,\n  "fontSize": 27\n}\n');
						expect(ctx.ctrl.externalChanged()).toBe(true);

						// 5. N-5: Calling revertDraft() while externalChanged() is true reloads the LATEST on-disk text (fontSize: 30) instead of stale originalText!
						ctx.ctrl.revertDraft();
						flush();
						await until(() => !ctx.ctrl.loading() && !ctx.ctrl.dirty());
						expect(ctx.ctrl.loading()).toBe(false);
						expect(ctx.ctrl.draft()).toBe('{\n  "minimap": true,\n  "fontSize": 30\n}\n');
						expect(ctx.ctrl.originalText()).toBe('{\n  "minimap": true,\n  "fontSize": 30\n}\n');
						expect(ctx.ctrl.dirty()).toBe(false);
						expect(ctx.ctrl.externalChanged()).toBe(false);
					} finally {
						ctx.dispose();
					}
				});

				expect(warnings).toEqual([]);
			},
		);
	});

	test("text typed as JSON goes to the store as it is typed, over a file that changed only when that is chosen, and is no longer kept once it is saved", async () => {
		let onDisk = '{ "fontSize": 13 }\r\n';
		let full = true;
		const store = new Map<string, KeptText>();
		await withMockBackendWs(
			(method, args) => {
				if (method === "settingsFile") return { path: "C:\\cfg\\settings.json", text: onDisk, exists: true, inWorkspace: false };
				if (method === "saveSettingsFile") return (onDisk = String(args[1])), { effective: makeSettings({}), strippedUserOnly: [] };
				if (method === "settings") return { user: {}, workspace: {}, folder: {}, effective: makeSettings({}) };
				if (method === "unsavedKeep" && args[0] === "settings:") {
					if (full) throw new Error("ENOSPC: no space left on device");
					for (const each of args[1] as KeptText[]) store.set(each.path, each);
					for (const path of args[2] as string[]) store.delete(path);
				}
				return null;
			},
			async () => {
				const { leaveDraftsKept, unsavedDrafts } = await import("../src/view/settings/drafts");
				const { ctrl, dispose } = createRoot((dispose) => ({ dispose, ctrl: useSettingsJsonState({ scope: "user", onSaved: () => {} }) }));
				try {
					// As a text box gives it back. The line ends that the file has are no change of it.
					const AS_IT_IS = '{ "fontSize": 13 }\n';
					await until(() => ctrl.draft() === AS_IT_IS);
					for (const [text, unsaved] of [[`${AS_IT_IS} `, 1], [AS_IT_IS, 0], ['{ "fontSize": 21 }', 1], ['{ "fontSize": 22 }', 1]] as const) {
						ctrl.updateDraft(text);
						flush();
						expect([ctrl.dirty(), unsavedDrafts()]).toEqual([unsaved === 1, unsaved]);
					}
					// It cannot be kept: closing would lose it, and asks, each time. Then it can, and nothing is asked.
					for (let time = 0; time < 2; time++) {
						const leaving = leaveDraftsKept();
						await until(() => Boolean(currentDialogOverlay()));
						finishDialogOverlay(currentDialogOverlay()!, null);
						expect(await leaving).toBe(false);
					}
					full = false;
					expect(await leaveDraftsKept()).toBe(true);
					expect([...store.values()].map((each) => [each.text, each.saved?.text])).toEqual([['{ "fontSize": 22 }', AS_IT_IS]]);
					// The file is another by now, which nobody told the editor.
					onDisk = '{ "minimap": true }';
					for (const answer of [null, "Overwrite what is on disk"]) {
						const saving = ctrl.saveJson();
						await until(() => Boolean(currentDialogOverlay()));
						expect(onDisk).toBe('{ "minimap": true }');
						finishDialogOverlay(currentDialogOverlay()!, answer && { button: answer, value: "" });
						await saving;
						flush();
						expect(ctrl.draft()).toBe('{ "fontSize": 22 }');
					}
					expect(onDisk).toBe('{ "fontSize": 22 }');
					await until(() => !store.size);
					expect([ctrl.dirty(), unsavedDrafts(), store.size]).toEqual([false, 0, 0]);
				} finally {
					dispose();
				}
			},
		);
	});

	test("the last of what is typed in Settings is sent as the page goes, though the store has not answered for what came before", async () => {
		const sent: string[][] = [];
		let answer = () => {};
		await withMockBackendWs(
			async (method, args) => {
				if (method === "settingsFile") return { path: "/cfg/settings.json", text: "{}", exists: true, inWorkspace: false };
				if (method !== "unsavedKeep" || args[0] !== "settings:") return null;
				sent.push((args[1] as KeptText[]).map((each) => each.text));
				if (sent.length === 1) await new Promise<void>((done) => (answer = done));
				return null;
			},
			async () => {
				const { ctrl, dispose } = createRoot((dispose) => ({ dispose, ctrl: useSettingsJsonState({ scope: "user", onSaved: () => {} }) }));
				try {
					await until(() => ctrl.draft() === "{}");
					for (const text of ["{ ", '{ "', '{ "z']) {
						ctrl.updateDraft(text);
						flush();
					}
					await until(() => sent.length > 0);
					keepUnsavedOnLeave();
					await until(() => sent.length > 1);
					expect(sent).toEqual([["{ "], ['{ "z']]);
				} finally {
					ctrl.revertDraft();
					flush();
					answer();
					await until(() => sent.length > 2);
					dispose();
				}
			},
		);
	});

	test("JSON that is not saved is marked under each scope that shows its file, which two scopes can share, and in no other project", async () => {
		const wells: Workspace = { id: "/ws/wells", root: "/ws/wells", name: "wells", folders: [{ path: "/ws/wells", name: "wells", primary: true }, { path: "/ws/gauges", name: "gauges" }] };
		const files: Record<string, string> = {};
		const fileOf = ([scope, folder]: unknown[]) => (scope === "user" ? "/cfg/settings.json" : `${scope === "folder" ? folder : "/ws/wells"}/.ssl-studio/settings.json`);
		await withMockBackendWs(
			(method, args) => {
				if (method === "settingsFile") return { path: fileOf(args), text: files[fileOf(args)] ?? "{}", exists: true, inWorkspace: true };
				if (method === "saveSettingsFile") return (files[fileOf([args[0], args[2]])] = String(args[1])), { effective: makeSettings({}), strippedUserOnly: [] };
				if (method === "settings") return { user: {}, workspace: {}, folder: {}, effective: makeSettings({}) };
				return null;
			},
			async () => {
				const { jsonUnsavedIn, unsavedIn } = await import("../src/view/settings/drafts");
				setState((s) => {
					s.workspace = structuredClone(wells);
				});
				flush();
				const marked = () => (["user", "workspace", "folder"] as const).filter((scope) => jsonUnsavedIn(scope, wells));
				const { at, setAt, ctrl, dispose } = createRoot((dispose) => {
					const [at, setAt] = createSignal<[SettingsScope, string?]>(["workspace"]);
					const scope = createMemo(() => at()[0]);
					const folderRoot = createMemo(() => at()[1]);
					return { dispose, at, setAt, ctrl: useSettingsJsonState({ get scope() { return scope(); }, get folderRoot() { return folderRoot(); }, onSaved: () => {} }) };
				});
				const shows = async (scope: SettingsScope, folder?: string) => {
					setAt([scope, folder]);
					flush();
					await until(() => !ctrl.loading() && ctrl.filePath() === fileOf(at()));
					return [ctrl.draft(), ctrl.dirty(), ctrl.externalChanged()];
				};
				const types = (text: string) => {
					ctrl.updateDraft(text);
					flush();
				};
				try {
					await shows("workspace");
					types('{ "wordWrap": true }');
					expect(marked()).toEqual(["workspace", "folder"]);
					// Another project has none of it, and neither has a folder whose name only begins alike.
					expect([wells, { ...wells, root: "/ws/snow", folders: [] }, { ...wells, root: "/ws/well", folders: [] }, null].map((ws) => unsavedIn("settings", ws))).toEqual([true, false, false, false]);
					// The first folder has its settings in the same file: it is the same text, and saved once it is saved for both.
					expect(await shows("folder", "/ws/wells")).toEqual(['{ "wordWrap": true }', true, false]);
					types('{ "minimap": false }');
					await ctrl.saveJson();
					flush();
					expect([files, marked()]).toEqual([{ "/ws/wells/.ssl-studio/settings.json": '{ "minimap": false }' }, []]);
					expect(await shows("workspace")).toEqual(['{ "minimap": false }', false, false]);
					await shows("folder", "/ws/gauges");
					types("{ ");
					expect(marked()).toEqual(["folder"]);
					expect((await shows("user"))[0]).toBe("{}");
					types("{  }");
					expect(marked()).toEqual(["user", "folder"]);
				} finally {
					for (const [scope, folder] of [["user"], ["folder", "/ws/gauges"]] as const) {
						await shows(scope, folder);
						ctrl.revertDraft();
						flush();
					}
					expect(marked()).toEqual([]);
					dispose();
				}
			},
		);
	});

	test("[N-3][N-4][N-5][REQ-06][REQ-17][STATE-02][STATE-06] SettingsJsonEditor external sync avoids [PRIMITIVE_IN_EFFECT_CALLBACK] with memo-backed folderRoot getters and commands.ts yields Ctrl+S to local JSON/drawer textareas", async () => {
		let userText = '{\n  "fontSize": 13\n}\n';
		await withMockBackendWs(
			(method) => {
				if (method === "settingsFile") {
					return { path: "/cfg/settings.json", text: userText, exists: true, inWorkspace: false, readOnly: false };
				}
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = structuredClone(MULTI_WS);
				});
				flush();

				const warnings = await captureSolidWarnings(async () => {
					const ctx = createRoot((dispose) => {
						const [scope, setScope] = createSignal<SettingsScope>("user");
						// Mimics Solid's compiled JSX ternary prop getter that creates a memo on read — must NEVER execute inside an effect callback (N-3)!
						const props = {
							get scope() {
								return scope();
							},
							get folderRoot() {
								return createMemo(() => scope() === "folder")() ? "/ws/bench-primary" : undefined;
							},
							onSaved: () => {},
						};
						const ctrl = useSettingsJsonState(props);
						return { dispose, setScope, ctrl };
					});
					try {
						flush();
						await new Promise((r) => setTimeout(r, 25));
						expect(ctx.ctrl.draft()).toBe(userText);

						// Trigger same-scope external settings change (e.g. Style Profile changing stylePreset)
						userText = '{\n  "fontSize": 13,\n  "stylePreset": "server"\n}\n';
						setState((s) => {
							s.settings.stylePreset = "server";
						});
						flush();
						await new Promise((r) => setTimeout(r, 30));
						expect(ctx.ctrl.draft()).toBe(userText);
						expect(ctx.ctrl.externalChanged()).toBe(false);
					} finally {
						ctx.dispose();
					}
				});
				expect(warnings).toEqual([]);
			},
		);

		// Settings.tsx hoists jsonFolderRoot memo instead of passing an inline JSX ternary prop.
		const settingsSrc = readSrc("src/view/Settings.tsx");
		expect(settingsSrc).toContain('const jsonFolderRoot = createMemo(() => (activeScope() === "folder" ? effectiveFolderRoot() : undefined));');
		expect(settingsSrc).toContain("folderRoot={jsonFolderRoot()}");

		// N-4: shouldLetLocalTextareaHandleSave yields Ctrl+S ("save") to .settings-json-editor & .cust-drawer-editor only
		const makeTarget = (matchedSelector: string | null) => ({
			closest: (sel: string) => (matchedSelector && sel.includes(matchedSelector) ? {} : null),
		});
		expect(shouldLetLocalTextareaHandleSave("save", makeTarget(".settings-json-editor"))).toBe(true);
		expect(shouldLetLocalTextareaHandleSave("save", makeTarget(".cust-drawer-editor"))).toBe(true);
		expect(shouldLetLocalTextareaHandleSave("save", makeTarget(".monaco-editor"))).toBe(false);
		expect(shouldLetLocalTextareaHandleSave("save", makeTarget(null))).toBe(false);
		expect(shouldLetLocalTextareaHandleSave("settings", makeTarget(".settings-json-editor"))).toBe(false);
		expect(shouldLetLocalTextareaHandleSave(undefined, makeTarget(".settings-json-editor"))).toBe(false);

		const cmdSrc = readSrc("src/view/commands.ts");
		expect(cmdSrc).toContain("if (shouldLetLocalTextareaHandleSave(id, targetEl)) return;");
		expect(cmdSrc.indexOf("if (shouldLetLocalTextareaHandleSave(id, targetEl)) return;")).toBeLessThan(
			cmdSrc.lastIndexOf("e.preventDefault();"),
		);
	});

	test("[N-6][REQ-06][REQ-11][STATE-06] setHouseIndentEverywhere() inside deferred App.tsx ssl createEffect emits zero [STRICT_READ_UNTRACKED] warnings with an open .ssl model", async () => {
		const detectCalls: [boolean, number][] = [];
		const sslPath = "/ws/bench-primary/bench_unit_01.ssl";
		documents.set(sslPath, {
			path: sslPath,
			model: {
				uri: { scheme: "file", fsPath: sslPath, toString: () => `file://${sslPath}` },
				isDisposed: () => false,
				getLanguageId: () => "ssl",
				detectIndentation: (insertSpaces: boolean, defaultTabSize: number) => {
					detectCalls.push([insertSpaces, defaultTabSize]);
				},
			},
		} as any);
		setState((s) => {
			s.workspace = structuredClone(MULTI_WS);
			s.settings.ssl = { format: { indentStyle: "tab", indentSize: 4 } };
		});
		flush();

		const warnings = await captureSolidWarnings(() => {
			const dispose = createRoot((d) => {
				const sslJson = createMemo(() => JSON.stringify(state.settings.ssl));
				createEffect(
					() => sslJson(),
					() => {
						setHouseIndentEverywhere();
					},
					{ defer: true },
				);
				return d;
			});
			try {
				flush();
				setState((s) => {
					s.settings.ssl = { format: { indentStyle: "space", indentSize: 2 } };
				});
				flush();
			} finally {
				dispose();
			}
		});

		expect(warnings).toEqual([]);
		expect(detectCalls.length).toBeGreaterThanOrEqual(1);
	});
});

describe("Cycle 2 Behavioral Ratchets — Precedence, Nested RO, Async Races, Theme Security & Cross-Wave Hooks", () => {
	test("[DEF-6][REQ-03][REQ-05] scopeDisplayedSettings renders User values on User tab (preventing Workspace override checkbox snapback) and effective values on Workspace/Folder", () => {
		const layers = {
			user: { fontSize: 13, minimap: false, theme: "oklch:dusk:walnut", limits: { bytes: 40000, codeLines: 400, historyEntries: 3 } },
			workspace: { fontSize: 14, minimap: true, theme: "oklch:paper:moss" },
			folder: { fontSize: 18 },
		};
		const effective: Settings = makeSettings({ fontSize: 14, minimap: true, theme: "oklch:paper:moss" });

		const userShown = scopeDisplayedSettings("user", layers, effective);
		expect(userShown.fontSize).toBe(13);
		expect(userShown.minimap).toBe(false);
		expect(userShown.theme).toBe("oklch:dusk:walnut");
		expect(userShown.limits.bytes).toBe(40000);

		// When User updates minimap -> true, User tab immediately reflects true without Workspace snapback.
		const afterToggle = scopeDisplayedSettings("user", { ...layers, user: { ...layers.user, minimap: true } }, effective);
		expect(afterToggle.minimap).toBe(true);

		// Workspace & Folder tabs display their effective merged values.
		expect(scopeDisplayedSettings("workspace", layers, effective).fontSize).toBe(14);
		expect(scopeDisplayedSettings("folder", layers, { ...effective, fontSize: 18 }).fontSize).toBe(18);
	});

	test("[DEF-5][STATE-05][REQ-03][REQ-11][REQ-16] nested RO .ssl-studio and .opencode folders lock Settings, StyleProfile, and Customizations targets even when Primary is writable", () => {
		const nestedRoWs: Workspace = {
			id: "/ws/primary",
			root: "/ws/primary",
			name: "Primary",
			folders: [
				{ path: "/ws/primary", name: "Primary", primary: true },
				{ path: "/ws/primary/.ssl-studio", name: "Locked Config", readOnly: true },
				{ path: "/ws/primary/.opencode/skills", name: "Locked Skills", readOnly: true },
				{ path: "/ws/secondary", name: "Secondary" },
			],
		};

		// Primary itself is writable, but `.ssl-studio` is RO -> Workspace & Primary Folder settings are locked, Secondary stays writable!
		expect(isFolderSettingsReadOnly("/ws/primary", nestedRoWs)).toBe(true);
		expect(isWorkspaceSettingsReadOnly(nestedRoWs)).toBe(true);
		expect(isFolderSettingsReadOnly("/ws/secondary", nestedRoWs)).toBe(false);

		// Customizations targets: `.opencode/skills` and `.ssl-studio/mcp.json` are locked, while `.opencode/rules` & `.opencode/agents` stay writable (ADR 0057)!
		expect(isCustomizationTargetReadOnly("skill", nestedRoWs)).toBe(true);
		expect(isCustomizationTargetReadOnly("mcp", nestedRoWs)).toBe(true);
		expect(isCustomizationTargetReadOnly("instruction", nestedRoWs)).toBe(false);
		expect(isCustomizationTargetReadOnly("agent", nestedRoWs)).toBe(false);

		// N-2: With writable Primary + nested RO `.ssl-studio`, editing an existing writable `.mcp.json` server stays permitted while adding a new server or editing `.ssl-studio/mcp.json` is locked!
		expect(
			isMcpFormTargetReadOnly(
				{ editingExisting: true, scope: "workspace", sourceFile: "/ws/primary/.mcp.json" },
				nestedRoWs,
			),
		).toBe(false);
		expect(
			isMcpFormTargetReadOnly(
				{ editingExisting: true, scope: "workspace", sourceFile: "/ws/primary/.ssl-studio/mcp.json" },
				nestedRoWs,
			),
		).toBe(true);
		expect(isMcpFormTargetReadOnly({ editingExisting: false, scope: "workspace" }, nestedRoWs)).toBe(true);
		expect(isMcpFormTargetReadOnly({ editingExisting: false, scope: "user" }, nestedRoWs)).toBe(false);
		const primaryRoWs: Workspace = {
			...nestedRoWs,
			folders: [{ path: "/ws/primary", name: "Primary", primary: true, readOnly: true }],
		};
		expect(
			isMcpFormTargetReadOnly(
				{ editingExisting: true, scope: "workspace", sourceFile: "/ws/primary/.mcp.json" },
				primaryRoWs,
			),
		).toBe(true);
	});

	test("[DEF-5][REQ-01][REQ-10][STATE-03][STATE-06] loadSettings/applySqlDialectForPath key staleness on workspaceKey (same root, different .ssl-workspace) and untitled Primary folder saves refresh sibling cache", async () => {
		let releaseSlowLoad!: () => void;
		let callCount = 0;
		let primarySavedFont = 13;

		await withMockBackendWs(
			async (method, args) => {
				if (method === "themes") return [];
				if (method === "settings") {
					callCount++;
					if (callCount === 1) {
						await new Promise<void>((r) => {
							releaseSlowLoad = r;
						});
						return {
							user: {},
							workspace: { fontSize: 31 },
							effective: makeSettings({ fontSize: 31 }),
						};
					}
					return {
						user: {},
						workspace: { fontSize: primarySavedFont },
						folder: {},
						effective: makeSettings({ fontSize: primarySavedFont }),
					};
				}
				if (method === "saveSettings") {
					const patch = (args[1] ?? {}) as Record<string, unknown>;
					if (typeof patch.fontSize === "number") primarySavedFont = patch.fontSize;
					return makeSettings({ fontSize: primarySavedFont });
				}
				return null;
			},
			async () => {
				// 1. Two `.ssl-workspace` files sharing the EXACT SAME primary root: stale load from A must not overwrite B!
				setState((s) => {
					s.workspace = {
						id: "/ws/alpha.ssl-workspace",
						root: "/ws/shared-primary",
						name: "alpha",
						workspaceFile: "/ws/alpha.ssl-workspace",
						folders: [{ path: "/ws/shared-primary", name: "Shared Primary", primary: true }],
					};
					s.settings.fontSize = 15;
				});
				flush();

				const slowLoad = loadSettings();
				await new Promise((r) => setTimeout(r, 15));
				// Switch to beta.ssl-workspace (SAME root, DIFFERENT workspaceFile!)
				setState((s) => {
					s.workspace = {
						id: "/ws/beta.ssl-workspace",
						root: "/ws/shared-primary",
						name: "beta",
						workspaceFile: "/ws/beta.ssl-workspace",
						folders: [{ path: "/ws/shared-primary", name: "Shared Primary", primary: true }],
					};
					s.settings.fontSize = 17;
				});
				flush();
				releaseSlowLoad();
				await slowLoad;
				flush();
				expect(snapshot(state).settings.fontSize).toBe(17);

				// 2. Untitled multi-root Primary save via folder scope refreshes shared workspaceBaseSettings AND Secondary folder cache!
				setState((s) => {
					s.workspace = {
						id: "/ws/primary",
						root: "/ws/primary",
						name: "Primary",
						folders: [
							{ path: "/ws/primary", name: "Primary", primary: true },
							{ path: "/ws/secondary", name: "Secondary" },
						],
					};
					s.groups = [{ tabs: ["/ws/secondary/bench.ssl"], active: "/ws/secondary/bench.ssl" }];
				});
				flush();
				await loadSettings();
				await saveSetting({ fontSize: 22 }, "folder", "/ws/primary");
				flush();
				expect(effectiveSettingsForPath("/ws/secondary/bench.ssl", snapshot(state).workspace).fontSize).toBe(22);
				expect(snapshot(state).settings.fontSize).toBe(22);

				// 3. applySqlDialectForPath aborts cleanly if workspace switches while backend.settings() is in flight!
				const wsBefore = snapshot(state).workspace!;
				setState((s) => {
					s.workspace = { ...wsBefore, workspaceFile: "/ws/one.ssl-workspace", id: "/ws/one.ssl-workspace" };
				});
				flush();
				callCount = 0; // trigger slow first load
				const dialectPromise = applySqlDialectForPath("plsql", "/ws/secondary/query.sql");
				await new Promise((r) => setTimeout(r, 15));
				setState((s) => {
					s.workspace = { ...wsBefore, workspaceFile: "/ws/two.ssl-workspace", id: "/ws/two.ssl-workspace" };
				});
				flush();
				releaseSlowLoad();
				expect(await dialectPromise).toBe(false);
			},
		);
	});

	test("[DEF-13][REQ-13][KNOB-11][STATE-05] StorageLimitsSection gates Clear Unpinned on all-folders-RO (not Primary-RO alone) and parseLimitInput reverts empty/invalid input while keeping 0", () => {
		expect(parseLimitInput("")).toBeNull();
		expect(parseLimitInput("   ")).toBeNull();
		expect(parseLimitInput("abc")).toBeNull();
		expect(parseLimitInput("0")).toBe(0);
		expect(parseLimitInput("-5")).toBe(0);
		expect(parseLimitInput("500")).toBe(500);

		// Mixed RO Primary + writable Secondary -> Clear Unpinned stays ENABLED (false = not all RO)!
		const mixedRoPrimary: Workspace = {
			id: "/ws/mixed.ssl-workspace",
			root: "/ws/primary-ro",
			name: "mixed",
			workspaceFile: "/ws/mixed.ssl-workspace",
			folders: [
				{ path: "/ws/primary-ro", name: "Primary RO", primary: true, readOnly: true },
				{ path: "/ws/secondary-rw", name: "Secondary RW" },
			],
		};
		expect(areAllWorkspaceFoldersReadOnly(mixedRoPrimary)).toBe(false);

		// All folders RO -> Clear Unpinned is DISABLED (true = all RO)!
		const allRo: Workspace = {
			...mixedRoPrimary,
			folders: [
				{ path: "/ws/primary-ro", name: "Primary RO", primary: true, readOnly: true },
				{ path: "/ws/secondary-ro", name: "Secondary RO", readOnly: true },
			],
		};
		expect(areAllWorkspaceFoldersReadOnly(allRo)).toBe(true);
		expect(areAllWorkspaceFoldersReadOnly(null)).toBe(false);
	});

	test("[DEF-12][REQ-11][STATE-07] LspSession.formatText scopes scratch URI to selected secondary folder root for multi-root StyleProfile previews", async () => {
		const session = new LspSession();
		const openedUris: string[] = [];
		const formattedUris: string[] = [];
		const closedUris: string[] = [];
		(session as any).root = "/ws/primary";
		(session as any).readyFlag = true;
		(session as any).initialized = Promise.resolve();
		(session as any).client = {
			notify: (method: string, params: any) => {
				if (method === "textDocument/didOpen") openedUris.push(params.textDocument.uri);
				if (method === "textDocument/didClose") closedUris.push(params.textDocument.uri);
			},
			request: async (method: string, params: any) => {
				if (method === "textDocument/formatting") formattedUris.push(params.textDocument.uri);
				return [];
			},
		};

		await session.formatText(":PROCEDURE EQ01;\n:ENDPROC;\n", { tabSize: 4, insertSpaces: false }, "text.ssl", "/ws/secondary");
		expect(openedUris[0]).toMatch(/^file:\/\/\/ws\/secondary\/\.ssl-studio\/format-\d+\.ssl$/);
		expect(formattedUris[0]).toBe(openedUris[0]);
		expect(closedUris[0]).toBe(openedUris[0]);
	});

	test("[DEF-10][DEF-11][DEF-14][REQ-02][REQ-09][KNOB-03] Review.tsx resets codeFont to default stack, Split Warm chrome-surface keeps Settings/Customizations tab & sheet dark-chrome, and web host avoids favicon 404", () => {
		// DEF-10: Review.tsx always resolves fontFamily via resolveFontStack(..., DEFAULT_CODE_FONT) so resetting codeFont updates Monaco
		const revSrc = readSrc("src/view/editor/Review.tsx");
		expect(revSrc).toContain("fontFamily: resolveFontStack(state.settings.codeFont, DEFAULT_CODE_FONT),");
		expect(revSrc).not.toContain("...(fontFamily ? { fontFamily } : {})");

		// DEF-11: CenterTabStrip receives chromeSurface for Settings & Customizations (not Welcome), and style.css matches dark chrome
		const appSrc = readSrc("src/view/App.tsx");
		expect(appSrc).toContain('<CenterTabStrip chromeSurface title="Settings"');
		expect(appSrc).toContain('<CenterTabStrip chromeSurface title="Agent Customizations"');
		expect(appSrc).toContain('<CenterTabStrip title="Projects"');
		const css = readSrc("src/view/style.css");
		expect(css).toContain(".group:not(.chrome-surface) .tab.active");
		expect(css).toContain(".group.chrome-surface > .editor-sheet { background: var(--bg); border-color: var(--border); }");
		expect(css).toContain(".group.chrome-surface .tab.active.virtual-tab { background: var(--bg); color: var(--strong-fg); border-color: var(--border); border-bottom-color: var(--bg); }");

		// DEF-14: index.html includes an inline SVG favicon and web.ts returns 204 for /favicon.ico
		const html = readSrc("src/view/index.html");
		expect(html).toContain('rel="icon"');
		expect(html).toContain("data:image/svg+xml");
		const webSrc = readSrc("src/bun/web.ts");
		expect(webSrc).toContain('if (url.pathname === "/favicon.ico")');
	});
});

describe("Pure Helper & Side-Effect Contracts [REQ-05..REQ-18][KNOB-01..KNOB-15][CTR-01][CTR-09][ERR-04][ERR-05][ERR-10]", () => {
	test("[REQ-09][KNOB-02] clampNumericSetting enforces 8..40px fontSize bounds cleanly", () => {
		expect(clampNumericSetting("36", 8, 40, 13)).toBe(36);
		expect(clampNumericSetting("99", 8, 40, 13)).toBe(40);
		expect(clampNumericSetting("0", 8, 40, 13)).toBe(8);
		expect(clampNumericSetting("", 8, 40, 13)).toBe(13);
		expect(clampNumericSetting("NaN", 8, 40, 13)).toBe(13);
	});

	test("[REQ-06][KNOB-09][KNOB-10][STATE-06] diffUserJsonSideEffects detects lspPath, debugServerUrl/AuthMode, and agentModel changes", () => {
		expect(diffUserJsonSideEffects({ lspPath: "/old/lsp" }, { lspPath: "/new/lsp" }, undefined, undefined)).toEqual({
			resetChat: false,
			clearDebugAuth: false,
			restartLsp: true,
		});
		expect(
			diffUserJsonSideEffects(
				{ debugServerUrl: "https://old.local", debugServerAuthMode: "none" },
				{ debugServerUrl: "https://new.local", debugServerAuthMode: "none" },
				undefined,
				undefined,
			),
		).toEqual({ resetChat: false, clearDebugAuth: true, restartLsp: false });
		expect(
			diffUserJsonSideEffects(
				{ debugServerUrl: "https://same.local", debugServerAuthMode: "none" },
				{ debugServerUrl: "https://same.local", debugServerAuthMode: "basic" },
				undefined,
				undefined,
			),
		).toEqual({ resetChat: false, clearDebugAuth: true, restartLsp: false });
		expect(diffUserJsonSideEffects({ agentModel: "ollama/a" }, { agentModel: "ollama/b" }, "ollama/a", "ollama/b")).toEqual({
			resetChat: true,
			clearDebugAuth: false,
			restartLsp: false,
		});
	});

	test("[REQ-11][STATE-06] higherLayerStyleOverride & hasSeparateStyleFolderLayer compute project/folder badges and suppress untitled Primary duplicates", () => {
		expect(hasSeparateStyleFolderLayer(false, false, true)).toBe(false);
		expect(hasSeparateStyleFolderLayer(true, false, true)).toBe(false);
		expect(hasSeparateStyleFolderLayer(true, false, false)).toBe(true);
		expect(hasSeparateStyleFolderLayer(true, true, true)).toBe(true);
		expect(hasSeparateStyleFolderLayer(true, true, false)).toBe(true);

		expect(
			higherLayerStyleOverride("user", "format.maxLineLength", { workspace: { format: { maxLineLength: 100 } }, folder: {} }, true, false)?.label,
		).toBe("(project: 100)");
		expect(
			higherLayerStyleOverride("user", "format.maxLineLength", { workspace: {}, folder: { format: { maxLineLength: 110 } } }, true, true)?.label,
		).toBe("(folder: 110)");
		expect(
			higherLayerStyleOverride(
				"user",
				"format.maxLineLength",
				{ workspace: { format: { maxLineLength: 100 } }, folder: { format: { maxLineLength: 110 } } },
				true,
				true,
			)?.label,
		).toBe("(project: 100, folder: 110)");
		expect(
			higherLayerStyleOverride(
				"workspace",
				"format.maxLineLength",
				{ workspace: { format: { maxLineLength: 100 } }, folder: { format: { maxLineLength: 110 } } },
				true,
				true,
			)?.label,
		).toBe("(folder: 110)");
		expect(
			higherLayerStyleOverride(
				"folder",
				"format.maxLineLength",
				{ workspace: { format: { maxLineLength: 100 } }, folder: { format: { maxLineLength: 110 } } },
				true,
				true,
			),
		).toBeNull();
		// Untitled multi-root Primary sharing workspace settings suppresses duplicate `(folder: …)` badge
		const sharedLayers = { workspace: { format: { maxLineLength: 105 } }, folder: { format: { maxLineLength: 105 } } };
		expect(higherLayerStyleOverride("workspace", "format.maxLineLength", sharedLayers, true, hasSeparateStyleFolderLayer(true, false, true))).toBeNull();
		expect(higherLayerStyleOverride("user", "format.maxLineLength", sharedLayers, true, hasSeparateStyleFolderLayer(true, false, true))?.label).toBe("(project: 105)");
	});

	test("[REQ-08][KNOB-01][ERR-05] themeSelectValueFor never returns an unmatched option for deleted custom or mistyped theme IDs", () => {
		const installed = [{ id: "custom:demo" }];
		expect(themeSelectValueFor(undefined, installed)).toBe("__warm__");
		expect(themeSelectValueFor("system", installed)).toBe("__warm__");
		expect(themeSelectValueFor("oklch:dusk:walnut", installed)).toBe("__warm__");
		expect(themeSelectValueFor("dark", installed)).toBe("dark");
		expect(themeSelectValueFor("light", installed)).toBe("light");
		expect(themeSelectValueFor("custom:demo", installed)).toBe("custom:demo");
		expect(themeSelectValueFor("custom:deleted", installed)).toBe("__warm__");
		expect(themeSelectValueFor("oklch:slate-dusk:walnut", installed)).toBe("__warm__");
	});

	test("[REQ-10][KNOB-08][ERR-04] validateWorkspaceFolderSetting accepts relative folders and rejects escapes/absolute/control chars", () => {
		expect(validateWorkspaceFolderSetting("")).toEqual({ ok: true, value: null });
		expect(validateWorkspaceFolderSetting("docs/attachments")).toEqual({ ok: true, value: "docs/attachments" });
		expect(validateWorkspaceFolderSetting("/etc/passwd").ok).toBe(false);
		expect(validateWorkspaceFolderSetting("C:\\temp").ok).toBe(false);
		expect(validateWorkspaceFolderSetting("../outside").ok).toBe(false);
		expect(validateWorkspaceFolderSetting("docs/../../outside").ok).toBe(false);
		expect(validateWorkspaceFolderSetting("docs/\x00bad").ok).toBe(false);
	});

	test("[REQ-05][REQ-10][KNOB-08] syncLivePreviewMode toggles live <-> source on save & Reset (null) while preserving read mode", async () => {
		let livePref: boolean | undefined = true;
		await withMockBackendWs(
			(method, args) => {
				if (method === "settings") {
					return {
						user: livePref === undefined ? {} : { livePreview: livePref },
						workspace: {},
						folder: {},
						effective: makeSettings(livePref === undefined ? {} : { livePreview: livePref }),
						problems: [],
					};
				}
				if (method === "themes") return [];
				if (method === "saveSettings") {
					const patch = (args[1] ?? {}) as Record<string, unknown>;
					if ("livePreview" in patch) livePref = patch.livePreview === null ? undefined : Boolean(patch.livePreview);
					return makeSettings(livePref === undefined ? {} : { livePreview: livePref });
				}
				return null;
			},
			async () => {
				setState((s) => {
					s.settings = structuredClone(DEFAULT_SETTINGS);
					s.mdViewMode = "live";
					s.groups = [
						{ tabs: ["/ws/doc.md"], active: "/ws/doc.md", mdMode: "live" },
						{ tabs: ["/ws/read.md"], active: "/ws/read.md", mdMode: "read" },
					];
				});
				flush();
				await saveSetting({ livePreview: false }, "user");
				flush();
				expect(snapshot(state).settings.livePreview).toBe(false);
				syncLivePreviewMode(false);
				flush();
				expect(snapshot(state).mdViewMode).toBe("source");
				expect(snapshot(state).groups[0]!.mdMode).toBe("source");
				expect(snapshot(state).groups[1]!.mdMode).toBe("read");

				await saveSetting({ livePreview: null }, "user");
				flush();
				expect(snapshot(state).settings.livePreview !== false).toBe(true);
				syncLivePreviewMode(true);
				flush();
				expect(snapshot(state).mdViewMode).toBe("live");
				expect(snapshot(state).groups[0]!.mdMode).toBe("live");
				expect(snapshot(state).groups[1]!.mdMode).toBe("read");
			},
		);
	});

	test("[C3-12][REQ-03][REQ-08][REQ-12][REQ-13][REQ-14][REQ-18][KNOB-15][CTR-01][STATE-04][STATE-05][STATE-08][ERR-10] behavioral UI flows: browser/desktop importTheme, MCP form env/headers preservation, StorageLimits Clear Unpinned dialog queue, OS matchMedia sync, and baseEditorKeys guard", async () => {
		// 1. REQ-08 & ERR-10: importThemeAction notifies desktop-only limitation in browser host without calling RPC,
		//    and applies imported theme into User scope in desktop mode.
		let importRpcCalls = 0;
		const savedUserThemes: string[] = [];
		await withMockBackendWs(
			(method) => {
				if (method === "importTheme") {
					importRpcCalls++;
					return { id: "custom:bench-theme", name: "Bench Theme", json: '{"name":"Bench Theme","colors":{}}' };
				}
				if (method === "settings") {
					return { user: {}, workspace: {}, folder: {}, effective: makeSettings() };
				}
				if (method === "themes") {
					return [{ id: "custom:bench-theme", name: "Bench Theme", json: '{"name":"Bench Theme","colors":{}}' }];
				}
				return null;
			},
			async () => {
				const browserResult = await importThemeAction(async (id) => {
					savedUserThemes.push(id);
					return true;
				}, false);
				expect(browserResult).toBe(false);
				expect(importRpcCalls).toBe(0);
				expect(savedUserThemes).toEqual([]);
				expect(snapshot(state).messages.some((m) => /only available in the desktop app/i.test(m.text))).toBe(true);

				const desktopResult = await importThemeAction(async (id) => {
					savedUserThemes.push(id);
					return true;
				}, true);
				expect(desktopResult).toBe(true);
				expect(importRpcCalls).toBe(1);
				expect(savedUserThemes).toEqual(["custom:bench-theme"]);
				expect(snapshot(state).themes.some((t) => t.id === "custom:bench-theme")).toBe(true);
				expect(snapshot(state).messages.some((m) => m.text.includes("Bench Theme"))).toBe(true);
			},
		);

		// 2. REQ-18 & KNOB-15: buildMcpConfigFromForm preserves env/headers and parses shell-quoted args with spaces.
		const stdioCfg = buildMcpConfigFromForm({
			editingExisting: true,
			scope: "workspace",
			sourceFile: "/ws/.ssl-studio/mcp.json",
			id: "  docs-mcp  ",
			transport: "stdio",
			command: "  bun ",
			argsText: 'run "/my workspace/mcp server.ts" --flag',
			url: "",
			env: { API_MODE: "readonly" },
			disabled: false,
			allowTools: true,
		});
		expect(stdioCfg).toEqual({
			id: "docs-mcp",
			transport: "stdio",
			command: "bun",
			args: ["run", "/my workspace/mcp server.ts", "--flag"],
			env: { API_MODE: "readonly" },
			allowTools: true,
		});
		const httpCfg = buildMcpConfigFromForm({
			editingExisting: true,
			scope: "user",
			id: "remote-mcp",
			transport: "http",
			command: "",
			argsText: "",
			url: " https://mcp.example.internal/v1 ",
			headers: { "X-Team": "qa" },
			disabled: true,
			allowTools: false,
		});
		expect(httpCfg).toEqual({
			id: "remote-mcp",
			transport: "http",
			url: "https://mcp.example.internal/v1",
			headers: { "X-Team": "qa" },
			disabled: true,
		});

		// 3. REQ-13 & STATE-05 & C3-12: StorageLimitsSection formats full HistoryStats cleanly (no "undefined"),
		//    confirms Clear Unpinned via DialogQueue in mixed RO/writable workspaces, and blocks when all folders are RO.
		const summary = formatWorkspaceStorageSummary(FULL_HISTORY_STATS);
		expect(summary).toContain("4 across 2 files");
		expect(summary).not.toContain("undefined");

		let clearCalls = 0;
		await withMockBackendWs(
			(method) => {
				if (method === "historyStats") return { ...FULL_HISTORY_STATS };
				if (method === "historyClear") {
					clearCalls++;
					return 3;
				}
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = structuredClone(MULTI_WS);
				});
				flush();
				const ctx = createRoot((dispose) => ({ dispose, ctrl: useStorageLimitsState() }));
				try {
					flush();
					await new Promise((r) => setTimeout(r, 25));
					expect(ctx.ctrl.stats()?.workspaceFiles).toBe(2);
					expect(ctx.ctrl.allReadOnly()).toBe(false);
					expect(ctx.ctrl.someReadOnly()).toBe(true);

					// Confirm clearUnpinned via DialogQueue.unified
					const clearPromise = ctx.ctrl.clearUnpinned();
					await new Promise((r) => setTimeout(r, 10));
					const ov = currentDialogOverlay();
					expect(ov?.kind).toBe("dialog");
					finishDialogOverlay(ov!, { button: "Clear unpinned", value: "" });
					await clearPromise;
					expect(clearCalls).toBe(1);

					// Switching workspace while confirm dialog is open cancels clearUnpinned cleanly.
					const cancelPromise = ctx.ctrl.clearUnpinned();
					await new Promise((r) => setTimeout(r, 10));
					const ov2 = currentDialogOverlay();
					expect(ov2?.kind).toBe("dialog");
					setState((s) => {
						s.workspace = {
							...structuredClone(MULTI_WS),
							id: "/ws/other.ssl-workspace",
							workspaceFile: "/ws/other.ssl-workspace",
						};
					});
					flush();
					finishDialogOverlay(ov2!, { button: "Clear unpinned", value: "" });
					await cancelPromise;
					expect(clearCalls).toBe(1);
					expect(snapshot(state).messages.some((m) => /cancelled/i.test(m.text))).toBe(true);
				} finally {
					ctx.dispose();
				}
			},
		);

		// 4. STATE-04: live matchMedia("(prefers-color-scheme: dark)") listener drives resolveTheme("system") immediately.
		const mq = window.matchMedia("(prefers-color-scheme: dark)");
		let darkNow = mq.matches;
		const onMedia = (e: { matches: boolean }) => {
			darkNow = e.matches;
		};
		mq.addEventListener("change", onMedia);
		try {
			expect(resolveTheme("system", [], darkNow, "walnut").chromeDark).toBe(false);
			mockMediaMatches = true;
			for (const cb of mediaListeners) cb({ matches: true });
			expect(resolveTheme("system", [], darkNow, "walnut").chromeDark).toBe(true);
		} finally {
			mq.removeEventListener("change", onMedia);
		}

		// 5. REQ-14: baseEditorKeys() is null without a mounted Monaco editor, hiding Code Editor rows safely.
		expect(baseEditorKeys()).toBeNull();
	});
});

describe("Runtime Theme Engine, Security & State Rollback [REQ-01][REQ-07][REQ-08][CTR-08][CTR-09][STATE-03][STATE-04][ERR-01][ERR-05][ERR-09]", () => {
	test("[DEF-9][REQ-07][REQ-08][CTR-08][CTR-09][ERR-05] resolveTheme, applyTheme, sanitizeTokenColors, and sanitizeFontStyle handle System, Split Warm, 4/8-digit hex, and block fontStyle CSS injection", () => {
		// Unit checks on sanitizeFontStyle
		expect(sanitizeFontStyle("bold italic")).toBe("bold italic");
		expect(sanitizeFontStyle("  UNDERLINE  ")).toBe("underline");
		expect(sanitizeFontStyle("")).toBe("");
		expect(sanitizeFontStyle("italic; background: url(evil)")).toBeUndefined();
		expect(sanitizeFontStyle("bold } body{display:none}")).toBeUndefined();
		expect(sanitizeFontStyle(123)).toBeUndefined();

		const prevDocument = (globalThis as any).document;
		cssProps.clear();
		(globalThis as any).document = makeMockDocument();
		try {
			// System resolves cleanly for dark vs light OS preference
			const sysDark = resolveTheme("system", [], true, "walnut");
			const sysLight = resolveTheme("system", [], false, "moss");
			expect(sysDark.chromeDark).toBe(true);
			expect(sysLight.chromeDark).toBe(false);

			// Split Warm sets data-theme="dark" and data-editor-theme="light" and bumps themeVersion
			const beforeRev = themeVersion();
			const split = resolveTheme("oklch:split:walnut", [], true);
			applyTheme(split);
			flush();
			expect(themeVersion()).toBe(beforeRev + 1);
			expect((globalThis as any).document.documentElement.dataset.theme).toBe("dark");
			expect((globalThis as any).document.documentElement.dataset.editorTheme).toBe("light");
			expect(cssProps.get("--bg")).toBe(split.studio!.bg);
			expect(cssProps.get("--editor-bg")).toBe(split.studio!.editorBg);
			expect(definedThemes.studio?.base).toBe("vs");

			// ERR-05 & DEF-9: Imported custom theme strips untrusted studio/polarity, accepts 4/8-digit hex, blocks color & fontStyle CSS injection
			const hostile = resolveTheme(
				"custom:hostile",
				[
					{
						id: "custom:hostile",
						json: JSON.stringify({
							name: "Hostile",
							type: "dark",
							semanticHighlighting: true,
							chromeDark: false,
							editorDark: false,
							studio: { bg: "javascript:alert(1)" },
							colors: {
								"editor.background": "#121314",
								"editor.foreground": "red; background: url(evil)",
								focusBorder: "#33669980",
							},
							semanticTokenColors: {
								method: { foreground: "#1234", fontStyle: "italic; background: url(evil)" },
								function: { foreground: "#11223380", fontStyle: "bold italic" },
							},
							tokenColors: [
								{ scope: "keyword", settings: { foreground: "#aabbcc", fontStyle: "bold" } },
								{ scope: "string", settings: { foreground: "expression(alert(1))", background: "nothex", fontStyle: "bold } body{display:none}" } },
								{ scope: "number", settings: { foreground: "#456f", fontStyle: "italic" } },
								"not-an-object",
							],
						}),
					},
				],
				true,
			);
			expect(hostile.studio).toBeUndefined();
			expect(hostile.chromeDark).toBeUndefined();
			expect(hostile.editorDark).toBeUndefined();
			const sanitizedTokens = sanitizeTokenColors(hostile.tokenColors);
			expect(sanitizedTokens).toHaveLength(3);
			expect(sanitizedTokens[0]!.settings).toEqual({ foreground: "#aabbcc", fontStyle: "bold" });
			expect(sanitizedTokens[1]!.settings.foreground).toBeUndefined();
			expect(sanitizedTokens[1]!.settings.background).toBeUndefined();
			expect(sanitizedTokens[1]!.settings.fontStyle).toBeUndefined();
			expect(sanitizedTokens[2]!.settings).toEqual({ foreground: "#456f", fontStyle: "italic" });

			applyTheme(hostile);
			expect(cssProps.get("--bg")).toBe("#121314");
			expect(cssProps.get("--fg")).not.toContain("url(");
			expect(definedThemes.studio?.colors["editor.foreground"]).not.toContain("url(");
			for (const rule of definedThemes.studio?.rules ?? []) {
				const fs = String(rule.fontStyle ?? "");
				expect(fs).not.toContain(";");
				expect(fs).not.toContain("url(");
				expect(fs).not.toContain("{");
				expect(fs).not.toContain("}");
			}
			const fnRule = (definedThemes.studio?.rules ?? []).find((r: any) => r.token === "function");
			expect(fnRule?.fontStyle).toBe("bold italic");

			// Broken custom JSON falls back cleanly to OKLCH default without throwing
			const brokenFallback = resolveTheme("custom:broken", [{ id: "custom:broken", json: "{ not json" }], true, "steel");
			expect(brokenFallback.chromeDark).toBe(true);
			expect(brokenFallback.studio).toBeDefined();
		} finally {
			(globalThis as any).document = prevDocument;
		}
	});

	test("[REQ-01][STATE-03][ERR-01][ERR-09] loadSettings deduplicates problems and saveSetting updates WORKED_OUT_HERE immediately and rolls back on failure", async () => {
		let savedEffective: Settings = makeSettings({ fontSize: 15 });
		let failNextSave = false;

		await withMockBackendWs(
			(method, args) => {
				if (method === "settings") {
					return {
						user: { fontSize: savedEffective.fontSize },
						workspace: {},
						folder: {},
						effective: savedEffective,
						problems: ["Corrupt user settings line 1"],
					};
				}
				if (method === "themes") return [];
				if (method === "saveSettings") {
					if (failNextSave) throw new Error("Disk full");
					const patch = (args[1] ?? {}) as Record<string, unknown>;
					savedEffective = { ...savedEffective, ...(patch as Partial<Settings>) };
					return savedEffective;
				}
				return null;
			},
			async () => {
				await loadSettings();
				flush();
				expect(snapshot(state).settings.fontSize).toBe(15);
				expect(snapshot(state).messages.filter((m) => m.text.includes("Corrupt user settings"))).toHaveLength(1);
				setState((s) => {
					s.messages = [];
				});
				flush();
				await loadSettings();
				flush();
				expect(snapshot(state).messages.filter((m) => m.text.includes("Corrupt user settings"))).toHaveLength(0);

				// Successful save updates WORKED_OUT_HERE ("keys", "agentOwnModels") and effective fontSize cleanly
				const ok = await saveSetting({ fontSize: 20, keys: { "ctrl+shift+9": "settings" }, agentOwnModels: ["vllm/bench-01"] }, "user");
				flush();
				expect(ok?.fontSize).toBe(20);
				expect(snapshot(state).settings.fontSize).toBe(20);
				expect(snapshot(state).settings.keys).toEqual({ "ctrl+shift+9": "settings" });
				expect(snapshot(state).settings.agentOwnModels).toEqual(["vllm/bench-01"]);

				// ERR-09: Failed save rolls back optimistic state to last known saved settings & notifies error
				failNextSave = true;
				setState((s) => {
					s.messages = [];
				});
				flush();
				const failed = await saveSetting({ fontSize: 38 }, "user");
				flush();
				expect(failed).toBeUndefined();
				expect(snapshot(state).settings.fontSize).toBe(20);
				expect(snapshot(state).messages.some((m) => m.kind === "error")).toBe(true);
			},
		);
	});
});

describe("27-Theme WCAG AA Contrast & Narrow Container Collapse [REQ-02][REQ-16][CTR-08][CTR-11]", () => {
	test("[REQ-02][REQ-16][CTR-08][CTR-11] Split Warm keeps Settings & Customizations dark-chrome, narrow @container collapse exists, and all 27 themes pass WCAG AA", () => {
		const css = readSrc("src/view/style.css");
		const splitLine = css.split("\n").find((l) => l.includes('[data-theme="dark"][data-editor-theme="light"]')) ?? "";
		expect(splitLine).not.toContain(".settings-workspace");
		expect(splitLine).not.toContain(".cust-workspace");

		expect(css).toContain("@container settings (max-width: 47.7em)");
		expect(css).toContain("@container cust (max-width: 47.7em)");

		const all27 = [
			...allOklchThemes().map((t) => ({ name: t.name, s: t.studio })),
			...(
				[
					["Classic Dark", dark],
					["Classic Light", light],
				] as const
			).map(([name, t]) => ({
				name,
				s: {
					bg: t.colors["editor.background"]!,
					fg: t.colors["editor.foreground"]!,
					sideBg: t.colors["sideBar.background"]!,
					sideFg: t.colors["sideBar.foreground"]!,
					strongFg: t.colors["tab.activeForeground"]!,
					muted: t.colors["descriptionForeground"]!,
					accent: t.colors["focusBorder"]!,
					buttonBg: t.colors["button.background"]!,
					buttonFg: t.colors["button.foreground"]!,
					inputBg: t.colors["input.background"]!,
					inputFg: t.colors["input.foreground"]!,
					warning: t.colors["editorWarning.foreground"]!,
					error: t.colors["editorError.foreground"]!,
					ok: t.colors["testing.iconPassed"]!,
				},
			})),
		];
		expect(all27).toHaveLength(27);
		for (const { name, s } of all27) {
			expect(contrast(s.fg, s.bg), `${name} workspace body`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, s.bg), `${name} setting title`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.muted, s.bg), `${name} setting desc`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.inputFg, s.inputBg), `${name} json/text input`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.buttonFg, s.buttonBg), `${name} primary button`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.accent, 16, s.sideBg)), `${name} accent pill`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.warning, 16, s.sideBg)), `${name} lock pill`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.ok, 16, s.sideBg)), `${name} trusted ok pill`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.warning, 12, s.sideBg)), `${name} lock banner`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.error, 12, s.sideBg)), `${name} error alert`).toBeGreaterThanOrEqual(TEXT);
		}
	});
});

describe("Cycle 3 Adversarial QA Ratchets — StyleProfile Resets/Leak, Disk Reload, Scoped Commands, Multi-Tab Push & Narrow CSS", () => {
	test("[C3-1][REQ-11][STATE-03][STATE-06] StyleProfile guards A->A reset & removed-folder clearAll, prevents reload/set race, isolates Workspace tab from Secondary folder ssl, and updates open .ssl indent on Folder save", async () => {
		const saveCalls: { scope: string; patch: Record<string, unknown>; folderRoot?: string }[] = [];
		let releaseSlowReload: (() => void) | null = null;
		let slowNextReload = false;
		let folderSsl: Record<string, any> = { format: { maxLineLength: 120, indentStyle: "space", indentSize: 2 }, diagnostics: { rules: { SSL010: "error" } } };
		const wsSsl: Record<string, any> = { format: { maxLineLength: 96 } };

		const origConfigure = session.configure.bind(session);
		let configureCalls = 0;
		(session as any).configure = () => {
			configureCalls++;
		};
		const detectCalls: [boolean, number][] = [];
		const secSslPath = "/ws/folder-b/sample.ssl";
		const registerSecSslDoc = () => {
			documents.set(secSslPath, {
				path: secSslPath,
				model: {
					uri: { scheme: "file", fsPath: secSslPath, toString: () => `file://${secSslPath}` },
					isDisposed: () => false,
					dispose: () => {},
					getLanguageId: () => "ssl",
					detectIndentation: (insertSpaces: boolean, defaultTabSize: number) => {
						detectCalls.push([insertSpaces, defaultTabSize]);
					},
				},
			} as any);
		};
		registerSecSslDoc();

		const TWO_WRITABLE_WS: Workspace = {
			id: "/ws/two.ssl-workspace",
			root: "/ws/folder-a",
			name: "two",
			workspaceFile: "/ws/two.ssl-workspace",
			folders: [
				{ path: "/ws/folder-a", name: "Folder A", primary: true },
				{ path: "/ws/folder-b", name: "Folder B" },
			],
		};

		try {
			await withMockBackendWs(
				async (method, args) => {
					if (method === "themes") return [];
					if (method === "project") return null;
					if (method === "settings") {
						if (slowNextReload) {
							slowNextReload = false;
							await new Promise<void>((r) => {
								releaseSlowReload = r;
							});
						}
						const folderArg = args[0] as string | undefined;
						const isB = folderArg === "/ws/folder-b";
						return {
							user: {},
							workspace: { stylePreset: "server", ssl: structuredClone(wsSsl) },
							folder: isB ? { ssl: structuredClone(folderSsl) } : {},
							effective: makeSettings({
								stylePreset: "server",
								ssl: isB ? structuredClone(folderSsl) : structuredClone(wsSsl),
							}),
						};
					}
					if (method === "saveSettings") {
						const [sc, patch, folderRoot] = args as [SettingsScope, Record<string, unknown>, string | undefined];
						saveCalls.push({ scope: sc, patch: structuredClone(patch), folderRoot });
						if (sc === "folder" && folderRoot === "/ws/folder-b" && patch.ssl && typeof patch.ssl === "object") {
							folderSsl = structuredClone(patch.ssl as Record<string, any>);
						}
						return makeSettings({
							stylePreset: "server",
							ssl: sc === "folder" && folderRoot === "/ws/folder-b" ? structuredClone(folderSsl) : structuredClone(wsSsl),
						});
					}
					return null;
				},
				async () => {
					setState((s) => {
						s.workspace = structuredClone(TWO_WRITABLE_WS);
						s.lsp = { state: "running" };
						s.groups = [{ tabs: [secSslPath], active: secSslPath }];
					});
					flush();
					await loadSettings();
					flush();
					// Active tab is in Folder B, so state.settings.ssl holds Folder B's overrides (120 + SSL010: "error")!
					expect((snapshot(state).settings.ssl as any)?.format?.maxLineLength).toBe(120);
					expect((snapshot(state).settings.ssl as any)?.diagnostics?.rules?.SSL010).toBe("error");

					const ctx = createRoot((dispose) => {
						const [isOpen] = createSignal(true);
						return { dispose, ctrl: useStyleProfileState(isOpen) };
					});
					try {
						flush();
						await new Promise((r) => setTimeout(r, 30));

						// 1. Workspace scope MUST NOT leak Secondary Folder B's state.settings.ssl values!
						ctx.ctrl.setScope("workspace");
						flush();
						await new Promise((r) => setTimeout(r, 20));
						expect(ctx.ctrl.displayed("format.maxLineLength")).toBe(96);
						expect(ctx.ctrl.displayedRule("SSL010")).toBe("default");
						expect((ctx.ctrl.previewSsl() as any)?.format?.maxLineLength).toBe(96);

						// 2. Same-Primary A -> A full reset while clearAll() confirm modal is open cancels cleanly!
						const clearWsPromise = ctx.ctrl.clearAll();
						await new Promise((r) => setTimeout(r, 10));
						const ovWs = currentDialogOverlay();
						expect(ovWs?.kind).toBe("dialog");
						// Trigger real A -> A full reset (same workspaceKey, bumped workspaceResetEpoch!)
						await handleRemoteWorkspaceChange(structuredClone(TWO_WRITABLE_WS), "reset");
						flush();
						finishDialogOverlay(ovWs!, { button: "Clear overrides", value: "" });
						await clearWsPromise;
						expect(saveCalls).toHaveLength(0);
						expect(snapshot(state).messages.some((m) => /Workspace changed.*cancelled/i.test(m.text))).toBe(true);

						// 3. Removed Secondary folder B while folder clearAll() confirm modal is open cancels cleanly!
						ctx.ctrl.setScope("folder");
						ctx.ctrl.setSelectedFolderRoot("/ws/folder-b");
						flush();
						await new Promise((r) => setTimeout(r, 30));
						const clearFolderPromise = ctx.ctrl.clearAll();
						await new Promise((r) => setTimeout(r, 10));
						const ovFolder = currentDialogOverlay();
						expect(ovFolder?.kind).toBe("dialog");
						setState((s) => {
							s.workspace = {
								...structuredClone(TWO_WRITABLE_WS),
								folders: [{ path: "/ws/folder-a", name: "Folder A", primary: true }],
							};
						});
						flush();
						finishDialogOverlay(ovFolder!, { button: "Clear overrides", value: "" });
						await clearFolderPromise;
						expect(saveCalls).toHaveLength(0);
						expect(snapshot(state).messages.some((m) => /Folder removed.*cancelled/i.test(m.text))).toBe(true);

						// Restore Folder B and re-register open .ssl doc (the A->A reset disposed prior models) to test reload/set race & Folder-scope indent sync.
						registerSecSslDoc();
						setState((s) => {
							s.workspace = structuredClone(TWO_WRITABLE_WS);
							s.groups = [{ tabs: ["/ws/folder-a/main.ssl"], active: "/ws/folder-a/main.ssl" }];
						});
						flush();
						ctx.ctrl.setScope("folder");
						ctx.ctrl.setSelectedFolderRoot("/ws/folder-b");
						flush();
						await new Promise((r) => setTimeout(r, 30));

						// 4. Slow in-flight reload() resolving while optimistic set() has pendingWrites > 0 cannot clobber layers().
						slowNextReload = true;
						const staleReload = ctx.ctrl.reload("/ws/folder-b", true);
						await new Promise((r) => setTimeout(r, 10));
						configureCalls = 0;
						detectCalls.length = 0;
						const writePromise = ctx.ctrl.set("format.indentSize", 3);
						releaseSlowReload?.();
						releaseSlowReload = null;
						await staleReload;
						// Optimistic edit must still be 3, never clobbered back to 2 by staleReload!
						expect(ctx.ctrl.displayed("format.indentSize")).toBe(3);
						await writePromise;
						flush();
						expect(ctx.ctrl.displayed("format.indentSize")).toBe(3);
						expect(saveCalls.some((c) => c.scope === "folder" && c.folderRoot === "/ws/folder-b")).toBe(true);
						// 5. Folder-scope StyleProfile save invokes BOTH session.configure() and setHouseIndentEverywhere().
						expect(configureCalls).toBeGreaterThanOrEqual(1);
						expect(detectCalls.some(([spaces, size]) => spaces === true && size === 3)).toBe(true);

						// 6. C3-P3-1: Mixed rapid Folder -> User queued writes still fire session.configure + setHouseIndentEverywhere when the batch drains.
						configureCalls = 0;
						detectCalls.length = 0;
						const pFolder = ctx.ctrl.set("format.indentSize", 4);
						ctx.ctrl.setScope("user");
						flush();
						const pUser = ctx.ctrl.set("format.maxLineLength", 104);
						await Promise.all([pFolder, pUser]);
						flush();
						expect(configureCalls).toBeGreaterThanOrEqual(1);
						expect(detectCalls.some(([spaces, size]) => spaces === true && size === 4)).toBe(true);
					} finally {
						ctx.dispose();
					}
				},
			);
		} finally {
			(session as any).configure = origConfigure;
		}
	});

	test("[C3-5][C3-6][REQ-06][REQ-11][STATE-06] saving or externally editing settings.json / .ssl-workspace reloads loadSettings(), and Folder JSON save triggers session.configure + setHouseIndentEverywhere", async () => {
		const origConfigure = session.configure.bind(session);
		let configureCalls = 0;
		(session as any).configure = () => {
			configureCalls++;
		};
		const detectCalls: [boolean, number][] = [];
		const secSslPath = "/ws/folder-b/unit.ssl";
		const secSettingsPath = "/ws/folder-b/.ssl-studio/settings.json";
		const wsFilePath = "/ws/team.ssl-workspace";
		const WS: Workspace = {
			id: wsFilePath,
			root: "/ws/folder-a",
			name: "team",
			workspaceFile: wsFilePath,
			folders: [
				{ path: "/ws/folder-a", name: "Folder A", primary: true },
				{ path: "/ws/folder-b", name: "Folder B" },
			],
		};

		let secIndentSize = 4;
		let wsFontSize = 14;
		let settingsLoads = 0;

		documents.set(secSslPath, {
			path: secSslPath,
			model: {
				uri: { scheme: "file", fsPath: secSslPath, toString: () => `file://${secSslPath}` },
				isDisposed: () => false,
				getLanguageId: () => "ssl",
				detectIndentation: (insertSpaces: boolean, defaultTabSize: number) => {
					detectCalls.push([insertSpaces, defaultTabSize]);
				},
			},
		} as any);
		documents.set(secSettingsPath, {
			path: secSettingsPath,
			savedText: '{"fontSize":14}\n',
			savedVersion: 1,
			mtime: 100,
			encoding: "utf8",
			binary: false,
			model: {
				uri: { scheme: "file", fsPath: secSettingsPath, toString: () => `file://${secSettingsPath}` },
				isDisposed: () => false,
				getLanguageId: () => "json",
				pushStackElement() {},
				getValue: () => '{"ssl":{"format":{"indentStyle":"space","indentSize":2}}}\n',
				getAlternativeVersionId: () => 2,
				getEOL: () => "\n",
			},
		} as any);

		expect(isWorkspaceSettingsFile(secSettingsPath, WS)).toBe(true);
		expect(isWorkspaceSettingsFile(wsFilePath, WS)).toBe(true);
		expect(isWorkspaceSettingsFile("/ws/folder-a/other.json", WS)).toBe(false);

		try {
			await withMockBackendWs(
				(method, args) => {
					if (method === "themes") return [];
					if (method === "read") {
						return { text: '{"fontSize":14}\n', mtime: 100, encoding: "utf8", binary: false };
					}
					if (method === "write") {
						secIndentSize = 2;
						return { mtime: 200, encoding: "utf8" };
					}
					if (method === "settings") {
						settingsLoads++;
						const folderArg = args[0] as string | undefined;
						if (folderArg === "/ws/folder-b") {
							return {
								user: {},
								workspace: { fontSize: wsFontSize },
								folder: { ssl: { format: { indentStyle: "space", indentSize: secIndentSize } } },
								effective: makeSettings({
									fontSize: wsFontSize,
									ssl: { format: { indentStyle: "space", indentSize: secIndentSize } },
								}),
							};
						}
						return {
							user: {},
							workspace: { fontSize: wsFontSize },
							folder: {},
							effective: makeSettings({ fontSize: wsFontSize }),
						};
					}
					if (method === "settingsFile") {
						return {
							path: secSettingsPath,
							text: `{\n  "ssl": { "format": { "indentStyle": "space", "indentSize": ${secIndentSize} } }\n}\n`,
							exists: true,
							inWorkspace: true,
							readOnly: false,
						};
					}
					if (method === "saveSettingsFile") {
						secIndentSize = 6;
						return {
							effective: makeSettings({
								fontSize: wsFontSize,
								ssl: { format: { indentStyle: "space", indentSize: secIndentSize } },
							}),
							strippedUserOnly: [],
						};
					}
					return null;
				},
				async () => {
					setState((s) => {
						s.workspace = structuredClone(WS);
						s.lsp = { state: "running" };
						s.groups = [{ tabs: ["/ws/folder-a/main.ssl"], active: "/ws/folder-a/main.ssl" }];
					});
					flush();

					// 1. C3-5: Saving `.ssl-studio/settings.json` in an editor tab triggers loadSettings + LSP + indent update!
					const beforeNonce = folderSettingsNonce();
					const savedOk = await save(secSettingsPath);
					flush();
					expect(savedOk).toBe(true);
					expect(folderSettingsNonce()).toBeGreaterThan(beforeNonce);
					expect(configureCalls).toBeGreaterThanOrEqual(1);
					expect(detectCalls.some(([spaces, size]) => spaces === true && size === 2)).toBe(true);

					// 2. C3-5: External disk edit to `.ssl-workspace` (not open in any tab) triggers loadSettings!
					wsFontSize = 21;
					const loadsBeforeDisk = settingsLoads;
					await fileChangedOnDisk(wsFilePath);
					await new Promise((r) => setTimeout(r, 25));
					flush();
					expect(settingsLoads).toBeGreaterThan(loadsBeforeDisk);
					expect(snapshot(state).settings.fontSize).toBe(21);

					// 3. C3-6: Saving Folder B's JSON via SettingsJsonEditor while Folder A's tab is active invokes session.configure + setHouseIndentEverywhere!
					configureCalls = 0;
					detectCalls.length = 0;
					const ctx = createRoot((dispose) => ({
						dispose,
						ctrl: useSettingsJsonState({
							scope: "folder",
							folderRoot: "/ws/folder-b",
							onSaved: () => {},
						}),
					}));
					try {
						flush();
						await new Promise((r) => setTimeout(r, 25));
						ctx.ctrl.updateDraft('{\n  "ssl": { "format": { "indentStyle": "space", "indentSize": 6 } }\n}\n');
						flush();
						await ctx.ctrl.saveJson();
						flush();
						expect(configureCalls).toBeGreaterThanOrEqual(1);
						expect(detectCalls.some(([spaces, size]) => spaces === true && size === 6)).toBe(true);
					} finally {
						ctx.dispose();
					}
				},
			);
		} finally {
			(session as any).configure = origConfigure;
		}
	});

	test("[C3-10][REQ-01][KNOB-02][KNOB-04][KNOB-06][KNOB-08] updateScopedSetting handles Workspace uiScale overrides, Secondary Folder wordWrap overrides, and read-only Workspace locks without mutating User", async () => {
		const writes: { scope: SettingsScope; patch: Record<string, unknown>; folderRoot?: string }[] = [];
		let wsUiScale: number | undefined = 1.0;
		let wsWordWrap: boolean | undefined = undefined;
		let folderBWordWrap: boolean | undefined = false;

		const WS: Workspace = {
			id: "/ws/scoped.ssl-workspace",
			root: "/ws/primary",
			name: "scoped",
			workspaceFile: "/ws/scoped.ssl-workspace",
			folders: [
				{ path: "/ws/primary", name: "Primary", primary: true },
				{ path: "/ws/folder-b", name: "Folder B" },
			],
		};

		await withMockBackendWs(
			(method, args) => {
				if (method === "themes") return [];
				if (method === "settings") {
					const folderArg = args[0] as string | undefined;
					const isB = folderArg === "/ws/folder-b";
					return {
						user: {},
						workspace: {
							...(wsUiScale !== undefined ? { uiScale: wsUiScale } : {}),
							...(wsWordWrap !== undefined ? { wordWrap: wsWordWrap } : {}),
						},
						folder: isB && folderBWordWrap !== undefined ? { wordWrap: folderBWordWrap } : {},
						effective: makeSettings({
							uiScale: wsUiScale ?? 1,
							wordWrap: isB && folderBWordWrap !== undefined ? folderBWordWrap : (wsWordWrap ?? false),
						}),
					};
				}
				if (method === "saveSettings") {
					const [sc, patch, folderRoot] = args as [SettingsScope, Record<string, unknown>, string | undefined];
					writes.push({ scope: sc, patch: structuredClone(patch), folderRoot });
					if (sc === "workspace") {
						if (typeof patch.uiScale === "number") wsUiScale = patch.uiScale;
						if (typeof patch.wordWrap === "boolean") wsWordWrap = patch.wordWrap;
					} else if (sc === "folder" && folderRoot === "/ws/folder-b") {
						if (typeof patch.wordWrap === "boolean") folderBWordWrap = patch.wordWrap;
					}
					return makeSettings({
						uiScale: wsUiScale ?? 1,
						wordWrap: sc === "folder" && folderRoot === "/ws/folder-b" ? (folderBWordWrap ?? false) : (wsWordWrap ?? false),
					});
				}
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = structuredClone(WS);
					s.groups = [{ tabs: ["/ws/folder-b/script.ssl"], active: "/ws/folder-b/script.ssl" }];
				});
				flush();
				await loadSettings();
				flush();

				// 1. Workspace overrides uiScale -> zoom writes directly to workspace scope!
				const zoomed = await updateScopedSetting("uiScale", 1.1, (s) => s.uiScale === 1.1, "interface size");
				expect(zoomed).toBe(true);
				expect(writes).toHaveLength(1);
				expect(writes[0]!.scope).toBe("workspace");
				expect(writes[0]!.patch).toEqual({ uiScale: 1.1 });

				// 2. Secondary Folder B overrides wordWrap -> toggle writes directly to Folder B (never Primary/User)!
				writes.length = 0;
				const wrapped = await updateScopedSetting("wordWrap", true, (s) => Boolean(s.wordWrap) === true, "word wrap");
				expect(wrapped).toBe(true);
				expect(writes).toHaveLength(1);
				expect(writes[0]!.scope).toBe("folder");
				expect(writes[0]!.folderRoot).toBe("/ws/folder-b");
				expect(writes[0]!.patch).toEqual({ wordWrap: true });

				// 3. Read-only Workspace overrides wordWrap with Primary file active -> refuses cleanly without mutating User or firing doomed Workspace save!
				writes.length = 0;
				wsWordWrap = false;
				folderBWordWrap = undefined;
				setState((s) => {
					s.workspace = {
						id: "/ws/ro-primary",
						root: "/ws/ro-primary",
						name: "RO Primary",
						folders: [{ path: "/ws/ro-primary", name: "RO Primary", primary: true, readOnly: true }],
					};
					s.groups = [{ tabs: ["/ws/ro-primary/main.ssl"], active: "/ws/ro-primary/main.ssl" }];
					s.messages = [];
				});
				flush();
				const blocked = await updateScopedSetting("wordWrap", true, (s) => Boolean(s.wordWrap) === true, "word wrap");
				expect(blocked).toBe(false);
				expect(writes).toHaveLength(0);
				expect(snapshot(state).messages.some((m) => m.kind === "error" && /read-only workspace/i.test(m.text))).toBe(true);
			},
		);
	});

	test("[C3-11][STATE-06][CTR-04][CTR-05] view reconciles pushed settingsChanged (preserving local layout) and customizationsChanged events from sibling browser tabs", async () => {
		let remoteFontSize = 15;
		await withMockBackendWs(
			(method) => {
				if (method === "settings") {
					return {
						user: { fontSize: remoteFontSize },
						workspace: {},
						folder: {},
						effective: makeSettings({ fontSize: remoteFontSize, layout: { ...structuredClone(DEFAULT_SETTINGS.layout), left: true } }),
					};
				}
				if (method === "themes") {
					return [{ id: "custom:remote-sync", name: "Remote Sync", json: '{"name":"Remote Sync","colors":{}}' }];
				}
				return null;
			},
			async ({ push }) => {
				setState((s) => {
					s.settings = makeSettings({ fontSize: 13 });
					s.settings.layout.left = false;
				});
				flush();

				// Push settingsChanged from sibling tab -> reloads fontSize + themes while preserving local layout.left = false!
				remoteFontSize = 18;
				push("settingsChanged", { scope: "user", kind: "settings" });
				await new Promise((r) => setTimeout(r, 35));
				flush();
				expect(snapshot(state).settings.fontSize).toBe(18);
				expect(snapshot(state).settings.layout.left).toBe(false);
				expect(snapshot(state).themes.some((t) => t.id === "custom:remote-sync")).toBe(true);

				// Push customizationsChanged from sibling tab -> bumps customizationsVersion immediately!
				const verBefore = customizationsVersion();
				push("customizationsChanged", { scope: "workspace" });
				await new Promise((r) => setTimeout(r, 20));
				flush();
				expect(customizationsVersion()).toBe(verBefore + 1);
			},
		);
	});

	test("[C3-3][C3-4][REQ-02][REQ-14][CTR-11] Settings top actions & narrow selects clamp inside 720px panes and Keyboard Shortcuts uses kb container queries with auto Actions column", () => {
		const css = readSrc("src/view/style.css");
		// C3-4: .settings-top-actions must allow flex-shrink & wrapping instead of rigid `flex: none`
		const topActLine = css.split("\n").find((l) => l.startsWith(".settings-top-actions, .cust-top-actions")) ?? "";
		expect(topActLine).toContain("flex: 0 1 auto");
		expect(topActLine).toContain("min-width: 0");
		expect(topActLine).toContain("max-width: 100%");
		expect(topActLine).not.toContain("flex: none");

		// C3-P2-1: .settings-inline-row and selects inside .settings-item-control / .settings-inline-row clamp to max-width: 100%
		const selectClampLine = css.split("\n").find((l) => l.startsWith(".settings-item-control select, .settings-inline-row select")) ?? "";
		expect(selectClampLine).toContain("max-width: 100%");
		expect(selectClampLine).toContain("min-width: 0");
		const inlineRowLine = css.split("\n").find((l) => l.startsWith(".settings-inline-row {")) ?? "";
		expect(inlineRowLine).toContain("max-width: 100%");
		expect(inlineRowLine).toContain("min-width: 0");

		// C3-3: .settings-kb-table defines its own `kb` container with `auto` Actions and ordered breakpoints after `@container settings`
		const kbTableLine = css.split("\n").find((l) => l.startsWith(".settings-kb-table {")) ?? "";
		expect(kbTableLine).toContain("container: kb / inline-size");
		const kbHeadLine = css.split("\n").find((l) => l.startsWith(".settings-kb-head, .settings-kb-row {")) ?? "";
		expect(kbHeadLine).toContain("minmax(0, 1.5fr)");
		expect(kbHeadLine).toContain("auto;");
		expect(kbHeadLine).not.toContain("minmax(140px");

		const settingsContainerIdx = css.indexOf("@container settings (max-width: 47.7em)");
		const kbMedIdx = css.indexOf("@container kb (max-width: 43.1em)");
		const kbNarrowIdx = css.indexOf("@container kb (max-width: 24.6em)");
		expect(settingsContainerIdx).toBeGreaterThan(-1);
		expect(kbMedIdx).toBeGreaterThan(settingsContainerIdx);
		expect(kbNarrowIdx).toBeGreaterThan(kbMedIdx);
	});

	test("[P1-4][P3-10][REQ-17] Structured Customizations drawer preserves typing (-, comma, space, newline, Backspace), keeps unknown YAML keys, and hoists cust-model-options datalist", () => {
		const rawAgent = [
			"---",
			"name: SSL Auditor",
			"description: Initial",
			"mode: primary",
			"color: '#2563eb'",
			"steps: 10",
			"permissions:",
			"  read: allow",
			"skills: [ssl-tidy-guards]",
			"tools: [read]",
			"---",
			"",
			"Line 1",
		].join("\n");

		const f0 = parseDrawerFields("agent", rawAgent, "ssl-auditor");
		expect(f0.toolsText).toBe("read");

		// Simulate typing comma + space to add a second tool, trailing space in name, and trailing newline in body
		const f1 = { ...f0, name: "SSL Auditor ", toolsText: "read, ", body: "Line 1\n" };
		const draft1 = applyStructuredFields(rawAgent, "agent", f1);
		expect(f1.toolsText).toBe("read, ");
		expect(f1.body).toBe("Line 1\n");
		// Preserves opencode extra frontmatter keys untouched
		expect(draft1).toContain("color: '#2563eb'");
		expect(draft1).toContain("steps: 10");
		expect(draft1).toContain("permissions:\n  read: allow");

		const f2 = { ...f1, toolsText: "read, grep" };
		const draft2 = applyStructuredFields(draft1, "agent", f2);
		expect(draft2).toContain("tools: [read, grep]");

		// Skill slug hyphen typing & clearing description via Backspace never strips `-` or refills defaults
		const sk0 = parseDrawerFields("skill", "---\nname: my\ndescription: old\n---\n\nBody", "my");
		const sk1 = { ...sk0, name: "my-", description: "" };
		const skDraft = applyStructuredFields("---\nname: my\ndescription: old\n---\n\nBody", "skill", sk1);
		expect(sk1.name).toBe("my-");
		expect(sk1.description).toBe("");
		expect(skDraft).toContain("name: my-");
		expect(skDraft).not.toContain("Describe what this skill helps with.");

		// P3-10: <datalist id="cust-model-options"> is hoisted above per-kind branches so BOTH Agent and Prompt inputs reach it
		const src = readSrc("src/view/settings/CustomizationsView.tsx");
		const datalistIdx = src.indexOf('<datalist id="cust-model-options">');
		const agentShowIdx = src.indexOf('<Show when={d().kind === "agent"}>');
		const promptShowIdx = src.indexOf('<Show when={d().kind === "prompt"}>');
		expect(datalistIdx).toBeGreaterThan(-1);
		expect(agentShowIdx).toBeGreaterThan(datalistIdx);
		expect(promptShowIdx).toBeGreaterThan(datalistIdx);
	});

	test("[ADR-0058][REQ-21][REQ-22][DEF-8] CustomizationsView Starter Pack QuickPick & User ssl-mcp-server behavioral flows guard RO, overwrite confirm, workspace switch, and disposal", async () => {
		expect(isStarterPackWorkspaceReadOnly(null)).toBe(true);
		expect(
			isStarterPackWorkspaceReadOnly({
				root: "/ws",
				name: "ws",
				folders: [{ path: "/ws", name: "ws", primary: true }],
			}),
		).toBe(false);
		expect(
			isStarterPackWorkspaceReadOnly({
				root: "/ws",
				name: "ws",
				folders: [{ path: "/ws", name: "ws", primary: true, readOnly: true }],
			}),
		).toBe(true);
		expect(
			isStarterPackWorkspaceReadOnly({
				root: "/ws",
				name: "ws",
				folders: [
					{ path: "/ws", name: "ws", primary: true },
					{ path: "/ws/.opencode/rules", name: "rules", readOnly: true },
				],
			}),
		).toBe(true);

		const installCalls: { scope: string; opts: any }[] = [];
		const mcpSetupCalls: (string | undefined)[] = [];
		let reloadCount = 0;
		const busyStates: boolean[] = [];

		await withMockBackendWs(
			(method, args) => {
				if (method === "customizationInstallStarterPack") {
					installCalls.push({ scope: String(args[0]), opts: args[1] });
					return { scope: args[0], written: ["/ws/.opencode/agents/ssl-author.md"], skipped: [], total: 28 };
				}
				if (method === "mcpSetupSslServer") {
					mcpSetupCalls.push(args[0] as string | undefined);
					return { configured: true, id: "ssl-reference", command: "node", args: ["/opt/ssl-mcp/dist/index.js"], entryPath: "/opt/ssl-mcp/dist/index.js", runtime: "node" };
				}
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = { root: "/ws-a", name: "A", folders: [{ path: "/ws-a", name: "A", primary: true }] };
					s.messages = [];
				});
				flush();

				// 1. Missing-items install into Workspace via QuickPick -> executes RPC & reloads
				const p1 = runStarterPackInstallFlow({
					snapshotData: null,
					isDisposed: () => false,
					reload: async () => {
						reloadCount++;
					},
					setBusy: (b) => busyStates.push(b),
				});
				await new Promise((r) => setTimeout(r, 10));
				const ov1 = currentDialogOverlay();
				expect(ov1?.kind).toBe("pick");
				finishDialogOverlay(ov1!, "workspace-missing");
				expect(await p1).toBe(true);
				expect(installCalls).toEqual([{ scope: "workspace", opts: { overwrite: false } }]);
				expect(reloadCount).toBe(1);

				// 2. Overwrite requires danger confirmation — cancelling aborts before RPC!
				const p2 = runStarterPackInstallFlow({
					snapshotData: null,
					isDisposed: () => false,
					reload: async () => {
						reloadCount++;
					},
					setBusy: (b) => busyStates.push(b),
				});
				await new Promise((r) => setTimeout(r, 10));
				finishDialogOverlay(currentDialogOverlay()!, "workspace-overwrite");
				await new Promise((r) => setTimeout(r, 10));
				const confirmOv = currentDialogOverlay();
				expect(confirmOv?.kind).toBe("dialog");
				expect((confirmOv as any)?.danger).toBe("Overwrite Starter Pack");
				finishDialogOverlay(confirmOv!, null); // Cancel!
				expect(await p2).toBe(false);
				expect(installCalls.length).toBe(1);

				// 2b. Confirming overwrite proceeds with overwrite: true!
				const p2b = runStarterPackInstallFlow({
					snapshotData: null,
					isDisposed: () => false,
					reload: async () => {
						reloadCount++;
					},
					setBusy: (b) => busyStates.push(b),
				});
				await new Promise((r) => setTimeout(r, 10));
				finishDialogOverlay(currentDialogOverlay()!, "workspace-overwrite");
				await new Promise((r) => setTimeout(r, 10));
				finishDialogOverlay(currentDialogOverlay()!, { button: "Overwrite Starter Pack", value: "" });
				expect(await p2b).toBe(true);
				expect(installCalls.at(-1)).toEqual({ scope: "workspace", opts: { overwrite: true } });

				// 3. Workspace switch mid-QuickPick cancels Workspace install before any RPC!
				const beforeSwitchCalls = installCalls.length;
				const p3 = runStarterPackInstallFlow({
					snapshotData: null,
					isDisposed: () => false,
					reload: async () => {
						reloadCount++;
					},
					setBusy: (b) => busyStates.push(b),
				});
				await new Promise((r) => setTimeout(r, 10));
				setState((s) => {
					s.workspace = { root: "/ws-b", name: "B", folders: [{ path: "/ws-b", name: "B", primary: true }] };
				});
				flush();
				finishDialogOverlay(currentDialogOverlay()!, "workspace-missing");
				expect(await p3).toBe(false);
				expect(installCalls.length).toBe(beforeSwitchCalls);

				// 4. Post-await load() disposal suppresses stale toast notification (DEF-8)
				let disposedNow = false;
				const msgCountBeforeDispose = snapshot(state).messages.length;
				const p4 = runStarterPackInstallFlow({
					snapshotData: null,
					isDisposed: () => disposedNow,
					reload: async () => {
						disposedNow = true;
					},
					setBusy: (b) => busyStates.push(b),
				});
				await new Promise((r) => setTimeout(r, 10));
				finishDialogOverlay(currentDialogOverlay()!, "user-missing");
				expect(await p4).toBe(false);
				expect(snapshot(state).messages.length).toBe(msgCountBeforeDispose);

				// 5. Browser-host ssl-mcp-server flow prompts path, handles cancel, and connects on valid path
				const pMcpCancel = runSslMcpSetupFlow({
					inAppHost: false,
					isDisposed: () => false,
					reload: async () => {
						reloadCount++;
					},
					setBusy: (b) => busyStates.push(b),
				});
				await new Promise((r) => setTimeout(r, 10));
				const askCancelOv = currentDialogOverlay();
				expect(askCancelOv?.kind).toBe("dialog");
				finishDialogOverlay(askCancelOv!, null);
				expect(await pMcpCancel).toBe(false);
				expect(mcpSetupCalls.length).toBe(0);

				const pMcpOk = runSslMcpSetupFlow({
					inAppHost: false,
					isDisposed: () => false,
					reload: async () => {
						reloadCount++;
					},
					setBusy: (b) => busyStates.push(b),
				});
				await new Promise((r) => setTimeout(r, 10));
				finishDialogOverlay(currentDialogOverlay()!, { button: "OK", value: "/opt/ssl-mcp-server" });
				expect(await pMcpOk).toBe(true);
				expect(mcpSetupCalls).toEqual(["/opt/ssl-mcp-server"]);
			},
		);
	});
});
