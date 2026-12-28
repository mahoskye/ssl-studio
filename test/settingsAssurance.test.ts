// Deterministic black-box backend, schema, theme, font, keymap, pairwise, and seeded
// state-machine assurance tests for Settings, Themes & Customizations
// (docs/features/settings-themes-and-customizations.md).
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "../src/bun/agent";
import { createBackend, type Host } from "../src/bun/backend";
import { CustomizationsStore } from "../src/bun/customizations";
import { dirs } from "../src/bun/paths";
import { atomicWrite, checked, MAX_THEME_BYTES, SettingsStore, stripUserOnly, USER_ONLY_SETTINGS } from "../src/bun/settings";
import { startWebHost } from "../src/bun/web";
import { WorkspaceCollection } from "../src/bun/workspaceCollection";
import * as agentCustomizations from "../src/shared/agentCustomizations";
import {
	isValidMcpHttpUrl,
	isValidMcpServerId,
	mergeMcpIntoOpencodeConfig,
	sanitizeCustomizationSlug,
	validateAgentServerUrl,
} from "../src/shared/agentCustomizations";
import { BOUNDARY, contrast, luminance, pickAccentFg, TEXT } from "../src/shared/contrast";
import {
	EDITOR_COMMANDS,
	editorHasKey,
	editorKeyCode,
	editorKeyName,
	editorKeyRules,
	editorOverrides,
	LIVE_EDITOR_COMMANDS,
	LIVE_KEYS_AS_THEY_CAME,
	liveEditorKeys,
	liveKeyName,
	MARKDOWN_COMMANDS,
	MARKDOWN_KEYS,
	markdownOverrides,
} from "../src/shared/editorKeymap";
import { DEFAULT_CODE_FONT, DEFAULT_UI_FONT, resolveFontStack } from "../src/shared/fonts";
import { countHistoryEntries, level, RULER_MARGIN, rulerColumns } from "../src/shared/houseStyle";
import { allOklchThemes, MATERIALS, oklchThemeId, parseOklchThemeId, studioVars, TONES } from "../src/shared/oklchTheme";
import { DEFAULT_SETTINGS, type SettingsScope } from "../src/shared/protocol";
import {
	countModifiedSettings,
	defaultValueForSetting,
	isSettingDefinedInScope,
	isSettingModified,
	parseSettingsQuery,
	SETTINGS_SCHEMA,
	SETTINGS_SCHEMA_MAP,
	settingMatchesQuery,
	settingScopeNote,
	USER_ONLY_SETTING_KEYS,
	type SettingsLayers,
} from "../src/shared/settingsSchema";
import { getPath, HOUSE_STYLE, RULE_LEVELS, SECTIONS, SERVER_DEFAULTS, setPath } from "../src/shared/styleProfile";
import { matchWords } from "../src/view/quickRank";
import { bindable, conflict, displayKey, effectiveKeys, keyNamesForPlatform, rebind, sharedKeyName, unbind } from "../src/view/keys";
import { clampScale, stepScale, UI_SCALE } from "../src/view/uiScale";
import { theirsAlone } from "./machine";

const rootTmp = mkdtempSync(join(tmpdir(), "ssl-settings-assurance-"));
afterAll(() => {
	rmSync(rootTmp, { recursive: true, force: true });
});

function withSandbox<T>(
	fn: (env: { box: string; config: string; data: string; state: string; home: string; wsA: string; wsB: string; wsFile: string }) => Promise<T> | T,
): Promise<T> {
	const prev = { ...dirs };
	const box = mkdtempSync(join(rootTmp, "box-"));
	const config = join(box, "config");
	const data = join(box, "data");
	const state = join(box, "state");
	const home = join(box, "home");
	const wsA = join(box, "ws-primary");
	const wsB = join(box, "ws-secondary");
	const wsFile = join(box, "multi.ssl-workspace");
	for (const d of [config, data, state, home, wsA, wsB]) mkdirSync(d, { recursive: true });
	dirs.config = config;
	dirs.data = data;
	dirs.state = state;
	return Promise.resolve()
		.then(() => fn({ box, config, data, state, home, wsA, wsB, wsFile }))
		.finally(() => {
			dirs.config = prev.config;
			dirs.data = prev.data;
			dirs.state = prev.state;
		});
}

describe("Phase 2 Bug Ratchets (Red -> Green) — Schema & Shared Helpers", () => {
	test("[REQ-03][REQ-05][KNOB-01][KNOB-13] B4: isSettingDefinedInScope('theme') recognizes Workspace and Folder overrides set back to 'system'", () => {
		const wsLayers: SettingsLayers = {
			user: { theme: "oklch:obsidian:steel", themeMaterial: "steel" },
			workspace: { theme: "system", themeMaterial: "walnut" },
			folder: { theme: "system" },
		};
		expect(isSettingDefinedInScope("theme", wsLayers, "user")).toBe(true);
		expect(isSettingDefinedInScope("theme", wsLayers, "workspace")).toBe(true);
		expect(isSettingDefinedInScope("theme", wsLayers, "folder")).toBe(true);
		expect(countModifiedSettings(wsLayers, "workspace")).toBe(1);
		expect(countModifiedSettings(wsLayers, "folder")).toBe(1);
		expect(settingScopeNote("theme", wsLayers, "workspace", true)).toEqual({
			text: "Overrides User setting",
			tone: "accent",
		});
		expect(settingScopeNote("theme", wsLayers, "folder", true)).toEqual({
			text: "Overrides Workspace setting",
			tone: "accent",
		});
		expect(settingScopeNote("theme", wsLayers, "user", true)).toEqual({
			text: "Also modified in Workspace",
			tone: "accent",
		});
		const themeMeta = SETTINGS_SCHEMA_MAP.get("theme")!;
		expect(settingMatchesQuery(themeMeta, parseSettingsQuery("@modified"), wsLayers, "workspace", matchWords)).toBe(true);
		expect(settingMatchesQuery(themeMeta, parseSettingsQuery("@workspace"), wsLayers, "user", matchWords)).toBe(true);
		expect(settingMatchesQuery(themeMeta, parseSettingsQuery("@folder"), wsLayers, "user", matchWords)).toBe(true);

		// User scope still treats explicit default "system" + "walnut" as unmodified.
		const defaultUser: SettingsLayers = { user: { theme: "system", themeMaterial: "walnut" }, workspace: {} };
		expect(isSettingDefinedInScope("theme", defaultUser, "user")).toBe(false);
		expect(isSettingDefinedInScope("theme", defaultUser, "workspace")).toBe(false);
	});

	test("[REQ-18][KNOB-15] B1/Q4: parseShellArgs and formatShellArgs safely round-trip quoted arguments with spaces and escapes", () => {
		const parseShellArgs = (agentCustomizations as any).parseShellArgs as ((raw: string) => string[]) | undefined;
		const formatShellArgs = (agentCustomizations as any).formatShellArgs as ((args: readonly string[] | undefined) => string) | undefined;
		expect(typeof parseShellArgs).toBe("function");
		expect(typeof formatShellArgs).toBe("function");

		const original = ["-y", "@org/mcp-fs", "/my workspace/dir with spaces", "arg'with\"quotes", "back\\slash", ""];
		const formatted = formatShellArgs!(original);
		expect(parseShellArgs!(formatted)).toEqual(original);
		expect(parseShellArgs!(`--root "/path/with spaces" --label 'single quoted' plain`)).toEqual([
			"--root",
			"/path/with spaces",
			"--label",
			"single quoted",
			"plain",
		]);
		expect(parseShellArgs!("   ")).toEqual([]);
		expect(formatShellArgs!(undefined)).toBe("");
	});
});

