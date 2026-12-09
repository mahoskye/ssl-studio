import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { contrast, TEXT } from "../src/shared/contrast";
import { allOklchThemes } from "../src/shared/oklchTheme";
import { ICON } from "../src/view/icons";
import dark from "../src/view/themes/studio-dark.json";
import light from "../src/view/themes/studio-light.json";

const repoRead = (rel: string) => readFileSync(resolve(import.meta.dir, "..", rel), "utf8").replace(/\r\n/g, "\n");

function parseHex(h: string): [number, number, number] {
	return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}
function toHex(r: number, g: number, b: number): string {
	const c = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
	return `#${c(r)}${c(g)}${c(b)}`;
}
function mixSrgb(fg: string, pct: number, bg: string): string {
	const [r1, g1, b1] = parseHex(fg);
	const [r2, g2, b2] = parseHex(bg);
	const a = pct / 100;
	return toHex(r1 * a + r2 * (1 - a), g1 * a + g2 * (1 - a), b1 * a + b2 * (1 - a));
}

describe("Debugger & Data Source Runner UI — 27-theme WCAG AA contrast & wiring (ADR 0055)", () => {
	test("all Debugger tinted banners, active frames, subtabs, buttons, and DB diff rows pass WCAG AA (>= 4.5:1) across all 27 themes", () => {
		const allThemes = [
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
					sideBg: t.colors["sideBar.background"]!,
					fg: t.colors["sideBar.foreground"]!,
					strongFg: t.colors["tab.activeForeground"]!,
					accent: t.colors["focusBorder"]!,
					buttonBg: t.colors["button.background"]!,
					buttonFg: t.colors["button.foreground"]!,
					warning: t.colors["editorWarning.foreground"]!,
					error: t.colors["editorError.foreground"]!,
					ok: t.colors["testing.iconPassed"]!,
				},
			})),
		];
		expect(allThemes.length).toBe(27);

		for (const { name, s } of allThemes) {
			expect(contrast(s.buttonFg, s.buttonBg), `${name} Run/Debug button`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.accent, 16, s.sideBg)), `${name} active debug subtab / stack frame`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.ok, 12, s.sideBg)), `${name} debug health ok banner`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.error, 12, s.sideBg)), `${name} debug error banner`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.warning, 16, s.sideBg)), `${name} debug breakpoint tag`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.ok, 12, s.bg)), `${name} DB diff inserted row`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.error, 12, s.bg)), `${name} DB diff deleted row`).toBeGreaterThanOrEqual(TEXT);
		}
	});

	test("Codicons are sorted alphabetically and include all debug toolbar glyphs", () => {
		const keys = Object.keys(ICON);
		const sorted = [...keys].sort((a, b) => a.localeCompare(b));
		expect(keys).toEqual(sorted);
		for (const name of [
			"debug-alt",
			"debug-console",
			"debug-continue",
			"debug-pause",
			"debug-restart",
			"debug-step-back",
			"debug-step-into",
			"debug-step-out",
			"debug-step-over",
			"debug-stop",
		] as const) {
			expect(ICON[name]).toBeTruthy();
		}
	});

	test("App, EditorGroup, Settings, StatusBar, state, and commands wire ADR 0055 invariants cleanly", () => {
		const appSrc = repoRead("src/view/App.tsx");
		expect(appSrc).toContain("<DebugPanel />");
		expect(appSrc).toContain("<DebugConsole />");
		expect(appSrc).toContain("<DebugConsoleHeaderActions />");

		const edSrc = repoRead("src/view/editor/EditorGroup.tsx");
		expect(edSrc).toContain("glyphMargin: true");
		expect(edSrc).toContain("useDebugMarks(editor, () => active())");
		expect(edSrc).toContain("!r.preserveFocus");

		const mainSrc = repoRead("src/view/main.tsx");
		expect(mainSrc).toContain("syncDebugWorkspace(canonical(workspace.root), workspace.root);");
		expect(mainSrc).toContain("await restoreTabs();\n\tif (workspace) void hydrateActiveDebugSession();");
		expect(mainSrc).toContain("flushDebugPersistedState(true)");

		const webSrc = repoRead("src/bun/web.ts");
		expect(webSrc).toContain("void backend.api.debugStop().catch(() => {});");

		const dialogsSrc = repoRead("src/view/dialogs.tsx");
		expect(dialogsSrc).toContain('request.secret ? "password" : "text"');
		expect(dialogsSrc).toContain('request.secret ? "new-password" : "off"');

		const marksSrc = repoRead("src/view/editor/debugMarks.ts");
		expect(marksSrc).toContain("export function flushActiveDebugMarks()");
		expect(marksSrc).toContain("editor.onDidChangeModel(");
		expect(marksSrc).toContain("editor.onDidChangeModelLanguage(");
		expect(marksSrc).toContain("editor.onContextMenu(");
		expect(marksSrc).toContain("NeverGrowsWhenTypingAtEdges");
		expect(marksSrc).toContain("e.event.ctrlKey");
		expect(marksSrc).toContain("e.isUndoing || e.isRedoing");
		expect(marksSrc).toContain("escapeMonacoMarkdown(");
		expect(marksSrc).toContain("if (diverged && redrawIfDiverged)");
		expect(marksSrc).toContain("hadFullBufferReplace");
		expect(marksSrc).toContain("const sameModel = editor.getModel() === model;");
		expect(marksSrc).toContain("actualLine ?? trackedLines[i]");
		expect(marksSrc).toContain("editor.getModel() !== model");
		// Solid 2.0.3: clone reactive store proxies inside compute so effectFn never triggers STRICT_READ_UNTRACKED.
		expect(marksSrc).toContain("breakpointsForPath(path).map((b) => ({ ...b }))");
		expect(marksSrc).toContain("const execFrame = frame ? { ...frame } : null;");
		expect(marksSrc).toContain("!doc || doc.model !== model");
		expect(marksSrc).toContain("snapshot(debug).breakpoints.find((b) => canonical(b.path) === canonPath && b.line === line)");
		expect(marksSrc).toContain("registerDebugMarksFlusher(flushActiveDebugMarks);");

		const debugPanelSrc = repoRead("src/view/panels/Debug.tsx");
		expect(debugPanelSrc).toContain('class="panel-body debug-panel"');
		expect(debugPanelSrc).toContain('class="panel-title"');
		expect(debugPanelSrc).toContain("MAX_VAR_DEPTH");
		expect(debugPanelSrc).toContain("props.ancestors.has(v.variablesReference)");
		expect(debugPanelSrc).toContain("keyed={(p) => p.id}");
		expect(debugPanelSrc).toContain("keyed={(bp) => bp.id}");
		expect(debugPanelSrc).toContain("keyed={(pr) => `${pr.name}@${pr.line}`}");
		expect(debugPanelSrc).toContain('<option value="">(Top-level script)</option>');
		expect(debugPanelSrc).toContain("selectedProcedureTopLevelPath");
		expect(debugPanelSrc).toContain("isRunnableNonBinary");
		expect(debugPanelSrc).toContain("autoDebugBackend(targetPath())");
		expect(debugPanelSrc).toContain("isDebugLaunchPending()");
		expect(debugPanelSrc).toContain("flushActiveDebugMarks()");
		expect(debugPanelSrc).toContain('aria-label="Unpin debug target"');
		expect(debugPanelSrc).toContain('aria-label="Forget cached session credentials"');
		expect(debugPanelSrc).toContain("debug-scope-toggle");
		expect(debugPanelSrc).toContain('<div role="tree" aria-label="Debug variables">');
		expect(debugPanelSrc).toContain("Loading…");
		expect(debugPanelSrc).toContain("aria-valuetext=");
		// Solid 2.0.3: createEffect cleanups must be returned directly (never onCleanup() inside effectFn),
		// and reactive reads inside effectFn must either live in compute or use untrack().
		expect(debugPanelSrc).not.toContain("onCleanup(");
		expect(debugPanelSrc).toContain("untrack");
		expect(debugPanelSrc).toContain("const prevRows = untrack(params);");
		expect(debugPanelSrc).toContain("() => [targetPath(), targetKind(), symbolsReady(), procedures(), topLevelParams()] as const,");
		expect(debugPanelSrc).toContain("const revision = isInactivePinnedSsl ? (isOpen ? docEditTick() : state.treeVersion) : 0;");
		expect(debugPanelSrc).toContain("await session.scratchSymbols(res.text)");
		expect(debugPanelSrc).toContain("symbolsReadyPath");
		expect(debugPanelSrc).toContain("isTargetOpenInTabs");
		expect(debugPanelSrc).toContain("if (stale || doc.model.isDisposed()) return;");
		expect(debugPanelSrc).toContain("if (!isSql && !ready && sameKey && hv === lastHydration) return;");
		expect(debugPanelSrc).toContain("getCachedDebugSymbols");
		expect(debugPanelSrc).toContain("closedPinnedSql");
		// Run button must never carry data-autofocus (registry.ts safety invariant).
		expect(debugPanelSrc).not.toMatch(/class="debug-run-btn"[\s\S]{0,80}data-autofocus/);

		const objectsSrc = repoRead("src/view/panels/Objects.tsx");
		expect(objectsSrc).toContain("export { symbols, symbolsReadyPath,");
		expect(objectsSrc).toContain("const doc = canonPath ? documents.get(canonPath) : undefined;");
		expect(objectsSrc).toContain('setSymbolsReadyPath(null);\n\t\t\t\t\t\tsetFailure(');

		const storeSrc = repoRead("src/view/debug/store.ts");
		expect(storeSrc).toContain('if (chosenBackend !== "starlims-http")');
		expect(storeSrc).toContain("await resolveLiveWorkspaceFixtures(preSnap.selectedFixtures)");
		expect(storeSrc).toContain("export function isSqlDataSourcePath(");
		expect(storeSrc).toContain("export async function hydrateActiveDebugSession(");
		expect(storeSrc).toContain("function reconcileSessionSnapshot(");
		expect(storeSrc).toContain("debugStateSeq !== startStateSeq");
		expect(storeSrc).toContain("const finalState = await backend.debugLaunch(req);");
		expect(storeSrc).toContain("reconcileSessionSnapshot(finalState);");
		expect(storeSrc).toContain("reconcileSessionSnapshot(null);");
		expect(storeSrc).toContain("const wasAwaiting = awaitingNewSession;");
		expect(storeSrc).toContain("debugMarksFlusher?.();\n\t\tawait lastBpSyncPromise;");
		expect(storeSrc).toContain("resolveAutoDebugBackend(");
		expect(storeSrc).toContain("knownDataSourceLang");
		expect(storeSrc).toContain("cachedDebugSymbolsByPath");
		expect(storeSrc).toContain("s.selectedProcedurePath = nextSelectedProcPath;");
		expect(storeSrc).toContain("if (hydratingWorkspace) {");
		expect(storeSrc).toContain("if (shouldPersistMerged) void persistWorkspaceDebugState();");
		expect(storeSrc).toContain("startWorkspaceHydration(seq, canonRoot, rawRoot);");
		expect(storeSrc).toContain("bpRemovedDuringHydrate");
		expect(storeSrc).toContain("bpClearedAllDuringHydrate");
		expect(storeSrc).toContain("watchesRemovedDuringHydrate");
		expect(storeSrc).toContain("selectedProcedureTopLevelPath");
		expect(storeSrc).toContain("isDebugSteppingActive()");
		expect(storeSrc).toContain("line !== latest.line");
		expect(storeSrc).toContain("if (snapshot(debug).checkingHealth) return null;");
		expect(storeSrc).toContain("CREDENTIAL_ERROR_RE");
		expect(storeSrc).toContain("if (isStale() || picked !== CONFIRM)");
		expect(storeSrc).toContain("if (isStale() || entered === null || !entered.trim())");
		expect(storeSrc).toContain("void state.settings.debugServerUrl;");
		expect(storeSrc).toContain("if (!activeWorkspaceRaw) return;\n\t\t\tconst next = event.state;");
		expect(storeSrc).toContain("delete next[targetKey];");

		const debugConsoleSrc = repoRead("src/view/panels/DebugConsole.tsx");
		const headerFnEnd = debugConsoleSrc.indexOf("export function DebugConsole()");
		expect(headerFnEnd).toBeGreaterThan(0);
		expect(debugConsoleSrc.slice(0, headerFnEnd)).not.toContain("debug-subtab");
		expect(debugConsoleSrc.slice(headerFnEnd)).toContain('class="debug-subtabs"');
		expect(debugConsoleSrc).toContain('role="tabpanel"');
		expect(debugConsoleSrc).toContain("formatDebugCell(");
		expect(debugConsoleSrc).toContain("if (histIdx() < 0) return;");
		expect(debugConsoleSrc).toContain("data-grid-cell=");
		expect(debugConsoleSrc).toContain("debug.consoleEntries.at(-1)?.id ?? 0");
		// Solid 2.0.3: store proxy properties inside <For each={diff().tables}> must use reactive accessors.
		expect(debugConsoleSrc).toContain("const insTotal = () => tbl.insertedTotal ?? tbl.inserted.length;");
		expect(debugConsoleSrc).toContain("const delTotal = () => tbl.deletedTotal ?? tbl.deleted.length;");
		expect(debugConsoleSrc).toContain("const capped = () => insTotal() > tbl.inserted.length || delTotal() > tbl.deleted.length;");

		const styleSrc = repoRead("src/view/style.css");
		expect(styleSrc).toContain("container: debug-panel / inline-size;");
		expect(styleSrc).toContain("@container debug-panel (max-width: 240px)");
		expect(styleSrc).toContain(".debug-param-name,\n.debug-param-type,\n.debug-param-val {\n\twidth: 100%;");
		expect(styleSrc).toContain(".debug-stack-row.active .debug-stack-loc");
		expect(styleSrc).toContain(".debug-diff-ins td.debug-grid-rn");
		expect(styleSrc).toContain(".debug-repl-input:focus-visible");
		expect(styleSrc).toContain(".debug-run-btn:focus-visible");
		expect(styleSrc).toContain(".debug-grid-table td[data-grid-cell]:hover");
		// C2-D12: dir hints use zero flex-basis (`flex: 1 1 0`) so filenames never suffer subpixel ellipsis clipping.
		expect(styleSrc).toMatch(/\.debug-target-dir\s*\{[^}]*flex:\s*1\s+1\s+0;/);
		expect(styleSrc).toMatch(/\.debug-bp-dir\s*\{[^}]*flex:\s*1\s+1\s+0;/);
		expect(styleSrc).not.toMatch(/\.debug-(?:target|bp)-dir\s*\{[^}]*999\s+auto/);
		// P2-D3: CSS must use valid CSS unicode escapes (`\ea9c`), never JS `\uXXXX` escapes!
		expect(styleSrc).toMatch(/\.monaco-editor \.debug-exec-glyph::after\s*\{[^}]*content:\s*"\\ea9c";/);
		expect(styleSrc).not.toMatch(/content:\s*"[^"]*\\u[0-9a-fA-F]{4}/);

		const workerSrc = repoRead("src/bun/localSqlWorker.ts");
		expect(workerSrc).toContain("await Bun.write(Bun.stdout, payload);");
		expect(workerSrc).toContain('e?.code !== "EPIPE"');

		const settingsSecSrc = repoRead("src/view/settings/DebugSettingsSection.tsx");
		expect(settingsSecSrc).toContain('aria-label="Reset STARLIMS Dev bridge URL"');
		expect(settingsSecSrc).toContain("clearSessionAuthSecret()");
		expect(settingsSecSrc).toContain("onMouseDown={(e) => e.preventDefault()}");
		expect(settingsSecSrc).toContain("if (testingAction() || debug.checkingHealth) return;");

		const settingsSrc = repoRead("src/view/Settings.tsx");
		expect(settingsSrc).toContain("<DebugSettingsSection");
		expect(settingsSrc).toContain("clearSessionAuthSecret()");
		expect(settingsSrc).toContain('return () => window.removeEventListener("keydown", listener, true);');

		const stateSrc = repoRead("src/view/state.ts");
		expect(stateSrc).toContain("syncDebugWorkspace(canonical(workspace.root), workspace.root);");
		expect(stateSrc).toContain("flushDebugPersistedState()");

		const menuSrc = repoRead("src/shared/menuBar.ts");
		expect(menuSrc).toContain('forFolder("Run and Debug", "debug-panel")');
		expect(menuSrc).toContain('forFolder("Debug Console", "debug-console")');

		const regSrc = repoRead("src/view/panels/registry.ts");
		expect(regSrc).toContain("[data-autofocus]:not(:disabled)");

		// Context-aware active-debug stepping shortcuts never override Sublime keys during normal editing (ADR 0034).
		const cmdSrc = repoRead("src/view/commands.ts");
		const keysSrc = repoRead("src/view/keys.ts");
		expect(cmdSrc).toContain("if (isDebugSessionActive() && !targetEl?.closest(\".term-xterm\"))");
		expect(cmdSrc).toContain("Boolean(v) && pressed.includes(k.trim().toLowerCase())");
		expect(cmdSrc).toContain("(inCodeEditor || inLiveTextEarly)");
		expect(cmdSrc).toContain("flushActiveDebugMarks()");
		expect(keysSrc).toContain('"ctrl+f9": "debug-toggle-breakpoint"');
		expect(keysSrc).toContain('"ctrl+shift+f5": "debug-run"');

		// Zero private ssl-cs references anywhere in public ssl-studio debugger code!
		for (const file of [
			"src/shared/debugProtocol.ts",
			"src/bun/debug.ts",
			"src/bun/debugStore.ts",
			"src/bun/localSqlRunner.ts",
			"src/view/debug/store.ts",
			"src/view/panels/Debug.tsx",
			"src/view/panels/DebugConsole.tsx",
			"src/view/settings/DebugSettingsSection.tsx",
		]) {
			const src = repoRead(file);
			expect(src.toLowerCase()).not.toContain("ssl-cs");
			expect(src.toLowerCase()).not.toContain("ssl_runner");
		}
	});
});
