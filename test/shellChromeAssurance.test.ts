// Deterministic black-box shared, backend, contract, pairwise, and seeded
// state-machine assurance tests for Shell Chrome, Menus & Navigation
// (docs/features/shell-chrome-menus-and-navigation.md).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dirs } from "../src/bun/paths";
import { createBackend, VIEW_ANSWERS_WITHIN } from "../src/bun/backend";
import { clearRecent, merge, recent, removeRecent, sameRecentPath, SettingsStore, USER_ONLY_SETTINGS } from "../src/bun/settings";
import {
	createLspRoutes,
	createOutbox,
	HTML_CSP,
	injectTokenMeta,
	isAllowedHost,
	isAllowedOrigin,
	resolveStaticPath,
	tokensMatch,
	type OutboxSocket,
} from "../src/bun/web";
import { fitWindow } from "../src/bun/window";
import {
	clampMenuBarLeftOffset,
	initialMultiSelectIndices,
	normalizeMenuEntries,
	placeAnchoredMenu,
	placeMenu,
	placeSubmenu,
	resolveMultiSelectValues,
	safeQuickPickInitialIndex,
	selectAllVisibleIndices,
	shouldUseQuickPick,
	submenuOrInline,
	toggleMultiSelectIndex,
	type RowMenuEntry,
} from "../src/shared/contextMenu";
import { BOUNDARY, contrast, TEXT } from "../src/shared/contrast";
import {
	applyRecentPathDelete,
	applyRecentPathRename,
	askedByKey,
	boxMenu,
	compactRecentPath,
	EDITOR_CHORD_WAIT,
	EDITING_KEYS_OVER_SHELL,
	FIELD_COMMANDS,
	formatRecentFileItem,
	formatRecentFolderItem,
	letterItem,
	MENU_BAR,
	menuForLetter,
	mergeRecentPath,
	missing,
	MUTATING_EDITOR_ACTIONS,
	MUTATING_MENU_COMMANDS,
	shouldLetEditorHandleKey,
	startsEditorChord,
	stepMenu,
	WORKSPACE_MUTATING_MENU_COMMANDS,
	type BarEntry,
} from "../src/shared/menuBar";
import { createMiddleClickGuard, createMiddleCloseTracker, isExplicitPasteKey } from "../src/shared/middleClickGuard";
import { canGoBack, canGoForward, NO_TRAIL, stepTrail, TRAIL_LENGTH, trailRenamed, trailWithout, visited, type Trail } from "../src/shared/navHistory";
import { allOklchThemes, studioVars } from "../src/shared/oklchTheme";
import { dirName, isInside } from "../src/shared/paths";
import { DEFAULT_SETTINGS } from "../src/shared/protocol";
import { fileTarget, isPlainListJumpKey, lineAsked, parseQuickFacets, prefixFor, QUICK_PREFIXES, readQuick } from "../src/shared/quickPrefix";
import {
	agentIndicator,
	lspIndicator,
	resolveStatusSurface,
	showsDocumentReadOnly,
	sslSizeAlerts,
	type StatusSurfaceInput,
} from "../src/shared/statusBar";
import { landsBefore, movedAcross, othersOf, placed, previewed, rightOf, stepped, used, walkHolds, withPin } from "../src/shared/tabOrder";
import { shouldTerminalAllowShellCommand } from "../src/shared/terminal";
import {
	parseMarkdownViewMode,
	parsePlanViewMode,
	parseTableTextMode,
	resolveMarkdownMode,
	resolvePlanMode,
	resolveTableTextMode,
	shouldUpdateDefaultMode,
} from "../src/shared/viewModes";
import { ICON } from "../src/view/icons";
import { bindable, displayKey, displayKeyForPlatform, effectiveKeys, editorKeyOfBoth, keyNamesForPlatform, MAC_PHYSICAL_CTRL_KEYS, rebind, shellKeysLabel, unbind } from "../src/view/keys";
import {
	ACTIVITY,
	BOTTOM_MIN,
	canFitBothPanels,
	CENTER_MIN,
	crowdedSides,
	dragBottomPanel,
	dragHorizontalPanel,
	EDITOR_MIN_HEIGHT,
	fitPanels,
	formatWindowTitle,
	LEFT_MIN,
	RIGHT_MIN,
	SNAP_RATIO,
	dockedView,
} from "../src/view/layout";
import { UI_SCALE } from "../src/view/uiScale";
import studioDark from "../src/view/themes/studio-dark.json";
import studioLight from "../src/view/themes/studio-light.json";
import { defaultButton, DialogQueue } from "../src/view/dialogQueue";
import {
	formatOutlineActive,
	observeOutlineState,
	outlineKey,
	parseOutlineActive,
	planPaletteKey,
	transitionOutlineAvailability,
	transitionPanelAvailability,
	type OutlineMemory,
} from "../src/view/panels/outlineState";
import { fileTier, filterCommands, matchWords, orderCommands, rankSymbols } from "../src/view/quickRank";

