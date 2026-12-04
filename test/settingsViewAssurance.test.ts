// Deterministic view-layer, reactivity, multi-root Settings/StyleProfile/Customizations,
// saveSetting rollback, and 27-theme WCAG AA assurance tests for Settings, Themes & Customizations
// (docs/features/settings-themes-and-customizations.md).
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { flush, snapshot } from "solid-js";
import { contrast, TEXT } from "../src/shared/contrast";
import { allOklchThemes } from "../src/shared/oklchTheme";
import { DEFAULT_SETTINGS, type Settings } from "../src/shared/protocol";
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
const cssProps = new Map<string, string>();
if (typeof (globalThis as any).document === "undefined") {
	(globalThis as any).document = {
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

const { loadGrammar } = await import("../src/view/editor/textmate");
const settingsMod = await import("../src/view/Settings");
const { clampNumericSetting, validateWorkspaceFolderSetting } = settingsMod;
const styleProfileMod = await import("../src/view/StyleProfile");
const storageLimitsMod = await import("../src/view/settings/StorageLimitsSection");
const { applyTheme, resolveTheme, sanitizeTokenColors, themeVersion } = await import("../src/view/themes/themes");
const { loadSettings, saveSetting, setState, state, syncLivePreviewMode } = await import("../src/view/state");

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
	fn: () => Promise<T>,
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
		return await fn();
	} finally {
		for (const ws of clients) ws.close();
		server.stop(true);
		if (prevLoc === undefined) delete (globalThis as any).location;
		else (globalThis as any).location = prevLoc;
	}
}

afterAll(() => {
	if (origLocation !== undefined) (globalThis as any).location = origLocation;
	if (origLocalStorage !== undefined) (globalThis as any).localStorage = origLocalStorage;
});