describe("Layered Settings, Security Boundaries & Atomicity [REQ-01][REQ-06][CTR-01..CTR-04][ERR-01..ERR-04]", () => {
	test("[REQ-01][CTR-01][KNOB-10] Q6: SettingsStore layers User < project.toml < Workspace < Folder and restricts project.toml agentModel strictly to built-in local providers", async () => {
		await withSandbox(async ({ wsA, wsB }) => {
			mkdirSync(join(wsA, ".ssl-studio"), { recursive: true });
			writeFileSync(
				join(wsA, ".ssl-studio", "project.toml"),
				'[project]\nname = "Demo"\n[agent]\nmodel = "vllm/internal-model"\n[style]\npreset = "server"\n',
			);
			let wsFileSettings: Record<string, unknown> = { fontSize: 18, minimap: false, theme: "oklch:paper:moss" };
			const store = new SettingsStore({
				primaryRoot: () => wsA,
				workspaceFile: () => join(wsA, "..", "multi.ssl-workspace"),
				hasFolder: (r) => r === wsA || r === wsB,
				readWorkspaceFileSettings: async () => ({ held: wsFileSettings }),
				saveWorkspaceFileSettings: async (next) => {
					wsFileSettings = next;
				},
			});
			// Even when User allowlists "vllm/internal-model" in agentOwnModels, project.toml must NOT auto-select it (Q6).
			await store.save("user", { fontSize: 15, agentOwnModels: ["vllm/internal-model"], wordWrap: true });
			await store.save("folder", { fontSize: 22 }, wsB);

			const loadedA = await store.load(wsA);
			const loadedB = await store.load(wsB);
			expect(loadedA.effective.agentModel).toBeUndefined();
			expect(loadedA.effective.stylePreset).toBe("server");
			expect(loadedA.effective.fontSize).toBe(18);
			expect(loadedA.effective.minimap).toBe(false);
			expect(loadedA.effective.wordWrap).toBe(true);
			expect(loadedB.effective.fontSize).toBe(22);

			// Built-in local provider in project.toml applies ONLY when user has no agentModel.
			writeFileSync(
				join(wsA, ".ssl-studio", "project.toml"),
				'[project]\nname = "Demo"\n[agent]\nmodel = "ollama/qwen2.5-coder:14b"\n',
			);
			expect((await store.load()).effective.agentModel).toBe("ollama/qwen2.5-coder:14b");
			await store.save("user", { agentModel: "lmstudio/local-ssl" });
			expect((await store.load()).effective.agentModel).toBe("lmstudio/local-ssl");
		});
	});

	test("a setting that is put back to its default is taken out of one's own file, stays in a project's until it is reset, and nothing else is touched", async () => {
		await withSandbox(async ({ config, wsA, wsB }) => {
			const file = (folder: string) => join(folder, ".ssl-studio", "settings.json");
			const held = (path: string) => JSON.parse(readFileSync(path, "utf8"));
			const own = join(config, "settings.json");
			// The minimap's default was written by hand: it is not what is changed here.
			writeFileSync(own, '{ "wordWrap": true, "minimap": true, "of.another.version": 7, "limits": { "bytes": 9 }, "fontSize": 19 }');
			mkdirSync(join(wsA, ".ssl-studio"), { recursive: true });
			writeFileSync(join(wsA, ".ssl-studio", "project.toml"), '[style]\npreset = "server"\n');
			const store = new SettingsStore({ primaryRoot: () => wsA, hasFolder: (r) => r === wsA || r === wsB });
			await store.save("user", { fontSize: 13, limits: { ...DEFAULT_SETTINGS.limits } });
			expect(Object.entries(held(own))).toEqual([["wordWrap", true], ["minimap", true], ["of.another.version", 7]]);
			// In a project's file it stands: a colleague whose own setting differs has the project's.
			await store.save("workspace", { wordWrap: false, formatOnSave: true, stylePreset: "house", fontSize: 14 });
			await store.save("workspace", { formatOnSave: false });
			expect(held(file(wsA))).toEqual({ wordWrap: false, formatOnSave: false, stylePreset: "house", fontSize: 14 });
			await store.save("folder", { fontSize: 13, formatOnSave: false, inlayHints: false }, wsB);
			expect(held(file(wsB))).toEqual({ fontSize: 13, formatOnSave: false, inlayHints: false });
			// The first folder and the workspace have one file.
			await store.save("folder", { fontSize: 13, formatOnSave: null } as any, wsA);
			expect(held(file(wsA))).toEqual({ wordWrap: false, stylePreset: "house", fontSize: 13 });
		});
	});

	test("[CTR-01][CTR-02][KNOB-02][KNOB-04][KNOB-05][KNOB-06][KNOB-07][KNOB-08][KNOB-09][KNOB-10][KNOB-11][KNOB-12] USER_ONLY alignment, SETTING_RULES clamping (fontSize 8..40), KNOB-05/KNOB-06 defaults, and raw preservation", async () => {
		expect([...USER_ONLY_SETTINGS].sort()).toEqual([...USER_ONLY_SETTING_KEYS].map(String).sort());
		expect(USER_ONLY_SETTINGS.size).toBe(15);
		// KNOB-05: Opt-in formatting defaults (ADR 0054)
		expect(defaultValueForSetting("formatOnSave")).toBe(false);
		expect(defaultValueForSetting("indentOnType")).toBe(false);
		expect(defaultValueForSetting("sqlDialect")).toBe("tsql");
		expect(DEFAULT_SETTINGS.formatOnSave).toBe(false);
		expect(DEFAULT_SETTINGS.indentOnType).toBe(false);
		// KNOB-06: Editor display defaults
		expect(defaultValueForSetting("minimap")).toBe(true);
		expect(defaultValueForSetting("wordWrap")).toBe(false);
		expect(defaultValueForSetting("inlayHints")).toBe(true);
		expect(defaultValueForSetting("ctrlClickAddsCursor")).toBe(true);
		expect(DEFAULT_SETTINGS.minimap).toBe(true);
		expect(Boolean(DEFAULT_SETTINGS.wordWrap)).toBe(false);
		expect(DEFAULT_SETTINGS.inlayHints !== false).toBe(true);
		expect(DEFAULT_SETTINGS.ctrlClickAddsCursor !== false).toBe(true);

		expect(checked({ fontSize: 40, uiScale: 1.6, rulerMargin: 60 })).toEqual({ fontSize: 40, uiScale: 1.6, rulerMargin: 60 });
		expect(checked({ fontSize: 41, uiScale: 1.9, rulerMargin: 99 })).toEqual({ fontSize: 40, uiScale: 1.6, rulerMargin: 60 });
		expect(checked({ fontSize: 4, uiScale: 0.2, rulerMargin: -5 })).toEqual({ fontSize: 8, uiScale: 0.8, rulerMargin: 0 });
		expect(
			checked({
				sqlDialect: "plsql",
				formatOnSave: true,
				indentOnType: true,
				minimap: false,
				wordWrap: true,
				inlayHints: false,
				ctrlClickAddsCursor: false,
				menuBar: false,
				livePreview: false,
				markdownReadingHighlight: false,
			}),
		).toEqual({
			sqlDialect: "plsql",
			formatOnSave: true,
			indentOnType: true,
			minimap: false,
			wordWrap: true,
			inlayHints: false,
			ctrlClickAddsCursor: false,
			menuBar: false,
			livePreview: false,
			markdownReadingHighlight: false,
		});
		expect(checked({ sqlDialect: "bogus-dialect", formatOnSave: "true" })).toEqual({});

		// stripUserOnly removes all 13 security keys + unsafe proto keys.
		const dirtyObj: Record<string, unknown> = { fontSize: 16 };
		for (const k of USER_ONLY_SETTINGS) dirtyObj[k] = "evil";
		expect(stripUserOnly(dirtyObj)).toEqual({ fontSize: 16 });
	});

	test("[REQ-01] the ticket somebody works on is kept for each folder outside of it, and goes from a settings file that is written", async () => {
		await withSandbox(async ({ wsA, wsB }) => {
			const file = join(wsA, ".ssl-studio", "settings.json");
			mkdirSync(join(wsA, ".ssl-studio"), { recursive: true });
			writeFileSync(file, JSON.stringify({ activeTicket: "MET-1", fontSize: 15 }));
			const before = readFileSync(file, "utf8");
			let root: string | null = wsA;
			let readOnly = false;
			const store = new SettingsStore({ primaryRoot: () => root, isReadOnly: () => readOnly });
			// What a colleague had committed there is not the ticket worked on here.
			const loaded = await store.load();
			expect(loaded.effective.activeTicket).toBeUndefined();
			expect(loaded.workspace.activeTicket).toBeUndefined();
			expect((await store.save("workspace", { activeTicket: "MET-2" })).activeTicket).toBe("MET-2");
			expect(readFileSync(file, "utf8")).toBe(before);
			// Another window, or the app started again.
			expect((await new SettingsStore(() => wsA).load()).effective.activeTicket).toBe("MET-2");
			root = wsB;
			expect((await store.load()).effective.activeTicket).toBeUndefined();
			root = wsA;
			// A folder that is only read has one too.
			readOnly = true;
			expect((await store.save("workspace", { activeTicket: "MET-3" })).activeTicket).toBe("MET-3");
			readOnly = false;
			// The old key goes with the next setting that is written.
			expect((await store.save("workspace", { fontSize: 16 })).activeTicket).toBe("MET-3");
			expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ fontSize: 16 });
			await store.writeFile("workspace", '{"fontSize":17,"activeTicket":"MET-9"}');
			expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ fontSize: 17 });
			expect((await store.save("workspace", { activeTicket: null })).activeTicket).toBeUndefined();
		});
	});

	test("[REQ-06][CTR-03][CTR-04][ERR-01][ERR-02][ERR-03] SettingsStore readFile/writeFile, corrupt preservation, atomicWrite perms, and symlink confinement", async () => {
		await withSandbox(async ({ box, config, wsA }) => {
			const store = new SettingsStore(() => wsA);
			const init = await store.readFile("user");
			expect(init.exists).toBe(false);
			expect(init.text).toBe("{\n}\n");

			// Invalid JSON & non-object rejected cleanly.
			await expect(store.writeFile("user", '{"fontSize": }')).rejects.toThrow(/Invalid JSON at line/);
			await expect(store.writeFile("user", "[]")).rejects.toThrow(/JSON object/);

			// Workspace write strips USER_ONLY_SETTINGS, drops null/unsafe keys, reformats cleanly.
			const wsOut = await store.writeFile(
				"workspace",
				'{"fontSize":36,"lspPath":"/bad","agentModel":"openai/gpt","keys":{"ctrl+s":"x"},"nullKey":null}',
			);
			expect(wsOut.strippedUserOnly.sort()).toEqual(["agentModel", "keys", "lspPath"]);
			expect(wsOut.effective.fontSize).toBe(36);
			const savedRaw = readFileSync(join(wsA, ".ssl-studio", "settings.json"), "utf8");
			expect(savedRaw).toBe('{\n  "fontSize": 36\n}\n');

			// Private user settings written with 0o600 on POSIX.
			await store.writeFile("user", '{"fontSize": 14}');
			expect(theirsAlone(join(config, "settings.json"))).toBe(true);

			// Corrupt settings file is reported once in problems and never overwritten by save().
			const userFile = join(config, "settings.json");
			writeFileSync(userFile, '{\n  "fontSize": 14,\n}\n');
			const loaded = await store.load();
			expect(loaded.problems?.length).toBe(1);
			expect(loaded.problems![0]).toContain("line 3, column 1");
			await expect(store.save("user", { minimap: false })).rejects.toThrow(/does not read as settings/);
			expect(readFileSync(userFile, "utf8")).toBe('{\n  "fontSize": 14,\n}\n');

			// OS read-only refusal preserves file.
			writeFileSync(userFile, '{"fontSize": 15}\n');
			{
				chmodSync(userFile, 0o444);
				try {
					await expect(atomicWrite(userFile, '{"fontSize": 16}\n')).rejects.toThrow(/read-only/i);
					expect(readFileSync(userFile, "utf8")).toBe('{"fontSize": 15}\n');
				} finally {
					chmodSync(userFile, 0o644);
				}
			}
			// Symlink confinement: SettingsStore refuses to follow or overwrite a symlink escaping outside workspace.
			{
				const outsideFile = join(box, "outside-secret.json");
				writeFileSync(outsideFile, '{"untouched":true}\n');
				rmSync(join(wsA, ".ssl-studio", "settings.json"), { force: true });
				symlinkSync(outsideFile, join(wsA, ".ssl-studio", "settings.json"));
				await expect(store.save("workspace", { fontSize: 22 })).rejects.toThrow(/symlink|workspace|outside/i);
				await expect(store.writeFile("workspace", '{"fontSize": 22}\n')).rejects.toThrow(/symlink|workspace|outside/i);
				expect(readFileSync(outsideFile, "utf8")).toBe('{"untouched":true}\n');
			}
		});
	});
});