const root = join(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");

const rootTmp = mkdtempSync(join(tmpdir(), "ssl-shell-assurance-"));
afterAll(() => {
	rmSync(rootTmp, { recursive: true, force: true });
});

function withTempState<T>(fn: (env: { box: string; config: string; state: string; wsA: string; wsB: string }) => Promise<T> | T): Promise<T> {
	const prev = { ...dirs };
	const box = mkdtempSync(join(rootTmp, "box-"));
	const config = join(box, "config");
	const state = join(box, "state");
	const wsA = join(box, "ProjectAlpha");
	const wsB = join(box, "ProjectBeta");
	for (const d of [config, state, wsA, wsB]) mkdirSync(d, { recursive: true });
	dirs.config = config;
	dirs.state = state;
	return Promise.resolve()
		.then(() => fn({ box, config, state, wsA, wsB }))
		.finally(() => {
			dirs.config = prev.config;
			dirs.state = prev.state;
		});
}

function makePrng(seed: number) {
	let s = seed >>> 0;
	return () => {
		s = (Math.imul(1664525, s) + 1013904223) >>> 0;
		return s / 0x100000000;
	};
}

const baseSurface: StatusSurfaceInput = {
	centerView: "editors",
	inReview: false,
	path: "/ws/src/DueRule.ssl",
	languageId: "ssl",
	isPlan: false,
	planMode: "chart",
	isMarkdown: false,
	mdMode: "live",
	isTable: false,
	tableText: false,
	groupMode: "text",
};

describe("Phase 2 Bug Ratchets & Confirmed Intent — Shared & Backend", () => {
	test("[REQ-10] B1/Q1: resolveStatusSurface treats settings and customizations as quiet surfaces and suppresses Read-only pill on non-editor views", () => {
		expect(resolveStatusSurface({ ...baseSurface, centerView: "settings" })).toEqual({
			kind: "settings",
			showCursor: false,
			showTextMeta: false,
			showLanguagePicker: false,
			showWordCount: false,
			showSizeWarning: false,
			modeLabel: "Settings",
		});
		expect(resolveStatusSurface({ ...baseSurface, centerView: "customizations" })).toEqual({
			kind: "customizations",
			showCursor: false,
			showTextMeta: false,
			showLanguagePicker: false,
			showWordCount: false,
			showSizeWarning: false,
			modeLabel: "Agent Customizations",
		});
		expect(showsDocumentReadOnly("settings")).toBe(false);
		expect(showsDocumentReadOnly("customizations")).toBe(false);
		expect(showsDocumentReadOnly("graph")).toBe(false);
		expect(showsDocumentReadOnly("welcome")).toBe(false);
		expect(showsDocumentReadOnly("none")).toBe(false);
		expect(showsDocumentReadOnly("text")).toBe(true);
		expect(showsDocumentReadOnly("markdown-live")).toBe(true);
		expect(showsDocumentReadOnly("ssl-blocks")).toBe(true);
		expect(showsDocumentReadOnly("review")).toBe(true);
	});

	test("[REQ-01] Q3: formatWindowTitle updates document.title for Call Graph, Projects, Settings, Customizations, and active editors", () => {
		expect(formatWindowTitle({ centerView: "welcome", workspaceName: null })).toBe("SSL Studio");
		expect(formatWindowTitle({ centerView: "settings", workspaceName: null })).toBe("Settings — SSL Studio");
		expect(formatWindowTitle({ centerView: "customizations", workspaceName: null })).toBe("Agent Customizations — SSL Studio");
		expect(formatWindowTitle({ centerView: "editors", workspaceName: "LabCore", activeFileLabel: "" })).toBe("LabCore — SSL Studio");
		expect(formatWindowTitle({ centerView: "editors", workspaceName: "LabCore", activeFileLabel: "DueRule.ssl [Read-only]" })).toBe("DueRule.ssl [Read-only] — LabCore — SSL Studio");
		expect(formatWindowTitle({ centerView: "graph", workspaceName: "LabCore", activeFileLabel: "DueRule.ssl" })).toBe("Call Graph — LabCore — SSL Studio");
		expect(formatWindowTitle({ centerView: "welcome", workspaceName: "LabCore", activeFileLabel: "DueRule.ssl" })).toBe("Projects — LabCore — SSL Studio");
		expect(formatWindowTitle({ centerView: "settings", workspaceName: "LabCore", activeFileLabel: "DueRule.ssl" })).toBe("Settings — LabCore — SSL Studio");
		expect(formatWindowTitle({ centerView: "customizations", workspaceName: "LabCore", activeFileLabel: "DueRule.ssl" })).toBe("Agent Customizations — LabCore — SSL Studio");
	});

	test("[KNOB-10][ERR-06] B7: recent() deduplicates trailing-slash and platform-case variants, caps at 15, and ignores corrupt recent.json", async () => {
		expect(sameRecentPath("/ws/Alpha", "/ws/Alpha/", "linux")).toBe(true);
		expect(sameRecentPath("/ws/Alpha", "/ws/alpha", "linux")).toBe(false);
		expect(sameRecentPath("/ws/Alpha", "/ws/alpha", "darwin")).toBe(true);
		expect(sameRecentPath("C:\\Work\\Proj", "c:\\work\\proj", "win32")).toBe(true);
		expect(sameRecentPath("", "/ws/Alpha", "linux")).toBe(false);

		await withTempState(async ({ box, state, wsA, wsB }) => {
			writeFileSync(join(state, "recent.json"), "{corrupt-json");
			expect(await recent()).toEqual([]);

			await clearRecent();
			await recent(wsA);
			await recent(wsB);
			const deduped = await recent(`${wsA}/`);
			expect(deduped).toEqual([wsA, wsB]);
			expect(await removeRecent(`${wsA}/`)).toEqual([wsB]);

			// Cap at MAX_RECENT_WORKSPACES (15)
			await clearRecent();
			for (let i = 0; i < 18; i++) {
				const d = join(box, `ws-${i}`);
				mkdirSync(d, { recursive: true });
				await recent(d);
			}
			const capped = await recent();
			expect(capped.length).toBe(15);
			expect(capped[0]).toBe(join(box, "ws-17"));
		});
	});

	test("[CTR-07] B5: every shell chrome file routes Codicons through ICON with zero raw \\ue... PUA escapes", () => {
		const shellFiles = [
			"src/view/App.tsx",
			"src/view/StatusBar.tsx",
			"src/view/panels/registry.ts",
			"src/view/MenuBar.tsx",
			"src/view/QuickPick.tsx",
			"src/view/Welcome.tsx",
			"src/view/Start.tsx",
			"src/view/dialogs.tsx",
			"src/view/modal.tsx",
			"src/view/Menu.tsx",
			"src/view/editor/CenterTabStrip.tsx",
		];
		const offenders: string[] = [];
		for (const rel of shellFiles) {
			readSrc(rel)
				.split("\n")
				.forEach((line, i) => {
					if (/\\ue[0-9a-fA-F]{3}/.test(line) && !/\\ue000-\\uf8ff/.test(line)) {
						offenders.push(`${rel}:${i + 1}`);
					}
				});
		}
		expect(offenders).toEqual([]);
		for (const name of ["files", "library", "menu", "pulse", "source-control", "symbol-color", "type-hierarchy", "git-branch", "gear"] as const) {
			expect(ICON[name].codePointAt(0)).toBeGreaterThanOrEqual(0xea00);
		}
	});
});

describe("Layout, SplitView, Crowding & Per-Mode Memory Contracts", () => {
	test("[REQ-02][KNOB-02][STATE-03][STATE-05][ERR-08] SplitView minimums, drag snapping, crowdedSides, and non-finite guards", () => {
		expect(CENTER_MIN).toBe(220);
		expect(LEFT_MIN).toBe(170);
		expect(RIGHT_MIN).toBe(170);
		expect(BOTTOM_MIN).toBe(80);
		expect(EDITOR_MIN_HEIGHT).toBe(80);
		expect(SNAP_RATIO).toBe(0.5);
		expect(ACTIVITY).toBe(44);

		// Narrow-hosted threshold is driven dynamically by canFitBothPanels:
		// default chrome (splitter=0) -> 604/603; App.tsx narrow chrome (splitter=4, gap=0) -> 612/611
		expect(canFitBothPanels(604)).toBe(true);
		expect(canFitBothPanels(603)).toBe(false);
		expect(canFitBothPanels(612, { activity: ACTIVITY, gap: 0, splitter: 4 })).toBe(true);
		expect(canFitBothPanels(611, { activity: ACTIVITY, gap: 0, splitter: 4 })).toBe(false);
		expect(canFitBothPanels(720, { activity: ACTIVITY, gap: 0, splitter: 4 })).toBe(true);
		expect(canFitBothPanels(580, { activity: ACTIVITY, gap: 0, splitter: 4 })).toBe(false);

		// Wide 3-pane fits both
		const wide = fitPanels(1440, 260, 360);
		expect(wide).toEqual({ left: 260, right: 360 });
		expect(crowdedSides({ left: true, right: true }, wide)).toEqual({ left: false, right: false });

		// Crowded viewport drops right first, then left when < CENTER_MIN
		const dropRight = fitPanels(460, 180, 240);
		expect(dropRight.left).toBeGreaterThanOrEqual(LEFT_MIN);
		expect(dropRight.right).toBe(0);
		expect(crowdedSides({ left: true, right: true }, dropRight)).toEqual({ left: false, right: true });

		const dropBoth = fitPanels(320, 260, 360);
		expect(dropBoth).toEqual({ left: 0, right: 0 });
		expect(crowdedSides({ left: true, right: true }, dropBoth)).toEqual({ left: true, right: true });

		// Non-finite inputs clamp cleanly without NaN propagation
		expect(fitPanels(Number.NaN, 260, 360)).toEqual({ left: 0, right: 0 });
		expect(fitPanels(1200, Number.NaN, Number.POSITIVE_INFINITY)).toEqual({ left: 0, right: 0 });

		// Horizontal 50% snap-hide on pointer drag, never snap-hide on keyboard step
		expect(dragHorizontalPanel("left", 260, 0, 1000, -200, true).collapsed).toBe(true);
		const stepRes = dragHorizontalPanel("left", 260, 0, 1000, -200, false);
		expect(stepRes.collapsed).toBe(false);
		expect(stepRes.left).toBe(LEFT_MIN);

		// Bottom drag snap-hide (positive delta shrinks bottom panel) & maximize (negative delta grows)
		expect(dragBottomPanel(200, 600, 1, 170, true, false).collapsed).toBe(true);
		expect(dragBottomPanel(200, 600, 1, -380, true, false).maximized).toBe(true);
		expect(dragBottomPanel(599, 600, 1, 16, false, true).maximized).toBe(false);
	});

	test("[REQ-03][KNOB-03][KNOB-06][STATE-06][ERR-06] dockedView and outlineState preserve user panels & parse stored memory safely", () => {
		expect(dockedView("git", ["explorer", "git"])).toBe("git");
		expect(dockedView("agent", ["explorer", "git"])).toBe("explorer");
		expect(dockedView("agent", [])).toBeNull();

		expect(outlineKey("/ws/a")).toBe("outline.active:/ws/a");
		expect(planPaletteKey("/ws/a")).toBe("plan.palette.active:/ws/a");
		expect(parseOutlineActive(null)).toBe(true);
		expect(parseOutlineActive("on")).toBe(true);
		expect(parseOutlineActive("off")).toBe(false);
		expect(parseOutlineActive("corrupt")).toBe(true);
		expect(formatOutlineActive(true)).toBe("on");
		expect(formatOutlineActive(false)).toBe("off");

		// Auto-opens objects when context enters and restores previous right-side panel on exit; respects active=false
		const valid = () => true;
		const enter = transitionOutlineAvailability(true, { open: true, view: "agent" }, { active: true, before: null }, "agent", valid, false);
		expect(enter.apply).toEqual({ open: true, view: "objects" });
		const leave = transitionOutlineAvailability(false, { open: true, view: "objects" }, enter.memory, "agent", valid, false);
		expect(leave.apply).toEqual({ open: true, view: "agent" });
		const suppressed = transitionOutlineAvailability(true, { open: true, view: "agent" }, { active: false, before: null }, "agent", valid, false);
		expect(suppressed.apply).toBeNull();
	});

	test("[KNOB-07][ERR-06] viewModes parses stored modes cleanly and falls back to defaults on corrupt localStorage values", () => {
		expect(parseMarkdownViewMode("source")).toBe("source");
		expect(parseMarkdownViewMode("live")).toBe("live");
		expect(parseMarkdownViewMode("read")).toBe("read");
		expect(parseMarkdownViewMode("bogus")).toBeNull();
		expect(parsePlanViewMode("chart")).toBe("chart");
		expect(parsePlanViewMode("text")).toBe("text");
		expect(parsePlanViewMode("source")).toBe("source");
		expect(parsePlanViewMode("nope")).toBeNull();
		expect(parseTableTextMode("true")).toBe(true);
		expect(parseTableTextMode("false")).toBe(false);
		expect(parseTableTextMode("maybe")).toBeNull();

		expect(resolveMarkdownMode(undefined, null, true)).toBe("live");
		expect(resolveMarkdownMode("source", "read", true)).toBe("source");
		expect(resolvePlanMode(undefined, "text")).toBe("text");
		expect(resolveTableTextMode(undefined, true)).toBe(true);
		expect(shouldUpdateDefaultMode(0, 1)).toBe(true);
		expect(shouldUpdateDefaultMode(1, 2)).toBe(false);
	});
});

describe("MenuBar, ContextMenu, QuickPick, DialogQueue & StatusBar Contracts", () => {
	test("[REQ-05][REQ-06][CTR-01][KNOB-05][ERR-01] 7-menu bar catalog, <=17 top rows, disabled-with-reason, Open Recent, and FIELD_COMMANDS", () => {
		expect(MENU_BAR.map((m) => m.name)).toEqual(["File", "Edit", "Selection", "View", "Go", "Run", "Help"]);
		expect(MENU_BAR.map((m) => m.letter)).toEqual(["f", "e", "s", "v", "g", "r", "h"]);
		for (const menu of MENU_BAR) {
			const actionableCount = menu.entries.filter((e) => e !== "separator").length;
			expect(actionableCount).toBeLessThanOrEqual(17);
			expect(menuForLetter(menu.letter)).toBe(MENU_BAR.indexOf(menu));
		}
		expect(stepMenu(0, -1)).toBe(6);
		expect(stepMenu(6, 1)).toBe(0);
		expect(letterItem(MENU_BAR[0]!.entries.map((e) => (e === "separator" ? null : e.label)), "s", -1)).toBeGreaterThanOrEqual(0);

		// Missing prereq returns explicit reason (ERR-01)
		const fileEntry: BarEntry = { label: "Save", command: "save", needs: "file" };
		expect(missing(fileEntry, { folder: false, file: false, text: false })).toBe("Open a file first");
		expect(missing({ label: "Find", command: "find", needs: "text" }, { folder: true, file: true, text: false })).toContain("text");
		expect(missing(fileEntry, { folder: true, file: true, text: true })).toBe("");

		// Text-box menu items & keyboard-vs-pointer menu detection
		expect(FIELD_COMMANDS["editor.action.clipboardCopyAction"]).toBe("copy");
		expect(boxMenu({ selected: true, editable: true, filled: true, canPaste: true })).toEqual(["cut", "copy", "paste", "selectAll"]);
		expect(boxMenu({ selected: false, editable: false, filled: false, canPaste: false })).toEqual([]);
		expect(askedByKey(1000, 900, 1100)).toBe(true);
		expect(askedByKey(1000, 1050, 1100)).toBe(false);

		// Open Recent pure formatting & MRU updates
		expect(mergeRecentPath(["/a", "/b"], "/b", 6)).toEqual(["/b", "/a"]);
		expect(applyRecentPathRename(["/ws/a.ssl"], (p) => (p === "/ws/a.ssl" ? "/ws/b.ssl" : p))).toEqual(["/ws/b.ssl"]);
		expect(applyRecentPathDelete(["/ws/a.ssl", "/ws/b.ssl"], (p) => p === "/ws/a.ssl")).toEqual(["/ws/b.ssl"]);
		expect(compactRecentPath("/a/b/c/d/e/f.ssl")).toContain("f.ssl");
		expect(formatRecentFolderItem("/ws/LabCore").label).toBe("LabCore");
		expect(formatRecentFileItem("/ws/src/Due.ssl", "/ws").label).toBe("Due.ssl");
	});

	test("[REQ-07][CTR-02] Viewport clamping/flipping for menus, submenus, anchored popovers, and MenuBar root dropdowns", () => {
		const vp = { width: 800, height: 600 };
		// Near bottom-right corner flips up and left inside viewport
		const placedCtx = placeMenu({ x: 780, y: 580 }, { width: 200, height: 220 }, vp);
		expect(placedCtx.left).toBeGreaterThanOrEqual(8);
		expect(placedCtx.left + 200).toBeLessThanOrEqual(vp.width - 8);
		expect(placedCtx.top).toBeGreaterThanOrEqual(8);
		expect(placedCtx.top + 220).toBeLessThanOrEqual(vp.height - 8);

		// Submenu flips left when parent sits near right edge
		const sub = placeSubmenu({ left: 620, right: 790, top: 450, bottom: 480 }, { width: 200, height: 240 }, vp);
		expect(sub.left).toBeLessThan(620);
		expect(sub.top + 240).toBeLessThanOrEqual(vp.height - 8);

		// Anchored popover flips above anchor when near bottom (StatusBar menus)
		const anchored = placeAnchoredMenu({ left: 700, right: 780, top: 570, bottom: 595 }, { width: 220, height: 180 }, vp);
		expect(anchored.top).toBeLessThan(570);
		expect(anchored.left + 220).toBeLessThanOrEqual(vp.width - 8);

		// Root MenuBar dropdown clamps left when overflowing right viewport edge
		expect(clampMenuBarLeftOffset(650, 220, 800)).toBeLessThan(0);
		expect(clampMenuBarLeftOffset(100, 220, 800)).toBe(0);

		// Menu normalization strips stray/leading/trailing/double separators & unwraps 1-item submenu
		const raw: RowMenuEntry[] = ["separator", "Open", "separator", "separator", ...submenuOrInline("More", ["Only"]), "separator"];
		expect(normalizeMenuEntries(raw)).toEqual([
			{ kind: "item", label: "Open", value: "Open" },
			"separator",
			{ kind: "item", label: "Only", value: "Only" },
		]);
	});

	test("[REQ-08][KNOB-08] QuickPick prefixes, facets, #heading, :line:col, fileTier, and ADR 0047 loose initial ranking", () => {
		expect(QUICK_PREFIXES.map((p) => p.prefix)).toEqual([">", "@", "#", ":", "?"]);
		// Defect #7: plain Home/End jump list; Shift/Ctrl/Alt/Meta+Home/End stay with input text selection
		expect(isPlainListJumpKey({ key: "Home" })).toBe("Home");
		expect(isPlainListJumpKey({ key: "End" })).toBe("End");
		expect(isPlainListJumpKey({ key: "Home", shiftKey: true })).toBeNull();
		expect(isPlainListJumpKey({ key: "End", shiftKey: true })).toBeNull();
		expect(isPlainListJumpKey({ key: "Home", ctrlKey: true })).toBeNull();
		expect(isPlainListJumpKey({ key: "End", metaKey: true })).toBeNull();
		expect(isPlainListJumpKey({ key: "Home", altKey: true })).toBeNull();
		expect(prefixFor("files")).toBe("");
		expect(prefixFor("commands")).toBe(">");
		expect(readQuick(">save")).toEqual({ mode: "commands", query: "save" });
		expect(readQuick("@Proc")).toEqual({ mode: "outline", query: "Proc" });
		expect(readQuick("#awd")).toEqual({ mode: "symbols", query: "awd" });
		expect(readQuick(":42:7")).toEqual({ mode: "line", query: "42:7" });
		expect(readQuick("?")).toEqual({ mode: "help", query: "" });
		expect(readQuick("DueRule.ssl")).toEqual({ mode: "files", query: "DueRule.ssl" });

		expect(parseQuickFacets("tag:urgent status:draft type:spec DueRule")).toEqual({
			tags: ["urgent"],
			statuses: ["draft"],
			types: ["spec"],
			text: "DueRule",
		});
		expect(fileTarget("SPEC.md#Acceptance")).toEqual({ file: "SPEC.md", heading: "Acceptance", at: null });
		expect(fileTarget("Due.ssl:15:3")).toEqual({ file: "Due.ssl", heading: null, at: { line: 15, column: 3 } });
		expect(lineAsked("25:4", 100)).toEqual({ line: 25, column: 4 });
		expect(lineAsked("999", 50)).toEqual({ line: 50, column: 1 });

		// Initials match (ADR 0047): "awd" finds AddWorkingDays
		const ranked = rankSymbols("awd", [{ name: "CalcTotal" }, { name: "AddWorkingDays" }, { name: "AlwaysWaitDaily" }]);
		expect(ranked.map((s) => s.name)).toContain("AddWorkingDays");
		expect(fileTier("due", "src/DueRule.ssl")).not.toBeNull();
		expect(matchWords("save all", "Save All Files")).toBeGreaterThan(0);

		const ordered = orderCommands([{ id: "b", label: "Beta" }, { id: "a", label: "Alpha" }], ["b"]);
		expect(ordered.list.map((c) => c.id)).toEqual(["b", "a"]);
		expect(ordered.recent).toBe(1);
		expect(filterCommands("alp", ordered.list).map((c) => c.id)).toEqual(["a"]);
	});

	test("[REQ-09][CTR-05] DialogQueue FIFO serialization, ChooseQuickPick thresholds, multi-select helpers, and ADR 0009 danger safety", async () => {
		expect(shouldUseQuickPick(["Save", "Discard"], undefined, "Discard")).toBe(false);
		expect(shouldUseQuickPick(["A", "B", "C", "D"], undefined, undefined)).toBe(true);
		expect(shouldUseQuickPick(["A", "B"], { A: "First", B: "Second" }, undefined)).toBe(true);
		expect(shouldUseQuickPick(["A", "B"], { A: "First", B: "Second" }, "B")).toBe(false);
		expect(shouldUseQuickPick(["A".repeat(35), "Short"], undefined, undefined)).toBe(true);

		// ADR 0009: danger button is NEVER default, and ChooseQuickPick never pre-selects danger
		expect(defaultButton({ buttons: ["Delete"], danger: "Delete" })).toBeNull();
		expect(defaultButton({ buttons: ["Delete", "Keep"], danger: "Delete" })).toBeNull();
		expect(defaultButton({ buttons: ["Keep", "Delete"], danger: "Delete" })).toBe("Keep");
		expect(safeQuickPickInitialIndex(["Delete", "Keep"], "Delete")).toBe(1);
		expect(safeQuickPickInitialIndex(["Delete"], "Delete")).toBe(-1);

		// Multi-select helpers
		const init = initialMultiSelectIndices([{ value: "a", checked: true }, { value: "b" }]);
		expect([...init]).toEqual([0]);
		const toggled = toggleMultiSelectIndex(init, 1);
		expect(resolveMultiSelectValues([{ value: "a" }, { value: "b" }], toggled)).toEqual(["a", "b"]);
		expect([...selectAllVisibleIndices(new Set(), [0, 1])]).toEqual([0, 1]);

		// FIFO serialization across heterogeneous overlay types
		const q = DialogQueue.unified(() => {});
		const p1 = q.choose("First", ["OK"]);
		const p2 = q.quickPick({ title: "Second", items: [{ label: "X", value: "x" }] });
		expect(q.active?.kind).toBe("dialog");
		q.finishOverlay(q.active!, { button: "OK", value: "" });
		expect(await p1).toBe("OK");
		expect(q.active?.kind).toBe("pick");
		q.finishOverlay(q.active!, "x");
		expect(await p2).toBe("x");
		expect(q.active).toBeNull();
	});

	test("[REQ-10] StatusBar service indicators & SSL size limit alerts", () => {
		expect(lspIndicator({ state: "running" }, { ok: true }, true, true).tone).toBe("ok");
		expect(lspIndicator({ state: "stopped" }, { ok: false, message: "missing" }, true, false).tone).toBe("error");
		expect(agentIndicator({ state: "ready" }, { ok: true }).tone).toBe("ok");
		expect(agentIndicator({ state: "off" }, { ok: false }).tone).toBe("warn");

		const near = sslSizeAlerts({ bytes: 900, codeLines: 380, historyEntries: 1 }, { bytes: 1000, codeLines: 400, historyEntries: 5 });
		expect(near.alerts.some((a) => a.severity === "near")).toBe(true);
		const over = sslSizeAlerts({ bytes: 1200, codeLines: 450, historyEntries: 1 }, { bytes: 1000, codeLines: 400, historyEntries: 5 });
		expect(over.alerts.some((a) => a.severity === "over")).toBe(true);
	});

	test("[REQ-11][REQ-12][CTR-10] NavHistory 50-stop cap & 10-line coalescing boundaries, MiddleClickGuard 250ms paste block, and tabOrder pinned-left invariants", () => {
		let t: Trail = NO_TRAIL;
		t = visited(t, { path: "/w/a.ssl", line: 10, column: 1, view: "editors@text|" });
		// Delta <= 9 lines (FAR=10) coalesces into the same stop
		t = visited(t, { path: "/w/a.ssl", line: 19, column: 1, view: "editors@text|" });
		expect(t.places.length).toBe(1);
		// Delta >= 10 lines (19 -> 29) appends a distinct stop
		t = visited(t, { path: "/w/a.ssl", line: 29, column: 1, view: "editors@text|" });
		expect(t.places.length).toBe(2);
		expect(canGoBack(t)).toBe(true);
		expect(canGoForward(t)).toBe(false);
		const back = stepTrail(t, -1)!;
		expect(back.place.line).toBe(19);
		expect(canGoForward(back.trail)).toBe(true);
		// Explicit non-tautological cap assertion: TRAIL_LENGTH === 50
		expect(TRAIL_LENGTH).toBe(50);
		let longTrail: Trail = NO_TRAIL;
		for (let i = 1; i <= 75; i++) {
			longTrail = visited(longTrail, { path: `/w/f${i}.ssl`, line: 1, column: 1 });
		}
		expect(longTrail.places.length).toBe(50);

		// MiddleClickGuard blocks X11 paste within 250ms unless explicit Ctrl+V
		const guard = createMiddleClickGuard(250);
		guard.noteMiddleMouse(1000);
		expect(guard.shouldBlockPaste(1050)).toBe(true);
		expect(isExplicitPasteKey({ key: "v", ctrlKey: true, metaKey: false, shiftKey: false, altKey: false })).toBe(true);
		guard.noteExplicitPaste();
		expect(guard.shouldBlockPaste(1060)).toBe(false);
		guard.noteMiddleMouse(2000);
		expect(guard.shouldBlockPaste(2300)).toBe(false);

		const closer = createMiddleCloseTracker();
		let closed = 0;
		closer.press("a.ssl");
		closer.release("a.ssl", () => closed++);
		closer.auxClick("a.ssl", () => closed++);
		expect(closed).toBe(1);

		// Tab order pinned-left invariant, preview reuse, MRU walkHolds
		let tabs = placed(["/w/a.ssl", "/w/b.ssl"], [], "/w/b.ssl", "/w/a.ssl");
		expect(tabs).toEqual(["/w/b.ssl", "/w/a.ssl"]);
		const pinned = withPin(tabs, [], "/w/a.ssl", true);
		expect(pinned.tabs[0]).toBe("/w/a.ssl");
		expect(pinned.pinned).toEqual(["/w/a.ssl"]);
		expect(othersOf(pinned.tabs, pinned.pinned, "/w/a.ssl")).toEqual(["/w/b.ssl"]);
		expect(rightOf(pinned.tabs, pinned.pinned, "/w/a.ssl")).toEqual(["/w/b.ssl"]);
		expect(landsBefore(pinned.tabs, pinned.pinned, "/w/b.ssl", "/w/a.ssl")).toBeNull();
		const prevRes = previewed(["/w/a.ssl", "/w/p.ssl"], [], "/w/p.ssl", "/w/q.ssl");
		expect(prevRes.tabs).toEqual(["/w/a.ssl", "/w/q.ssl"]);
		expect(prevRes.replaced).toBe("/w/p.ssl");
		const moved = movedAcross(
			[
				{ tabs: ["/w/a.ssl", "/w/b.ssl"], pinned: [], active: "/w/a.ssl", preview: null },
				{ tabs: ["/w/c.ssl"], pinned: [], active: "/w/c.ssl", preview: null },
			],
			"/w/a.ssl",
			0,
			1,
			null,
		);
		expect(moved.groups[0]?.tabs).toEqual(["/w/b.ssl"]);
		expect(moved.groups[1]?.tabs).toContain("/w/a.ssl");
		expect(walkHolds(["a", "b"], 0, ["a", "b", "c"], "a")).toBe(true);
		expect(walkHolds(["a", "b"], 0, ["a", "b", "c"], "b")).toBe(false);
		expect(stepped(["a", "b", "c"], 0, 1)).toEqual({ path: "b", at: 1 });
		expect(used(["a", "b"], "b")).toEqual(["b", "a"]);
	});

	test("[REQ-13][KNOB-09][CTR-06] Shortcut precedence, Sublime editing keys, 5s chord wait, Terminal escape, and USER_ONLY_SETTINGS", async () => {
		expect(EDITOR_CHORD_WAIT).toBe(5000);
		expect(EDITING_KEYS_OVER_SHELL.length).toBeGreaterThan(0);
		const firstOwn = EDITING_KEYS_OVER_SHELL[0]!;
		expect(shouldLetEditorHandleKey({ id: firstOwn.command, pressed: [firstOwn.key], inTable: false, inLiveMarkdown: false, inCodeEditor: true, mac: false })).toBe(true);
		expect(startsEditorChord(["ctrl+k"], false)).toBe(true);
		expect(shouldTerminalAllowShellCommand("command-palette")).toBe(true);
		expect(shouldTerminalAllowShellCommand("close")).toBe(false);

		expect(keyNamesForPlatform({ key: "p", code: "KeyP", ctrlKey: false, metaKey: true, shiftKey: true, altKey: false }, true)).toContain("ctrl+shift+p");
		expect(displayKey("ctrl+shift+p")).toMatch(/Shift\+P$/);
		expect(bindable("ctrl+s").ok).toBe(true);
		expect(bindable("a").ok).toBe(false);
		const defaults = { "ctrl+p": "quick-open" };
		const eff = effectiveKeys(defaults, rebind(defaults, {}, "quick-open", "ctrl+o"));
		expect(eff["ctrl+o"]).toBe("quick-open");
		expect(effectiveKeys(defaults, unbind(defaults, {}, "quick-open"))["ctrl+p"]).toBeUndefined();

		// Workspace settings MUST NOT override user shell `keys` (USER_ONLY_SETTINGS)
		expect(USER_ONLY_SETTINGS.has("keys")).toBe(true);
		await withTempState(async ({ config, wsA }) => {
			mkdirSync(join(wsA, ".ssl-studio"), { recursive: true });
			writeFileSync(join(wsA, ".ssl-studio", "settings.json"), JSON.stringify({ keys: { "ctrl+s": "close" }, layout: { left: false } }));
			writeFileSync(join(config, "settings.json"), JSON.stringify({ menuBar: false }));
			const store = new SettingsStore(() => wsA);
			const loaded = await store.load();
			expect(loaded.effective.keys).toEqual({});
			expect(loaded.effective.menuBar).toBe(false);
			expect(loaded.effective.layout.left).toBe(false);
		});
		expect(merge(DEFAULT_SETTINGS, { layout: { leftWidth: 300 } as any }).layout.leftWidth).toBe(300);
	});

	test("[REQ-13] on a Mac a press with Ctrl and Cmd held together is the editor's or the system's, never the window's", () => {
		const both = { ctrlKey: true, metaKey: true };
		for (const [key, code, name] of [["g", "KeyG", "g"], ["ArrowUp", "ArrowUp", "arrowup"], ["4", "Digit4", "4"], ["F7", "F7", "f7"], ["-", "Minus", "-"], ["Enter", "Enter", "enter"], [" ", "Space", "space"]] as const)
			for (const held of [{}, { shiftKey: true }, { altKey: true }, { altKey: true, shiftKey: true }]) {
				const press = { key, code, ...both, ...held };
				const by = `${"altKey" in held ? "alt+" : ""}${"shiftKey" in held ? "shift+" : ""}${name}`;
				// The window has none of them. By name it is one for the editor alone, as the editor names its own.
				expect([by, keyNamesForPlatform(press, true), editorKeyOfBoth(press, true)]).toEqual([by, [], `cmd+ctrl+${by}`]);
				expect([by, editorKeyOfBoth(press, false), editorKeyOfBoth({ ...press, metaKey: false }, true), editorKeyOfBoth({ ...press, ctrlKey: false }, true)]).toEqual([by, undefined, undefined, undefined]);
			}
		expect(keyNamesForPlatform({ key: "g", code: "KeyG", metaKey: true }, true)).toEqual(["cmd+g"]);
		expect(keyNamesForPlatform({ key: "g", code: "KeyG", ctrlKey: true }, true)).toEqual(["ctrl+g"]);
		expect(keyNamesForPlatform({ key: "f", code: "KeyF", ctrlKey: true }, true)).toEqual([]);
		// Elsewhere the Windows key held beside Ctrl changes nothing.
		expect(keyNamesForPlatform({ key: "g", code: "KeyG", ctrlKey: true, metaKey: true }, false)).toEqual(["ctrl+g"]);
	});
});

describe("Desktop Window, Browser Host Security, Z-Index & 27-Theme Contrast Contracts", () => {
	test("[REQ-17][CTR-11][ERR-08][ERR-09] fitWindow clamping/non-finite fallback and behavioral desktop mayClose hot-exit handshake", async () => {
		expect(fitWindow({ x: 0, y: 0, width: 1200, height: 700 })).toEqual({ x: 0, y: 0, width: 1200, height: 700 });
		expect(fitWindow({ x: Number.NaN, y: 0, width: 1920, height: 1080 })).toEqual({ x: 80, y: 60, width: 1400, height: 900 });
		expect(fitWindow({ x: 100, y: 50, width: 2560, height: 1440 })).toEqual({ x: 180, y: 110, width: 1400, height: 900 });

		// Behavioral ADR 0042 / ERR-09 mayClose handshake on real createBackend instance
		const events: { event: string; payload: unknown }[] = [];
		let quitCalls = 0;
		const backend = createBackend(
			{
				app: "test",
				kind: "app",
				pick: async () => null,
				trash: async () => {},
				quit: () => {
					quitCalls++;
				},
				emit: (event, payload) => {
					events.push({ event: String(event), payload });
				},
			},
			undefined,
		);
		const origDateNow = Date.now;
		try {
			// Clean state closes immediately without emitting closeRequested
			expect(backend.mayClose()).toBe(true);
			expect(events.filter((e) => e.event === "closeRequested").length).toBe(0);

			// Unsaved edits hold close once and emit closeRequested to flush unsaved text
			await backend.api.unsavedChanged(2);
			expect(backend.mayClose()).toBe(false);
			expect(events.filter((e) => e.event === "closeRequested").length).toBe(1);

			// Hung view past VIEW_ANSWERS_WITHIN (2000ms) releases window on subsequent close request
			const startNow = origDateNow();
			Date.now = () => startNow + VIEW_ANSWERS_WITHIN + 50;
			expect(backend.mayClose()).toBe(true);
			Date.now = origDateNow;

			// Typing in flight also holds close once until cleared
			await backend.api.unsavedChanged(0);
			await backend.api.typingChanged(true);
			expect(backend.mayClose()).toBe(false);
			await backend.api.typingChanged(false);
			expect(backend.mayClose()).toBe(true);

			// closeWindow marks closing=true so subsequent will-close succeeds immediately
			await backend.api.unsavedChanged(1);
			await backend.api.closeWindow();
			expect(backend.mayClose()).toBe(true);
			await new Promise((r) => setTimeout(r, 70));
			expect(quitCalls).toBe(1);
		} finally {
			Date.now = origDateNow;
			backend.dispose();
		}
	});

	test("[REQ-18][CTR-12][ERR-10] Browser web host Host/Origin/token/CSP/symlink-safe static/outbox cap/LSP mux", () => {
		expect(HTML_CSP).toContain("default-src 'self'");
		expect(HTML_CSP).toContain("frame-ancestors 'none'");
		expect(isAllowedHost("127.0.0.1:5190", 5190)).toBe(true);
		expect(isAllowedHost("evil.example:5190", 5190)).toBe(false);
		expect(isAllowedOrigin("http://127.0.0.1:5190", "127.0.0.1:5190")).toBe(true);
		expect(isAllowedOrigin("http://evil.example", "127.0.0.1:5190")).toBe(false);
		expect(tokensMatch("abc123", "abc123")).toBe(true);
		expect(tokensMatch("abc124", "abc123")).toBe(false);
		expect(injectTokenMeta("<html><head><title>x</title></head></html>", "tok42")).toContain('name="ssl-studio-token" content="tok42"');

		// Symlink escape & path traversal blocked by resolveStaticPath (3-OS CI safe: handle unprivileged Windows EPERM/EACCES)
		const dist = mkdtempSync(join(rootTmp, "dist-"));
		const outside = join(rootTmp, "secret.txt");
		writeFileSync(outside, "top-secret");
		writeFileSync(join(dist, "index.html"), "<html></html>");
		const okStatic = resolveStaticPath(dist, "/index.html");
		expect(okStatic.ok).toBe(true);
		const traversal = resolveStaticPath(dist, "/../secret.txt");
		expect(traversal.ok).toBe(false);
		let symlinkCreated = false;
		try {
			symlinkSync(outside, join(dist, "escape.txt"));
			symlinkCreated = true;
		} catch (e: any) {
			if (process.platform !== "win32" || (e?.code !== "EPERM" && e?.code !== "EACCES")) throw e;
		}
		if (symlinkCreated) {
			const escaped = resolveStaticPath(dist, "/escape.txt");
			expect(escaped.ok).toBe(false);
			if (!escaped.ok) expect(escaped.status).toBe(403);
		}

		// Outbox backpressure cap closes slow consumer cleanly (ERR-10)
		let closedCode: number | undefined;
		const fakeWs: OutboxSocket = {
			readyState: 1,
			send: () => 0,
			getBufferedAmount: () => 2 * 1024 * 1024,
			close: (code) => {
				closedCode = code;
			},
		};
		const outbox = createOutbox(fakeWs, 100, 50);
		outbox.send("x".repeat(60));
		outbox.send("y".repeat(60));
		expect(closedCode).toBe(1013);
		outbox.closed();

		// Multi-tab LSP JSON-RPC ID multiplexing
		const routes = createLspRoutes<string>();
		const tabASent = JSON.parse(routes.fromTab("tabA", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "textDocument/hover" }))!);
		const tabBSent = JSON.parse(routes.fromTab("tabB", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "textDocument/hover" }))!);
		expect(tabASent.id).not.toBe(tabBSent.id);
		const routedA = routes.fromServer(JSON.stringify({ jsonrpc: "2.0", id: tabASent.id, result: { contents: "A" } }));
		expect(routedA?.tab).toBe("tabA");
		expect(JSON.parse(routedA!.text).id).toBe(1);
		const routedB = routes.fromServer(JSON.stringify({ jsonrpc: "2.0", id: tabBSent.id, result: { contents: "B" } }));
		expect(routedB?.tab).toBe("tabB");
		expect(JSON.parse(routedB!.text).id).toBe(1);
	});


	test("[REQ-05] the rules for a narrow part of the window go by its text, so that they come sooner when that is larger", () => {
		const rules = ["style.css", "editor/cmLive.css"].flatMap((name) => readFileSync(join(import.meta.dir, "../src/view", name), "utf8").match(/@container[^{]*/g) ?? []);
		expect(rules.length).toBeGreaterThan(30);
		expect(rules.filter((rule) => !/^@container (?:[a-z-]+ )?\((?:max-width|min-height): [\d.]+em\) $/.test(rule))).toEqual([]);
	});

	test("[REQ-01][CTR-03][CTR-08][CTR-09][KNOB-11][STATE-04][STATE-05] Style.css z-index monotonicity, prefers-reduced-motion, uiScale 0.8..1.6, bottom-bar non-clipping, and 27-theme WCAG AA chrome contrast", () => {
		expect(UI_SCALE.min).toBe(0.8);
		expect(UI_SCALE.max).toBe(1.6);
		const css = readSrc("src/view/style.css");
		expect(css).toContain("prefers-reduced-motion");
		expect(css).toContain("--ui-scale");
		// Defect #9, P2-1 & P3-1 ratchet: .bottom-bar separates scrollable .bottom-tabs from non-sticky .bottom-tab-acts
		// AND wraps Output (<=520px), Terminal (<=360px), and all tabs (<=240px) so active tabs never clip or vanish
		expect(css).toContain(".bottom-bar");
		const actsMatch = css.match(/^\.bottom-tab-acts\s*\{([^}]*)\}/m);
		expect(actsMatch?.[1] ?? "").not.toContain("position: sticky");
		const bottomTabsMatch = css.match(/^\.bottom-tabs\s*\{([^}]*)\}/m);
		expect(bottomTabsMatch?.[1] ?? "").toContain("overflow-x: auto");
		expect(bottomTabsMatch?.[1] ?? "").toMatch(/min-width:\s*[1-9]\d*px/);

		const extractBalancedBlock = (src: string, header: string): string => {
			const idx = src.indexOf(header);
			if (idx < 0) return "";
			const open = src.indexOf("{", idx + header.length);
			if (open < 0) return "";
			let depth = 0;
			for (let i = open; i < src.length; i++) {
				if (src[i] === "{") depth++;
				else if (src[i] === "}") {
					depth--;
					if (depth === 0) return src.slice(open + 1, i);
				}
			}
			return "";
		};

		const outputWrapBlock = extractBalancedBlock(css, "@container bottom (max-width: 40em)");
		expect(outputWrapBlock).toContain(".bottom-bar:has(.bottom-output-acts)");
		expect(outputWrapBlock).toContain("flex-wrap: wrap;");
		expect(outputWrapBlock).toMatch(/\.bottom-bar:has\(\.bottom-output-acts\)\s+\.bottom-tabs\s*\{[^}]*flex:\s*1 0 100%/);
		expect(outputWrapBlock).toMatch(/\.bottom-bar:has\(\.bottom-output-acts\)\s+\.bottom-tab-acts\s*\{[^}]*flex:\s*1 0 100%/);
		expect(outputWrapBlock).toMatch(/\.bottom-bar:has\(\.bottom-output-acts\)\s+\.output-channel-picker\s*\{[^}]*width:\s*auto/);
		expect(outputWrapBlock).toMatch(/\.bottom-bar:has\(\.bottom-output-acts\)\s+\.output-channel-picker\s*\{[^}]*flex:\s*1 1 0/);

		const termWrapBlock = extractBalancedBlock(css, "@container bottom (max-width: 44.6em)");
		expect(termWrapBlock).toContain(".bottom-bar:has(.bottom-terminal-acts)");
		expect(termWrapBlock).toContain("flex-wrap: wrap;");
		expect(termWrapBlock).toMatch(/\.bottom-bar:has\(\.bottom-terminal-acts\)\s+\.bottom-tabs\s*\{[^}]*flex:\s*1 0 100%/);
		expect(termWrapBlock).toMatch(/\.bottom-bar:has\(\.bottom-terminal-acts\)\s+\.bottom-tab-acts\s*\{[^}]*flex:\s*1 0 100%/);

		const allWrapBlock = extractBalancedBlock(css, "@container bottom (max-width: 18.5em)");
		expect(allWrapBlock).toMatch(/\.bottom-bar\s*\{[^}]*flex-wrap:\s*wrap/);
		expect(allWrapBlock).toMatch(/\.bottom-tabs\s*\{[^}]*flex:\s*1 0 100%/);
		expect(allWrapBlock).toMatch(/\.bottom-tab-acts\s*\{[^}]*flex:\s*1 0 100%/);
		// D-08 & P2-3 narrow bottom-tab polish: wraps bar + hides " Console" at <=300px and wraps .bottom-tabs at <=260px so zero tabs clip mid-word
		const tabExtBlock = extractBalancedBlock(css, "@container bottom (max-width: 23.1em)");
		expect(tabExtBlock).toMatch(/\.bottom-tab-ext\s*\{[^}]*display:\s*none/);
		expect(tabExtBlock).toMatch(/\.bottom-bar\s*\{[^}]*flex-wrap:\s*wrap/);
		expect(tabExtBlock).toMatch(/\.bottom-tabs\s*\{[^}]*flex:\s*1 0 100%/);
		const tabWrapBlock = extractBalancedBlock(css, "@container bottom (max-width: 20em)");
		expect(tabWrapBlock).toMatch(/\.bottom-tabs\s*\{[^}]*flex-wrap:\s*wrap/);
		// The names of the tabs stand apart there, so that they don't read as one phrase; the other files' count gives the room.
		expect(tabWrapBlock).toMatch(/\.project-extra\s*\{\s*display:\s*none/);
		expect(Number(tabWrapBlock.match(/button\[role="tab"\]\s*\{\s*padding:\s*var\(--space-1\)\s+(\d+)px/)?.[1])).toBeGreaterThanOrEqual(5);
		// I-01 contract: MUTATING_EDITOR_ACTIONS classifies every mutating Edit/Selection action while excluding read-only-safe actions
		for (const id of [
			"undo",
			"redo",
			"editor.action.clipboardCutAction",
			"editor.action.clipboardPasteAction",
			"editor.action.startFindReplaceAction",
			"editor.action.commentLine",
			"editor.action.blockComment",
			"editor.action.copyLinesUpAction",
			"editor.action.copyLinesDownAction",
			"editor.action.moveLinesUpAction",
			"editor.action.moveLinesDownAction",
			"editor.action.duplicateSelection",
			"editor.action.joinLines",
		]) {
			expect(MUTATING_EDITOR_ACTIONS.has(id), `mutating ${id}`).toBe(true);
		}
		for (const safeId of [
			"editor.action.clipboardCopyAction",
			"actions.find",
			"editor.action.selectAll",
			"editor.action.smartSelect.expand",
			"editor.action.smartSelect.shrink",
			"editor.action.insertCursorAbove",
			"editor.action.insertCursorBelow",
			"editor.action.insertCursorAtEndOfEachLineSelected",
			"editor.action.addSelectionToNextFindMatch",
			"editor.action.selectHighlights",
			"editor.action.selectToBracket",
		]) {
			expect(MUTATING_EDITOR_ACTIONS.has(safeId), `safe ${safeId}`).toBe(false);
		}
		// Top bar responsive tiers confirmed in Q4 (1040, 900, 780, 580)
		for (const px of ["1040px", "900px", "780px", "580px"]) {
			expect(css).toContain(`max-width: ${px}`);
		}
		// Z-index stack strictly ordered: splitter(1) < tabs(8) < menu-pop(60) < submenu(62) < floating-menu(70) < overlay(80) < toasts(82) < asked-overlay(83) < row-menu-shade(84) < row-menu-host(85)
		const z = (selectorRe: RegExp) => {
			const m = css.match(selectorRe);
			return m ? Number(m[1]) : -1;
		};
		const zSplitter = z(/^\.splitter\s*\{[^}]*z-index:\s*(\d+)/m);
		const zTabs = z(/^\.tabs-row\s*\{[^}]*z-index:\s*(\d+)/m);
		const zMenu = z(/^\.menu-pop\s*\{[^}]*z-index:\s*(\d+)/m);
		const zSubmenu = z(/^\.menubar-menus \.menubar-submenu\s*\{[^}]*z-index:\s*(\d+)/m);
		const zFloatingMenu = z(/^\.menu-pop-floating\s*\{[^}]*z-index:\s*(\d+)/m);
		const zOverlay = z(/^\.overlay\s*\{[^}]*z-index:\s*(\d+)/m);
		const zToasts = z(/^\.toasts\s*\{[^}]*z-index:\s*(\d+)/m);
		const zAsked = z(/^\.overlay\.asked\s*\{[^}]*z-index:\s*(\d+)/m);
		const zRowShade = z(/^\.row-menu-shade\s*\{[^}]*z-index:\s*(\d+)/m);
		const zRowHost = z(/^\.row-menu-host\s*\{[^}]*z-index:\s*(\d+)/m);
		expect(zSplitter).toBeGreaterThan(0);
		expect(zTabs).toBeGreaterThan(zSplitter);
		expect(zMenu).toBeGreaterThan(zTabs);
		expect(zSubmenu).toBeGreaterThan(zMenu);
		expect(zFloatingMenu).toBeGreaterThan(zSubmenu);
		expect(zOverlay).toBeGreaterThan(zFloatingMenu);
		expect(zToasts).toBeGreaterThan(zOverlay);
		expect(zAsked).toBeGreaterThan(zToasts);
		expect(zRowShade).toBeGreaterThan(zAsked);
		expect(zRowHost).toBeGreaterThan(zRowShade);

		// All 27 built-in themes (25 OKLCH + studio-dark + studio-light) meet WCAG AA on shell chrome, composited danger hover/selected surfaces (D-05), & Split Warm isolation
		const mixSrgb = (fgHex: string, pct: number, bgHex: string): string => {
			const p = (h: string) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)] as const;
			const [r1, g1, b1] = p(fgHex);
			const [r2, g2, b2] = p(bgHex);
			const t = pct / 100;
			const ch = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
			return `#${ch(r1 * t + r2 * (1 - t))}${ch(g1 * t + g2 * (1 - t))}${ch(b1 * t + b2 * (1 - t))}`;
		};
		const evalCssColor = (expr: string, tokens: Record<string, string>): string => {
			const trimmed = expr.trim();
			const varOnly = /^var\((--[a-z0-9-]+)\)$/i.exec(trimmed);
			if (varOnly) return tokens[varOnly[1]!]!;
			const mix = /^color-mix\(in srgb,\s*var\((--[a-z0-9-]+)\)\s+(\d+)%,\s*(transparent|var\((--[a-z0-9-]+)\))\)$/i.exec(trimmed);
			if (mix) {
				const a = tokens[mix[1]!]!;
				const pct = Number(mix[2]);
				const b = mix[3] === "transparent" ? tokens["--side-bg"]! : tokens[mix[4]!]!;
				return mixSrgb(a, pct, b);
			}
			throw new Error(`Unsupported CSS color expression in danger contrast check: ${expr}`);
		};
		const extractDecl = (selectorRe: RegExp, prop: string): string | null => {
			const m = css.match(selectorRe);
			if (!m?.[1]) return null;
			const p = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, "i").exec(m[1]);
			return p?.[1]?.trim() ?? null;
		};
		const menuDangerHoverRe = /\.row-menu:not\(\.kept\)\s+\.menu-item\.danger:hover:not\(:disabled\),\s*\.menu-item\.danger:focus-visible\s*\{([^}]*)\}/;
		const quickDangerSelRe = /\.quickpick-dialog\s+\.item\.quick-danger\.selected\s*\{([^}]*)\}/;
		const menuDangerHoverBg = extractDecl(menuDangerHoverRe, "background") ?? "";
		const menuDangerHoverFg = extractDecl(menuDangerHoverRe, "color") ?? "var(--error)";
		const quickDangerSelBg = extractDecl(quickDangerSelRe, "background") ?? "";
		const quickDangerSelFg = extractDecl(quickDangerSelRe, "color") ?? "var(--error)";
		expect(menuDangerHoverBg).toContain("color-mix");
		expect(quickDangerSelBg).toContain("color-mix");

		const themes = allOklchThemes();
		expect(themes.length + 2).toBe(27);
		const allPalettes: { id: string; tokens: Record<string, string> }[] = [];
		for (const classic of [studioDark, studioLight]) {
			const c = classic.colors as Record<string, string>;
			expect(contrast(c["editor.foreground"]!, c["editor.background"]!), `${classic.name} editor`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(c["sideBar.foreground"]!, c["sideBar.background"]!), `${classic.name} sidebar`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(c["statusBar.foreground"]!, c["statusBar.background"]!), `${classic.name} status`).toBeGreaterThanOrEqual(TEXT);
			allPalettes.push({
				id: classic.name,
				tokens: {
					"--side-bg": c["sideBar.background"]!,
					"--error": c["editorError.foreground"]!,
					"--strong-fg": c["tab.activeForeground"]!,
					"--muted": c["descriptionForeground"]!,
				},
			});
		}
		for (const t of themes) {
			const s = t.studio;
			expect(studioVars(s)["--fg"]).toBe(s.fg);
			expect(contrast(s.fg, s.bg), `${t.id} fg/bg`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.sideFg, s.sideBg), `${t.id} side-fg/side-bg`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, s.bg), `${t.id} strong/bg`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.inputBorder, s.bg), `${t.id} input-border/bg`).toBeGreaterThanOrEqual(BOUNDARY);
			expect(contrast(s.accentFg, s.accent), `${t.id} accent`).toBeGreaterThanOrEqual(TEXT);
			if (t.tone === "split") {
				expect(s.editorBg).not.toBe(s.sideBg);
				expect(contrast(s.editorFg, s.editorBg), `${t.id} split-warm editor`).toBeGreaterThanOrEqual(TEXT);
			}
			allPalettes.push({
				id: t.id,
				tokens: {
					"--side-bg": s.sideBg,
					"--error": s.error,
					"--strong-fg": s.strongFg,
					"--muted": s.muted,
				},
			});
		}
		for (const p of allPalettes) {
			const menuBg = evalCssColor(menuDangerHoverBg, p.tokens);
			const menuFg = evalCssColor(menuDangerHoverFg, p.tokens);
			expect(contrast(menuFg, menuBg), `${p.id} .menu-item.danger:hover`).toBeGreaterThanOrEqual(TEXT);
			const qpBg = evalCssColor(quickDangerSelBg, p.tokens);
			const qpFg = evalCssColor(quickDangerSelFg, p.tokens);
			expect(contrast(qpFg, qpBg), `${p.id} .quick-danger.selected`).toBeGreaterThanOrEqual(TEXT);
		}
		// Zero \uXXXX JS escapes in src/view/style.css
		expect(css).not.toMatch(/\\u[0-9a-fA-F]{4}/);
	});
});