describe("Phase 2 Bug Ratchets (Red -> Green) — View Components & Q1–Q7", () => {
	test("[REQ-18][KNOB-15] B1/Q4: CustomizationsView preserves env and headers on MCP edit and uses parseShellArgs/formatShellArgs", () => {
		const src = readSrc("src/view/settings/CustomizationsView.tsx");
		expect(src).toContain("parseShellArgs");
		expect(src).toContain("formatShellArgs");
		expect(src).toContain("env?: Record<string, string>");
		expect(src).toContain("headers?: Record<string, string>");
		expect(src).toContain("argsText: formatShellArgs(entry.args)");
		expect(src).toContain("const args = parseShellArgs(form.argsText)");
		// submitMcpForm must preserve env & headers when present
		const submitStart = src.indexOf("const submitMcpForm =");
		const submitEnd = src.indexOf("const toggleMcpField =", submitStart);
		const submitSrc = src.slice(submitStart, submitEnd);
		expect(submitSrc).toContain("form.env");
		expect(submitSrc).toContain("form.headers");
	});

	test("[REQ-03][REQ-12][REQ-14][CTR-01] B2: AgentSettingsSection and Settings Keyboard Shortcuts lock/annotate in Folder scope too (scope !== 'user')", () => {
		const agentSrc = readSrc("src/view/settings/AgentSettingsSection.tsx");
		expect(agentSrc).toContain('const lockedInWorkspace = () => props.scope !== "user";');
		expect(agentSrc).not.toContain('const lockedInWorkspace = () => props.scope === "workspace";');

		const settingsSrc = readSrc("src/view/Settings.tsx");
		const kbStart = settingsSrc.indexOf('aria-label="Keyboard Shortcuts"');
		const kbEnd = settingsSrc.indexOf('aria-label="Filter shortcut context"', kbStart);
		const kbHeaderSrc = settingsSrc.slice(kbStart, kbEnd);
		expect(kbHeaderSrc).toContain('activeScope() !== "user"');
		expect(kbHeaderSrc).not.toContain('activeScope() === "workspace"');
	});

	test("[REQ-03][STATE-05][CTR-11] B3: Settings.tsx does not wrap all sections in a disabled fieldset that traps Edit in User / Switch to User / Shortcuts on RO scopes", () => {
		const src = readSrc("src/view/Settings.tsx");
		expect(src).not.toContain('<fieldset class="settings-ro-fieldset" disabled={scopeReadOnly()}>');
		// Writable controls still receive disabled={ids.disabled} / disabled={scopeReadOnly()}
		expect(src).toContain("disabled={ids.disabled}");
		expect(src).toContain("readOnly={scopeReadOnly()}");
	});

	test("[REQ-09][KNOB-02] Q1: Settings.tsx aligns fontSize upper bound to 40px matching backend SETTING_RULES and App.tsx", () => {
		const src = readSrc("src/view/Settings.tsx");
		expect(src).toContain("const FONT = { min: 8, max: 40, normal: 13 };");
		expect(clampNumericSetting("36", 8, 40, 13)).toBe(36);
		expect(clampNumericSetting("99", 8, 40, 13)).toBe(40);
		expect(clampNumericSetting("0", 8, 40, 13)).toBe(8);
	});

	test("[REQ-11][KNOB-09][STATE-05] Q2: StyleProfile.tsx supports multi-root Folder scope with folder selector and folderReadOnly lock", () => {
		const src = readSrc("src/view/StyleProfile.tsx");
		expect(src).toContain('createSignal<SettingsScope>("user")');
		expect(src).toContain("isMultiRootWorkspace");
		expect(src).toContain('value="folder"');
		expect(src).toContain("effectiveFolderRoot");
		expect(src).toContain("folderReadOnly");
		expect(src).toContain("isPathReadOnly");
		// Preserves existing source invariants from solid2AuditPanels & multiRootViewAssurance
		expect(src).toContain('scope() === "workspace" && workspaceReadOnly()');
		expect(src).toContain('() => !state.workspace && scope() === "workspace"');
		expect(src).toContain("nextSsl = setPath(prev[targetScope], path, value);");
	});

	test("[REQ-08][KNOB-01][ERR-10] B8/Q3: Settings.tsx importTheme() early-returns when !inApp and applies imported themes to User scope", () => {
		const src = readSrc("src/view/Settings.tsx");
		const start = src.indexOf("const importTheme = async () => {");
		const end = src.indexOf("const scale =", start);
		const body = src.slice(start, end);
		// Preserves r9aChromeMenusDialogs invariant substring while early-returning before backend.importTheme()
		expect(body).toContain("if (!inApp) notify(");
		expect(body).toContain("if (!inApp) return;");
		expect(body).toContain('await saveUserOnly("theme", added.id);');
		expect(body).not.toContain('await save("theme", added.id);');
	});

	test("[REQ-13][KNOB-11][STATE-05][STATE-06] B5/Q7: Settings refreshes on external state.settings changes, scale/limits use shownSettings, and StorageLimitsSection gates Clear Unpinned on isPrimaryReadOnly and reverts empty input", () => {
		const settingsSrc = readSrc("src/view/Settings.tsx");
		expect(settingsSrc).toContain("const scale = () => clampScale(shownSettings().uiScale);");
		expect(settingsSrc).toContain("externalSettingsKey");

		const parseLimitInput = (storageLimitsMod as any).parseLimitInput as ((raw: string) => number | null) | undefined;
		expect(typeof parseLimitInput).toBe("function");
		expect(parseLimitInput!("")).toBeNull();
		expect(parseLimitInput!("   ")).toBeNull();
		expect(parseLimitInput!("abc")).toBeNull();
		expect(parseLimitInput!("0")).toBe(0);
		expect(parseLimitInput!("-5")).toBe(0);
		expect(parseLimitInput!("500")).toBe(500);

		const storageSrc = readSrc("src/view/settings/StorageLimitsSection.tsx");
		expect(storageSrc).toContain("isPrimaryReadOnly");
		expect(storageSrc).toContain("settingScopeNote");
		expect(storageSrc).toContain("props.readOnly");
		expect(storageSrc).toContain("badInput");
		expect(storageSrc).toContain("props.limits");
	});

	test("[REQ-14][STATE-08] B6: Settings.tsx hides Code Editor shortcuts when baseEditorKeys() is null (ADR 0039)", () => {
		const src = readSrc("src/view/Settings.tsx");
		const start = src.indexOf("const allShortcutRows = createMemo");
		const end = src.indexOf("const filteredShortcuts =", start);
		const body = src.slice(start, end);
		expect(body).toContain("const baseEd = baseEditorKeys();");
		expect(body).toContain("if (baseEd)");
		expect(body).not.toContain("const baseEd = baseEditorKeys() ?? {};");
	});

	test("[REQ-06][REQ-10][STATE-06] B7: SettingsJsonEditor syncs Markdown livePreview mode on JSON save", () => {
		const src = readSrc("src/view/settings/SettingsJsonEditor.tsx");
		expect(src).toContain("syncLivePreviewMode");
		expect(src).toContain("prevLivePreview");
		// Preserves agentPhase4Prep source invariant
		expect(src).toContain("await props.onSaved(savedScope, prevEffectiveModel);");
	});

	test("[REQ-16][STATE-06] B9: CustomizationsView closes workspace-scoped drawer and MCP form on workspace switch", () => {
		const src = readSrc("src/view/settings/CustomizationsView.tsx");
		expect(src).toContain('setDrawer((cur) => (cur?.scope === "workspace" ? null : cur))');
		expect(src).toContain('setMcpForm((cur) => (cur?.scope === "workspace" ? null : cur))');
	});
});