describe("2-Way Pairwise Matrix #1 — Settings Scope x MultiRoot x ReadOnly x Theme x EditorMode x Filter (20 rows, 128/128 pairs)", () => {
	// Generated deterministically via feature-assurance/skills/test-backing/scripts/pairwise.py
	const SETTINGS_PAIRWISE_CASES = [
		{ scope: "workspace", multiRoot: true, readOnly: false, themeMode: "oklch", editorMode: "ui", filter: "workspace" },
		{ scope: "folder", multiRoot: true, readOnly: true, themeMode: "classic", editorMode: "json", filter: "modified" },
		{ scope: "user", multiRoot: false, readOnly: false, themeMode: "custom", editorMode: "json", filter: "none" },
		{ scope: "workspace", multiRoot: false, readOnly: true, themeMode: "system", editorMode: "ui", filter: "security" },
		{ scope: "user", multiRoot: true, readOnly: false, themeMode: "oklch", editorMode: "ui", filter: "folder" },
		{ scope: "folder", multiRoot: true, readOnly: true, themeMode: "custom", editorMode: "ui", filter: "workspace" },
		{ scope: "user", multiRoot: false, readOnly: false, themeMode: "classic", editorMode: "json", filter: "security" },
		{ scope: "folder", multiRoot: true, readOnly: false, themeMode: "system", editorMode: "json", filter: "none" },
		{ scope: "workspace", multiRoot: false, readOnly: true, themeMode: "oklch", editorMode: "json", filter: "modified" },
		{ scope: "workspace", multiRoot: true, readOnly: true, themeMode: "classic", editorMode: "ui", filter: "folder" },
		{ scope: "user", multiRoot: false, readOnly: false, themeMode: "custom", editorMode: "ui", filter: "modified" },
		{ scope: "user", multiRoot: false, readOnly: false, themeMode: "system", editorMode: "json", filter: "workspace" },
		{ scope: "folder", multiRoot: true, readOnly: true, themeMode: "oklch", editorMode: "ui", filter: "none" },
		{ scope: "workspace", multiRoot: true, readOnly: false, themeMode: "custom", editorMode: "json", filter: "security" },
		{ scope: "folder", multiRoot: true, readOnly: true, themeMode: "system", editorMode: "json", filter: "folder" },
		{ scope: "workspace", multiRoot: true, readOnly: true, themeMode: "classic", editorMode: "json", filter: "none" },
		{ scope: "folder", multiRoot: true, readOnly: false, themeMode: "oklch", editorMode: "json", filter: "security" },
		{ scope: "workspace", multiRoot: true, readOnly: false, themeMode: "custom", editorMode: "json", filter: "folder" },
		{ scope: "workspace", multiRoot: false, readOnly: false, themeMode: "system", editorMode: "ui", filter: "modified" },
		{ scope: "folder", multiRoot: true, readOnly: true, themeMode: "classic", editorMode: "ui", filter: "workspace" },
	] as const;

	const themeValueFor = (mode: "system" | "oklch" | "classic" | "custom") =>
		mode === "system" ? "system" : mode === "oklch" ? oklchThemeId("split", "moss") : mode === "classic" ? "dark" : "custom:demo";

	test("[REQ-01][REQ-03][REQ-04][REQ-06][KNOB-01][KNOB-13][CTR-01][CTR-04] executes all 20 pairwise combinations against real SettingsStore and settingsSchema", async () => {
		for (const [idx, c] of SETTINGS_PAIRWISE_CASES.entries()) {
			await withSandbox(async ({ wsA, wsB, wsFile }) => {
				let wsSettings: Record<string, unknown> = {};
				const store = new SettingsStore({
					primaryRoot: () => wsA,
					workspaceFile: () => (c.multiRoot ? wsFile : null),
					hasFolder: (r) => r === wsA || (c.multiRoot && r === wsB),
					isReadOnly: () => c.readOnly,
					readWorkspaceFileSettings: async () => ({ held: wsSettings }),
					saveWorkspaceFileSettings: async (next) => {
						wsSettings = next;
					},
				});

				// Seed a non-default User theme and a User-only security setting so overrides & filters are non-trivial.
				await store.save("user", { theme: "oklch:obsidian:steel", lspPath: "/opt/lsp", fontSize: 15 });
				const themeVal = themeValueFor(c.themeMode);
				const scope = c.scope as SettingsScope;
				const targetFolder = scope === "folder" ? wsB : undefined;

				if (c.readOnly && scope !== "user") {
					if (c.editorMode === "ui") {
						await expect(store.save(scope, { theme: themeVal, fontSize: 17 }, targetFolder)).rejects.toThrow(/read-only/i);
					} else {
						await expect(store.writeFile(scope, JSON.stringify({ theme: themeVal, lspPath: "/bad" }), targetFolder)).rejects.toThrow(/read-only/i);
					}
					const rf = await store.readFile(scope, targetFolder);
					expect(rf.readOnly).toBe(true);
				} else {
					if (c.editorMode === "ui") {
						const eff = await store.save(scope, { theme: themeVal, fontSize: 17, lspPath: "/attempted" }, targetFolder);
						expect(eff.theme).toBe(themeVal);
						expect(eff.fontSize).toBe(17);
						expect(eff.lspPath).toBe(scope === "user" ? "/attempted" : "/opt/lsp");
					} else {
						const res = await store.writeFile(scope, JSON.stringify({ theme: themeVal, fontSize: 17, lspPath: "/attempted" }), targetFolder);
						expect(res.effective.theme).toBe(themeVal);
						expect(res.strippedUserOnly).toEqual(scope === "user" ? [] : ["lspPath"]);
					}
				}

				const loaded = await store.load(c.multiRoot ? wsB : undefined);
				const layers: SettingsLayers = { user: loaded.user, workspace: loaded.workspace, folder: loaded.folder ?? {} };
				const queryToken = c.filter === "none" ? "" : `@${c.filter}`;
				const parsed = parseSettingsQuery(queryToken);
				const matched = SETTINGS_SCHEMA.filter((m) => settingMatchesQuery(m, parsed, layers, scope, matchWords));

				// Invariants checked per pairwise row (case idx printed on failure).
				if (c.filter === "security") {
					expect(matched.every((m) => m.scope === "user"), `row ${idx}`).toBe(true);
					expect(matched.some((m) => m.key === "lspPath"), `row ${idx}`).toBe(true);
				}
				if (!c.readOnly && scope !== "user") {
					// B4 invariant: even when Workspace/Folder overrides theme to "system", it MUST count as defined in that scope.
					expect(isSettingDefinedInScope("theme", layers, scope), `row ${idx} themeMode=${c.themeMode}`).toBe(true);
					expect(isSettingModified("theme", layers, scope), `row ${idx}`).toBe(true);
				}
				if (c.filter === "modified") {
					expect(matched.every((m) => isSettingDefinedInScope(m.key, layers, scope)), `row ${idx}`).toBe(true);
				}
			});
		}
	});
});