describe("Pairwise Covering Matrix (17 rows / 117 pairs over 6 Shell Chrome Knobs)", () => {
	// Generated with scripts/pairwise.py: centerView x viewport x rightDock x primaryRo x modal x menuBar
	const MATRIX: readonly {
		centerView: "editors" | "graph" | "welcome" | "settings" | "customizations";
		viewport: "wide" | "narrow" | "crowded";
		rightDock: "closed" | "open";
		primaryRo: boolean;
		modal: "none" | "quickpick" | "modal_with_rowmenu";
		menuBar: "show" | "hide";
	}[] = [
		{ centerView: "graph", viewport: "narrow", rightDock: "closed", primaryRo: false, modal: "quickpick", menuBar: "hide" },
		{ centerView: "settings", viewport: "crowded", rightDock: "open", primaryRo: true, modal: "none", menuBar: "show" },
		{ centerView: "welcome", viewport: "wide", rightDock: "open", primaryRo: false, modal: "modal_with_rowmenu", menuBar: "show" },
		{ centerView: "customizations", viewport: "wide", rightDock: "closed", primaryRo: true, modal: "none", menuBar: "hide" },
		{ centerView: "editors", viewport: "crowded", rightDock: "closed", primaryRo: true, modal: "modal_with_rowmenu", menuBar: "hide" },
		{ centerView: "editors", viewport: "wide", rightDock: "open", primaryRo: false, modal: "quickpick", menuBar: "show" },
		{ centerView: "settings", viewport: "narrow", rightDock: "open", primaryRo: false, modal: "modal_with_rowmenu", menuBar: "hide" },
		{ centerView: "welcome", viewport: "narrow", rightDock: "closed", primaryRo: true, modal: "none", menuBar: "show" },
		{ centerView: "graph", viewport: "crowded", rightDock: "open", primaryRo: true, modal: "quickpick", menuBar: "show" },
		{ centerView: "customizations", viewport: "crowded", rightDock: "open", primaryRo: false, modal: "none", menuBar: "show" },
		{ centerView: "customizations", viewport: "narrow", rightDock: "closed", primaryRo: false, modal: "quickpick", menuBar: "hide" },
		{ centerView: "graph", viewport: "wide", rightDock: "closed", primaryRo: true, modal: "modal_with_rowmenu", menuBar: "hide" },
		{ centerView: "settings", viewport: "wide", rightDock: "closed", primaryRo: true, modal: "quickpick", menuBar: "hide" },
		{ centerView: "welcome", viewport: "crowded", rightDock: "closed", primaryRo: false, modal: "quickpick", menuBar: "hide" },
		{ centerView: "editors", viewport: "narrow", rightDock: "open", primaryRo: true, modal: "none", menuBar: "hide" },
		{ centerView: "graph", viewport: "crowded", rightDock: "closed", primaryRo: false, modal: "none", menuBar: "hide" },
		{ centerView: "customizations", viewport: "wide", rightDock: "closed", primaryRo: true, modal: "modal_with_rowmenu", menuBar: "hide" },
	];

	test.each(MATRIX)("[REQ-01][REQ-04][REQ-10][KNOB-01][KNOB-05][STATE-03][STATE-04][STATE-05][CTR-05][STATE-08] pairwise row %#", async (row) => {
		// 1. StatusBar surface & Read-only pill contract
		const surf = resolveStatusSurface({ ...baseSurface, centerView: row.centerView });
		const isNonEditor = row.centerView !== "editors";
		expect(surf.showCursor).toBe(!isNonEditor);
		expect(surf.showTextMeta).toBe(!isNonEditor);
		expect(surf.showLanguagePicker).toBe(!isNonEditor);
		expect(showsDocumentReadOnly(surf.kind)).toBe(!isNonEditor);

		// 2. Window title contract (Q3)
		const fileLabel = row.primaryRo ? "DueRule.ssl [Read-only]" : "DueRule.ssl";
		const title = formatWindowTitle({ centerView: row.centerView, workspaceName: "LabCore", activeFileLabel: fileLabel });
		if (row.centerView === "editors") expect(title).toContain(fileLabel);
		else expect(title).not.toContain("DueRule.ssl");

		// 3. Layout fitPanels & crowding contract across wide (1440px), narrow-hosted (580px, !canFitBothPanels), and crowded (300px)
		const width = row.viewport === "wide" ? 1440 : row.viewport === "narrow" ? 580 : 300;
		const narrowHosted = !canFitBothPanels(width);
		const rightOpen = row.rightDock === "open" && !narrowHosted;
		const fitted = fitPanels(width, 260, rightOpen ? 320 : 0);
		if (row.viewport === "wide") {
			expect(narrowHosted).toBe(false);
			expect(fitted.left).toBe(260);
			expect(fitted.right).toBe(rightOpen ? 320 : 0);
		} else if (row.viewport === "crowded") {
			expect(narrowHosted).toBe(true);
			expect(fitted).toEqual({ left: 0, right: 0 });
			expect(crowdedSides({ left: true, right: rightOpen }, fitted).left).toBe(true);
		} else {
			// Narrow single-sidebar (580px): !canFitBothPanels(580) is true; fits left pane comfortably alongside CENTER_MIN
			expect(narrowHosted).toBe(true);
			expect(fitted.left).toBeGreaterThanOrEqual(LEFT_MIN);
			expect(fitted.right).toBe(0);
		}

		// 4. Overlay/modal interaction contract exercised behaviorally for every row (C3-14)
		let headOverlay: any = null;
		const q = DialogQueue.unified((ov) => { headOverlay = ov; });
		if (row.modal === "none") {
			expect(headOverlay).toBeNull();
			expect(q.length).toBe(0);
		} else if (row.modal === "quickpick") {
			const pickP = q.quickPick({ title: "Choose target", items: [{ label: "Alpha", value: "alpha" }] });
			const queuedFileP = q.browseWorkspaceFile({ title: "Browse", root: "/ws/A" });
			expect(headOverlay?.kind).toBe("pick");
			expect(q.length).toBe(2);
			// Cancelling queued file-browser overlays on reset leaves the active quickPick intact
			expect(q.cancelOverlaysByKind("file", null)).toBe(1);
			expect(await queuedFileP).toBeNull();
			expect(headOverlay?.kind).toBe("pick");
			q.finishOverlay(headOverlay, "alpha");
			expect(await pickP).toBe("alpha");
			expect(q.active).toBeNull();
		} else {
			// modal_with_rowmenu: compact danger dialog keeps Enter safe (defaultButton=null) and clamps accompanying RowMenu submenu
			const dlgP = q.choose("Delete file?", ["Delete"], { danger: "Delete" });
			expect(headOverlay?.kind).toBe("dialog");
			expect(defaultButton(headOverlay)).toBeNull();
			const entries = normalizeMenuEntries([{ label: "Copy", value: "copy" }, { label: "More", children: [{ label: "Sub", value: "sub" }] }]);
			expect(entries.length).toBe(2);
			const placedSub = placeSubmenu({ left: width - 40, right: width - 8, top: 80, bottom: 108 }, { width: 180, height: 90 }, { width, height: 800 });
			expect(placedSub.left).toBeGreaterThanOrEqual(8);
			expect(placedSub.left + 180).toBeLessThanOrEqual(Math.max(width - 8, 188));
			q.finishOverlay(headOverlay, null);
			expect(await dlgP).toBeNull();
		}

		// 5. MenuBar visibility setting & Alt-letter menu mapping invariant
		const menuBarBool = row.menuBar === "show";
		const merged = merge(DEFAULT_SETTINGS, { menuBar: menuBarBool });
		expect(merged.menuBar).toBe(menuBarBool);
		expect(menuForLetter("f")).toBe(0);
	});
});