describe("Pass 1 QA Bug Ratchets — D1, D2, D3, D4, D5 (Red -> Green)", () => {
	test("[REQ-06][KNOB-09][KNOB-10][STATE-06] D1: SettingsJsonEditor captures pre-save User security keys BEFORE saveSettingsFile so externalSettingsKey refresh cannot suppress restartLsp/clearSessionAuthSecret/resetChatSession", () => {
		const diffFn = (settingsMod as any).diffUserJsonSideEffects as
			| ((
					prevUser: Partial<Settings>,
					nextUser: Partial<Settings>,
					prevEffectiveModel: string | undefined,
					nextEffectiveModel: string | undefined,
			  ) => { resetChat: boolean; clearDebugAuth: boolean; restartLsp: boolean })
			| undefined;
		expect(typeof diffFn).toBe("function");
		// Changing lspPath triggers restartLsp
		expect(diffFn!({ lspPath: "/old/lsp" }, { lspPath: "/new/lsp" }, undefined, undefined)).toEqual({
			resetChat: false,
			clearDebugAuth: false,
			restartLsp: true,
		});
		// Changing debugServerUrl or debugServerAuthMode triggers clearDebugAuth
		expect(
			diffFn!({ debugServerUrl: "https://old.local", debugServerAuthMode: "none" }, { debugServerUrl: "https://new.local", debugServerAuthMode: "none" }, undefined, undefined),
		).toEqual({
			resetChat: false,
			clearDebugAuth: true,
			restartLsp: false,
		});
		expect(
			diffFn!({ debugServerUrl: "https://same.local", debugServerAuthMode: "none" }, { debugServerUrl: "https://same.local", debugServerAuthMode: "basic" }, undefined, undefined),
		).toEqual({
			resetChat: false,
			clearDebugAuth: true,
			restartLsp: false,
		});
		// Changing agentModel (user or effective) triggers resetChat
		expect(diffFn!({ agentModel: "ollama/a" }, { agentModel: "ollama/b" }, "ollama/a", "ollama/b")).toEqual({
			resetChat: true,
			clearDebugAuth: false,
			restartLsp: false,
		});

		// Wiring: SettingsJsonEditor MUST call props.onBeforeSave BEFORE backend.saveSettingsFile
		const jsonSrc = readSrc("src/view/settings/SettingsJsonEditor.tsx");
		const beforeIdx = jsonSrc.indexOf("props.onBeforeSave?.(savedScope)");
		const saveIdx = jsonSrc.indexOf("await backend.saveSettingsFile(");
		expect(beforeIdx).toBeGreaterThan(-1);
		expect(beforeIdx).toBeLessThan(saveIdx);

		// Wiring: Settings.tsx captures pendingJsonPrevUser in onBeforeSave and reads it in onSaved (preserving agentPhase4Prep invariants!)
		const settingsSrc = readSrc("src/view/Settings.tsx");
		expect(settingsSrc).toContain("onBeforeSave={");
		expect(settingsSrc).toContain("pendingJsonPrevUser");
		expect(settingsSrc).toContain("if (layers().user.lspPath !== prevLsp) await restartLsp();");
	});

	test("[REQ-05][REQ-10][KNOB-08] D2: Settings.tsx save() syncs Markdown livePreview mode on Reset (null) as well as checkbox toggle", async () => {
		// Runtime check: toggling livePreview off -> source, resetting (null) -> live while preserving read mode
		let livePref: boolean | undefined = true;
		await withMockBackendWs(
			(method, args) => {
				if (method === "settings") {
					return {
						user: livePref === undefined ? {} : { livePreview: livePref },
						workspace: {},
						folder: {},
						effective: { ...DEFAULT_SETTINGS, ...(livePref === undefined ? {} : { livePreview: livePref }) },
						problems: [],
					};
				}
				if (method === "themes") return [];
				if (method === "saveSettings") {
					const patch = (args[1] ?? {}) as Record<string, unknown>;
					if ("livePreview" in patch) livePref = patch.livePreview === null ? undefined : Boolean(patch.livePreview);
					return { ...DEFAULT_SETTINGS, ...(livePref === undefined ? {} : { livePreview: livePref }) };
				}
				return null;
			},
			async () => {
				setState((s) => {
					s.settings = { ...DEFAULT_SETTINGS };
					s.mdViewMode = "live";
					s.groups = [
						{ tabs: ["/ws/doc.md"], active: "/ws/doc.md", mdMode: "live" },
						{ tabs: ["/ws/read.md"], active: "/ws/read.md", mdMode: "read" },
					];
				});
				flush();
				const prevOff = snapshot(state).settings.livePreview !== false;
				await saveSetting({ livePreview: false }, "user");
				flush();
				const nextOff = snapshot(state).settings.livePreview !== false;
				expect(nextOff).toBe(false);
				if (nextOff !== prevOff) syncLivePreviewMode(nextOff);
				flush();
				expect(snapshot(state).mdViewMode).toBe("source");
				expect(snapshot(state).groups[0]!.mdMode).toBe("source");
				expect(snapshot(state).groups[1]!.mdMode).toBe("read");

				// Reset (null) restores default true and must flip source -> live while keeping read intact
				const prevReset = snapshot(state).settings.livePreview !== false;
				await saveSetting({ livePreview: null }, "user");
				flush();
				const nextReset = snapshot(state).settings.livePreview !== false;
				expect(nextReset).toBe(true);
				if (nextReset !== prevReset) syncLivePreviewMode(nextReset);
				flush();
				expect(snapshot(state).mdViewMode).toBe("live");
				expect(snapshot(state).groups[0]!.mdMode).toBe("live");
				expect(snapshot(state).groups[1]!.mdMode).toBe("read");
			},
		);

		// Wiring check: Settings.tsx save() handles livePreview sync uniformly for both toggle and Reset
		const settingsSrc = readSrc("src/view/Settings.tsx");
		const saveStart = settingsSrc.indexOf("const save = async <K extends keyof Settings>");
		const saveEnd = settingsSrc.indexOf("const saveUserOnly =", saveStart);
		const saveBody = settingsSrc.slice(saveStart, saveEnd);
		expect(saveBody).toContain('key === "livePreview"');
		expect(saveBody).toContain("syncLivePreviewMode(");
	});

	test("[REQ-11][STATE-06] D3: StyleProfile reloads active effectiveFolderRoot on drain (no stale-folder race) and shows (project: ...) / (folder: ...) override annotations", () => {
		// D3(a): enqueueSave calls reload() without stale captured folderRoot
		const spSrc = readSrc("src/view/StyleProfile.tsx");
		const enqueueStart = spSrc.indexOf("const enqueueSave =");
		const enqueueEnd = spSrc.indexOf("const workspaceReadOnly =", enqueueStart);
		const enqueueBody = spSrc.slice(enqueueStart, enqueueEnd);
		expect(enqueueBody).toContain("await Promise.all([reload(), loadSettings()]);");
		expect(enqueueBody).not.toContain('reload(targetScope === "folder" ? folderRoot : undefined)');

		// D3(b): higherLayerStyleOverride returns (project: ...) / (folder: ...) annotations cleanly
		const overrideFn = (styleProfileMod as any).higherLayerStyleOverride as
			| ((
					scope: "user" | "workspace" | "folder",
					path: string | readonly string[],
					layers: { workspace: Record<string, any>; folder: Record<string, any> },
					hasWorkspace: boolean,
					isMultiRoot: boolean,
			  ) => { label: string; title: string } | null)
			| undefined;
		expect(typeof overrideFn).toBe("function");
		// User scope with workspace override only
		const wsOnly = overrideFn!("user", "format.maxLineLength", { workspace: { format: { maxLineLength: 100 } }, folder: {} }, true, false);
		expect(wsOnly?.label).toBe("(project: 100)");
		// User scope in multi-root with folder override only
		const folderOnly = overrideFn!("user", "format.maxLineLength", { workspace: {}, folder: { format: { maxLineLength: 110 } } }, true, true);
		expect(folderOnly?.label).toBe("(folder: 110)");
		// User scope in multi-root with both workspace and folder overrides
		const both = overrideFn!(
			"user",
			"format.maxLineLength",
			{ workspace: { format: { maxLineLength: 100 } }, folder: { format: { maxLineLength: 110 } } },
			true,
			true,
		);
		expect(both?.label).toBe("(project: 100, folder: 110)");
		// Workspace scope in multi-root with folder override
		const wsViewingFolder = overrideFn!(
			"workspace",
			"format.maxLineLength",
			{ workspace: { format: { maxLineLength: 100 } }, folder: { format: { maxLineLength: 110 } } },
			true,
			true,
		);
		expect(wsViewingFolder?.label).toBe("(folder: 110)");
		// Folder scope is top layer -> no higher-layer override
		expect(
			overrideFn!("folder", "format.maxLineLength", { workspace: { format: { maxLineLength: 100 } }, folder: { format: { maxLineLength: 110 } } }, true, true),
		).toBeNull();
	});

	test("[REQ-11][STATE-06] N1: StyleProfile suppresses duplicate/self (folder: ...) annotations when an untitled multi-root Primary folder shares .ssl-studio/settings.json with Workspace scope", () => {
		const sepFn = (styleProfileMod as any).hasSeparateStyleFolderLayer as
			| ((isMultiRoot: boolean, hasWorkspaceFile: boolean, isPrimarySelected: boolean) => boolean)
			| undefined;
		expect(typeof sepFn).toBe("function");
		// Single-root workspace -> never a separate folder layer
		expect(sepFn!(false, false, true)).toBe(false);
		expect(sepFn!(false, true, true)).toBe(false);
		// Untitled multi-root with Primary selected -> shares Workspace settings file -> FALSE!
		expect(sepFn!(true, false, true)).toBe(false);
		// Untitled multi-root with Secondary selected -> distinct folder file -> TRUE!
		expect(sepFn!(true, false, false)).toBe(true);
		// Saved .ssl-workspace multi-root -> Primary and Secondary both have separate folder files -> TRUE!
		expect(sepFn!(true, true, true)).toBe(true);
		expect(sepFn!(true, true, false)).toBe(true);

		const overrideFn = (styleProfileMod as any).higherLayerStyleOverride as (
			scope: "user" | "workspace" | "folder",
			path: string | readonly string[],
			layers: { workspace: Record<string, any>; folder: Record<string, any> },
			hasWorkspace: boolean,
			hasSeparateFolder: boolean,
		) => { label: string; title: string } | null;

		const sharedLayers = { workspace: { format: { maxLineLength: 105 } }, folder: { format: { maxLineLength: 105 } } };
		const separate = sepFn!(true, false, true);
		expect(overrideFn("workspace", "format.maxLineLength", sharedLayers, true, separate)).toBeNull();
		expect(overrideFn("user", "format.maxLineLength", sharedLayers, true, separate)?.label).toBe("(project: 105)");

		const spSrc = readSrc("src/view/StyleProfile.tsx");
		expect(spSrc).toContain("const hasSeparateFolderLayer = () =>");
		expect(spSrc).toContain("higherLayerStyleOverride(scope(), path, layers(), Boolean(state.workspace), hasSeparateFolderLayer())");
		expect(spSrc).toContain("hasSeparateFolderLayer() &&");
		expect(spSrc).not.toContain("higherLayerStyleOverride(scope(), path, layers(), Boolean(state.workspace), isMultiRootWorkspace())");
	});

	test("[REQ-08][KNOB-01][ERR-05] D4: themeSelectValueFor never returns an unmatched option for deleted custom or mistyped theme IDs", () => {
		const fn = (settingsMod as any).themeSelectValueFor as
			| ((themeId: string | undefined, customThemes: readonly { id: string }[]) => string)
			| undefined;
		expect(typeof fn).toBe("function");
		const installed = [{ id: "custom:demo" }];
		expect(fn!(undefined, installed)).toBe("__warm__");
		expect(fn!("system", installed)).toBe("__warm__");
		expect(fn!("oklch:dusk:walnut", installed)).toBe("__warm__");
		expect(fn!("dark", installed)).toBe("dark");
		expect(fn!("light", installed)).toBe("light");
		expect(fn!("custom:demo", installed)).toBe("custom:demo");
		// Deleted custom theme or mistyped oklch ID falls back to "__warm__" (matching resolveTheme), never blank
		expect(fn!("custom:deleted", installed)).toBe("__warm__");
		expect(fn!("oklch:slate-dusk:walnut", installed)).toBe("__warm__");
	});

	test("[REQ-13][REQ-18][STATE-06][STATE-09] D5: StorageLimitsSection guards stale historyStats replies and CustomizationsView formats MCP trust prompt args with formatShellArgs", () => {
		const storageSrc = readSrc("src/view/settings/StorageLimitsSection.tsx");
		expect(storageSrc).toContain("statsSeq");
		expect(storageSrc).toContain("expectedRoot");
		expect(storageSrc).toContain("disposed");

		const custSrc = readSrc("src/view/settings/CustomizationsView.tsx");
		const trustStart = custSrc.indexOf("const toggleMcpTrust =");
		const trustEnd = custSrc.indexOf("const deleteMcp =", trustStart);
		const trustBody = custSrc.slice(trustStart, trustEnd);
		expect(trustBody).toContain("formatShellArgs(entry.args)");
		expect(trustBody).not.toContain("[entry.command, ...(entry.args ?? [])]");
	});
});