describe("2-Way Pairwise Matrix #2 — MCP Servers & Customizations Security (9 rows, 95/95 pairs)", () => {
	// Generated deterministically via feature-assurance/skills/test-backing/scripts/pairwise.py
	const MCP_PAIRWISE_CASES = [
		{ scope: "workspace", transport: "http", trusted: true, disabled: true, allowTools: true, hasExtras: true, primaryRo: true },
		{ scope: "user", transport: "sse", trusted: true, disabled: false, allowTools: false, hasExtras: false, primaryRo: false },
		{ scope: "workspace", transport: "stdio", trusted: false, disabled: false, allowTools: false, hasExtras: true, primaryRo: false },
		{ scope: "user", transport: "stdio", trusted: true, disabled: true, allowTools: true, hasExtras: false, primaryRo: true },
		{ scope: "workspace", transport: "http", trusted: false, disabled: true, allowTools: false, hasExtras: false, primaryRo: true },
		{ scope: "workspace", transport: "sse", trusted: false, disabled: false, allowTools: true, hasExtras: true, primaryRo: true },
		{ scope: "user", transport: "http", trusted: true, disabled: true, allowTools: true, hasExtras: true, primaryRo: false },
		{ scope: "workspace", transport: "http", trusted: false, disabled: false, allowTools: true, hasExtras: false, primaryRo: false },
		{ scope: "workspace", transport: "sse", trusted: true, disabled: true, allowTools: true, hasExtras: true, primaryRo: true },
	] as const;

	test("[REQ-18][REQ-19][REQ-20][KNOB-15][CTR-05][CTR-07][CTR-12][STATE-09] executes all 9 MCP pairwise combinations with RO, trust, and opencode merge gates", async () => {
		for (const [idx, c] of MCP_PAIRWISE_CASES.entries()) {
			await withSandbox(async ({ home, wsA }) => {
				let ro = false;
				const store = new CustomizationsStore(() => wsA, () => home, () => ro);
				const cfg = {
					id: `srv-${idx}`,
					transport: c.transport,
					...(c.transport === "stdio"
						? { command: "bun", args: ["run", "my script.ts"], ...(c.hasExtras ? { env: { MODE: "dev" } } : {}) }
						: { url: "https://mcp.example.internal/api", ...(c.hasExtras ? { headers: { "X-Env": "dev" } } : {}) }),
					disabled: c.disabled,
					allowTools: c.allowTools,
				};

				// Write while writable, then test RO lock if primaryRo=true.
				await store.saveMcpServer(c.scope, cfg);
				const before = store.listMcpServers().find((m) => m.id === cfg.id)!;
				expect(before.trusted, `row ${idx}`).toBe(c.scope === "user");
				if (c.hasExtras) {
					if (c.transport === "stdio") expect(before.env).toEqual({ MODE: "dev" });
					else expect(before.headers).toEqual({ "X-Env": "dev" });
				}

				ro = c.primaryRo;
				if (c.scope === "workspace" && c.trusted) {
					// Trust writes to User config, so trusting MUST succeed even when Primary folder is RO!
					await store.setMcpTrust(before.id, before.fingerprint, true);
				}
				if (c.scope === "workspace" && c.primaryRo) {
					await expect(store.saveMcpServer("workspace", cfg)).rejects.toThrow(/read-only/i);
					await expect(store.deleteMcpServer("workspace", cfg.id)).rejects.toThrow(/read-only/i);
				} else if (c.scope === "user") {
					// User scope remains writable even when Primary folder is RO!
					await expect(store.saveMcpServer("user", cfg)).resolves.toBeUndefined();
				}

				const current = store.listMcpServers();
				const entry = current.find((m) => m.id === cfg.id)!;
				expect(entry.trusted, `row ${idx}`).toBe(c.scope === "user" || c.trusted);

				const merged = mergeMcpIntoOpencodeConfig('{"provider":{}}', current);
				const shouldBeActive = entry.trusted && !c.disabled && c.allowTools;
				expect(merged.activeToolServers.includes(cfg.id), `row ${idx}`).toBe(shouldBeActive);
			});
		}
	});
});

describe("Themes, Contrast, Fonts, StyleProfile, HouseStyle & Keymaps [REQ-07..REQ-15][KNOB-01..KNOB-12][CTR-08..CTR-10]", () => {
	test("[REQ-07][REQ-08][CTR-08][CTR-09][ERR-05] all 25 OKLCH themes + 2 Classic themes meet WCAG AA and theme import validates/sanitizes", async () => {
		const all25 = allOklchThemes();
		expect(all25).toHaveLength(TONES.length * MATERIALS.length);
		for (const theme of all25) {
			expect(parseOklchThemeId(theme.id)).toEqual({ tone: theme.tone, material: theme.material });
			const vars = studioVars(theme.studio);
			expect(Object.keys(vars)).toHaveLength(44);
			expect(contrast(theme.studio.buttonFg, theme.studio.buttonBg)).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(theme.studio.accentFg, theme.studio.accent)).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(theme.studio.editorAccentFg, theme.studio.editorAccent)).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(theme.studio.inputBorder, theme.studio.inputBg)).toBeGreaterThanOrEqual(BOUNDARY);
			expect(contrast(theme.studio.editorInputBorder, theme.studio.editorBg)).toBeGreaterThanOrEqual(BOUNDARY);
		}
		expect(luminance("#000")).toBe(0);
		expect(luminance("#fff")).toBe(1);
		expect(contrast(pickAccentFg("#777777"), "#777777")).toBeGreaterThanOrEqual(TEXT);

		await withSandbox(async ({ box }) => {
			const store = new SettingsStore(() => null);
			const okPath = join(box, "Demo Theme!.jsonc");
			writeFileSync(okPath, '// comment\n{"name":"Demo Theme","colors":{"editor.background":"#111111"}}\n');
			const imported = await store.importTheme(okPath);
			expect(imported.id).toBe("custom:Demo-Theme-");
			expect(imported.name).toBe("Demo Theme");
			expect((await store.themes()).some((t) => t.id === imported.id)).toBe(true);

			// ERR-05: Reject malformed JSONC, non-object JSON, and non-theme JSON objects cleanly
			const badPath = join(box, "bad.json");
			writeFileSync(badPath, "{ broken");
			await expect(store.importTheme(badPath)).rejects.toThrow(/not valid JSON/);

			const arrPath = join(box, "array.json");
			writeFileSync(arrPath, "[1, 2, 3]");
			await expect(store.importTheme(arrPath)).rejects.toThrow(/JSON object/i);

			const strPath = join(box, "str.json");
			writeFileSync(strPath, '"not-an-object"');
			await expect(store.importTheme(strPath)).rejects.toThrow(/JSON object/i);
		});
	});

	test("[REQ-09][KNOB-02][KNOB-03][CTR-09] font stack sanitization & uiScale stepping", () => {
		expect(resolveFontStack("", DEFAULT_UI_FONT)).toBe(DEFAULT_UI_FONT);
		expect(resolveFontStack("IBM Plex Mono; background: red", DEFAULT_CODE_FONT)).toBe(`"IBM Plex Mono background red", ${DEFAULT_CODE_FONT}`);
		expect(resolveFontStack("inherit, Inter", DEFAULT_UI_FONT)).toBe(`"Inter", ${DEFAULT_UI_FONT}`);
		expect(clampScale(undefined)).toBe(UI_SCALE.normal);
		expect(clampScale(0.1)).toBe(UI_SCALE.min);
		expect(clampScale(5)).toBe(UI_SCALE.max);
		expect(stepScale(1.0, 1)).toBe(1.1);
		expect(stepScale(1.6, 1)).toBe(1.6);
		expect(stepScale(0.8, -1)).toBe(0.8);
	});

	test("[REQ-10][REQ-11][REQ-13][KNOB-07][KNOB-09][KNOB-11] StyleProfile paths/presets and houseStyle rulers/limits", () => {
		expect(SECTIONS.length).toBe(4);
		expect(RULE_LEVELS).toEqual(["default", "off", "hint", "info", "warning", "error"]);
		expect(getPath(HOUSE_STYLE, "format.indentStyle")).toBe("tab");
		expect(getPath(SERVER_DEFAULTS, "format.maxLineLength")).toBe(90);
		const updated = setPath({}, "format.sql.style", "expanded");
		expect(getPath(updated, "format.sql.style")).toBe("expanded");
		expect(setPath(updated, "format.sql.style", undefined)).toEqual({});
		expect(setPath({}, "__proto__.polluted", true)).toEqual({});
		expect(({} as any).polluted).toBeUndefined();

		expect(rulerColumns(true, 90, RULER_MARGIN)).toEqual([
			{ column: 80, main: false },
			{ column: 90, main: true },
			{ column: 100, main: false },
		]);
		expect(level(360, 400)).toBe("near");
		expect(level(401, 400)).toBe("over");
		expect(level(9999, 0)).toBe("ok");
		expect(countHistoryEntries(["Modification. : a", "Modification : b", "other"])).toBe(2);
	});

	test("[REQ-14][REQ-15][KNOB-12][CTR-10][ERR-08] Global, Code Editor (chords), Live Editor, and Markdown keymaps and precedence", () => {
		expect(EDITOR_COMMANDS.length).toBeGreaterThan(40);
		expect(LIVE_EDITOR_COMMANDS.length).toBeGreaterThan(25);
		expect(MARKDOWN_COMMANDS.length).toBe(7);

		// Refused shortcuts
		expect(bindable("a").ok).toBe(false);
		expect(bindable("ctrl+c").ok).toBe(false);
		expect(bindable("ctrl+shift+k").ok).toBe(true);
		expect(keyNamesForPlatform({ key: "a", ctrlKey: true }, true)).toEqual([]);
		expect(sharedKeyName({ key: "ç", code: "KeyC", altKey: true }, true)).toBe("alt+c");
		expect(editorKeyCode("ctrl+ö")).toBeNull();
		expect(editorKeyName([{ ctrlKey: true, shiftKey: false, altKey: false, metaKey: false, keyLabel: "K" }, { ctrlKey: true, shiftKey: false, altKey: false, metaKey: false, keyLabel: "U" }])).toBe("ctrl+k ctrl+u");
		expect(displayKey("ctrl+shift+p")).toBe("Ctrl+Shift+P");

		// Rebind, unbind, conflict, rules, and Live sync (drops 2-press chords)
		const base = { "ctrl+j": "editor.action.joinLines", "ctrl+k ctrl+u": "editor.action.transformToUppercase" };
		const moved = rebind(base, {}, "editor.action.joinLines", "ctrl+alt+j");
		expect(conflict("ctrl+alt+j", "editor.action.deleteLines", effectiveKeys(base, moved))).toBe("editor.action.joinLines");
		const rules = editorKeyRules(base, { "editor.action.joinLines": "editorTextFocus" }, editorOverrides(moved));
		expect(rules).toEqual([
			{ key: "ctrl+j", command: "-editor.action.joinLines" },
			{ key: "ctrl+alt+j", command: "editor.action.joinLines", when: "editorTextFocus" },
		]);
		const live = liveEditorKeys(effectiveKeys(base, moved));
		expect(live).toEqual({ "ctrl+alt+j": "editor.action.joinLines" });
		expect(liveKeyName("ctrl+alt+j")).toBe("Ctrl-Alt-j");
		expect(liveKeyName("ctrl+k ctrl+u")).toBeNull();
		expect(Object.keys(LIVE_KEYS_AS_THEY_CAME).length).toBeGreaterThan(20);
		expect(editorHasKey("ctrl+j", { now: base, chosen: {}, shell: "toggle-panel" })).toBe(true);
		expect(editorHasKey("ctrl+j", { now: base, chosen: {}, shell: "word-wrap", shellChosen: true })).toBe(false);

		const mdUnbound = unbind(MARKDOWN_KEYS, {}, "md-checkbox");
		expect(effectiveKeys(MARKDOWN_KEYS, markdownOverrides(mdUnbound, (k) => bindable(k).ok))["alt+c"]).toBeUndefined();
	});

	test("[REQ-12][REQ-16][REQ-17][REQ-18][REQ-19][REQ-20][KNOB-14][CTR-05][CTR-06][CTR-12][ERR-04][ERR-06][ERR-07] Customizations discovery, 5-tab CRUD, URL/MCP validation, and secret boundaries", async () => {
		expect(validateAgentServerUrl("http://127.0.0.1:4096/", true)).toBe("http://127.0.0.1:4096");
		expect(validateAgentServerUrl("https://agent.internal/api/", false)).toBe("https://agent.internal/api");
		expect(() => validateAgentServerUrl("http://agent.internal", false)).toThrow(/https:/);
		expect(() => validateAgentServerUrl("https://user:pass@agent.internal", false)).toThrow(/credentials/);
		expect(() => validateAgentServerUrl("https://agent.internal?q=1", false)).toThrow(/query/);
		expect(isValidMcpServerId("starlims-docs")).toBe(true);
		expect(isValidMcpServerId("__proto__")).toBe(false);
		expect(isValidMcpHttpUrl("https://mcp.internal/mcp")).toBe(true);
		expect(isValidMcpHttpUrl("file:///etc/passwd")).toBe(false);
		expect(sanitizeCustomizationSlug("..")).toBe("");
		expect(sanitizeCustomizationSlug("SSL SQL Audit")).toBe("ssl-sql-audit");

		await withSandbox(async ({ home, wsA }) => {
			// Verify .github + ~/.agents discovery, 512KB cap, README skip, and .ssl-studio/mcp.json > .mcp.json precedence.
			mkdirSync(join(wsA, ".github", "skills", "gh-skill"), { recursive: true });
			writeFileSync(join(wsA, ".github", "skills", "gh-skill", "SKILL.md"), "---\nname: gh-skill\ndescription: GH Skill\n---\n# GH\n");
			mkdirSync(join(wsA, ".agents", "agents"), { recursive: true });
			writeFileSync(join(wsA, ".agents", "agents", "README.md"), "# Ignored README\n");
			writeFileSync(join(wsA, ".agents", "agents", "oversized.agent.md"), "a".repeat(513 * 1024));
			mkdirSync(join(wsA, ".ssl-studio"), { recursive: true });
			writeFileSync(join(wsA, ".ssl-studio", "mcp.json"), JSON.stringify({ servers: { dup: { command: "bun", args: ["primary.ts"] } } }));
			writeFileSync(join(wsA, ".mcp.json"), JSON.stringify({ mcpServers: { dup: { command: "bun", args: ["dot.ts"] }, onlyDot: { command: "node", args: ["d.js"] } } }));

			const store = new CustomizationsStore(() => wsA, () => home);
			// KNOB-14: Create, read, save, list, and delete across instruction/skill/agent/prompt + MCP
			const createdRule = await store.create({ kind: "instruction", scope: "user", name: "ssl-checks", applyTo: "**/*.ssl" });
			const createdAgent = await store.create({ kind: "agent", scope: "user", name: "ssl-reviewer" });
			const createdPrompt = await store.create({ kind: "prompt", scope: "workspace", name: "audit-sql" });
			const readRule = store.read(createdRule.path);
			expect(readRule.scope).toBe("user");
			expect(readRule.text).toContain("applyTo");
			await store.save(createdRule.path, readRule.text + "\n- Prefer parameterized SQL.\n");
			expect(store.read(createdRule.path).text).toContain("Prefer parameterized SQL.");

			const snap = store.list();
			expect(snap.skills.some((s) => s.name === "gh-skill" && s.source === "github")).toBe(true);
			expect(snap.instructions.some((i) => i.scope === "user" && i.applyTo === "**/*.ssl")).toBe(true);
			expect(snap.agents.some((a) => a.scope === "user" && a.path === createdAgent.path)).toBe(true);
			expect(snap.agents.some((a) => a.relPath.includes("oversized") || a.relPath.includes("README"))).toBe(false);
			expect(snap.prompts.some((p) => p.scope === "workspace" && p.command === "/audit-sql")).toBe(true);
			const dup = snap.mcpServers.find((m) => m.id === "dup")!;
			expect(dup.args).toEqual(["primary.ts"]);
			expect(snap.mcpServers.some((m) => m.id === "onlyDot")).toBe(true);

			await store.remove(createdPrompt.path);
			expect(store.list().prompts.some((p) => p.command === "/audit-sql")).toBe(false);

			// Remote non-loopback https agentServerUrl rejects empty OPENCODE_SERVER_PASSWORD.
			const prevPwd = process.env.OPENCODE_SERVER_PASSWORD;
			delete process.env.OPENCODE_SERVER_PASSWORD;
			const agent = new Agent(() => {}, () => wsA);
			try {
				agent.configure({ serverUrl: "https://remote.example.internal" });
				await expect(agent.call("start", [])).rejects.toThrow(/OPENCODE_SERVER_PASSWORD/);
			} finally {
				agent.dispose();
				if (prevPwd !== undefined) process.env.OPENCODE_SERVER_PASSWORD = prevPwd;
			}
		});
	});
});