describe("Cycle 3 Shared & Backend Ratchets [C3-4][C3-6][C3-7][C3-12][C3-Q1]", () => {
	test("[KNOB-10][ERR-06] C3-6: sameRecentPath normalizes Windows drive, mixed separators, trailing slashes, and UNC case on POSIX hosts", () => {
		expect(sameRecentPath("C:\\Work\\Proj", "c:\\work\\proj\\", "win32")).toBe(true);
		expect(sameRecentPath("C:/Work/Proj", "C:\\Work\\Proj", "win32")).toBe(true);
		expect(sameRecentPath("\\\\server\\share\\Proj", "\\\\SERVER\\SHARE\\proj\\", "win32")).toBe(true);
		expect(sameRecentPath("\\\\server\\share\\", "//SERVER/SHARE", "win32")).toBe(true);
		expect(sameRecentPath("C:\\Work\\Sub\\..\\Proj", "c:/work/proj", "win32")).toBe(true);
		expect(sameRecentPath("C:\\Work\\ProjA", "C:\\Work\\ProjB", "win32")).toBe(false);
		expect(sameRecentPath("/Users/Dev/Proj/", "/users/dev/proj", "darwin")).toBe(true);
		expect(sameRecentPath("/home/dev/Proj", "/home/dev/proj", "linux")).toBe(false);
		expect(sameRecentPath("/home/dev/Proj/", "/home/dev/Proj", "linux")).toBe(true);
	});

	test("[REQ-12][CTR-10] C3-12: dirName handles bare backslashes and isInside matches mixed-separator paths consistently", () => {
		expect(dirName("\\")).toBe("\\");
		expect(dirName("\\\\")).toBe("\\");
		expect(dirName("/")).toBe("/");
		expect(dirName("///")).toBe("/");
		expect(dirName("\\a")).toBe("\\");
		expect(isInside("/Ws", "\\Ws\\a.ssl")).toBe(true);
		expect(isInside("\\Ws", "/Ws/a.ssl")).toBe(true);
		expect(isInside("C:\\Work", "c:/work/sub/Rule.ssl")).toBe(true);
		expect(isInside("\\\\server\\share", "//SERVER/SHARE/sub/Rule.ssl")).toBe(true);
		// Pure POSIX paths retain strict case sensitivity
		expect(isInside("/Ws", "/ws/a.ssl")).toBe(false);
	});

	test("[REQ-06][CTR-01][ERR-01] C3-7: MUTATING_MENU_COMMANDS includes rename-file & trash-file and WORKSPACE_MUTATING_MENU_COMMANDS covers all-RO creates", () => {
		expect(MUTATING_MENU_COMMANDS.has("rename-file")).toBe(true);
		expect(MUTATING_MENU_COMMANDS.has("trash-file")).toBe(true);
		for (const id of ["new-file", "new-folder", "rename-file", "trash-file"]) {
			expect(WORKSPACE_MUTATING_MENU_COMMANDS.has(id)).toBe(true);
		}
	});

	test("[REQ-09][CTR-05] C3-4: DialogQueue.cancelOverlaysByKind cancels both active and queued file-browser overlays cleanly", async () => {
		let active: any = null;
		const q = DialogQueue.unified((ov) => { active = ov; });
		const choiceP = q.choose("Save changes?", ["Save"]);
		const file1P = q.browseWorkspaceFile({ title: "Browse 1", root: "/ws/A" });
		const pickP = q.quickPick({ title: "Pick", items: [{ label: "One", value: "1" }] });
		const file2P = q.browseWorkspaceFile({ title: "Browse 2", root: "/ws/B" });
		expect(active?.kind).toBe("dialog");
		expect(q.length).toBe(4);

		// Cancel only file-browser overlays while dialog & quickPick stay queued in FIFO order
		expect(q.cancelOverlaysByKind("file", null)).toBe(2);
		expect(await file1P).toBeNull();
		expect(await file2P).toBeNull();
		expect(active?.kind).toBe("dialog");
		expect(q.length).toBe(2);

		q.finishOverlay(active, { button: "Save", value: "" });
		expect(await choiceP).toBe("Save");
		expect(active?.kind).toBe("pick");
		q.finishOverlay(active, "1");
		expect(await pickP).toBe("1");
		expect(q.active).toBeNull();
	});

	test("[KNOB-09][REQ-06][REQ-13] C3-Q1 Option A: displayKeyForPlatform renders Cmd+ on macOS while keeping physical Ctrl chords and pure displayKey unchanged", () => {
		expect(displayKey("ctrl+shift+p")).toBe("Ctrl+Shift+P");
		expect(displayKeyForPlatform("ctrl+s", true)).toBe("Cmd+S");
		expect(displayKeyForPlatform("ctrl+shift+p", true)).toBe("Cmd+Shift+P");
		expect(displayKeyForPlatform("ctrl+s", false)).toBe("Ctrl+S");
		for (const chord of MAC_PHYSICAL_CTRL_KEYS) {
			expect(displayKeyForPlatform(chord, true)).toMatch(/^Ctrl\+/);
		}
		expect(shellKeysLabel("save", {}, true)).toBe("Cmd+S");
		expect(shellKeysLabel("go-back", {}, true)).toBe("Ctrl+-");
		expect(shellKeysLabel("zoom-out", {}, true)).toBe("Cmd+-");
		expect(shellKeysLabel("go-to-line", { "ctrl+g": "", "alt+l": "go-to-line" }, true)).toBe("Alt+L");
	});
});