describe("Runtime Theme Engine & State Rollback [REQ-01][REQ-07][REQ-08][CTR-08][STATE-03][STATE-04][ERR-01][ERR-05][ERR-09]", () => {
	test("[REQ-07][REQ-08][CTR-08][ERR-05] resolveTheme, applyTheme, and sanitizeTokenColors handle System polarity, Split Warm, and hostile imported themes", () => {
		const prevDocument = (globalThis as any).document;
		cssProps.clear();
		(globalThis as any).document = {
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
			createElement: () => ({ id: "", style: {}, dataset: {}, textContent: "" }),
			getElementById: () => null,
			head: { append() {} },
			querySelector: () => null,
			querySelectorAll: () => [],
		};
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

			// ERR-05: Imported custom theme strips untrusted internal studio/chromeDark/editorDark & rejects non-hex CSS values
			const hostile = resolveTheme(
				"custom:hostile",
				[
					{
						id: "custom:hostile",
						json: JSON.stringify({
							name: "Hostile",
							type: "dark",
							chromeDark: false,
							editorDark: false,
							studio: { bg: "javascript:alert(1)" },
							colors: {
								"editor.background": "#121314",
								"editor.foreground": "red; background: url(evil)",
								"focusBorder": "#336699",
							},
							tokenColors: [
								{ scope: "keyword", settings: { foreground: "#aabbcc", fontStyle: "bold" } },
								{ scope: "string", settings: { foreground: "expression(alert(1))", background: "nothex" } },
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
			expect(sanitizedTokens).toHaveLength(2);
			expect(sanitizedTokens[0]!.settings.foreground).toBe("#aabbcc");
			expect(sanitizedTokens[1]!.settings.foreground).toBeUndefined();
			expect(sanitizedTokens[1]!.settings.background).toBeUndefined();

			applyTheme(hostile);
			expect(cssProps.get("--bg")).toBe("#121314");
			expect(cssProps.get("--fg")).not.toContain("url(");
			expect(definedThemes.studio?.colors["editor.foreground"]).not.toContain("url(");

			// Broken custom JSON falls back cleanly to OKLCH default without throwing
			const brokenFallback = resolveTheme("custom:broken", [{ id: "custom:broken", json: "{ not json" }], true, "steel");
			expect(brokenFallback.chromeDark).toBe(true);
			expect(brokenFallback.studio).toBeDefined();
		} finally {
			(globalThis as any).document = prevDocument;
		}
	});

	test("[REQ-01][STATE-03][ERR-01][ERR-09] loadSettings deduplicates problems and saveSetting updates WORKED_OUT_HERE immediately and rolls back on failure", async () => {
		let savedEffective: Settings = { ...DEFAULT_SETTINGS, fontSize: 15 };
		let failNextSave = false;
		const calls: { method: string; args: unknown[] }[] = [];

		await withMockBackendWs(
			(method, args) => {
				calls.push({ method, args });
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
				setState((s) => {
					s.messages = [];
					s.settings = { ...DEFAULT_SETTINGS };
				});
				flush();

				// loadSettings populates effective settings and reports problem once (deduplicated on repeat load)
				await loadSettings();
				flush();
				expect(snapshot(state).settings.fontSize).toBe(15);
				expect(snapshot(state).messages.filter((m) => m.text.includes("Corrupt user settings"))).toHaveLength(1);
				// Clear messages and call loadSettings again with the same problem: deduplication must suppress re-notifying
				setState((s) => {
					s.messages = [];
				});
				flush();
				await loadSettings();
				flush();
				expect(snapshot(state).messages.filter((m) => m.text.includes("Corrupt user settings"))).toHaveLength(0);

				// Successful save updates WORKED_OUT_HERE ("keys") and effective fontSize cleanly
				const ok = await saveSetting({ fontSize: 20, keys: { "ctrl+shift+9": "settings" } }, "user");
				flush();
				expect(ok?.fontSize).toBe(20);
				expect(snapshot(state).settings.fontSize).toBe(20);
				expect(snapshot(state).settings.keys).toEqual({ "ctrl+shift+9": "settings" });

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

describe("View Contracts, State Lifecycle & 27-Theme Contrast [REQ-02][REQ-10][CTR-08][CTR-11][STATE-01..STATE-07][ERR-04][ERR-09]", () => {
	test("[REQ-10][KNOB-08][ERR-04] validateWorkspaceFolderSetting accepts relative folders and rejects escapes/absolute/control chars", () => {
		expect(validateWorkspaceFolderSetting("")).toEqual({ ok: true, value: null });
		expect(validateWorkspaceFolderSetting("docs/attachments")).toEqual({ ok: true, value: "docs/attachments" });
		expect(validateWorkspaceFolderSetting("/etc/passwd").ok).toBe(false);
		expect(validateWorkspaceFolderSetting("C:\\temp").ok).toBe(false);
		expect(validateWorkspaceFolderSetting("../outside").ok).toBe(false);
		expect(validateWorkspaceFolderSetting("docs/../../outside").ok).toBe(false);
		expect(validateWorkspaceFolderSetting("docs/\x00bad").ok).toBe(false);
	});

	test("[REQ-02][REQ-16][CTR-08][CTR-11] Q5: Split Warm keeps Settings & Customizations dark-chrome, narrow @container collapse exists, and all 27 themes pass WCAG AA", () => {
		const css = readSrc("src/view/style.css");
		// Q5: Split Warm re-scope list does NOT include .settings-workspace or .cust-workspace (they stay dark-chrome).
		const splitLine = css.split("\n").find((l) => l.includes('[data-theme="dark"][data-editor-theme="light"]')) ?? "";
		expect(splitLine).not.toContain(".settings-workspace");
		expect(splitLine).not.toContain(".cust-workspace");

		// Narrow @container collapse for both Settings & Customizations
		expect(css).toContain("@container settings (max-width: 620px)");
		expect(css).toContain("@container cust (max-width: 620px)");

		// 27-theme WCAG AA contrast check across Settings/Customizations/StyleProfile surfaces & pills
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

	test("[REQ-02][REQ-10][STATE-01][STATE-02][STATE-03][STATE-04][STATE-07][ERR-09] syncLivePreviewMode, Modal/Tab hosting, OS theme sync, and saveSetting failure rollback", () => {
		// syncLivePreviewMode switches live <-> source while preserving read mode.
		setState((s) => {
			s.mdViewMode = "live";
			s.groups = [
				{ tabs: ["/ws/a.md"], active: "/ws/a.md", mdMode: "live" },
				{ tabs: ["/ws/b.md"], active: "/ws/b.md", mdMode: "read" },
			];
		});
		flush();
		syncLivePreviewMode(false);
		flush();
		expect(snapshot(state).mdViewMode).toBe("source");
		expect(snapshot(state).groups[0]!.mdMode).toBe("source");
		expect(snapshot(state).groups[1]!.mdMode).toBe("read");
		syncLivePreviewMode(true);
		flush();
		expect(snapshot(state).mdViewMode).toBe("live");
		expect(snapshot(state).groups[0]!.mdMode).toBe("live");
		expect(snapshot(state).groups[1]!.mdMode).toBe("read");

		// Modal fallback on Welcome vs CenterTabStrip when workspace is open (STATE-01, STATE-02)
		const settingsSrc = readSrc("src/view/Settings.tsx");
		expect(settingsSrc).toContain("<Show when={modalOpen() && !state.workspace}>");
		expect(settingsSrc).toContain('s.centerView = "settings";');
		const custSrc = readSrc("src/view/settings/CustomizationsView.tsx");
		expect(custSrc).toContain("<Show when={modalOpen() && !state.workspace}>");
		expect(custSrc).toContain('s.centerView = "customizations";');

		// Live OS prefers-color-scheme sync (STATE-04) & StyleProfile preview debounce (STATE-07)
		const appSrc = readSrc("src/view/App.tsx");
		expect(appSrc).toContain('matchMedia("(prefers-color-scheme: dark)")');
		expect(appSrc).toContain("setLiveDark");
		const spSrc = readSrc("src/view/StyleProfile.tsx");
		expect(spSrc).toContain("setTimeout(done, 150)");
		expect(spSrc).toContain("session.formatText(SAMPLE");

		// saveSetting rollback contract on failed save (ERR-09, STATE-03)
		const stateSrc = readSrc("src/view/state.ts");
		expect(stateSrc).toContain('const WORKED_OUT_HERE = ["keys", "editorKeys", "markdownKeys", "regionColors", "agentOwnModels"] as const;');
		expect(stateSrc).toContain("if (!settingsOut && settingFailed)");
		expect(stateSrc).toContain("What is shown is what was last known to be saved.");
		expect(typeof loadSettings).toBe("function");
		expect(typeof saveSetting).toBe("function");
	});
});