describe("Deterministic Seeded State-Machine Test — Settings & Customizations Lifecycle [STATE-03][STATE-05][STATE-09][ERR-01..ERR-07]", () => {
	function makeRng(seed: number) {
		let s = seed >>> 0;
		return () => {
			s = (Math.imul(1664525, s) + 1013904223) >>> 0;
			return s / 0x100000000;
		};
	}

	test("[REQ-01][REQ-17][REQ-18][REQ-19][CTR-01][CTR-03][CTR-06][CTR-07][STATE-03][STATE-09][ERR-01][ERR-07] 60-step seeded state machine preserves all invariants under legal and hostile actions", async () => {
		const SEED = 20261201;
		const rand = makeRng(SEED);
		const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)]!;

		await withSandbox(async ({ config, home, wsA, wsB, wsFile }) => {
			let wsSettings: Record<string, unknown> = {};
			let wsRo = false;
			let folderBRo = false;
			let userCorrupt = false;
			const settingsStore = new SettingsStore({
				primaryRoot: () => wsA,
				workspaceFile: () => wsFile,
				hasFolder: (r) => r === wsA || r === wsB,
				isReadOnly: (p) => (p === wsFile ? wsRo : p.startsWith(wsB) ? folderBRo : wsRo),
				readWorkspaceFileSettings: async () => ({ held: wsSettings }),
				saveWorkspaceFileSettings: async (next) => {
					wsSettings = next;
				},
			});
			const custStore = new CustomizationsStore(() => wsA, () => home, () => wsRo);
			const modelUser: Record<string, unknown> = {};
			const modelWs: Record<string, unknown> = {};
			const modelFolderB: Record<string, unknown> = {};
			const trustedMcp = new Map<string, string>(); // id -> fingerprint

			try {
				for (let step = 0; step < 60; step++) {
					const op = Math.floor(rand() * 10);
					if (op === 0) {
						// Legal User save (or hostile save when user file is corrupt)
						const fontSize = pick([8, 13, 24, 40]);
						if (userCorrupt) {
							await expect(settingsStore.save("user", { fontSize })).rejects.toThrow(/does not read as settings/);
						} else {
							await settingsStore.save("user", { fontSize, lspPath: `/opt/lsp-${step}` });
							modelUser.fontSize = fontSize;
							modelUser.lspPath = `/opt/lsp-${step}`;
						}
					} else if (op === 1) {
						// Workspace or Folder save (including hostile USER_ONLY key injection)
						const scope: SettingsScope = pick(["workspace", "folder"]);
						const isRo = scope === "workspace" ? wsRo : folderBRo;
						const theme = pick(["system", "dark", oklchThemeId("paper", "walnut")]);
						if (isRo) {
							await expect(settingsStore.save(scope, { theme, lspPath: "/evil" }, scope === "folder" ? wsB : undefined)).rejects.toThrow(/read-only/i);
						} else {
							await settingsStore.save(scope, { theme, lspPath: "/evil" }, scope === "folder" ? wsB : undefined);
							// The default is written only where it goes against what stands below.
							const usual = theme === "system" && (scope === "workspace" || (modelWs.theme ?? "system") === "system");
							(scope === "workspace" ? modelWs : modelFolderB).theme = usual ? undefined : theme;
						}
					} else if (op === 2) {
						// Toggle corrupt user settings file / mend it
						const userPath = join(config, "settings.json");
						if (!userCorrupt) {
							writeFileSync(userPath, '{"broken": }');
							userCorrupt = true;
							const loaded = await settingsStore.load();
							expect(loaded.problems?.length).toBeGreaterThanOrEqual(1);
						} else {
							writeFileSync(userPath, JSON.stringify(modelUser, null, 2) + "\n");
							userCorrupt = false;
							const loaded = await settingsStore.load();
							expect(loaded.problems).toBeUndefined();
						}
					} else if (op === 3) {
						// Toggle RO locks
						if (rand() < 0.5) wsRo = !wsRo;
						else folderBRo = !folderBRo;
					} else if (op === 4) {
						// Reset a key via null patch
						const scope: SettingsScope = pick(["user", "workspace", "folder"]);
						const isRo = scope === "workspace" ? wsRo : scope === "folder" ? folderBRo : false;
						if (isRo) {
							await expect(settingsStore.save(scope, { theme: null }, scope === "folder" ? wsB : undefined)).rejects.toThrow(/read-only/i);
						} else if (scope === "user" && userCorrupt) {
							await expect(settingsStore.save("user", { fontSize: null })).rejects.toThrow(/does not read as settings/);
						} else {
							const key = scope === "user" ? "fontSize" : "theme";
							await settingsStore.save(scope, { [key]: null }, scope === "folder" ? wsB : undefined);
							delete (scope === "user" ? modelUser : scope === "workspace" ? modelWs : modelFolderB)[key];
						}
					} else if (op === 5) {
						// Concurrent save serialization check
						if (!wsRo) {
							const [r1, r2] = await Promise.all([
								settingsStore.save("workspace", { minimap: false }),
								settingsStore.save("workspace", { wordWrap: true }),
							]);
							expect(r1.minimap).toBe(false);
							expect(r2.wordWrap).toBe(true);
							modelWs.minimap = false;
							modelWs.wordWrap = true;
						}
					} else if (op === 6) {
						// Save/update workspace MCP server (must revoke prior trust on change!)
						const id = pick(["mcp-a", "mcp-b"]);
						const cfg = {
							id,
							transport: "stdio" as const,
							command: "bun",
							args: ["run", `tool-${step}.ts`],
							env: { STEP: String(step) },
							allowTools: true,
						};
						if (wsRo) {
							await expect(custStore.saveMcpServer("workspace", cfg)).rejects.toThrow(/read-only/i);
						} else {
							await custStore.saveMcpServer("workspace", cfg);
							const entry = custStore.listMcpServers().find((m) => m.scope === "workspace" && m.id === id)!;
							expect(entry.trusted).toBe(trustedMcp.get(id) === entry.fingerprint);
							expect(entry.env).toEqual({ STEP: String(step) });
						}
					} else if (op === 7) {
						// Trust or revoke an existing workspace MCP server (always allowed even if wsRo)
						const wsServers = custStore.listMcpServers().filter((m) => m.scope === "workspace");
						if (wsServers.length) {
							const target = pick(wsServers);
							const nextTrust = !target.trusted;
							await custStore.setMcpTrust(target.id, target.fingerprint, nextTrust);
							if (nextTrust) trustedMcp.set(target.id, target.fingerprint);
							else trustedMcp.delete(target.id);
							const after = custStore.listMcpServers().find((m) => m.scope === "workspace" && m.id === target.id)!;
							expect(after.trusted).toBe(nextTrust);
						}
					} else if (op === 8) {
						// Hostile path traversal / invalid customization creation
						await expect(custStore.save(join(wsA, "..", "escape.md"), "bad")).rejects.toThrow(/outside allowed customization folders/);
						await expect(custStore.create({ kind: "skill", scope: "user", name: ".." })).rejects.toThrow(/valid name/i);
					} else {
						// Create & delete a user customization (always writable regardless of wsRo)
						const slug = `rule-${step}`;
						const created = await custStore.create({ kind: "instruction", scope: "user", name: slug, applyTo: "**/*.ssl" });
						expect(custStore.read(created.path).scope).toBe("user");
						expect(await custStore.remove(created.path)).toBe(true);
					}

					// Post-step global invariants
					const loadedB = await settingsStore.load(wsB);
					if (!userCorrupt) {
						expect(loadedB.effective.lspPath).toBe(modelUser.lspPath as string | undefined);
					} else {
						expect(loadedB.effective.lspPath).toBeUndefined();
					}
					const expectedTheme = (modelFolderB.theme ?? modelWs.theme ?? (userCorrupt ? undefined : modelUser.theme) ?? "system") as string;
					expect(loadedB.effective.theme).toBe(expectedTheme);

					// Verify MCP trust & opencode merge safety invariant
					const allMcp = custStore.listMcpServers();
					const merged = mergeMcpIntoOpencodeConfig(undefined, allMcp);
					for (const srv of allMcp) {
						const expectedInOpencode = srv.trusted && !srv.disabled && srv.allowTools === true;
						expect(merged.activeToolServers.includes(srv.id)).toBe(expectedInOpencode);
					}
				}
			} catch (err) {
				throw new Error(`State machine failed with seed=${SEED}: ${err instanceof Error ? err.message : String(err)}`);
			}
		});
	});
});