describe("Deterministic Seeded State-Machine (Legal + Hostile Shell Sequences)", () => {
	test("[REQ-11][REQ-12][CTR-05][CTR-10][STATE-06][STATE-07][ERR-04] seeded 180-step randomized shell invariants", () => {
		const seed = 0x5e11c40e;
		const rnd = makePrng(seed);
		const files = ["/ws/a.ssl", "/ws/b.ssl", "/ws/c.md", "/ws/d.plan.json", "/ws/e.csv"];
		const views = ["editors@text|", "editors@blocks|agent", "graph|", "welcome|", "settings|agent", "customizations|"];

		let trail: Trail = NO_TRAIL;
		let tabs: string[] = [];
		let pinned: string[] = [];
		let preview: string | null = null;
		let outlineMem: OutlineMemory = { active: true, before: null };
		let side: { open: boolean; view: "objects" | "agent" } = { open: true, view: "agent" };
		let outlineAvail = false;
		const validPanel = () => true;
		const q = DialogQueue.unified(() => {});
		const pendingPromises: Promise<unknown>[] = [];

		for (let step = 0; step < 180; step++) {
			const op = Math.floor(rnd() * 9);
			if (op === 0) {
				// Visit file or non-editor view stop
				const view = views[Math.floor(rnd() * views.length)]!;
				const isEditor = view.startsWith("editors");
				const path = isEditor ? files[Math.floor(rnd() * files.length)]! : "";
				const line = isEditor ? 1 + Math.floor(rnd() * 120) : 1;
				trail = visited(trail, { path, line, column: 1, view });
			} else if (op === 1) {
				// Step back or forward
				const dir = rnd() < 0.5 ? -1 : 1;
				const next = stepTrail(trail, dir);
				if (next) trail = next.trail;
			} else if (op === 2) {
				// Rename or delete a file from trail (hostile mutation)
				const target = files[Math.floor(rnd() * files.length)]!;
				if (rnd() < 0.5) trail = trailWithout(trail, (p) => p === target);
				else trail = trailRenamed(trail, (p) => (p === target ? `${p}.bak` : p));
			} else if (op === 3) {
				// Open, preview, or reorder a tab
				const f = files[Math.floor(rnd() * files.length)]!;
				if (rnd() < 0.4) {
					const prevOut = previewed(tabs, pinned, preview, f);
					tabs = prevOut.tabs;
					if (!pinned.includes(f)) preview = f;
				} else if (tabs.includes(f)) {
					const target = tabs[Math.floor(rnd() * tabs.length)] ?? null;
					tabs = placed(tabs, pinned, f, target === f ? null : target);
					if (preview === f) preview = null;
				} else {
					tabs = [...tabs, f];
				}
			} else if (op === 4 && tabs.length > 0) {
				// Toggle pin on random tab
				const f = tabs[Math.floor(rnd() * tabs.length)]!;
				const res = withPin(tabs, pinned, f, !pinned.includes(f));
				tabs = res.tabs;
				pinned = res.pinned;
				if (preview === f && pinned.includes(f)) preview = null;
			} else if (op === 5) {
				// Transition outline availability or observe user panel switch
				const nextAvail = rnd() < 0.5;
				const res = transitionOutlineAvailability(nextAvail, side, outlineMem, "agent", validPanel, false);
				outlineAvail = nextAvail;
				outlineMem = res.memory;
				if (res.apply) {
					if (res.apply.open !== undefined) side.open = res.apply.open;
					if (res.apply.view !== undefined) side.view = res.apply.view as "objects" | "agent";
				}
			} else if (op === 6) {
				// User manually switches panel while outline is available
				side.view = side.view === "objects" ? "agent" : "objects";
				if (outlineAvail) outlineMem = observeOutlineState(side.open && side.view === "objects", outlineMem);
			} else if (op === 7) {
				// Enqueue dialog or quickPick
				if (rnd() < 0.5) pendingPromises.push(q.choose(`D${step}`, ["OK"]));
				else pendingPromises.push(q.quickPick({ title: `P${step}`, items: [{ label: "A", value: "a" }] }));
			} else {
				// Finish active overlay (including hostile stale finish of null / non-head)
				if (q.active) {
					const active = q.active;
					q.finishOverlay(active, active.kind === "dialog" ? { button: "OK", value: "" } : "a");
					// Hostile double-finish of the same overlay must be ignored cleanly
					q.finishOverlay(active, null);
				}
			}

			// Invariants asserted after EVERY step (print failing seed on mismatch):
			expect(trail.places.length, `seed=${seed} step=${step} trail cap`).toBeLessThanOrEqual(TRAIL_LENGTH);
			expect(trail.at, `seed=${seed} step=${step} trail cursor`).toBeGreaterThanOrEqual(-1);
			expect(trail.at, `seed=${seed} step=${step} trail cursor bound`).toBeLessThan(trail.places.length || 1);

			// Pinned tabs ALWAYS strictly precede all unpinned tabs & tabs remain unique
			expect(new Set(tabs).size, `seed=${seed} step=${step} unique tabs`).toBe(tabs.length);
			let seenUnpinned = false;
			for (const tab of tabs) {
				const isPinned = pinned.includes(tab);
				if (isPinned) expect(seenUnpinned, `seed=${seed} step=${step} pinned-left`).toBe(false);
				else seenUnpinned = true;
			}
			// Outline panel never stays active when unavailable
			if (!outlineAvail && side.open) {
				expect(side.view === "objects" && outlineMem.before !== null, `seed=${seed} step=${step}`).toBe(false);
			}
			// Transition helper for arbitrary panel ID works symmetrically
			const pal = transitionPanelAvailability("palette", true, { open: false, view: "explorer" }, { active: true, before: null }, "explorer", validPanel, false);
			expect(pal.apply?.view).toBe("palette");
		}
		while (q.active) q.finishOverlay(q.active, null);
		expect(q.active).toBeNull();
		expect(pendingPromises.length).toBeGreaterThan(0);
	});

	test("what a narrow or large-lettered window cuts first is not what one looks for: the branch keeps its name, the call graph its count", () => {
		const css = readFileSync(new URL("../src/view/style.css", import.meta.url), "utf8");
		const rule = (name: string) => css.match(new RegExp(`^\\${name}\\s*\\{([^}]*)\\}`, "m"))?.[1] ?? "";
		// The branch's button asks for the room of its first letters, and what stands beside it goes to a line below.
		expect(rule(".git-repo-bar")).toMatch(/flex-wrap:\s*wrap/);
		expect(rule(".git-branch-btn")).toMatch(/flex:\s*1 1 var\(--name-room, auto\)/);
		const git = readFileSync(new URL("../src/view/panels/Git.tsx", import.meta.url), "utf8");
		expect(git).toMatch(/"--name-room": `calc\(\$\{Math\.min\(8, currentBranchText\(\)\.length\)\}ch/);
		// Among the open editors the folder gives way before the file's name does.
		expect(rule(".open-editor-row .label")).toMatch(/flex:\s*0 1 auto/);
		expect(rule(".open-editor-folder")).toMatch(/flex:\s*1 1 0;\s*min-width:\s*0/);
		// A table's frame is over its rows, those that stay put (z-index up to 6) as well.
		expect(Number(rule(".table-view:focus-visible::after").match(/z-index:\s*(\d+)/)?.[1])).toBeGreaterThan(6);
		// The words at the foot of the call graph leave free what its overview takes at most, and no more: canvas.ts has the same numbers.
		const [, px, share] = rule(".graph-said").match(/max-width:\s*calc\(100% - min\((\d+)px, (\d+)%\)/) ?? [];
		const canvas = readFileSync(new URL("../src/view/graph/canvas.ts", import.meta.url), "utf8");
		expect(canvas).toContain(`const MAP_MAX: Size = { width: ${px},`);
		expect(canvas).toContain(`const MAP_SHARE = { width: ${Number(share) / 100},`);
	});
});