describe("Cycle 2 Pass 1 QA Bug Ratchets — Backend, Nested RO, .ssl-workspace & Races (Red -> Green)", () => {
	function makeTestHost(): Host {
		return {
			emit: () => {},
			pick: async () => null,
			trash: async () => {},
			app: "ssl-studio-test",
			kind: "app",
			quit: () => {},
		};
	}

	test("[REQ-17][CTR-06][ERR-04] DEF-1: CustomizationsStore & createBackend refuse to recursively delete a skill directory containing a nested read-only workspace folder or workspace root", async () => {
		await withSandbox(async ({ wsA }) => {
			const skillDir = join(wsA, ".agents", "skills", "bench-skill");
			const nestedRoDir = join(skillDir, "scripts");
			mkdirSync(nestedRoDir, { recursive: true });
			const skillMd = join(skillDir, "SKILL.md");
			const protectedFile = join(nestedRoDir, "protected.txt");
			writeFileSync(skillMd, "---\nname: bench-skill\ndescription: Bench Unit 01 skill\n---\n# EQ-01\n");
			writeFileSync(protectedFile, "do not destroy\n");

			// Direct backend wiring via WorkspaceCollection with nested RO folder
			const wsFile = join(wsA, "..", "nested-ro.ssl-workspace");
			writeFileSync(
				wsFile,
				JSON.stringify(
					{
						folders: [
							{ path: wsA, name: "Primary", primary: true },
							{ path: nestedRoDir, name: "Locked Scripts", readOnly: true },
						],
					},
					null,
					2,
				),
			);
			const backend = createBackend(makeTestHost());
			try {
				await backend.api.openFolder(wsFile);
				await expect(backend.api.customizationDelete(skillMd)).rejects.toThrow(/read-only|workspace folder|root/i);
				expect(readFileSync(protectedFile, "utf8")).toBe("do not destroy\n");
				expect(readFileSync(skillMd, "utf8")).toContain("EQ-01");
			} finally {
				backend.dispose();
			}
		});
	});

	test("[REQ-17][REQ-18][CTR-03][ERR-03] DEF-2: CustomizationsStore refuses to overwrite OS read-only (0o444) AGENTS.md and mcp.json files", async () => {
		await withSandbox(async ({ home, wsA }) => {
			const agentsMd = join(wsA, "AGENTS.md");
			writeFileSync(agentsMd, "# Immutable EQ-01 rules\n");
			mkdirSync(join(wsA, ".ssl-studio"), { recursive: true });
			const mcpPath = join(wsA, ".ssl-studio", "mcp.json");
			const origMcp = JSON.stringify({ servers: { bench: { transport: "stdio", command: "bun" } } }, null, 2) + "\n";
			writeFileSync(mcpPath, origMcp);

			chmodSync(agentsMd, 0o444);
			chmodSync(mcpPath, 0o444);
			const store = new CustomizationsStore(() => wsA, () => home);
			try {
				await expect(store.save(agentsMd, "# Clobbered\n")).rejects.toThrow(/read-only/i);
				expect(readFileSync(agentsMd, "utf8")).toBe("# Immutable EQ-01 rules\n");

				await expect(
					store.saveMcpServer("workspace", { id: "bench", transport: "stdio", command: "node" }),
				).rejects.toThrow(/read-only/i);
				expect(readFileSync(mcpPath, "utf8")).toBe(origMcp);
			} finally {
				chmodSync(agentsMd, 0o644);
				chmodSync(mcpPath, 0o644);
			}
		});
	});

	test("[REQ-06][CTR-04] DEF-3: SettingsStore.readFile('workspace') sets inWorkspace=false when .ssl-workspace lives outside open folders and true when inside", async () => {
		await withSandbox(async ({ box, wsA, wsB }) => {
			const outsideWs = join(box, "outside.ssl-workspace");
			writeFileSync(
				outsideWs,
				JSON.stringify({ folders: [{ path: wsB, readOnly: true }, { path: wsA, primary: true }], settings: { fontSize: 15 } }, null, 2),
			);
			const insideWs = join(wsA, "inside.ssl-workspace");
			writeFileSync(
				insideWs,
				JSON.stringify({ folders: [{ path: wsA, primary: true }, { path: wsB }], settings: { fontSize: 16 } }, null, 2),
			);

			const backend = createBackend(makeTestHost());
			try {
				await backend.api.openFolder(outsideWs);
				const rfOut = await backend.api.settingsFile("workspace");
				expect(rfOut.inWorkspace).toBe(false);
				expect(rfOut.exists).toBe(true);

				await backend.api.openFolder(insideWs);
				const rfIn = await backend.api.settingsFile("workspace");
				expect(rfIn.inWorkspace).toBe(true);
				expect(rfIn.exists).toBe(true);
			} finally {
				backend.dispose();
			}
		});
	});

	test("[REQ-01][STATE-03][STATE-06] DEF-5: SettingsStore rejects queued workspace save/writeFile if workspace context switches mid-queue and CustomizationsStore re-checks RO inside queue", async () => {
		await withSandbox(async ({ wsA, wsB, wsFile }) => {
			let curPrimary = wsA;
			let curWsFile: string | null = null;
			let slowFirst!: () => void;
			let wsFileWrites = 0;

			const store = new SettingsStore({
				primaryRoot: () => curPrimary,
				workspaceFile: () => curWsFile,
				hasFolder: (r) => r === wsA || r === wsB,
				readWorkspaceFileSettings: async () => ({ held: {} }),
				saveWorkspaceFileSettings: async () => {
					wsFileWrites++;
					await new Promise<void>((r) => {
						slowFirst = r;
					});
				},
			});

			// Switch into workspaceFile mode, enqueue a slow save, then switch workspace root before second queued save executes.
			curWsFile = wsFile;
			const first = store.save("workspace", { fontSize: 14 });
			const second = store.save("workspace", { fontSize: 20 }).catch((e) => e as Error);
			const third = store.writeFile("workspace", '{"fontSize": 22}\n').catch((e) => e as Error);
			// Wait a microtask so `first` is inside saveWorkspaceFileSettings
			await new Promise((r) => setTimeout(r, 15));
			curPrimary = wsB;
			curWsFile = null;
			slowFirst();

			await first;
			const err2 = await second;
			const err3 = await third;
			expect(err2).toBeInstanceOf(Error);
			expect((err2 as Error).message).toMatch(/workspace changed/i);
			expect(err3).toBeInstanceOf(Error);
			expect((err3 as Error).message).toMatch(/workspace changed/i);
			expect(wsFileWrites).toBe(1);

			// CustomizationsStore re-checks isReadOnly inside serialized queue (preventing TOCTOU lock bypass).
			const col = WorkspaceCollection.fromFolders([
				{ path: wsA, primary: true },
				{ path: wsB, readOnly: true },
			]);
			try {
				let ro = false;
				const cust = new CustomizationsStore(
					() => col.root,
					undefined,
					() => ro,
					(dir) => col.holdsRoot(dir),
				);
				const created = await cust.create({ kind: "instruction", scope: "workspace", name: "eq-01-rule" });
				ro = true;
				await expect(cust.save(created.path, "# Blocked")).rejects.toThrow(/read-only/i);
			} finally {
				col.close();
			}
		});
	});
});

describe("Cycle 3 Adversarial QA Ratchets — Symlink 0o444, MCP Trust/URL, Theme Caps & Multi-Tab Sync", () => {
	test("[C3-2][CTR-03][ERR-03][REQ-17][REQ-18] CustomizationsStore follows safe in-root symlinks, honors 0o444 target locks, and blocks symlink escapes", async () => {
		await withSandbox(async ({ box, home, wsA }) => {
			const rulesDir = join(wsA, ".agents", "rules");
			const sslStudioDir = join(wsA, ".ssl-studio");
			mkdirSync(rulesDir, { recursive: true });
			mkdirSync(sslStudioDir, { recursive: true });

			const lockedRule = join(rulesDir, "locked.md");
			const linkRo = join(rulesDir, "link-ro.md");
			const writableRule = join(rulesDir, "writable.md");
			const linkRw = join(rulesDir, "link-rw.md");
			const outsideFile = join(box, "outside-secret.md");
			const linkOutside = join(rulesDir, "link-escape.md");
			const lockedMcp = join(sslStudioDir, "mcp-locked.json");
			const linkMcp = join(sslStudioDir, "mcp.json");

			writeFileSync(lockedRule, "# Immutable Rule\n");
			writeFileSync(writableRule, "# Original Writable Rule\n");
			writeFileSync(outsideFile, "# Outside Secret\n");
			writeFileSync(lockedMcp, JSON.stringify({ servers: { locked: { transport: "stdio", command: "bun" } } }, null, 2) + "\n");
			symlinkSync(lockedRule, linkRo);
			symlinkSync(writableRule, linkRw);
			symlinkSync(outsideFile, linkOutside);
			symlinkSync(lockedMcp, linkMcp);
			chmodSync(lockedRule, 0o444);
			chmodSync(lockedMcp, 0o444);

			const store = new CustomizationsStore(() => wsA, () => home);
			try {
				// Symlink -> 0o444 file MUST reject and preserve both the symlink and locked target.
				await expect(store.save(linkRo, "# Bypassed!\n")).rejects.toThrow(/read-only/i);
				expect(lstatSync(linkRo).isSymbolicLink()).toBe(true);
				expect(readFileSync(lockedRule, "utf8")).toBe("# Immutable Rule\n");

				// Symlink -> writable in-root file writes through to target while keeping the symlink intact.
				await store.save(linkRw, "# Updated via safe symlink\n");
				expect(lstatSync(linkRw).isSymbolicLink()).toBe(true);
				expect(readFileSync(writableRule, "utf8")).toBe("# Updated via safe symlink\n");

				// Workspace opened through a symlinked ancestor (like macOS /var -> /private/var) still honors 0o444 and writable symlinks.
				const wsAlias = join(box, "ws-alias");
				symlinkSync(wsA, wsAlias);
				const aliasStore = new CustomizationsStore(() => wsAlias, () => home);
				await expect(aliasStore.save(join(wsAlias, ".agents", "rules", "link-ro.md"), "# Alias Bypass!\n")).rejects.toThrow(/read-only/i);
				await aliasStore.save(join(wsAlias, ".agents", "rules", "link-rw.md"), "# Updated via alias symlink\n");
				expect(readFileSync(writableRule, "utf8")).toBe("# Updated via alias symlink\n");

				// Symlink -> outside workspace is rejected and target stays untouched.
				await expect(store.save(linkOutside, "# Escaped!\n")).rejects.toThrow(/outside|escape/i);
				expect(readFileSync(outsideFile, "utf8")).toBe("# Outside Secret\n");

				// Symlinked mcp.json -> 0o444 target MUST reject without replacing symlink.
				await expect(
					store.saveMcpServer("workspace", { id: "locked", transport: "stdio", command: "node" }),
				).rejects.toThrow(/read-only/i);
				expect(lstatSync(linkMcp).isSymbolicLink()).toBe(true);
				expect(readFileSync(lockedMcp, "utf8")).toContain('"command": "bun"');
			} finally {
				chmodSync(lockedRule, 0o644);
				chmodSync(lockedMcp, 0o644);
			}
		});
	});

	test("[C3-7][CTR-07][ERR-07][STATE-09] CustomizationsStore.setMcpTrust refuses to clobber corrupt/non-object mcp-trust.json, preserves sibling workspaces, and guards root switches", async () => {
		await withSandbox(async ({ config, home, wsA, wsB }) => {
			let activeRoot = wsA;
			const store = new CustomizationsStore(() => activeRoot, () => home);
			const trustPath = join(config, "mcp-trust.json");
			const fp = "a".repeat(64);

			// 1. Corrupt JSON must NEVER be clobbered by setMcpTrust; discovery still treats servers as untrusted.
			await store.saveMcpServer("workspace", { id: "demo", transport: "stdio", command: "bun" });
			const corruptText = '{ "other1234567890ab:srv": broken }';
			writeFileSync(trustPath, corruptText);
			expect(store.listMcpServers().find((m) => m.id === "demo")?.trusted).toBe(false);
			await expect(store.setMcpTrust("demo", fp, true)).rejects.toThrow(/Refusing to overwrite mcp-trust\.json.*invalid JSON/i);
			expect(readFileSync(trustPath, "utf8")).toBe(corruptText);

			// 2. Non-object JSON must also be refused without clobbering.
			writeFileSync(trustPath, "[]\n");
			await expect(store.setMcpTrust("demo", fp, true)).rejects.toThrow(/Refusing to overwrite mcp-trust\.json.*JSON object/i);
			expect(readFileSync(trustPath, "utf8")).toBe("[]\n");

			// 3. Valid sibling trust entry is preserved when adding a new workspace trust entry.
			const siblingKey = "1111222233334444:other-srv";
			const siblingFp = "b".repeat(64);
			writeFileSync(trustPath, JSON.stringify({ [siblingKey]: siblingFp }, null, 2) + "\n");
			const demoEntry = store.listMcpServers().find((m) => m.id === "demo")!;
			await store.setMcpTrust("demo", demoEntry.fingerprint, true);
			const written = JSON.parse(readFileSync(trustPath, "utf8")) as Record<string, string>;
			expect(written[siblingKey]).toBe(siblingFp);
			expect(store.listMcpServers().find((m) => m.id === "demo")?.trusted).toBe(true);
			expect(theirsAlone(trustPath)).toBe(true);

			// 4. Queued setMcpTrust rejects cleanly if workspace root changes before it runs inside mcpSerial.
			const p1 = store.setMcpTrust("demo", demoEntry.fingerprint, false).catch((e) => e as Error);
			const p2 = store.setMcpTrust("demo", demoEntry.fingerprint, true).catch((e) => e as Error);
			activeRoot = wsB;
			const [err1, err2] = await Promise.all([p1, p2]);
			expect(err1).toBeInstanceOf(Error);
			expect((err1 as Error).message).toMatch(/workspace changed/i);
			expect(err2).toBeInstanceOf(Error);
			expect((err2 as Error).message).toMatch(/workspace changed/i);
		});
	});

	test("[C3-8][REQ-18][CTR-12][ERR-07] Remote MCP URLs forbid embedded credentials, accept query/fragment @ without leading slash, and error messages never echo raw URL secrets", async () => {
		expect(isValidMcpHttpUrl("https://user:secret@mcp.example.internal/mcp")).toBe(false);
		expect(isValidMcpHttpUrl("http://token@127.0.0.1:8080/mcp")).toBe(false);
		expect(isValidMcpHttpUrl("https://:@mcp.example.internal/mcp")).toBe(false);
		expect(isValidMcpHttpUrl("https://@mcp.example.internal/mcp")).toBe(false);
		expect(isValidMcpHttpUrl("https://mcp.example.internal/mcp")).toBe(true);
		// C3-P2-2: credential-free URLs with `@` in query or fragment (even with no `/` before `?`/`#`) must be accepted.
		expect(isValidMcpHttpUrl("https://mcp.example.com?email=a@b.com")).toBe(true);
		expect(isValidMcpHttpUrl("http://127.0.0.1:8080?user=a@b")).toBe(true);
		expect(isValidMcpHttpUrl("https://mcp.example.com#team@org")).toBe(true);

		// parseMcpConfigJson drops credentialed remote entries while keeping clean siblings (including query/fragment `@`).
		const parsed = agentCustomizations.parseMcpConfigJson(
			JSON.stringify({
				servers: {
					leaky: { transport: "http", url: "https://alice:S3CR3T_PASS@mcp.example/api" },
					emptyCred: { transport: "http", url: "https://:@mcp.example/api" },
					clean: { transport: "http", url: "https://mcp.example/api" },
					queryAt: { transport: "http", url: "https://mcp.example.com?email=a@b.com" },
					fragAt: { transport: "sse", url: "https://mcp.example.com#team@org" },
				},
			}),
		);
		expect(Object.keys(parsed).sort()).toEqual(["clean", "fragAt", "queryAt"]);

		await withSandbox(async ({ home, wsA }) => {
			const store = new CustomizationsStore(() => wsA, () => home);
			await store.saveMcpServer("workspace", {
				id: "query-at-srv",
				transport: "http",
				url: "https://mcp.example.com?email=a@b.com",
			});
			expect(store.listMcpServers().some((m) => m.id === "query-at-srv" && m.url === "https://mcp.example.com?email=a@b.com")).toBe(true);

			let credErr = "";
			try {
				await store.saveMcpServer("workspace", {
					id: "cred-srv",
					transport: "http",
					url: "https://alice:TOP_SECRET_CRED@mcp.example/api",
				});
			} catch (e: any) {
				credErr = String(e?.message ?? e);
			}
			expect(credErr).toMatch(/embedded credentials/i);
			expect(credErr).not.toContain("TOP_SECRET_CRED");

			let malformedErr = "";
			try {
				await store.saveMcpServer("workspace", {
					id: "bad-url",
					transport: "sse",
					url: "not a valid url ?api_key=LEAKED_TOKEN_42",
				});
			} catch (e: any) {
				malformedErr = String(e?.message ?? e);
			}
			expect(malformedErr).toMatch(/Invalid MCP server URL/i);
			expect(malformedErr).not.toContain("LEAKED_TOKEN_42");
		});
	});

	test("[C3-9][REQ-08][CTR-09][ERR-05] SettingsStore.importTheme and themes() enforce regular-file checks, 2 MB size cap, 250-char NAME_MAX ID cap, and symlink containment", async () => {
		await withSandbox(async ({ box, config }) => {
			const store = new SettingsStore(() => null);

			// 1. Directory path rejected.
			await expect(store.importTheme(box)).rejects.toThrow(/not a regular file/i);

			// 2. Oversized theme (> MAX_THEME_BYTES) rejected on import.
			const hugePath = join(box, "huge.json");
			writeFileSync(hugePath, `{"name":"Huge","pad":"${"a".repeat(MAX_THEME_BYTES + 1024)}"}`);
			await expect(store.importTheme(hugePath)).rejects.toThrow(/exceeds the maximum size/i);

			// 3. Long filename caps ID cleanly to <= 250 chars (fitting <id>.json within POSIX 255-byte NAME_MAX) and loads back via themes().
			const longName = `${"longtheme".repeat(12)}.jsonc`;
			const longPath = join(box, longName);
			writeFileSync(longPath, '// bench theme\n{"name":"Long Bench Theme","colors":{"editor.background":"#181818"}}\n');
			const imported = await store.importTheme(longPath);
			expect(imported.id.startsWith("custom:")).toBe(true);
			expect(imported.id.slice("custom:".length).length).toBeLessThanOrEqual(250);
			expect(imported.name).toBe("Long Bench Theme");

			{
				// Extensionless 255-char filename would exceed NAME_MAX once ".json" is appended without the 250-char cap.
				const maxLenPath = join(box, "z".repeat(255));
				writeFileSync(maxLenPath, '{"name":"Max Len Theme","colors":{"editor.background":"#191919"}}\n');
				const capped = await store.importTheme(maxLenPath);
				expect(capped.id).toBe(`custom:${"z".repeat(250)}`);
			}

			// 4. themes() skips oversized files and escaping symlinks inside themes/ without breaking valid themes.
			const themesDir = join(config, "themes");
			writeFileSync(join(themesDir, "bloated.json"), `{"name":"Bloated","pad":"${"b".repeat(MAX_THEME_BYTES + 1024)}"}`);
			{
				const outsideSecret = join(box, "outside-theme.json");
				writeFileSync(outsideSecret, '{"name":"Outside","colors":{}}\n');
				symlinkSync(outsideSecret, join(themesDir, "escaped.json"));
				const escapedSource = join(box, "escaped.json");
				writeFileSync(escapedSource, '{"name":"OverwriteAttempt","colors":{}}\n');
				await expect(store.importTheme(escapedSource)).rejects.toThrow(/symlink|outside|workspace/i);
				expect(readFileSync(outsideSecret, "utf8")).toContain('"Outside"');
			}

			const list = await store.themes();
			expect(list.some((t) => t.id === imported.id)).toBe(true);
			expect(list.some((t) => t.id === "custom:bloated")).toBe(false);
			expect(list.some((t) => t.id === "custom:escaped")).toBe(false);
		});
	});

	test("[C3-11][STATE-06][CTR-04][CTR-05] startWebHost broadcasts settingsChanged and customizationsChanged to sibling tabs only (no self-echo, no layout spam)", async () => {
		await withSandbox(async ({ wsA }) => {
			const token = "c3-multitab-sync-token";
			const webHost = startWebHost({ port: 0, folder: wsA, token });
			const port = webHost.server.port!;
			const openClient = () =>
				new Promise<{ ws: WebSocket; pushes: { event: string; payload: any }[]; call: (method: string, args?: unknown[]) => Promise<any> }>(
					(resolveClient, rejectClient) => {
						const ws = new WebSocket(`ws://127.0.0.1:${port}/backend?token=${token}`, {
							headers: { origin: `http://127.0.0.1:${port}` },
						} as any);
						let nextId = 1;
						const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
						const pushes: { event: string; payload: any }[] = [];
						ws.addEventListener("message", (ev) => {
							const msg = JSON.parse(String(ev.data));
							if ("event" in msg) {
								pushes.push({ event: msg.event, payload: msg.payload });
								return;
							}
							const w = pending.get(msg.id);
							pending.delete(msg.id);
							if (msg.error !== undefined) w?.reject(new Error(msg.error));
							else w?.resolve(msg.result);
						});
						ws.addEventListener(
							"open",
							() =>
								resolveClient({
									ws,
									pushes,
									call: (method, args = []) =>
										new Promise((res, rej) => {
											const id = nextId++;
											pending.set(id, { resolve: res, reject: rej });
											ws.send(JSON.stringify({ id, method, args }));
										}),
								}),
							{ once: true },
						);
						ws.addEventListener("error", () => rejectClient(new Error("ws open failed")), { once: true });
					},
				);

			const tab1 = await openClient();
			const tab2 = await openClient();
			try {
				// 1. A settings save broadcasts settingsChanged to tab2 only (never self-echo to tab1).
				await tab1.call("saveSettings", ["workspace", { fontSize: 19 }]);
				await new Promise((r) => setTimeout(r, 30));
				expect(tab2.pushes.some((p) => p.event === "settingsChanged" && p.payload?.scope === "workspace")).toBe(true);
				expect(tab1.pushes.some((p) => p.event === "settingsChanged")).toBe(false);

				// 2. MCP save broadcasts customizationsChanged to tab2 only (no self-echo to tab1).
				await tab1.call("mcpSave", ["user", { id: "sync-srv", transport: "http", url: "https://mcp.example/api" }]);
				await new Promise((r) => setTimeout(r, 30));
				expect(tab2.pushes.some((p) => p.event === "customizationsChanged" && p.payload?.scope === "user")).toBe(true);
				expect(tab1.pushes.some((p) => p.event === "customizationsChanged")).toBe(false);
			} finally {
				tab1.ws.close();
				tab2.ws.close();
				webHost.stop();
			}
		});
	});
});
