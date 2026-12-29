// View, behavioral, real Solid 2.0.3 createRoot mounted, 27-theme WCAG AA contrast,
// multi-root, read-only, async-race, and public hygiene assurance tests for
// CSV Registries & Table Editor (docs/features/csv-registries-and-table-editor.md).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { withBrowse } from "./browseStandIn";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createRoot, flush, snapshot } from "solid-js";
import { contrast, TEXT } from "../src/shared/contrast";
import { parseCsv } from "../src/shared/csv";
import { DEFAULT_CSV_TABLE_CONFIG } from "../src/shared/csvFormat";
import { shouldLetEditorHandleKey } from "../src/shared/menuBar";
import { allOklchThemes } from "../src/shared/oklchTheme";
import { DEFAULT_SETTINGS, type Settings, type Workspace } from "../src/shared/protocol";
import { tableViewStateStorageKey } from "../src/shared/tablePower";
import { DialogQueue, type DialogOverlay } from "../src/view/dialogQueue";
import darkTheme from "../src/view/themes/studio-dark.json";
import lightTheme from "../src/view/themes/studio-light.json";
import { growth, LINEAR } from "./growth";

const ROOT = resolve(import.meta.dir, "..");
/** Waits for what comes over the socket: on a machine at work it can take longer than a pause made for it. */
async function until(is: () => boolean) {
	for (let i = 0; i < 400 && !is(); i++) await Bun.sleep(5), flush();
}
const readSrc = (rel: string) => readFileSync(resolve(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

function extractFnBody(src: string, anchor: string, maxLen = 8000): string {
	const idx = src.indexOf(anchor);
	expect(idx, `Missing anchor: ${anchor}`).toBeGreaterThan(-1);
	return src.slice(idx, idx + maxLen);
}

// =============================================================================
// 1. Static Source-Invariant, 27-Theme WCAG AA Contrast & Public Hygiene Suite
// =============================================================================

describe("Phase 2 Red->Green Ratchets (View: B1-B6, B8, Q1-Q4, 27-Theme Contrast)", () => {
	const tvSrc = readSrc("src/view/editor/TableView.tsx");
	const fmtSrc = readSrc("src/view/editor/CsvFormatDialog.tsx");
	const chkSrc = readSrc("src/view/editor/CsvCodeCheckDialog.tsx");
	const objSrc = readSrc("src/view/panels/Objects.tsx");
	const qpSrc = readSrc("src/view/QuickPick.tsx");
	const sbSrc = readSrc("src/view/StatusBar.tsx");
	const revSrc = readSrc("src/view/editor/Review.tsx");
	const hoverSrc = readSrc("src/view/editor/hoverPreview.ts");
	const searchSrc = readSrc("src/view/panels/Search.tsx");
	const egSrc = readSrc("src/view/editor/EditorGroup.tsx");
	const stateSrc = readSrc("src/view/state.ts");
	const cmdSrc = readSrc("src/view/commands.ts");
	const menuSrc = readSrc("src/view/MenuBar.tsx");
	const styleCss = readSrc("src/view/style.css");
	const extraCss = readSrc("src/view/editor/tableViewExtra.css");
	const findCss = readSrc("src/view/editor/findBar.css");

	test("[B1][REQ-12][KNOB-02][CTR-12][ERR-07] CsvFormatDialog and disableColumnBadgeSetting respect isWorkspaceSettingsReadOnly and verify saveSetting() succeeded", () => {
		expect(fmtSrc).toContain("isWorkspaceSettingsReadOnly");
		const settledBlock = extractFnBody(fmtSrc, "onSettled(() => {", 700);
		expect(settledBlock).toMatch(/!isWorkspaceSettingsReadOnly\(\)/);
		expect(settledBlock).toMatch(/scopeTouched/);
		expect(settledBlock).toContain("workspaceKey()");

		const saveCfgBlock = extractFnBody(fmtSrc, "export async function saveCsvFormatConfig(", 1200);
		expect(saveCfgBlock).toMatch(/const\s+saved\s*=\s*await\s+saveSetting\(/);
		expect(saveCfgBlock).toMatch(/if\s*\(\s*!opts\.isMounted\(\)\s*\|\|\s*!saved\s*\)\s*return/);
		const saveBlock = extractFnBody(fmtSrc, "const save = async () => {", 500);
		expect(saveBlock).toContain("saveCsvFormatConfig(");

		const footBlock = extractFnBody(fmtSrc, '<div class="csv-fmt-foot">', 900);
		expect(footBlock).toMatch(/disabled=\{workspaceReadOnly\(\)\}/);

		const disableBlock = extractFnBody(tvSrc, "export async function disableColumnBadgeSetting(", 1000);
		expect(disableBlock).toContain("isWorkspaceSettingsReadOnly");
		expect(disableBlock).toMatch(/const\s+saved\s*=\s*await\s+saveSetting\(/);
		expect(disableBlock).toMatch(/if\s*\(\s*!saved/);
	});

	test("[B2][KNOB-04][CTR-12][ERR-06] convertDelimiterInteractive guards isReadOnly() up-front and never mutates delimiterOverride before applyFullText succeeds", () => {
		const convBlock = extractFnBody(tvSrc, "const convertDelimiterInteractive = async () => {", 2400);
		const roIdx = convBlock.indexOf("isReadOnly()");
		const qpIdx = convBlock.indexOf("await quickPick");
		expect(roIdx).toBeGreaterThan(-1);
		expect(roIdx).toBeLessThan(qpIdx);

		const setDelimIdx = convBlock.indexOf("setDelimiterOverride(after)");
		const applyIdx = convBlock.indexOf("applyFullText(next");
		expect(applyIdx).toBeGreaterThan(-1);
		expect(setDelimIdx).toBeGreaterThan(applyIdx);
	});

	test("[B3][Q1][REQ-04][REQ-08][CTR-12][ERR-06] read-only table guards all async/drag mutators up-front, hides ghost/fill-handle, and disables mutating UI controls", () => {
		const mutators = [
			"const onFillHandlePointerDown = (",
			"const onRowGripPointerDown = (",
			"const bulkDeleteSelected = async () => {",
			"const bulkSetStatus = async () => {",
			"const bulkAssignTicket = async () => {",
			"const bulkFillAnyColumn = async () => {",
			"const addColumnInteractive = async () => {",
			"const renameColumnInteractive = async (",
			"const deleteColumnInteractive = async (",
			"const applySortToFile = async () => {",
			"const convertDelimiterInteractive = async () => {",
			"const syncDatabaseRegistryFromSchema = async () => {",
			"const pasteGridAt = async (",
		];
		for (const sig of mutators) {
			const head = extractFnBody(tvSrc, sig, 380);
			expect(head, `${sig} must guard isReadOnly() up-front`).toContain("isReadOnly()");
		}

		expect(tvSrc).toMatch(/<Show when=\{table\(\)\.header\.length > 0 && !isReadOnly\(\)\}>/);
		const fillHandleMemo = extractFnBody(tvSrc, "const fillHandleCell = createMemo", 450);
		expect(fillHandleMemo).toContain("isReadOnly()");

		const canReorder = extractFnBody(tvSrc, "const canReorderRows = createMemo", 200);
		expect(canReorder).toContain("!isReadOnly()");

		const bulkBar = extractFnBody(tvSrc, '<div class="table-bulk-bar"', 1800);
		expect(bulkBar).toContain("disabled={isReadOnly()}");

		const replaceBlock = extractFnBody(tvSrc, "<Show when={replaceOpen()}>", 1500);
		expect(replaceBlock).toContain("isReadOnly()");

		// ArrowDown / PageDown never move focus into hidden ghost row when read-only
		const cellKey = extractFnBody(tvSrc, "const onCellKey =", 3200);
		expect(cellKey).toContain("!e.shiftKey && !isReadOnly()");
	});

	test("[B4][CTR-10][CTR-11][ERR-08] multi-root fileLinkForCell, isMalformedFilePath, and exportTableRowsToFile resolve against owning folder root with RO & ws-switch guards", () => {
		expect(tvSrc).toContain("const owningRoot = () => folderForPath(props.path)?.path ?? state.workspace?.root;");
		const fileLinkBlock = extractFnBody(tvSrc, "const fileLinkForCell =", 600);
		expect(fileLinkBlock).toMatch(/folderForPath\(props\.path\)\?\.path|owningRoot\(\)/);

		const malformedBlock = extractFnBody(tvSrc, "const isMalformedFilePath =", 500);
		expect(malformedBlock).toMatch(/folderForPath\(props\.path\)\?\.path|owningRoot\(\)/);

		const exportBlock = extractFnBody(tvSrc, "export async function exportTableRowsToFile(", 3400);
		expect(exportBlock).toContain("opts.owningRoot");
		expect(exportBlock).toContain("isPathReadOnly(dest)");
		expect(exportBlock).toContain("workspaceKey() !== startWsKey");
		expect(exportBlock).toContain("fileExists(dest)");
	});

	test("[B5][REQ-16][ERR-09] syncDatabaseRegistryFromSchema recomputes fresh append column indices and all async mutators guard disposed/model.isDisposed() after awaits", () => {
		const syncBlock = extractFnBody(tvSrc, "const syncDatabaseRegistryFromSchema = async () => {", 8500);
		const appendIdx = syncBlock.indexOf("if (doAppend && discovered.length > 0)");
		expect(appendIdx).toBeGreaterThan(-1);
		const appendSlice = syncBlock.slice(appendIdx, appendIdx + 700);
		expect(appendSlice).toContain("freshNameCol");
		expect(appendSlice).toContain("freshKindCol");
		expect(appendSlice).toContain("freshNoteCol");
		expect(appendSlice).not.toMatch(/=== nameCol\b/);
		expect(appendSlice).not.toMatch(/=== kindCol\b/);
		expect(appendSlice).not.toMatch(/=== noteCol\b/);

		const asyncMutators = [
			"const bulkDeleteSelected = async () => {",
			"const bulkSetStatus = async () => {",
			"const bulkAssignTicket = async () => {",
			"const bulkFillAnyColumn = async () => {",
			"const addColumnInteractive = async () => {",
			"const renameColumnInteractive = async (",
			"const deleteColumnInteractive = async (",
			"const applySortToFile = async () => {",
			"const convertDelimiterInteractive = async () => {",
			"const syncDatabaseRegistryFromSchema = async () => {",
			"const pasteGridAt = async (",
		];
		for (const sig of asyncMutators) {
			const body = extractFnBody(tvSrc, sig, 2900);
			expect(body, `${sig} must guard disposed/model.isDisposed() after await`).toMatch(/disposed\s*\|\|\s*!model\s*\|\|\s*model\.isDisposed\(\)|isModelGone\(\)/);
		}
	});

	test("[B6][Q2][REQ-18] Objects, QuickPick, and StatusBar use path delimiter preference and exact getPositionAt() column reveal", () => {
		const objOutline = extractFnBody(objSrc, "const activateColumn = (col: CsvColumnSummary) => {", 600);
		expect(objOutline).toContain("csvDelimiterForPath(path)");
		expect(objOutline).toContain("doc.model.getPositionAt(cell.start)");
		expect(objOutline).not.toContain("line: 1, column");

		const qpCol = extractFnBody(qpSrc, 'if (isTable(path) || doc.model.getLanguageId() === "csv") {', 900);
		expect(qpCol).toContain("csvColumnOutline(doc.model.getValue(), path)");
		expect(qpCol).toContain("csvDelimiterForPath(path)");
		expect(qpCol).toContain("doc.model.getPositionAt(cell.start)");

		expect(sbSrc).toContain("tableGridSummary(text, p)");
	});

	test("[D1][D2][D3][D4][D5][Q1][Q2][REQ-01][REQ-02][REQ-14][REQ-18][KNOB-03][KNOB-04][KNOB-09][KNOB-10][CTR-12][STATE-07][ERR-01][ERR-06] Cycle 1 QA Pass 1 ratchets: RO undo/redo (TableView + MenuBar), .tab dupes, RO move/Delete guards, file-backed parseCsv prefer, and debounced view persistence", () => {
		const undoKeyBlock = extractFnBody(tvSrc, 'if (key === "z" && !e.shiftKey)', 360);
		expect(undoKeyBlock).toContain("guardWritable()");
		expect(undoKeyBlock.indexOf("guardWritable()")).toBeLessThan(undoKeyBlock.indexOf("model.undo()"));
		const redoIdx = undoKeyBlock.indexOf('key === "y"');
		expect(redoIdx).toBeGreaterThan(-1);
		expect(undoKeyBlock.slice(redoIdx)).toContain("guardWritable()");

		const runEdBlock = extractFnBody(menuSrc, "function runEditor(id: string, shown: boolean)", 1800);
		expect(runEdBlock).toContain("isPathReadOnly(");
		expect(runEdBlock.indexOf("activeDoc()?.model.undo()")).toBeGreaterThan(-1);
		expect(runEdBlock.indexOf("isPathReadOnly(")).toBeLessThan(runEdBlock.indexOf("activeDoc()?.model.undo()"));
		const editWhyBlock = extractFnBody(menuSrc, "const behind = graphFind ?", 600);
		expect(editWhyBlock).toContain("isPathReadOnly(");

		const dupWarnBlock = extractFnBody(tvSrc, "const duplicateKeyWarning = createMemo(", 400);
		expect(dupWarnBlock).toMatch(/\.tab|csv\|tsv\|tab/);

		const moveRowBlock = extractFnBody(tvSrc, "const moveRowTo = (", 400);
		expect(moveRowBlock).toContain("guardWritable()");
		expect(moveRowBlock.indexOf("guardWritable()")).toBeLessThan(moveRowBlock.indexOf("order().length > 0"));

		const delKeyBlock = extractFnBody(tvSrc, 'if ((e.key === "Delete" || e.key === "Backspace")', 320);
		expect(delKeyBlock).toContain("guardWritable()");
		expect(delKeyBlock.indexOf("guardWritable()")).toBeLessThan(delKeyBlock.indexOf("clearCellRange"));

		const projBunSrc = readSrc("src/bun/project.ts");
		expect(extractFnBody(projBunSrc, "async function cachedParseCsv(", 350)).toContain("csvDelimiterForPath(path)");
		expect(extractFnBody(projBunSrc, "if (isReg) {", 220)).toContain("csvDelimiterForPath(path)");

		const agentSrc = readSrc("src/view/agent/Agent.tsx");
		expect(extractFnBody(agentSrc, "async function buildRegistrySlice(", 600)).toContain("csvDelimiterForPath(reg.path)");
		expect(extractFnBody(agentSrc, "} else if (!blocked && /\\.(csv|tsv|tab)$/i.test(targetPath)) {", 250)).toContain("csvDelimiterForPath(targetPath)");

		const schemaHoverSrc = readSrc("src/view/editor/schemaHover.ts");
		expect(extractFnBody(schemaHoverSrc, "async function loadRegistryRowsForTable(", 750)).toContain("csvDelimiterForPath(reg.path)");

		const workCtxSrc = readSrc("src/shared/workContext.ts");
		expect(extractFnBody(workCtxSrc, "if (options.includeRegistries && work.registries?.length", 450)).toContain("csvDelimiterForPath(reg.path)");

		const projDocsSrc = readSrc("src/view/projectDocs.ts");
		expect(extractFnBody(projDocsSrc, "function rewriteRegistryPathsInCsv(", 350)).toContain("csvDelimiterForPath(regPath)");
		expect(extractFnBody(projDocsSrc, "function replaceTicketKeyInCsv(", 300)).toContain("csvDelimiterForPath(");

		const persistIdx = tvSrc.indexOf("const nextStore = upsertTableViewState(");
		expect(persistIdx).toBeGreaterThan(-1);
		const persistCtx = tvSrc.slice(Math.max(0, persistIdx - 400), persistIdx + 1400);
		expect(persistCtx).toContain("setTimeout(flushPendingPersist, 250)");
		expect(persistCtx).toContain("beforeunload");
		expect(persistCtx).toContain("onCleanup(");
	});

	test("[Q2][REQ-01][REQ-18] .tab is supported across isTable(), TableView registries, Review, hoverPreview, and Search", () => {
		const projSrc = readSrc("src/view/project.ts");
		expect(projSrc).toMatch(/export const isTable = .*\(csv\|tsv\|tab\)|isTablePath/);

		expect(tvSrc).toMatch(/database\\\.\(csv\|tsv\|tab\)/);
		expect(tvSrc).toMatch(/files\\\.\(csv\|tsv\|tab\)/);
		expect(revSrc).toMatch(/\\\.\(csv\|tsv\|tab\)/);
		expect(hoverSrc).toMatch(/\\\.\(csv\|tsv\|tab\)/);
		expect(searchSrc).toMatch(/\\\.\(csv\|tsv\|tab\)/);
	});

	test("[Q3][REQ-16][CTR-11] Sync from schema SQL is restricted to Primary workspace database registries", () => {
		const syncMenu = extractFnBody(tvSrc, "const openTableActionsMenu =", 3500);
		expect(syncMenu).toMatch(/isPrimaryDatabaseRegistry\(\)|isDatabaseRegistry\(\)\s*&&\s*isInPrimaryRoot\(\)/);
	});

	test("[Q4][REQ-11] Footer clickable status tally pills use statusCol() fallback instead of literal 'status' only", () => {
		const tallyBlock = extractFnBody(tvSrc, "// --- Inline status tally strip", 900);
		expect(tallyBlock).toContain("statusCol()");
		expect(tallyBlock).not.toContain('tally(table(), "status")');
	});

	test("[CTR-01][CTR-03][CTR-05][CTR-06][CTR-08][CTR-10][ERR-05][ERR-10] View architecture, Solid 2, holdsPendingEdit, MenuBar Find, ER diagram, and >20k cap invariants", () => {
		expect(tvSrc.split("getFullModelRange()").length - 1).toBe(1);
		expect(tvSrc.split("applyFullText(").length - 1).toBe(1);

		expect(tvSrc).toContain("holdsPendingEdit(");
		expect(stateSrc).toContain("tableTextToWrite(path,");

		expect(tvSrc).toContain("when={openEdit()}");
		expect(tvSrc).toContain("when={openGhostEdit()}");
		expect(tvSrc).toContain("each={drawnEntryIds()}");
		expect(fmtSrc).toContain("createSignal(untrack(");
		expect(chkSrc).toContain("createSignal(untrack(");

		expect(tvSrc).toContain("typedCharacter(e, keyOs)");
		expect(tvSrc).toContain("greatest(");

		expect(tvSrc).toContain("colSnapshotTransitionKey(");
		expect(tvSrc).toContain("columnMoves(");

		expect(tvSrc).toContain("unreadFilesSaid(");
		expect(tvSrc).toContain("registryRowsGone(");
		expect(cmdSrc).toContain("generateMermaidErDiagram(");
		expect(cmdSrc).toContain("unreadFilesSaid(");

		expect(tvSrc).toContain("files.length >= 20_000");

		expect(egSrc).toContain("<TableView path={path} group={props.index} />");
		expect(menuSrc).toContain("openTableFind(");
	});

	test("[CTR-13][C2-D6] all 27 built-in themes (including all 5 Split Warm themes) meet WCAG AA (>= 4.5:1) across every TableView surface, highlighted cells, badges, ghost row, filter popover, and picker", () => {
		const parseHex = (h: string) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
		const mix = (fg: string, pct: number, bg: string) => {
			const a = parseHex(fg);
			const b = parseHex(bg);
			const t = pct / 100;
			const r = Math.round(a[0]! * t + b[0]! * (1 - t));
			const g = Math.round(a[1]! * t + b[1]! * (1 - t));
			const bl = Math.round(a[2]! * t + b[2]! * (1 - t));
			return `#${[r, g, bl].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
		};

		const themes = [
			...allOklchThemes().map((t) => ({ name: t.name, s: t.studio })),
			...(
				[
					["Classic Dark", darkTheme, "#7fc98f", "#d4a652", "#ff647e", "#6eb4ff", "#9aa0a6"],
					["Classic Light", lightTheme, "#267238", "#9a6700", "#be2841", "#0969da", "#5a6069"],
				] as const
			).map(([name, t, ok, warn, err, info, muted]) => {
				const c = t.colors as Record<string, string>;
				return {
					name,
					s: {
						sideBg: c["sideBar.background"]!,
						tabBg: c["editorGroupHeader.tabsBackground"] ?? c["sideBar.background"]!,
						bg: c["editor.background"]!,
						fg: c["sideBar.foreground"]!,
						strongFg: c["tab.activeForeground"]!,
						muted: c["descriptionForeground"] ?? muted,
						accent: c["focusBorder"]!,
						ok: c["testing.iconPassed"] ?? ok,
						warning: c["editorWarning.foreground"] ?? warn,
						error: c["editorError.foreground"] ?? err,
						info: c["editorInfo.foreground"] ?? info,
						editorBg: c["editor.background"]!,
						editorStripBg: c["editorGroupHeader.tabsBackground"] ?? c["sideBar.background"]!,
						editorFg: c["editor.foreground"]!,
						editorStrong: c["tab.activeForeground"]!,
						editorMuted: c["descriptionForeground"] ?? muted,
						editorAccent: c["focusBorder"]!,
						editorOk: c["testing.iconPassed"] ?? ok,
						editorWarning: c["editorWarning.foreground"] ?? warn,
						editorError: c["editorError.foreground"] ?? err,
						editorInfo: c["editorInfo.foreground"] ?? info,
					},
				};
			}),
		];
		expect(themes).toHaveLength(27);

		// B8 + C2-D6 CSS source invariants: no opacity dimming on muted ghost/zero-count items,
		// opaque badge pills inside cells & picker, high-contrast strong-fg overrides on highlighted cells/rows.
		expect(styleCss).toMatch(/\.table-view[^{]*\{[^}]*--bg:\s*var\(--editor-bg\)/);
		expect(styleCss).toMatch(/\.table-bar \.doc-status\.table-missing\[aria-pressed="true"\]\s*\{[^}]*color:\s*var\(--strong-fg\)/);
		expect(styleCss).toMatch(/\.table-bar \.table-reorder-apply\s*\{[^}]*color:\s*var\(--strong-fg\)/);
		expect(styleCss).toMatch(/\.table-bar \.table-reorder-reset\s*\{[^}]*color:\s*var\(--fg\)/);
		expect(styleCss).toMatch(/\.table-view td \.doc-status\s*\{[^}]*background:\s*var\(--bg\)/);
		expect(styleCss).toMatch(/\.table-bar \.doc-status\.table-col-chip\s*\{[^}]*color:\s*var\(--strong-fg\)/);
		expect(styleCss).toMatch(/\.table-ghost-placeholder\s*\{[^}]*color:\s*var\(--muted\)/);
		expect(styleCss).toMatch(/\.table-view tfoot tr\.table-ghost-row td\.cell-selected \.table-ghost-placeholder\s*\{[^}]*color:\s*var\(--strong-fg\)/);
		expect(styleCss).not.toMatch(/\.table-ghost-placeholder\s*\{[^}]*opacity:\s*\.72/);
		expect(styleCss).toMatch(/\.table-filter-sort-btns \.icon-btn\.active\s*\{[^}]*color:\s*var\(--strong-fg\)/);
		expect(styleCss).not.toMatch(/\.table-filter-item\.zero\s*\{[^}]*opacity:\s*\.58/);
		expect(styleCss).toMatch(/\.table-filter-item\.zero \.table-filter-val\s*\{[^}]*color:\s*var\(--muted\)/);
		expect(findCss).toMatch(/\.table-find-toggle\[aria-pressed="true"\]\s*\{[^}]*color:\s*var\(--strong-fg\)/);
		expect(extraCss).toMatch(/\.table-cell-picker \.doc-status\s*\{[^}]*background:\s*var\(--side-bg\)/);
		expect(extraCss).toContain("tr:is(:hover, .row-selected, .row-current, .row-revealed)");
		expect(extraCss).toContain("td:is(.cell-in-range, .cell-selected, .cell-find-match, .cell-find-current, .cell-fill-target)");
		expect(extraCss).toMatch(/\.table-view tbody tr:is\(:hover, \.row-selected, \.row-current, \.row-revealed\) td\.table-sel-col \.table-row-num\s*\{[^}]*color:\s*var\(--strong-fg\)/);
		expect(extraCss).toMatch(/\.table-view tbody tr\.table-group-row:hover \.table-group-count\s*\{[^}]*color:\s*var\(--fg\)/);
		expect(extraCss).toContain("@media (prefers-reduced-motion: reduce)");

		for (const { name, s } of themes) {
			const tBg = s.editorBg;
			const tStrip = s.editorStripBg;
			const tFg = s.editorFg;
			const tStrong = s.editorStrong;
			const tMuted = s.editorMuted;
			const tAccent = s.editorAccent;
			const tOk = s.editorOk;
			const tWarn = s.editorWarning;
			const tErr = s.editorError;

			expect(contrast(tFg, tBg), `${name} table cell`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tFg, tStrip), `${name} table header / toolbar`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tStrong, mix(tAccent, 24, tBg)), `${name} .cell-selected`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tStrong, mix(tWarn, 30, tBg)), `${name} .cell-find-current (C2-D6)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tStrong, mix(tWarn, 24, tBg)), `${name} .cell-find-match hover/current (C2-D6)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tStrong, mix(tAccent, 15, tBg)), `${name} .cell-in-range / .cell-fill-target (C2-D6)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tFg, mix(tAccent, 14, tBg)), `${name} .row-selected`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tStrong, mix(tAccent, 14, tBg)), `${name} .row-selected link/warn (C2-D6)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tFg, mix(tFg, 12, tBg)), `${name} row hover`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tStrong, mix(tFg, 12, tBg)), `${name} row hover link/warn/use (C2-D6)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tMuted, mix(tFg, 1.5, tBg)), `${name} .table-ghost-placeholder (C2-D6)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tFg, mix(tFg, 10, tBg)), `${name} .table-ghost-placeholder hover (C2-D6)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tStrong, mix(tAccent, 24, tBg)), `${name} .table-ghost-row td.cell-selected .table-ghost-placeholder (C2P2-1)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tStrong, mix(tAccent, 20, tBg)), `${name} .row-revealed links/warnings/row-num (C2P2-1)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tStrong, mix(tAccent, 10, tBg)), `${name} .row-current .table-row-num (C2P2-1)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tFg, mix(tFg, 7, tStrip)), `${name} .table-group-row:hover .table-group-count (C2P2-1)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tMuted, mix(tFg, 4, tStrip)), `${name} .table-group-row resting .table-group-count (C2P2-1)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tWarn, mix(tWarn, 7, tBg)), `${name} .cell-empty-key warn (C2-D6)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tStrong, mix(tAccent, 10, tStrip)), `${name} .table-bulk-bar count`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tFg, mix(tAccent, 10, tStrip)), `${name} .table-reorder-reset (C2-D6)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tStrong, mix(tWarn, 12, tStrip)), `${name} .table-dupes-chip[aria-pressed=true]`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tStrong, mix(tWarn, 16, tStrip)), `${name} .table-missing[aria-pressed=true] (B8)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tWarn, tStrip), `${name} .table-dupes-chip`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tAccent, tBg), `${name} .table-cell-link`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tWarn, tBg), `${name} .table-cell-link.table-val-warn`).toBeGreaterThanOrEqual(TEXT);
			// Opaque .table-view td .doc-status on var(--bg) holds full contrast inside any selection/find wash
			expect(contrast(tOk, tBg), `${name} .doc-status.tone-done`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tAccent, tBg), `${name} .doc-status.tone-active`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tWarn, tBg), `${name} .doc-status.tone-warn`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tErr, tBg), `${name} .doc-status.tone-error`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tMuted, tBg), `${name} .doc-status.tone-off`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tStrong, mix(tAccent, 14, tStrip)), `${name} .table-col-chip & .table-find-toggle[aria-pressed=true] (B8)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tStrong, mix(tAccent, 10, tStrip)), `${name} .table-reorder-apply (B8)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tOk, tStrip), `${name} footer status tone-done`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tAccent, tStrip), `${name} footer status tone-active`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tWarn, tStrip), `${name} footer status tone-warn`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tErr, tStrip), `${name} footer status tone-error`).toBeGreaterThanOrEqual(TEXT);
			// Portaled filter popover, cell picker & dialogs on chrome --side-bg
			expect(contrast(s.strongFg, s.sideBg), `${name} filter pop / dialog title`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.muted, s.sideBg), `${name} .table-filter-item.zero (C2-D6)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mix(s.accent, 14, s.sideBg)), `${name} .table-filter-sort-btns .icon-btn.active (C2-D6)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.ok, s.sideBg), `${name} picker .doc-status.tone-done (C2-D6)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.accent, s.sideBg), `${name} picker .doc-status.tone-active (C2-D6)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.warning, s.sideBg), `${name} picker .doc-status.tone-warn (C2-D6)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.error, s.sideBg), `${name} picker .doc-status.tone-error (C2-D6)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.muted, s.sideBg), `${name} picker .doc-status.tone-off (C2-D6)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.fg, mix(s.fg, 2.5, s.sideBg)), `${name} .csv-fmt-rule / .csv-check-preview`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.warning, s.sideBg), `${name} .csv-check-large-note`).toBeGreaterThanOrEqual(TEXT);
		}
	});

	test("[CTR-14] public-repo data boundary hygiene: zero private hosts, credentials, or legacy demo tokens in CSV/Table/Schema files & spec", () => {
		const files = [
			"docs/features/csv-registries-and-table-editor.md",
			"src/shared/csv.ts",
			"src/shared/csvFormat.ts",
			"src/shared/tablePower.ts",
			"src/shared/registryCheck.ts",
			"src/shared/registryTickets.ts",
			"src/shared/schemaIndex.ts",
			"src/shared/schemaList.ts",
			"src/shared/sqlSchema.ts",
			"src/view/editor/TableView.tsx",
			"src/view/editor/tableRows.ts",
			"src/view/editor/CsvFormatDialog.tsx",
			"src/view/editor/CsvCodeCheckDialog.tsx",
			"test/csvTablesAssurance.test.ts",
			"test/csvTablesViewAssurance.test.ts",
		];
		const forbidden = [
			new RegExp("\\b" + "BAL" + "-\\d+\\b", "i"),
			new RegExp("service\\.json.*pass" + "word", "i"),
		];
		for (const rel of files) {
			const content = readSrc(rel);
			for (const re of forbidden) {
				expect(re.test(content), `${rel} matched forbidden pattern ${re}`).toBe(false);
			}
		}
	});
});

// =============================================================================
// 2. Cycle 2 Behavioral & Real Solid 2.0.3 Mounted Ratchets (D1-D11)
// =============================================================================

describe("Cycle 2 Adversarial Behavioral & Solid 2.0.3 Mounted Ratchets (D1-D11)", () => {
	const GLOBAL_KEYS = [
		"window",
		"document",
		"location",
		"localStorage",
		"self",
		"WebSocket",
		"Event",
		"CustomEvent",
		"KeyboardEvent",
		"MouseEvent",
		"requestAnimationFrame",
		"cancelAnimationFrame",
		"ResizeObserver",
		"navigator",
		"Element",
		"HTMLElement",
		"HTMLInputElement",
		"Node",
	] as const;

	const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
	const memStorage = new Map<string, string>();
	let currentPlatform = "Linux x86_64";

	let activeOverlay: DialogOverlay | null = null;
	const testDialogQueue = DialogQueue.unified((ov) => {
		activeOverlay = ov;
	});
	async function waitForDialog(timeoutMs = 1000): Promise<DialogOverlay | null> {
		const deadline = Date.now() + timeoutMs;
		while (!activeOverlay && Date.now() < deadline) {
			await new Promise((r) => setTimeout(r, 2));
		}
		return activeOverlay;
	}
	function finishDialog(value: unknown): boolean {
		const cur = activeOverlay;
		if (!cur) return false;
		if (value === null) {
			testDialogQueue.finishOverlay(cur, null);
			return true;
		}
		if (cur.kind === "dialog") {
			if (cur.input) testDialogQueue.finishOverlay(cur, { button: "OK", value: String(value) });
			else testDialogQueue.finishOverlay(cur, { button: String(value), value: "" });
			return true;
		}
		testDialogQueue.finishOverlay(cur, value);
		return true;
	}

	function makeFakeModel(initialText: string, language = "csv") {
		let val = initialText;
		let versionId = 1;
		let altVersionId = 1;
		let disposed = false;
		const eol = initialText.includes("\r\n") ? "\r\n" : "\n";
		const listeners = new Set<(change: { isUndoing: boolean; isRedoing: boolean }) => void>();
		const offsetAt = (lineNumber: number, column: number) => {
			const lines = val.split(/\r\n|\n|\r/);
			let off = 0;
			for (let i = 0; i < Math.min(lineNumber - 1, lines.length); i++) {
				off += lines[i]!.length + eol.length;
			}
			return Math.min(val.length, off + Math.max(0, column - 1));
		};
		const positionAt = (offset: number) => {
			const clamped = Math.max(0, Math.min(offset, val.length));
			const before = val.slice(0, clamped);
			const parts = before.split(/\r\n|\n|\r/);
			return { lineNumber: parts.length, column: (parts[parts.length - 1]?.length ?? 0) + 1 };
		};
		const model: any = {
			uri: { toString: () => "file:///fake.csv" },
			getLineCount: () => val.split(/\r\n|\n|\r/).length,
			getLineContent: (line: number) => val.split(/\r\n|\n|\r/)[line - 1]!,
			getLineMaxColumn: (line: number) => val.split(/\r\n|\n|\r/)[line - 1]!.length + 1,
			getValue: () => {
				if (disposed) throw new Error("Model is disposed");
				return val;
			},
			setValue: (next: string) => {
				if (disposed) throw new Error("Model is disposed");
				val = next;
				versionId++;
				altVersionId++;
				for (const fn of listeners) fn({ isUndoing: false, isRedoing: false });
			},
			getEOL: () => eol,
			getEndOfLineSequence: () => (eol === "\r\n" ? 1 : 0),
			setEOL() {},
			getLanguageId: () => language,
			getVersionId: () => versionId,
			getAlternativeVersionId: () => altVersionId,
			isDisposed: () => disposed,
			dispose: () => {
				disposed = true;
			},
			getFullModelRange: () => {
				const end = positionAt(val.length);
				return { startLineNumber: 1, startColumn: 1, endLineNumber: end.lineNumber, endColumn: end.column };
			},
			getPositionAt: positionAt,
			getOffsetAt: (pos: { lineNumber: number; column: number }) => offsetAt(pos.lineNumber, pos.column),
			pushStackElement() {},
			pushEditOperations(_sel: any, ops: Array<{ range: any; text: string }>) {
				if (disposed) throw new Error("Model is disposed");
				const sorted = [...ops]
					.map((op) => ({
						start: offsetAt(op.range.startLineNumber, op.range.startColumn),
						end: offsetAt(op.range.endLineNumber, op.range.endColumn),
						text: op.text,
					}))
					.sort((a, b) => b.start - a.start || b.end - a.end);
				let next = val;
				for (const ed of sorted) {
					next = next.slice(0, ed.start) + ed.text + next.slice(ed.end);
				}
				val = next;
				versionId++;
				altVersionId++;
				for (const fn of listeners) fn({ isUndoing: false, isRedoing: false });
				return null;
			},
			onDidChangeContent(fn: (change: { isUndoing: boolean; isRedoing: boolean }) => void) {
				listeners.add(fn);
				return { dispose: () => listeners.delete(fn) };
			},
			undo() {},
			redo() {},
		};
		return model;
	}

	function installBrowserShims() {
		const makeEl = (tag = "div"): any => ({
			tagName: tag.toUpperCase(),
			localName: tag.toLowerCase(),
			nodeType: 1,
			style: { setProperty() {}, removeProperty() {} },
			dataset: {},
			classList: { contains: () => false, add() {}, remove() {}, toggle() {} },
			isConnected: true,
			clientWidth: 1024,
			clientHeight: 640,
			scrollWidth: 1024,
			scrollLeft: 0,
			scrollTop: 0,
			offsetHeight: 28,
			offsetParent: {},
			children: [],
			getBoundingClientRect: () => ({ left: 40, top: 80, right: 200, bottom: 108, width: 160, height: 28 }),
			querySelector: () => null,
			querySelectorAll: () => [],
			closest: () => null,
			contains: () => false,
			append() {},
			appendChild(c: any) { return c; },
			remove() {},
			focus() {},
			blur() {},
			scrollIntoView() {},
			addEventListener() {},
			removeEventListener() {},
			getContext: () => null,
		});
		const loc = { href: "http://127.0.0.1:5190/", protocol: "http:", host: "127.0.0.1:5190" };
		(globalThis as any).localStorage = {
			getItem: (k: string) => (memStorage.has(k) ? memStorage.get(k)! : null),
			setItem: (k: string, v: string) => void memStorage.set(k, String(v)),
			removeItem: (k: string) => void memStorage.delete(k),
			clear: () => memStorage.clear(),
		};
		(globalThis as any).location = loc;
		const winListeners = new Map<string, Set<EventListener>>();
		(globalThis as any).window = {
			Error,
			Map,
			Set,
			innerWidth: 1280,
			innerHeight: 900,
			location: loc,
			addEventListener(type: string, fn: EventListener) {
				let set = winListeners.get(type);
				if (!set) {
					set = new Set();
					winListeners.set(type, set);
				}
				set.add(fn);
			},
			removeEventListener(type: string, fn: EventListener) {
				winListeners.get(type)?.delete(fn);
			},
			dispatchEvent(ev: Event) {
				for (const fn of [...(winListeners.get(ev.type) ?? [])]) fn(ev);
				return !ev.defaultPrevented;
			},
			getSelection: () => null,
			open: () => null,
			matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
		};
		(globalThis as any).document = {
			documentElement: makeEl("html"),
			head: makeEl("head"),
			body: makeEl("body"),
			activeElement: null,
			createElement: (tag: string) => makeEl(tag),
			createRange: () => ({ selectNodeContents() {}, getBoundingClientRect: () => ({ width: 40 }) }),
			getElementById: () => null,
			querySelector: () => null,
			querySelectorAll: () => [],
			elementFromPoint: () => null,
			addEventListener() {},
			removeEventListener() {},
		};
		(globalThis as any).self = globalThis;
		(globalThis as any).requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0) as unknown as number;
		(globalThis as any).cancelAnimationFrame = (id: number) => clearTimeout(id);
		(globalThis as any).ResizeObserver = class {
			observe() {}
			disconnect() {}
		};
		Object.defineProperty(globalThis, "navigator", {
			configurable: true,
			get: () => ({ platform: currentPlatform, userAgent: currentPlatform }),
		});
		if (typeof (globalThis as any).HTMLElement === "undefined") (globalThis as any).HTMLElement = class {};
		if (typeof (globalThis as any).HTMLInputElement === "undefined") (globalThis as any).HTMLInputElement = class {};
		if (typeof (globalThis as any).Element === "undefined") (globalThis as any).Element = class {};
		if (typeof (globalThis as any).Node === "undefined") (globalThis as any).Node = class {};
	}

	async function captureSolidDiagnostics(fn: () => Promise<void> | void): Promise<string[]> {
		const found: string[] = [];
		const origWarn = console.warn;
		const origErr = console.error;
		const inspect = (args: unknown[]) => {
			const msg = args.map(String).join(" ");
			if (
				msg.includes("STRICT_READ_UNTRACKED") ||
				msg.includes("PRIMITIVE_IN_EFFECT_CALLBACK") ||
				msg.includes("REACTIVE_WRITE_IN_OWNED_SCOPE") ||
				msg.includes("ReferenceError") ||
				msg.includes("TypeError")
			) {
				found.push(msg);
			}
		};
		console.warn = (...args: unknown[]) => inspect(args);
		console.error = (...args: unknown[]) => inspect(args);
		try {
			await fn();
		} finally {
			console.warn = origWarn;
			console.error = origErr;
		}
		return found;
	}

	let stateMod: typeof import("../src/view/state");
	let backendMod: typeof import("../src/view/backend");
	let tableMod: typeof import("../src/view/editor/TableView");
	let Modal: typeof import("../src/view/modal").Modal;
	let forgetPlaces: typeof import("../src/view/editor/places").forgetPlaces;
	let placesGoAlong: typeof import("../src/view/editor/places").placesGoAlong;
	let fmtDialogMod: typeof import("../src/view/editor/CsvFormatDialog");
	let chkDialogMod: typeof import("../src/view/editor/CsvCodeCheckDialog");
	let tableRowsMod: typeof import("../src/view/editor/tableRows");
	let liveBridgeMod: typeof import("../src/view/editor/liveBridge");
	let reviewMod: typeof import("../src/view/editor/Review");
	let projectMod: typeof import("../src/view/project");
	let projectDocsMod: typeof import("../src/view/projectDocs");
	let commandsMod: typeof import("../src/view/commands");

	let prevWorkspace: Workspace | null = null;
	let prevSettings: Settings = structuredClone(DEFAULT_SETTINGS);

	async function withMockBackendWs<T>(
		handler: (method: string, args: unknown[]) => unknown | Promise<unknown>,
		fn: (pushEvent: (event: string, payload: unknown) => void) => Promise<T>,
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
					} catch (e: any) {
						ws.send(JSON.stringify({ id: call.id, error: String(e?.message ?? e) }));
					}
				},
			},
		});
		const prevHost = (globalThis as any).location.host;
		(globalThis as any).location.host = `127.0.0.1:${server.port}`;
		const pushEvent = (event: string, payload: unknown) => {
			const msg = JSON.stringify({ event, payload });
			for (const c of clients) c.send(msg);
		};
		try {
			await backendMod.connect();
			return await fn(pushEvent);
		} finally {
			backendMod.disconnectForTest();
			(globalThis as any).location.host = prevHost;
			server.stop(true);
		}
	}

	beforeAll(async () => {
		for (const key of GLOBAL_KEYS) {
			savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		}
		installBrowserShims();

		const noopProxy = (extra: Record<string, any> = {}) =>
			new Proxy(extra, { get: (target, prop) => (prop in target ? target[prop as any] : () => ({ dispose() {} })) });
		mock.module(resolve(ROOT, "src/view/editor/tableViewExtra.css"), () => ({}));
		mock.module(resolve(ROOT, "src/view/editor/findBar.css"), () => ({}));
		mock.module(`${resolve(ROOT, "src/view/editor/markdownLive.worker.ts")}?worker`, () => ({ default: class {} }));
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
		class FakeRange {
			constructor(
				public startLineNumber: number,
				public startColumn: number,
				public endLineNumber: number,
				public endColumn: number,
			) {}
			static fromPositions(a: { lineNumber: number; column: number }, b: { lineNumber: number; column: number }) {
				return new FakeRange(a.lineNumber, a.column, b.lineNumber, b.column);
			}
		}
		mock.module("monaco-editor/editor/editor.api", () => ({
			Range: FakeRange,
			Emitter: class {
				event = () => ({ dispose() {} });
				fire() {}
				dispose() {}
			},
			Uri: {
				from: () => ({}),
				file: (p: string) => ({ scheme: "file", fsPath: p, path: p, toString: () => `file://${p}` }),
				parse: (raw: string) => ({ scheme: "file", fsPath: raw, path: raw, toString: () => raw }),
			},
			MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
			KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512 },
			KeyCode: { KeyF: 36, KeyZ: 56, KeyY: 55 },
			languages: noopProxy({
				CompletionItemKind: { File: 1, Keyword: 2, Text: 3, Snippet: 4, Field: 5, Struct: 6 },
				SymbolKind: { Module: 1, Namespace: 2, Package: 3, Class: 4, Method: 5, Function: 11, Variable: 12, Constant: 13, String: 14, Object: 18, Key: 19, Struct: 22 },
				FoldingRangeKind: { Comment: "comment", Imports: "imports", Region: "region" },
				CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
			}),
			editor: noopProxy({
				EndOfLineSequence: { LF: 0, CRLF: 1 },
				ScrollType: { Immediate: 1 },
				getEditors: () => [],
				getModels: () => [],
				getModel: () => null,
				createModel: (val: string, lang?: string) => makeFakeModel(val, lang ?? "csv"),
				createDiffEditor: () => ({
					setModel() {},
					getOriginalEditor: () => ({ createContextKey() {}, focus() {}, getModel: () => null }),
					getModifiedEditor: () => ({ createContextKey() {}, focus() {}, getModel: () => null, getContribution: () => null }),
					onDidUpdateDiff: () => ({ dispose() {} }),
					getLineChanges: () => [],
					updateOptions() {},
					layout() {},
					dispose() {},
				}),
				onDidCreateModel: () => ({ dispose() {} }),
				setModelMarkers() {},
				getModelMarkers: () => [],
				registerEditorOpener: () => ({ dispose() {} }),
			}),
		}));
		mock.module(resolve(ROOT, "src/view/dialogs.tsx"), () => withBrowse({
			currentDialogOverlay: () => activeOverlay,
			ask: (title: string, value = "", options?: { secret?: boolean }) => testDialogQueue.ask(title, value, options),
			choose: (title: string, buttons: string[], options?: { danger?: string; details?: Record<string, string> }) =>
				testDialogQueue.choose(title, buttons, options),
			quickPick: (options: any) => (options?.canPickMany ? testDialogQueue.quickPickMany(options) : testDialogQueue.quickPick(options)),
			quickPickMany: (options: any) => testDialogQueue.quickPickMany(options),
			browseWorkspaceFile: (options: any) => testDialogQueue.browseWorkspaceFile(options),
			Dialogs: () => null,
			FileBrowserModal: () => null,
		}));

		stateMod = await import("../src/view/state");
		backendMod = await import("../src/view/backend");
		tableRowsMod = await import("../src/view/editor/tableRows");
		liveBridgeMod = await import("../src/view/editor/liveBridge");
		reviewMod = await import("../src/view/editor/Review");
		tableMod = await import("../src/view/editor/TableView");
		({ Modal } = await import("../src/view/modal"));
		({ forgetPlaces, placesGoAlong } = await import("../src/view/editor/places"));
		fmtDialogMod = await import("../src/view/editor/CsvFormatDialog");
		chkDialogMod = await import("../src/view/editor/CsvCodeCheckDialog");
		projectMod = await import("../src/view/project");
		projectDocsMod = await import("../src/view/projectDocs");
		commandsMod = await import("../src/view/commands");

		prevWorkspace = snapshot(stateMod.state).workspace;
		prevSettings = structuredClone(snapshot(stateMod.state).settings);
	});

	const trackedDisposers: Array<() => void> = [];
	function trackRoot<T>(fn: (dispose: () => void) => T): { value: T; dispose: () => void } {
		let dispose!: () => void;
		let disposed = false;
		const safeDispose = () => {
			if (disposed) return;
			disposed = true;
			dispose();
		};
		const value = createRoot((d) => {
			dispose = d;
			trackedDisposers.push(safeDispose);
			return fn(safeDispose);
		});
		return { value, dispose: safeDispose };
	}

	beforeEach(() => {
		if (activeOverlay) finishDialog(null);
		memStorage.clear();
		currentPlatform = "Linux x86_64";
		reviewMod.closeReview();
		stateMod.documents.clear();
		stateMod.forgetKeptRecord();
		tableRowsMod.rowsShown();
		stateMod.setState((s) => {
			s.workspace = null;
			s.project = null;
			s.settings = structuredClone(DEFAULT_SETTINGS);
			s.groups = [{ tabs: [], active: null }];
			s.activeGroup = 0;
			s.dirty = {};
			s.messages = [];
			s.treeVersion = 0;
		});
		flush();
	});

	afterEach(() => {
		while (trackedDisposers.length) {
			try {
				trackedDisposers.pop()?.();
			} catch {}
		}
		if (activeOverlay) finishDialog(null);
		flush();
	});

	afterAll(() => {
		if (activeOverlay) finishDialog(null);
		backendMod?.disconnectForTest();
		reviewMod?.closeReview();
		stateMod?.documents.clear();
		stateMod?.forgetKeptRecord();
		if (stateMod) {
			stateMod.setState((s) => {
				s.workspace = prevWorkspace;
				s.settings = structuredClone(prevSettings);
				s.groups = [{ tabs: [], active: null }];
				s.activeGroup = 0;
				s.dirty = {};
				s.messages = [];
			});
			flush();
		}
		for (const key of GLOBAL_KEYS) {
			const desc = savedDescriptors.get(key);
			if (desc) Object.defineProperty(globalThis, key, desc);
			else delete (globalThis as any)[key];
		}
	});

	test("[C2-D1][REQ-07] shouldLetEditorHandleKey yields Ctrl+R / Cmd+R to TableView Fill Right while keeping Quick Outline in Markdown, inputs, and custom overrides", () => {
		// Linux/Windows Ctrl+R inside TableView grid yields quick-outline
		expect(shouldLetEditorHandleKey({ id: "quick-outline", pressed: ["ctrl+r"], inTable: true, inTableView: true, inLiveMarkdown: false, mac: false })).toBe(true);
		// macOS Cmd+R inside TableView grid yields quick-outline
		expect(shouldLetEditorHandleKey({ id: "quick-outline", pressed: ["cmd+r", "ctrl+r"], inTable: true, inTableView: true, inLiveMarkdown: false, mac: true })).toBe(true);
		// Markdown inline table (.cm-md-table-wrap) does NOT swallow Quick Outline
		expect(shouldLetEditorHandleKey({ id: "quick-outline", pressed: ["ctrl+r"], inTable: true, inTableView: false, inLiveMarkdown: true, mac: false })).toBe(false);
		// Text input inside TableView (Find/Filter/editor) does NOT swallow Quick Outline
		expect(shouldLetEditorHandleKey({ id: "quick-outline", pressed: ["ctrl+r"], inTable: true, inTableView: false, inLiveMarkdown: false, mac: false })).toBe(false);
		// Explicit user rebind of ctrl+r to another command still wins
		expect(shouldLetEditorHandleKey({ id: "save", pressed: ["ctrl+r"], inTable: true, inTableView: true, inLiveMarkdown: false, mac: false })).toBe(false);
		// Outside tables, Ctrl+R opens Quick Outline normally
		expect(shouldLetEditorHandleKey({ id: "quick-outline", pressed: ["ctrl+r"], inTable: false, inTableView: false, inLiveMarkdown: false, mac: false })).toBe(false);

		// TableView prevents default on Ctrl+D and Ctrl+R even when activeCell is null/ghost so browser never bookmarks/reloads
		const tvSrc = readSrc("src/view/editor/TableView.tsx");
		const keyR = extractFnBody(tvSrc, 'else if (key === "r" && !e.shiftKey)', 240);
		expect(keyR.indexOf("e.preventDefault()")).toBeLessThan(keyR.indexOf("!activeCell()"));
	});

	test("[C2-D2][REQ-11][CTR-10][CTR-11][ERR-08] exportTableRowsToFile syncs open Monaco buffers, records historyKeep/historyChanged on overwrite, bumps treeVersion, and aborts on [A,B]->[A,C] switch or nested RO", async () => {
		const rootA = join("/ws", "lab-a");
		const rootB = join("/ws", "lab-b");
		const rootC = join("/ws", "lab-c");
		const nestedRo = join(rootA, "frozen");
		const srcCsv = join(rootA, "docs", "registries", "files.csv");
		const closedDest = join(rootA, "docs", "registries", "files-export.csv");
		const openCleanDest = join(rootA, "docs", "registries", "open-clean.csv");
		const openDirtyDest = join(rootA, "docs", "registries", "open-dirty.csv");
		const roDest = join(nestedRo, "blocked.csv");

		const wsAB: Workspace = {
			id: "multi-ab",
			root: rootA,
			name: "AB",
			folders: [
				{ path: rootA, name: "Lab A", primary: true },
				{ path: rootB, name: "Lab B" },
				{ path: nestedRo, name: "Frozen", readOnly: true },
			],
		};
		const wsAC: Workspace = {
			id: "multi-ac",
			root: rootA,
			name: "AC",
			folders: [
				{ path: rootA, name: "Lab A", primary: true },
				{ path: rootC, name: "Lab C" },
			],
		};

		const writes: Array<{ path: string; text: string }> = [];
		const kept: string[] = [];
		const historyEvents: string[] = [];
		let failWrite = false;
		const stopHist = stateMod.historyChanged.listen((p) => historyEvents.push(p));

		try {
			await withMockBackendWs(
				(method, args) => {
					if (method === "sizes") {
						const paths = args[0] as string[];
						const out: Record<string, number> = {};
						for (const p of paths) {
							const c = stateMod.canonical(p);
							if (c === stateMod.canonical(closedDest) || c === stateMod.canonical(openCleanDest) || c === stateMod.canonical(openDirtyDest)) {
								out[p] = 24;
							}
						}
						return out;
					}
					if (method === "historyKeep") {
						kept.push(String(args[0]));
						return true;
					}
					if (method === "write") {
						if (failWrite) throw new Error("EACCES: permission denied");
						writes.push({ path: String(args[0]), text: String(args[1]) });
						return { mtime: 100 };
					}
					if (method === "read") return { path: String(args[0]), text: "id,status\nOLD,draft\n", mtime: 50 };
					if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
					return null;
				},
				async () => {
					stateMod.setState((s) => { s.workspace = wsAB; });
					flush();

					// 1. Existing closed file -> calls historyKeep BEFORE write, fires historyChanged, bumps treeVersion
					const treeBefore = stateMod.state.treeVersion;
					const p1 = tableMod.exportTableRowsToFile({
						path: srcCsv,
						owningRoot: rootA,
						headers: ["id", "status"],
						bodyRows: [["EQ-01", "active"]],
						hasHeader: true,
						hasActiveFilters: false,
						fmt: "csv",
						isDisposed: () => false,
					});
					expect(await waitForDialog()).toBeTruthy();
					finishDialog("docs/registries/files-export.csv");
					expect(await waitForDialog()).toBeTruthy();
					finishDialog("Overwrite");
					expect(await p1).toBe(true);
					expect(kept.map(stateMod.canonical)).toEqual([stateMod.canonical(closedDest)]);
					expect(writes).toHaveLength(1);
					expect(stateMod.canonical(writes[0]!.path)).toBe(stateMod.canonical(closedDest));
					expect(writes[0]!.text).toBe("id,status\nEQ-01,active\n");
					expect(historyEvents).toContain(stateMod.canonical(closedDest));
					expect(stateMod.state.treeVersion).toBe(treeBefore + 1);

					// 2. Open clean Monaco buffer -> updates model via applyText + saves (clean buffer stays synced)
					const cleanModel = makeFakeModel("id,status\nOLD,draft\n", "csv");
					const cleanKey = stateMod.canonical(openCleanDest);
					stateMod.documents.set(cleanKey, { path: openCleanDest, model: cleanModel, mtime: 50, savedVersion: 1, savedText: "id,status\nOLD,draft\n", binary: false } as any);
					writes.length = 0;
					const p2 = tableMod.exportTableRowsToFile({
						path: srcCsv,
						owningRoot: rootA,
						headers: ["id", "status"],
						bodyRows: [["EQ-02", "done"]],
						hasHeader: true,
						hasActiveFilters: false,
						fmt: "csv",
						isDisposed: () => false,
					});
					expect(await waitForDialog()).toBeTruthy();
					finishDialog("docs/registries/open-clean.csv");
					expect(await waitForDialog()).toBeTruthy();
					finishDialog("Overwrite");
					expect(await p2).toBe(true);
					expect(cleanModel.getValue()).toBe("id,status\nEQ-02,done\n");

					// 2b. [C2P2-2] Open clean buffer where save() fails (EACCES) -> returns false, no treeVersion bump, no false "Exported" toast
					const failModel = makeFakeModel("id,status\nOLD,draft\n", "csv");
					stateMod.documents.set(cleanKey, { path: openCleanDest, model: failModel, mtime: 50, savedVersion: 1, savedText: "id,status\nOLD,draft\n", binary: false } as any);
					stateMod.setState((s) => { s.dirty[cleanKey] = false; s.messages = []; });
					flush();
					const treeBeforeFail = stateMod.state.treeVersion;
					failWrite = true;
					const p2Fail = tableMod.exportTableRowsToFile({
						path: srcCsv,
						owningRoot: rootA,
						headers: ["id", "status"],
						bodyRows: [["EQ-02B", "done"]],
						hasHeader: true,
						hasActiveFilters: false,
						fmt: "csv",
						isDisposed: () => false,
					});
					expect(await waitForDialog()).toBeTruthy();
					finishDialog("docs/registries/open-clean.csv");
					expect(await waitForDialog()).toBeTruthy();
					finishDialog("Overwrite");
					expect(await p2Fail).toBe(false);
					failWrite = false;
					expect(stateMod.state.treeVersion).toBe(treeBeforeFail);
					expect(stateMod.state.messages.some((m) => m.text.startsWith("Exported "))).toBe(false);

					// 2c. [C2P2-2] Open binary buffer -> rejects overwrite cleanly without false success toast
					const binModel = makeFakeModel("", "plaintext");
					stateMod.documents.set(cleanKey, { path: openCleanDest, model: binModel, mtime: 50, savedVersion: 1, binary: { size: 128 } } as any);
					stateMod.setState((s) => { s.messages = []; });
					flush();
					const p2Bin = tableMod.exportTableRowsToFile({
						path: srcCsv,
						owningRoot: rootA,
						headers: ["id"],
						bodyRows: [["EQ-02C"]],
						hasHeader: true,
						hasActiveFilters: false,
						fmt: "csv",
						isDisposed: () => false,
					});
					expect(await waitForDialog()).toBeTruthy();
					finishDialog("docs/registries/open-clean.csv");
					expect(await waitForDialog()).toBeTruthy();
					finishDialog("Overwrite");
					expect(await p2Bin).toBe(false);
					expect(stateMod.state.messages.some((m) => m.kind === "error" && m.text.includes("binary"))).toBe(true);
					expect(stateMod.state.messages.some((m) => m.text.startsWith("Exported "))).toBe(false);

					// 3. Open dirty Monaco buffer -> updates model via applyText WITHOUT writing behind Monaco's back
					const dirtyModel = makeFakeModel("id,status\nUNSAVED,draft\n", "csv");
					const dirtyKey = stateMod.canonical(openDirtyDest);
					stateMod.documents.set(dirtyKey, { path: openDirtyDest, model: dirtyModel, mtime: 1, savedVersion: 0, binary: false } as any);
					stateMod.setState((s) => { s.dirty[dirtyKey] = true; });
					writes.length = 0;
					const p3 = tableMod.exportTableRowsToFile({
						path: srcCsv,
						owningRoot: rootA,
						headers: ["id", "status"],
						bodyRows: [["EQ-03", "waiting"]],
						hasHeader: true,
						hasActiveFilters: false,
						fmt: "csv",
						isDisposed: () => false,
					});
					expect(await waitForDialog()).toBeTruthy();
					finishDialog("docs/registries/open-dirty.csv");
					expect(await waitForDialog()).toBeTruthy();
					finishDialog("Overwrite");
					expect(await p3).toBe(true);
					expect(dirtyModel.getValue()).toBe("id,status\nEQ-03,waiting\n");
					expect(writes).toHaveLength(0);

					// 4. Nested read-only subfolder inside writable Primary -> blocks without writing (both absolute/Windows-rooted and relative)
					for (const candidate of [roDest, "\\ws\\lab-a\\frozen\\blocked.csv", "frozen/blocked.csv"]) {
						const p4 = tableMod.exportTableRowsToFile({
							path: srcCsv,
							owningRoot: rootA,
							headers: ["id"],
							bodyRows: [["EQ-04"]],
							hasHeader: true,
							hasActiveFilters: false,
							fmt: "csv",
							isDisposed: () => false,
						});
						expect(await waitForDialog()).toBeTruthy();
						finishDialog(candidate);
						expect(await p4).toBe(false);
					}
					expect(writes).toHaveLength(0);

					// 5. Same-Primary [A, B] -> [A, C] switch mid-dialog -> aborts without writing
					const p5 = tableMod.exportTableRowsToFile({
						path: srcCsv,
						owningRoot: rootA,
						headers: ["id"],
						bodyRows: [["EQ-05"]],
						hasHeader: true,
						hasActiveFilters: false,
						fmt: "csv",
						isDisposed: () => false,
					});
					expect(await waitForDialog()).toBeTruthy();
					stateMod.setState((s) => { s.workspace = wsAC; });
					flush();
					finishDialog("docs/registries/leaked.csv");
					expect(await p5).toBe(false);
					expect(writes).toHaveLength(0);
				},
			);
		} finally {
			stopHist();
		}
	});

	test("[C2-D3][REQ-15][REQ-16][KNOB-02][KNOB-09][CTR-11][STATE-04][STATE-07][ERR-09] same-Primary [A,B]->[A,C] workspace resets clear tableRows, isolate TableView localStorage keys, cancel in-flight files/settings, and guard addRegistryRowForTicket & generateErDiagramCommand", async () => {
		const rootA = join("/ws", "proj-a");
		const rootB = join("/ws", "proj-b");
		const rootC = join("/ws", "proj-c");
		const wsAB: Workspace = {
			id: "ws-ab",
			root: rootA,
			name: "AB",
			folders: [
				{ path: rootA, name: "A", primary: true },
				{ path: rootB, name: "B" },
			],
		};
		const wsAC: Workspace = {
			id: "ws-ac",
			root: rootA,
			name: "AC",
			folders: [
				{ path: rootA, name: "A", primary: true },
				{ path: rootC, name: "C" },
			],
		};

		// 1. tableRows.ts clears pending ticket row handoff on full workspace reset
		tableRowsMod.askRows(join(rootA, "docs", "registries", "files.csv"), "LIMS-101");
		flush();
		expect(tableRowsMod.rowsAsked()?.ticket).toBe("LIMS-101");
		let deferFiles = false;
		let deferSettings = false;
		let filesDeferred: { resolve: (v: string[]) => void } | null = null;
		let settingsDeferred: { resolve: (v: any) => void } | null = null;
		const writes: string[] = [];

		await withMockBackendWs(
			(method, args) => {
				if (method === "workspace") return wsAB;
				if (method === "settings") {
					if (deferSettings) {
						deferSettings = false;
						return new Promise((resolve) => {
							settingsDeferred = { resolve };
						});
					}
					return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
				}
				if (method === "files") {
					if (deferFiles) {
						deferFiles = false;
						return new Promise((resolve) => {
							filesDeferred = { resolve };
						});
					}
					return [];
				}
				if (method === "write") {
					writes.push(String(args[0]));
					return { mtime: 2 };
				}
				if (method === "read") return { path: String(args[0]), text: "object,status,ticket\nSAMPLES,active,LIMS-1\n", mtime: 1 };
				if (method === "recent" || method === "docs" || method === "problems") return [];
				if (method === "project") return { docs: "docs", registries: "docs/registries", tickets: "docs/tickets", schema: "schema", plans: "plans" };
				if (method === "themes") return [];
				if (method === "gitStatus") return { branch: "", dirty: false, entries: [] };
				return null;
			},
			async (pushEvent) => {
				// Distinct localStorage keys for same-Primary [A, B] vs [A, C]
				expect(tableViewStateStorageKey(stateMod.workspaceKey(wsAB))).not.toBe(tableViewStateStorageKey(stateMod.workspaceKey(wsAC)));

				// Emit a real workspaceChanged reset event so onWorkspaceFullReset listeners run
				pushEvent("workspaceChanged", { workspace: wsAC, reason: "reset" });
				await new Promise((r) => setTimeout(r, 30));
				flush();
				expect(tableRowsMod.rowsAsked()).toBeNull();

				// 2. Mounted TableView unmounted while backend.files() is pending emits 0 diagnostics when resolved late
				const filesCsvPath = join(rootA, "docs", "registries", "files.csv");
				const model = makeFakeModel("path,status\nsrc/a.ssl,active\n", "csv");
				stateMod.documents.set(stateMod.canonical(filesCsvPath), { path: filesCsvPath, model, mtime: 1, savedVersion: 1, binary: false } as any);
				stateMod.setState((s) => { s.workspace = wsAB; });
				flush();
				const diags = await captureSolidDiagnostics(async () => {
					deferFiles = true;
					const tvMount = trackRoot(() => tableMod.TableView({ path: filesCsvPath, group: 0 }));
					flush();
					await new Promise((r) => setTimeout(r, 20));
					tvMount.dispose();
					filesDeferred?.resolve([join(rootA, "src", "a.ssl")]);
					filesDeferred = null;
					await new Promise((r) => setTimeout(r, 20));
					flush();

					// 3. Mounted CsvFormatDialog unmounted / workspace switched while backend.settings() is pending
					deferSettings = true;
					let closeCount = 0;
					const dlgMount = trackRoot(() =>
						fmtDialogMod.CsvFormatDialog({
							table: parseCsv("path,status\nsrc/a.ssl,active\n"),
							onClose: () => { closeCount++; },
						}),
					);
					flush();
					await new Promise((r) => setTimeout(r, 20));
					stateMod.setState((s) => { s.workspace = wsAC; });
					flush();
					settingsDeferred?.resolve({ user: {}, workspace: { csvTable: DEFAULT_CSV_TABLE_CONFIG }, effective: structuredClone(DEFAULT_SETTINGS) });
					settingsDeferred = null;
					await new Promise((r) => setTimeout(r, 20));
					dlgMount.dispose();
					expect(closeCount).toBe(0);
				});
				expect(diags).toEqual([]);
			},
		);

		// 4. addRegistryRowForTicket refuses nested read-only registry folder BEFORE prompting, and aborts on [A, B] -> [A, C]
		const frozenReg = join(rootA, "docs", "registries", "frozen", "files.csv");
		const writableReg = join(rootA, "docs", "registries", "files.csv");
		const wsNestedRo: Workspace = {
			id: "ws-nested-ro",
			root: rootA,
			name: "NestedRO",
			folders: [
				{ path: rootA, name: "A", primary: true },
				{ path: join(rootA, "docs", "registries", "frozen"), name: "FrozenRegs", readOnly: true },
			],
		};
		let mockDocsList: any[] = [];
		const waitForDocsMatch = async (expectedPath: string) => {
			const deadline = Date.now() + 10_000;
			while (Date.now() < deadline) {
				if (projectMod.docs().some((d) => stateMod.canonical(d.path) === stateMod.canonical(expectedPath))) return;
				await new Promise((r) => setTimeout(r, 15));
			}
		};
		await withMockBackendWs(
			(method, args) => {
				if (method === "docs") return mockDocsList;
				if (method === "read") return { path: String(args[0]), text: "name,status,ticket\nEQ-01,found,LIMS-1\n", mtime: 1 };
				if (method === "write") {
					writes.push(String(args[0]));
					return { mtime: 2 };
				}
				return null;
			},
			async () => {
				let disposeProj!: () => void;
				createRoot((d) => {
					disposeProj = d;
					projectMod.useProject();
				});
				try {
					mockDocsList = [{ path: frozenReg, name: "files.csv", group: "registries", exists: true }];
					stateMod.setState((s) => {
						s.workspace = wsNestedRo;
						s.project = { docs: "docs", registries: "docs/registries", tickets: "docs/tickets", schema: "schema", plans: "plans" } as any;
					});
					flush();
					await waitForDocsMatch(frozenReg);
					await projectDocsMod.addRegistryRowForTicket("LIMS-99");
					expect(activeOverlay).toBeNull(); // blocked before ask/choose
					expect(writes).toHaveLength(0);
					expect(stateMod.state.messages.some((m) => m.text.includes("read-only"))).toBe(true);

					// Same-Primary [A, B] -> [A, C] switch while addRegistryRowForTicket ask() is open aborts cleanly
					mockDocsList = [{ path: writableReg, name: "files.csv", group: "registries", exists: true }];
					stateMod.setState((s) => { s.workspace = wsAB; s.messages = []; });
					flush();
					await waitForDocsMatch(writableReg);
					const addP = projectDocsMod.addRegistryRowForTicket("LIMS-99");
					expect(await waitForDialog()).toBeTruthy();
					stateMod.setState((s) => { s.workspace = wsAC; });
					flush();
					finishDialog("EQ-99");
					await addP;
					expect(writes).toHaveLength(0);
				} finally {
					disposeProj();
				}
			},
		);

		// 5. generateErDiagramCommand guards workspaceKey() from entry AND activePath() on insert
		const cmdSrc = readSrc("src/view/commands.ts");
		const erFn = extractFnBody(cmdSrc, "async function generateErDiagramCommand()", 7000);
		expect(erFn.indexOf("const startWs = workspaceKey();")).toBeGreaterThan(-1);
		expect(erFn.indexOf("const startWs = workspaceKey();")).toBeLessThan(erFn.indexOf("await backend.files()"));
		expect(erFn).toContain("canonical(curActive) !== canonical(active)");

		const sqlPath = join(rootA, "schema", "tables.sql");
		const mdA = join(rootA, "docs", "note-a.md");
		const mdB = join(rootA, "docs", "note-b.md");
		await withMockBackendWs(
			(method, args) => {
				if (method === "files") return [sqlPath];
				if (method === "read") return { path: String(args[0]), text: "CREATE TABLE SAMPLES (\n\tID INT PRIMARY KEY,\n\tNAME VARCHAR(40)\n);\n", mtime: 1 };
				return null;
			},
			async () => {
				const modelA = makeFakeModel("# Note A\n", "markdown");
				const modelB = makeFakeModel("# Note B\n", "markdown");
				stateMod.documents.set(stateMod.canonical(mdA), { path: mdA, model: modelA, mtime: 1, savedVersion: 1, binary: false } as any);
				stateMod.documents.set(stateMod.canonical(mdB), { path: mdB, model: modelB, mtime: 1, savedVersion: 1, binary: false } as any);
				stateMod.setState((s) => {
					s.workspace = wsAB;
					s.project = { docs: "docs", registries: "docs/registries", tickets: "docs/tickets", schema: "schema", plans: "plans" } as any;
					s.groups = [{ tabs: [mdA, mdB], active: mdA }];
					s.activeGroup = 0;
				});
				flush();

				// Register a fake live editor handle so canInsert is true, then switch active tab to mdB before picking "insert"
				let inserted = false;
				const fakeLive: any = { insertText: () => (inserted = true) };
				liveBridgeMod.registerLiveEditor(0, fakeLive);
				try {
					commandsMod.runCommand("generate-er-diagram");
					const erDlg = await waitForDialog(500);
					expect(erDlg, `ER dialog did not open; messages=${JSON.stringify(stateMod.state.messages)}`).toBeTruthy();
					stateMod.setState((s) => { s.groups[0]!.active = mdB; });
					flush();
					finishDialog("insert");
					await new Promise((r) => setTimeout(r, 30));
					flush();
					expect(inserted).toBe(false);
					expect(stateMod.state.messages.some((m) => m.text.includes("no longer active"))).toBe(true);
				} finally {
					liveBridgeMod.unregisterLiveEditor(0, fakeLive);
				}
			},
		);
	});

	test("[C2-D4][REQ-12][KNOB-02][CTR-12][ERR-07] disableColumnBadgeSetting refuses silent user-settings fallback when read-only workspace settings own csvTable", async () => {
		const rootA = join("/ws", "ro-primary");
		const wsRoPrimary: Workspace = {
			id: "ws-ro-primary",
			root: rootA,
			name: "ROPrimary",
			folders: [{ path: rootA, name: "ROPrimary", primary: true, readOnly: true }],
		};
		const wsWritablePrimary: Workspace = {
			id: "ws-rw-primary",
			root: rootA,
			name: "RWPrimary",
			folders: [{ path: rootA, name: "RWPrimary", primary: true, readOnly: false }],
		};
		const saveCalls: Array<{ scope: string; patch: any }> = [];

		await withMockBackendWs(
			(method, args) => {
				if (method === "settings") {
					return {
						user: {},
						workspace: { csvTable: DEFAULT_CSV_TABLE_CONFIG },
						effective: structuredClone(DEFAULT_SETTINGS),
					};
				}
				if (method === "saveSettings") {
					saveCalls.push({ scope: String(args[0]), patch: args[1] });
					return structuredClone(DEFAULT_SETTINGS);
				}
				return null;
			},
			async () => {
				// 1. Primary RO + workspace owns csvTable -> must refuse, NEVER write user settings, emit error toast
				stateMod.setState((s) => { s.workspace = wsRoPrimary; s.messages = []; });
				flush();
				const okRo = await tableMod.disableColumnBadgeSetting("status", DEFAULT_CSV_TABLE_CONFIG, () => false);
				expect(okRo).toBe(false);
				expect(saveCalls).toHaveLength(0);
				expect(stateMod.state.messages.some((m) => m.kind === "error" && m.text.includes("read-only"))).toBe(true);
				expect(stateMod.state.messages.some((m) => m.text.includes("Turned off badge formatting"))).toBe(false);

				// 2. Primary writable + workspace owns csvTable -> saves to workspace scope and succeeds
				stateMod.setState((s) => { s.workspace = wsWritablePrimary; s.messages = []; });
				flush();
				const okRw = await tableMod.disableColumnBadgeSetting("status", DEFAULT_CSV_TABLE_CONFIG, () => false);
				expect(okRw).toBe(true);
				expect(saveCalls).toHaveLength(1);
				expect(saveCalls[0]!.scope).toBe("workspace");
				expect(stateMod.state.messages.some((m) => m.text.includes("Turned off badge formatting"))).toBe(true);
			},
		);
	});

	test("[C2-D5][REQ-10][REQ-18][CTR-05] liveBridge identity-checked unregisterTableFind & unregisterTableColumnJump prevent outgoing TableView from clobbering incoming TableView", () => {
		const calls: string[] = [];
		const openerA = (r?: boolean) => calls.push(`findA:${Boolean(r)}`);
		const openerB = (r?: boolean) => calls.push(`findB:${Boolean(r)}`);
		const jumperA = (c: number) => calls.push(`jumpA:${c}`);
		const jumperB = (c: number) => calls.push(`jumpB:${c}`);

		liveBridgeMod.registerTableFind(0, openerA);
		liveBridgeMod.registerTableColumnJump(0, jumperA);
		liveBridgeMod.registerTableFind(0, openerB);
		liveBridgeMod.registerTableColumnJump(0, jumperB);

		// Outgoing instance A unregistering MUST NOT clobber incoming instance B
		expect(liveBridgeMod.unregisterTableFind(0, openerA)).toBe(false);
		expect(liveBridgeMod.unregisterTableColumnJump(0, jumperA)).toBe(false);
		expect(liveBridgeMod.hasTableFind()).toBe(true);
		expect(liveBridgeMod.openTableFind(true)).toBe(true);
		expect(liveBridgeMod.jumpToTableColumn(2)).toBe(true);
		expect(calls).toEqual(["findB:true", "jumpB:2"]);

		// Incoming instance B unregistering cleans up cleanly
		expect(liveBridgeMod.unregisterTableFind(0, openerB)).toBe(true);
		expect(liveBridgeMod.unregisterTableColumnJump(0, jumperB)).toBe(true);
		expect(liveBridgeMod.hasTableFind()).toBe(false);

		// Real dual-TableView createRoot mount race: mount #1, mount #2, dispose #1 -> bridge stays registered to #2
		const path1 = join("/ws", "a.csv");
		const path2 = join("/ws", "b.csv");
		stateMod.documents.set(stateMod.canonical(path1), { path: path1, model: makeFakeModel("a,b\n1,2\n"), mtime: 1, savedVersion: 1, binary: false } as any);
		stateMod.documents.set(stateMod.canonical(path2), { path: path2, model: makeFakeModel("x,y\n3,4\n"), mtime: 1, savedVersion: 1, binary: false } as any);
		const m1 = trackRoot(() => tableMod.TableView({ path: path1, group: 0 }));
		flush();
		const m2 = trackRoot(() => tableMod.TableView({ path: path2, group: 0 }));
		flush();
		m1.dispose();
		flush();
		expect(liveBridgeMod.hasTableFind()).toBe(true);
		expect(liveBridgeMod.openTableFind(false)).toBe(true);
		expect(liveBridgeMod.jumpToTableColumn(1)).toBe(true);
		m2.dispose();
		flush();
		expect(liveBridgeMod.hasTableFind()).toBe(false);
	});

	test("[REQ-18] with a table in both halves of a split a jump goes to the half that is worked in", () => {
		const path = stateMod.canonical("/ws/both.csv");
		stateMod.documents.set(path, { path, model: makeFakeModel("a,b\n1,2\n3,4\n"), mtime: 1, savedVersion: 1, binary: false } as any);
		stateMod.setState((s: any) => { s.groups = [{ tabs: [path], active: path }, { tabs: [path], active: path }]; s.activeGroup = 1; s.centerView = "editors"; });
		flush();
		const first = trackRoot(() => tableMod.TableView({ path, group: 0 }));
		flush();
		expect(stateMod.revealInFront(path, { line: 3 })).toBe(false);
		const second = trackRoot(() => tableMod.TableView({ path, group: 1 }));
		flush();
		expect(stateMod.revealInFront(path, { line: 3 })).toBe(true);
		first.dispose(), second.dispose();
		flush();
	});

	test("[C2-D7][REQ-04][REQ-08][CTR-12][ERR-06][ERR-09] TableView guards disposed models, late read-only menu/edit transitions, multiline timer cleanup, and RO commitCell ghost advance", () => {
		const tvSrc = readSrc("src/view/editor/TableView.tsx");
		// All menu/QuickPick async handlers check isModelGone() after await
		for (const anchor of [
			"await about(row, menu)",
			'await chooseFromMenu("Hidden columns"',
			'title: "Group rows by column"',
		]) {
			const block = extractFnBody(tvSrc, anchor, 320);
			expect(block, `Missing isModelGone() guard after ${anchor}`).toContain("isModelGone()");
		}
		// The menus of a cell, a column, the new row and the table are asked there.
		for (const menu of ["`Actions for ${col}, row ${row + 1}`", "`Actions for column ${col}`", "`Actions for new row (${col})`", '"Table actions"']) expect(tvSrc).toMatch(new RegExp(`await chooseAbout\\(\\w+, \\(\\) => chooseFromMenu\\(${RegExp.escape(menu)}`));
		// Cell & ghost edit menu items guard writable before entering edit mode
		expect(extractFnBody(tvSrc, '} else if (picked === "edit") {', 220)).toContain("guardWritable()");
		expect(extractFnBody(tvSrc, 'if (picked === "edit-ghost") {', 220)).toContain("guardWritable()");
		// keptEdits & apply* check isModelGone()
		expect(extractFnBody(tvSrc, "const keptEdits =", 200)).toContain("isModelGone()");
		expect(extractFnBody(tvSrc, "const applyTextEdit =", 160)).toContain("isModelGone()");
		expect(extractFnBody(tvSrc, "const applyTextEdits =", 160)).toContain("isModelGone()");
		expect(extractFnBody(tvSrc, "const applyFullText =", 160)).toContain("isModelGone()");
		// commitCell checks !isReadOnly() before targeting ghost row on Tab/Enter
		const commitBlock = extractFnBody(tvSrc, "if (vis >= 0 && vis + 1 < list.length) {", 1500);
		expect(commitBlock).toContain("} else if (!isReadOnly()) {");
		// Shift+Enter multiline timer checks isModelGone() || isReadOnly() and cleans up on unmount
		expect(tvSrc).toContain("if (multilineTimer !== undefined) clearTimeout(multilineTimer);");
		expect(tvSrc).toContain("if (isModelGone() || isReadOnly()) return;");

		// Mounted behavioral check: disposing model while TableView is mounted does not throw on cleanup/find
		const csvPath = join("/ws", "disposed.csv");
		const model = makeFakeModel("id,status\nEQ-01,active\n", "csv");
		stateMod.documents.set(stateMod.canonical(csvPath), { path: csvPath, model, mtime: 1, savedVersion: 1, binary: false } as any);
		const mounted = trackRoot(() => tableMod.TableView({ path: csvPath, group: 0 }));
		flush();
		model.dispose();
		expect(() => liveBridgeMod.openTableFind(false)).not.toThrow();
		expect(() => mounted.dispose()).not.toThrow();
	});

	test("[REQ-07] what is pasted onto marked cells fills them, as in Excel, and which rows are meant is asked only past them", async () => {
		const g = globalThis as any;
		/** The rows after `raw` is pasted onto `down` by `right` cells from the second row's state on, and what was asked. */
		const pasted = async (raw: string, down: number, right: number, filter = "") => {
			const path = join("/ws", "marks.csv");
			const model = makeFakeModel("id,state,by\n1,open,AB\n2,done,CD\n3,open,EF\n4,done,GH\n5,done,IJ\n", "csv");
			stateMod.documents.set(stateMod.canonical(path), { path, model, mtime: 1, savedVersion: 1, binary: false } as any);
			g.__sslCaptureJsx = true;
			const { value: root, dispose } = trackRoot(() => tableMod.TableView({ path, group: 0 }) as any);
			try {
				flush();
				if (filter) {
					const box = (node: any): any => (Array.isArray(node) ? node.map(box).find(Boolean) : node?.props?.placeholder === "Filter rows" ? node : node?.props && box(node.props.children));
					box(root).props.onInput(filter);
					flush();
				}
				const el = {};
				const press = (key: string, shiftKey = false) => {
					root.props.onKeyDown({ key, shiftKey, target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} });
					flush();
				};
				for (const key of filter ? ["ArrowDown", "ArrowRight"] : ["ArrowDown", "ArrowDown", "ArrowRight"]) press(key);
				for (let i = 1; i < down; i++) press("ArrowDown", true);
				for (let i = 1; i < right; i++) press("ArrowRight", true);
				root.props.onPaste({ target: null, clipboardData: { getData: () => raw }, preventDefault() {} });
				await new Promise((next) => setTimeout(next, 5));
				const asked = activeOverlay ? "asked" : "";
				if (activeOverlay) finishDialog("Paste here");
				await new Promise((next) => setTimeout(next, 5));
				flush();
				return [asked, ...model.getValue().split("\n").slice(1, -1).map((line: string) => line.slice(2))];
			} finally {
				delete g.__sslCaptureJsx;
				dispose();
				forgetPlaces(path);
			}
		};
		const as = (...rows: string[]) => ["", "open,AB", ...rows];
		// One value goes into all of them, and into one alone.
		expect(await pasted("late", 3, 1)).toEqual(as("late,CD", "late,EF", "late,GH", "done,IJ"));
		expect(await pasted("late", 2, 2)).toEqual(as("late,late", "late,late", "done,GH", "done,IJ"));
		expect(await pasted("late", 1, 1)).toEqual(as("late,CD", "open,EF", "done,GH", "done,IJ"));
		// A row or a block, as often as it goes into them, and once where they are no whole number of it.
		expect(await pasted("late\tX", 3, 1)).toEqual(as("late,X", "late,X", "late,X", "done,IJ"));
		expect(await pasted("a\nb\n", 4, 1)).toEqual(as("a,CD", "b,EF", "a,GH", "b,IJ"));
		expect(await pasted("a\nb\n", 3, 1)).toEqual(as("a,CD", "b,EF", "done,GH", "done,IJ"));
		// Rows that a filter hides between the marked ones are left alone, and nothing is asked: they were marked.
		expect(await pasted("late", 3, 1, "done")).toEqual(["", "open,AB", "late,CD", "open,EF", "late,GH", "late,IJ"]);
		expect(await pasted("a\nb", 1, 1, "done")).toEqual(["asked", "open,AB", "a,CD", "open,EF", "b,GH", "done,IJ"]);
	});

	test("[REQ-04] a table that is opened has its first cell at hand, and a press beside the cells chooses none", async () => {
		const g = globalThis as any;
		/** Its rows lie in a box of their own, which can be scrolled. */
		const scroller = (node: any): any => (Array.isArray(node) ? node.map(scroller).find(Boolean) : [node?.props?.class].flat().includes("table-scroll") ? node : node?.props && !("each" in node.props) && typeof node.props.children !== "function" ? scroller(node.props.children) : undefined);
		/** The first two rows after the table got the keyboard that way, and after a value was pasted. */
		const pastedAfter = async (reach: (root: any, el: object) => unknown, scrollTop = 0, before: (root: any) => void = () => {}) => {
			const [path, text] = [join("/ws", "opened.csv"), "id,state\n1,open\n2,done\n"];
			const model = makeFakeModel(text, "csv");
			stateMod.documents.set(stateMod.canonical(path), { path, model, mtime: 1, savedVersion: 1, binary: false } as any);
			g.__sslCaptureJsx = true;
			const { value: root, dispose } = trackRoot(() => tableMod.TableView({ path, group: 0 }) as any);
			try {
				scroller(root).props.ref({ scrollTop, scrollLeft: 0, clientHeight: 400, scrollTo() {}, getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 400 }) });
				flush();
				const el = {};
				before(root);
				flush();
				// It is as it was left by then; what comes sooner is asked in the running app (running.come-back).
				await Promise.resolve();
				await reach(root, el);
				flush();
				// Taken by a cell it is in the text in a while; with none chosen nobody takes it.
				let taken = false;
				root.props.onPaste({ target: null, clipboardData: { getData: () => "X" }, preventDefault: () => (taken = true) });
				if (taken) await until(() => model.getValue() !== text);
				return model.getValue().split("\n").slice(1, 3);
			} finally {
				delete g.__sslCaptureJsx;
				dispose();
				forgetPlaces(path);
			}
		};
		const focused = (root: any, el: object) => root.props.onFocus({ target: el, currentTarget: el });
		const down = (root: any, el: object) => (flush(), root.props.onKeyDown({ key: "ArrowDown", target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} }));
		expect(await pastedAfter(focused)).toEqual(["X,open", "2,done"]);
		// The first arrow goes on from there.
		expect(await pastedAfter((root, el) => (focused(root, el), down(root, el)))).toEqual(["1,open", "X,done"]);
		/** The table hears of these, one after another: an event that it does not listen to goes by. What a hand does next comes in its own time ("then"), after all that the browser does in one go. */
		const hears = async (root: any, el: object, ...events: string[]) => {
			for (const event of events) {
				event === "then" ? await new Promise((go) => setTimeout(go)) : event === "focus" ? focused(root, el) : root.props[`on${event}`]?.({ target: el, currentTarget: el });
				// Between two of its events a browser does what was put off until just after the first.
				await Promise.resolve();
			}
		};
		// In the order of a browser: the focus comes while the mouse is still down, and after a finger has left again.
		const [mouse, finger] = [["PointerDown", "MouseDown", "focus"], ["PointerDown", "then", "PointerUp", "MouseDown", "focus", "MouseUp"]];
		// Pressed beside the cells, or a cell or a box in the table has the keyboard: none is chosen by that.
		expect(await pastedAfter((root, el) => hears(root, el, ...mouse))).toEqual(["1,open", "2,done"]);
		expect(await pastedAfter((root, el) => hears(root, el, ...finger))).toEqual(["1,open", "2,done"]);
		expect(await pastedAfter((root) => root.props.onFocus({ target: {}, currentTarget: {} }))).toEqual(["1,open", "2,done"]);
		// That press is over: gone away from and come back to, the table has its first cell at hand. So it is after a press on a
		// button in it, which has the focus then, and which the table hears no end of where it is let go outside.
		for (const press of [[...mouse, "then", "PointerUp", "MouseUp"], finger, ["PointerDown", "MouseDown", "then", "PointerUp", "MouseUp"], ["PointerDown", "MouseDown"]])
			expect(await pastedAfter((root, el) => hears(root, el, ...press, "then", "focus"))).toEqual(["X,open", "2,done"]);
		// The first cell is the first that is seen: of the rows that a filter leaves, and of the columns as they were moved.
		const seen = (node: any, is: (node: any) => boolean): any => {
			if (Array.isArray(node)) return node.reduce((found, one) => found ?? seen(one, is), undefined);
			const props = node?.props;
			if (!props || is(node)) return props && node;
			const { children, each, keyed, when } = props;
			if ("each" in props) return seen((each ?? []).map((item: unknown, at: number) => (keyed === false ? children(() => item, at) : children(item, () => at))), is);
			if ("when" in props && !when) return undefined;
			return seen(typeof children === "function" ? children(keyed ? when : () => when) : children, is);
		};
		const filter = (root: any) => seen(root, (node) => node.props.placeholder === "Filter rows").props.onInput("done");
		/** Alt+Left on the head of the second column puts it first; the file has it second as before. */
		const moveFirst = (root: any) => {
			const head = seen(root, (node) => node.type === "th" && node.props["data-col"] === 1);
			seen(head, (node) => node.props.class === "table-th-sort").props.onKeyDown({ key: "ArrowLeft", altKey: true, preventDefault() {} });
		};
		expect(await pastedAfter(focused, 0, filter)).toEqual(["1,open", "X,done"]);
		// Rows that were scrolled to stay where they are, and what is behind a dialog is not gone to.
		expect(await pastedAfter(focused, 240)).toEqual(["1,open", "2,done"]);
		expect(
			await pastedAfter((root, el) => {
				const dialog = trackRoot(() => Modal({ class: "dialog", label: "Stations", onClose: () => {}, children: null as any }));
				flush();
				focused(root, el);
				dialog.dispose();
				flush();
			}),
		).toEqual(["1,open", "2,done"]);
		// What was chosen stays: coming back to the table does not lead to its top.
		expect(await pastedAfter((root, el) => (focused(root, el), down(root, el), focused(root, el)))).toEqual(["1,open", "X,done"]);
		// The order of the columns is kept for the file, so this comes last.
		expect(await pastedAfter(focused, 0, moveFirst)).toEqual(["1,X", "2,done"]);
	});

	test("[REQ-01] blanks in a cell are seen: several keep their width, and the ones at an end of a value are dots and no text", () => {
		const g = globalThis as any;
		const path = join("/ws", "blanks.csv");
		const rows = ["G-1,Slate Bend,open", "G-2,Slate  Bend, open", 'G-3,"  Slate\tBend ",', 'G-4,"Slate\nBend",  ', 'G-5,"Slate\n  Bend\n",open'];
		const model = makeFakeModel(`id, site ,state\n${rows.join("\n")}\n`, "csv");
		stateMod.documents.set(stateMod.canonical(path), { path, model, mtime: 1, savedVersion: 1, binary: false } as any);
		/** What a cell draws, in one string: what stands in brackets is said of a sign, and is no text. */
		const drawn = (node: any): string => {
			if (Array.isArray(node)) return node.map(drawn).join("");
			if (typeof node === "string") return node;
			if (!node?.props) return "";
			const { when, fallback, children, each } = node.props;
			if (each) return each.map((item: unknown) => drawn(children(item, () => 0))).join("");
			if ("when" in node.props) return drawn(when ? (typeof children === "function" ? children(() => when) : children) : fallback);
			if (typeof node.type === "function" && "blanks" in node.props) {
				const sign = node.type(node.props);
				expect([sign.props.class, sign.props.children, sign.props.title]).toEqual(["table-blanks", undefined, sign.props["aria-label"]]);
				return `[${sign.props["aria-label"]}, ${sign.props.style.width}]`;
			}
			return drawn(children);
		};
		/** The cells of an element that is made of others, with the lists in it gone through. */
		const cells = (node: any, type: string): any[] => {
			if (Array.isArray(node)) return node.flatMap((one) => cells(one, type));
			if (!node?.props) return [];
			if (node.type === type && "data-col" in node.props) return [node];
			const { when, fallback, children, each, keyed } = node.props;
			if (each) return each.flatMap((item: unknown, at: number) => cells(keyed === false ? children(() => item, at) : children(item, () => at), type));
			if ("when" in node.props) return cells(when ? (typeof children === "function" ? children(() => when) : children) : fallback, type);
			return typeof children === "function" ? [] : cells(children, type);
		};
		g.__sslCaptureJsx = true;
		const { value: root, dispose } = trackRoot(() => tableMod.TableView({ path, group: 0 }) as any);
		try {
			flush();
			expect(cells(root, "th").map(drawn).slice(0, 3).map((said) => said.replace(/^\s+|\s+$/g, ""))).toEqual(["id", "[Begins with a blank, 1ch]site[Ends with a blank, 1ch]", "state"]);
			const body = cells(root, "td").slice(0, 15);
			expect(body.map(drawn)).toEqual([
				...["G-1", "Slate Bend", "open"],
				...["G-2", "Slate  Bend", "[Begins with a blank, 1ch]open"],
				...["G-3", "[Begins with 2 blanks, 2ch]Slate\tBend[Ends with a blank, 1ch]", ""],
				...["G-4", "Slate\nBend", "[Begins with 2 blanks, 2ch]"],
				...["G-5", "Slate   Bend[Ends with a line break, 1ch]", "open"],
			]);
			// Only where there are any: in all the others a line break is a blank, as it was.
			expect(body.flatMap((cell, at) => (cell.props.class["cell-spaced"] ? [at] : []))).toEqual([4, 7, 13]);
		} finally {
			delete g.__sslCaptureJsx;
			dispose();
			forgetPlaces(path);
		}
		expect(readSrc("src/view/editor/tableViewExtra.css")).toMatch(/\.cell-spaced[^{]*\{[^}]*white-space: pre;/);
		// However many there are, they take no more room than can be seen, and no time.
		const many = " ".repeat(200_000);
		expect(tableMod.valueDrawn(`${many}Slate${many}Bend${many}`)).toMatchObject({ before: many, words: `Slate${many}Bend`, after: many, spaced: true });
		const blanks = (n: number) => " ".repeat(n * 100);
		expect(growth((n) => `${blanks(n)}Slate${blanks(n)}Bend${blanks(n)}`, (text) => tableMod.valueDrawn(text))).toBeLessThan(LINEAR);
	});

	describe("an empty table", () => {
		/** An empty file in its table: what is done to it, the elements it is made of, and the text it has after. */
		const inEmpty = async (work: (at: { root: any; model: any; find: (is: (node: any) => boolean) => any; steps: string[] }) => unknown, name = "stations.csv", text = "") => {
			const g = globalThis as any;
			const path = join("/ws", name);
			const model = makeFakeModel(text, "csv");
			const steps: string[] = [];
			const push = model.pushEditOperations;
			model.pushStackElement = () => void steps.push("stop");
			model.pushEditOperations = (...edit: unknown[]) => (steps.push("edit"), push(...edit));
			model.undo = () => (steps.push("undo"), model.setValue(text));
			stateMod.documents.set(stateMod.canonical(path), { path, model, mtime: 1, savedVersion: 1, binary: false } as any);
			g.__sslCaptureJsx = true;
			const { value: root, dispose } = trackRoot(() => tableMod.TableView({ path, group: 0 }) as any);
			/** The first element that is drawn and is the one: what a condition leaves out is not. */
			const within = (node: any, is: (node: any) => boolean): any => {
				if (Array.isArray(node)) return node.map((one) => within(one, is)).find(Boolean);
				if (!node?.props) return undefined;
				if (is(node)) return node;
				const { when, fallback, children } = node.props;
				if ("when" in node.props) return when ? within(typeof children === "function" ? children(() => when) : children, is) : within(fallback, is);
				return typeof children === "function" ? undefined : within(children, is);
			};
			try {
				flush();
				await work({ root, model, steps, find: (is) => within(root, is) });
				await new Promise((next) => setTimeout(next, 5));
				flush();
				return model.getValue();
			} finally {
				delete g.__sslCaptureJsx;
				dispose();
				forgetPlaces(path);
			}
		};
		const paste = (root: any, raw: string) => {
			let taken = false;
			root.props.onPaste({ target: null, clipboardData: { getData: () => raw }, preventDefault: () => (taken = true) });
			return taken;
		};

		test("[REQ-07] what is pasted into it becomes the file, with the separator that the file has or brings, and one undo takes it back", async () => {
			const pasted = (raw: string, name?: string, text?: string) => inEmpty(({ root }) => paste(root, raw), name, text);
			// From a spreadsheet: tabs in between, and a line end after every row.
			expect(await pasted("id\tsite\nG-1\tSlate, lower Bend\nG-2\t\n")).toBe('id,site\nG-1,"Slate, lower Bend"\nG-2,\n');
			expect(await pasted("id\tsite\r\nG-1\tSlate Bend\r\n", "stations.tsv")).toBe("id\tsite\nG-1\tSlate Bend\n");
			// One column has nothing between its cells: a comma in one is a word's.
			expect(await pasted("site\nBend, lower\n")).toBe('site\n"Bend, lower"\n');
			// What is separated already goes in as it is, but for a file whose name says what separates its values.
			expect(await pasted('id,site\nG-1,"Slate, lower"\n')).toBe('id,site\nG-1,"Slate, lower"\n');
			expect(await pasted("id;site\r\nG-1; Slate, lower\r\n")).toBe("id;site\nG-1; Slate, lower\n");
			expect(await pasted("id;site\nG-1;Slate\n", "stations.tsv")).toBe("id\tsite\nG-1\tSlate\n");
			// Empty lines alone are an empty table too, and a file with other line ends keeps them.
			expect(await pasted("id\tsite\nG-1\tSlate", undefined, "\r\n")).toBe("id,site\r\nG-1,Slate\r\n");
			expect(await inEmpty(({ root }) => expect(paste(root, "\n")).toBe(false))).toBe("");
			await inEmpty(({ root, model, steps }) => {
				expect(paste(root, "id\tsite\nG-1\tSlate\n")).toBe(true);
				flush();
				expect(steps).toEqual(["stop", "edit", "stop"]);
				root.props.onKeyDown({ key: "z", ctrlKey: true, target: {}, currentTarget: {}, preventDefault() {}, stopPropagation() {} });
				expect([steps.at(-1), model.getValue()]).toEqual(["undo", ""]);
				flush();
				// The table is as empty as it was, and takes the next one.
				expect(paste(root, "id\tstage\n")).toBe(true);
				expect(model.getValue()).toBe("id,stage\n");
			});
		});

		test("[REQ-07] it says that nothing is there and offers to name its columns, and neither once there is something", async () => {
			const words = (node: any): string => (Array.isArray(node) ? node.map(words).join("") : typeof node === "function" ? words(node()) : node?.props ? words(node.props.children) : typeof node === "string" ? node : "");
			const line = (node: any) => node.props.class === "hint table-nothing";
			const problems = (node: any) => node.props.class === "hint warn table-problems";
			const named = async (answer: string | null) =>
				inEmpty(async ({ find }) => {
					expect(find(problems)).toBeUndefined();
					expect(words(find(line))).toBe("Nothing is in this file yet. Paste a table, or name its columns…");
					find((node) => node.type === "button" && words(node) === "name its columns…").props.onClick();
					await new Promise((next) => setTimeout(next, 5));
					finishDialog(answer);
					await new Promise((next) => setTimeout(next, 5));
				});
			expect(await named("id")).toBe("id\n");
			expect(await named(" id, site ,, reads; daily")).toBe('id,site,"reads; daily"\n');
			for (const nothing of [null, "", " , "]) expect(await named(nothing)).toBe("");
			await inEmpty(({ find }) => expect(find(line)).toBeUndefined(), "stations.csv", "id,site\n");
		});

		test("[REQ-18] in a read-only folder it takes nothing and offers nothing", async () => {
			stateMod.setState((s) => {
				s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true, readOnly: true }] } as any;
			});
			flush();
			expect(
				await inEmpty(({ root, find }) => {
					expect(find((node) => node.props.class === "hint table-nothing")).toBeDefined();
					expect(find((node) => node.type === "button" && node.props.class === "link" && node.props.children === "name its columns…")).toBeUndefined();
					paste(root, "id\tsite\n");
				}),
			).toBe("");
			expect(snapshot(stateMod.state).messages.map((m) => m.text).join()).toContain("read-only");
		});
	});

	test("[REQ-14] the line over a table goes to the row that has a cell too many", async () => {
		const g = globalThis as any;
		const path = join("/ws", "uneven.csv");
		const model = makeFakeModel("id,state\n1,open\n2,open,and a word\n3,done\n", "csv");
		stateMod.documents.set(stateMod.canonical(path), { path, model, mtime: 1, savedVersion: 1, binary: false } as any);
		const held: unknown[] = [];
		await withMockBackendWs(
			async (method, args) => (method === "clipboard" ? (held.push(args[0]), true) : null),
			async () => {
				g.__sslCaptureJsx = true;
				const find = (node: any, is: (node: any) => boolean): any => (Array.isArray(node) ? node.map((one) => find(one, is)).find(Boolean) : !node?.props ? undefined : is(node) ? node : find(node.props.children, is));
				const { value: root, dispose } = trackRoot(() => tableMod.TableView({ path, group: 0 }) as any);
				try {
					flush();
					await new Promise((next) => setTimeout(next, 10));
					const line = find(root, (node) => node.props.class === "hint warn table-problems");
					find(line, (node) => node.type === "button").props.onClick();
					flush();
					const el = {};
					root.props.onKeyDown({ key: "c", ctrlKey: true, target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} });
					await new Promise((next) => setTimeout(next, 10));
					expect(held).toEqual(["2"]);
				} finally {
					delete g.__sslCaptureJsx;
					dispose();
					forgetPlaces(path);
				}
			},
		);
	});

	test("[REQ-09] a table is as it was left when one comes back to its tab, and after its file is renamed, and opens at its top once it was closed", async () => {
		const g = globalThis as any;
		const [path, renamed] = [stateMod.canonical(join("/ws", "left.csv")), stateMod.canonical(join("/ws", "left-2.csv"))];
		const model = makeFakeModel("id,state,by,ticket\n1,open,AB,LAB-7\n2,done,CD,LAB-8\n3,open,EF,LAB-7\n4,done,GH,LAB-8\n", "csv");
		const at = (file: string, doc = model) => stateMod.documents.set(file, { path: file, model: doc, mtime: 1, savedVersion: 1, binary: false } as any);
		at(path);
		const held: unknown[] = [];
		await withMockBackendWs(
			async (method, args) => (method === "clipboard" ? (held.push(args[0]), true) : null),
			async () => {
				g.__sslCaptureJsx = true;
				const find = (node: any): any => (Array.isArray(node) ? node.map(find).find(Boolean) : node?.props?.placeholder === "Filter rows" ? node : node?.props && find(node.props.children));
				const el = {};
				/** Shows the table, does something in it, says which cells are marked and which one the rows have above that, and leaves the tab. */
				const shown = async (file: string, act?: (press: (key: string, more?: object) => void, filter: (words: string) => void) => void) => {
					const { value: root, dispose } = trackRoot(() => tableMod.TableView({ path: file, group: 0 }) as any);
					const press = (key: string, more: object = {}) => {
						root.props.onKeyDown({ key, shiftKey: false, target: el, currentTarget: el, preventDefault() {}, stopPropagation() {}, ...more });
						flush();
					};
					const wait = async () => (await new Promise((next) => setTimeout(next, 10)), flush());
					try {
						flush();
						await wait();
						act?.(press, (words) => (find(root).props.onInput(words), flush()));
						held.length = 0;
						const place = [press("c", { ctrlKey: true }), await wait(), held.at(-1) ?? ""].at(-1);
						if (!place) return "";
						press("ArrowUp");
						press("c", { ctrlKey: true });
						await wait();
						for (const [key, more] of [["ArrowDown", {}], ["ArrowLeft", {}], ["ArrowRight", { shiftKey: true }]] as const) press(key, more);
						return [place, held.at(-1)];
					} finally {
						dispose();
						await wait();
					}
				};
				try {
					const left = await shown(path, (press, filter) => {
						filter("done");
						for (const key of ["ArrowDown", "ArrowDown", "ArrowRight"]) press(key);
						press("ArrowRight", { shiftKey: true });
					});
					// The row above it is the second one: the filter hides the third.
					expect(left).toEqual(["done\tGH", "CD"]);
					expect(await shown(path)).toEqual(left);
					// The rows of a ticket that are asked for on the way in are all shown, whatever the table was filtered by.
					forgetPlaces();
					await shown(path, (_, filter) => filter("done"));
					tableRowsMod.askRows(path, "LAB-7");
					expect(await shown(path, (press) => ["ArrowDown", "ArrowDown", "ArrowRight", "ArrowRight"].forEach((key) => press(key)))).toEqual(["EF", "AB"]);
					forgetPlaces();
					await shown(path, (press, filter) => {
						filter("done");
						for (const key of ["ArrowDown", "ArrowDown", "ArrowRight"]) press(key);
						press("ArrowRight", { shiftKey: true });
					});
					// Under another name: the views are asked where one is before the path is another one.
					placesGoAlong(path, renamed);
					at(renamed);
					expect(await shown(renamed)).toEqual(left);
					// Other columns are another table: what was filtered and chosen in the one says nothing of it.
					at(renamed, makeFakeModel("name,state,by\n1,open,AB\n2,done,CD\n3,open,EF\n4,done,GH\n5,done,IJ\n", "csv"));
					expect([await shown(renamed), await shown(path)]).toEqual(["", ""]);
				} finally {
					delete g.__sslCaptureJsx;
					for (const file of [path, renamed]) stateMod.documents.delete(file);
					forgetPlaces();
				}
			},
		);
	});

	test("[REQ-09] the line of the chosen cell is kept for a restart and for a view of another kind, and a table that has it opens there", async () => {
		const g = globalThis as any;
		const path = stateMod.canonical(join("/ws", "line.csv"));
		const model = makeFakeModel("id,state,by\n1,open,AB\n2,done,CD\n3,open,EF\n", "csv");
		const lines = () => model.getValue().split("\n") as string[];
		Object.assign(model, {
			getPositionAt: (at: number) => {
				const above = model.getValue().slice(0, at).split("\n");
				return { lineNumber: above.length, column: above.at(-1)!.length + 1 };
			},
			getLineCount: () => lines().length,
			getLineMaxColumn: (line: number) => lines()[line - 1]!.length + 1,
			getOffsetAt: ({ lineNumber, column }: { lineNumber: number; column: number }) => lines().slice(0, lineNumber - 1).join("\n").length + (lineNumber > 1 ? 1 : 0) + column - 1,
		});
		stateMod.documents.set(path, { path, model, mtime: 1, savedVersion: 1, binary: false } as any);
		const held: unknown[] = [];
		await withMockBackendWs(
			async (method, args) => (method === "clipboard" ? (held.push(args[0]), true) : null),
			async () => {
				const before = snapshot(stateMod.state).workspace;
				stateMod.setState((s) => { s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] } as any; });
				flush();
				await stateMod.restoreTabs();
				g.__sslCaptureJsx = true;
				const el = {};
				/** What Ctrl+C has right after the table opened, once these keys were pressed. */
				const shown = async (...keys: string[]) => {
					const { value: root, dispose } = trackRoot(() => tableMod.TableView({ path, group: 0 }) as any);
					try {
						for (const [key, more] of [["", {}], ...keys.map((key) => [key, {}]), ["c", { ctrlKey: true }], ["", {}]] as const) {
							if (key) root.props.onKeyDown({ key, shiftKey: false, target: el, currentTarget: el, preventDefault() {}, stopPropagation() {}, ...(more as object) });
							flush();
							await new Promise((next) => setTimeout(next, 10));
							flush();
						}
						return held.splice(0).at(-1);
					} finally {
						dispose();
					}
				};
				try {
					expect(await shown("ArrowDown", "ArrowDown", "ArrowRight")).toBe("done");
					expect(stateMod.rememberedPlace(path)).toEqual({ line: 3, column: 3, top: 1 });
					// A restart, or a text that is a table now.
					forgetPlaces();
					stateMod.rememberPlace(path, { line: 4, column: 8, top: 1 });
					expect(await shown()).toBe("EF");
					// At the top there is nothing to go to.
					forgetPlaces();
					stateMod.rememberPlace(path, { line: 1, column: 1, top: 1 });
					expect(await shown()).toBeUndefined();
				} finally {
					delete g.__sslCaptureJsx;
					stateMod.setState((s) => { s.workspace = before as any; });
					flush();
					stateMod.documents.delete(path);
					forgetPlaces();
				}
			},
		);
	});

	test("[REQ-07] cells that are copied, pasted, filled or emptied say nothing over the table, except what was left out or not copied", async () => {
		const g = globalThis as any;
		const path = join("/ws", "quiet.csv");
		const model = makeFakeModel("id,state,by\n1,open,AB\n2,done,CD\n3,open,EF\n", "csv");
		stateMod.documents.set(stateMod.canonical(path), { path, model, mtime: 1, savedVersion: 1, binary: false } as any);
		const held: unknown[] = [];
		let takes = true;
		await withMockBackendWs(
			async (method, args) => (method === "clipboard" ? (held.push(args[0]), takes) : null),
			async () => {
				g.__sslCaptureJsx = true;
				const { value: root, dispose } = trackRoot(() => tableMod.TableView({ path, group: 0 }) as any);
				/** What stands over the table after it. */
				const after = async (work: () => unknown) => {
					stateMod.setState((s) => { s.messages = []; });
					flush();
					work();
					await new Promise((next) => setTimeout(next, 30));
					flush();
					return snapshot(stateMod.state).messages.map((m) => m.text);
				};
				const el = {};
				const press = (key: string, more: object = {}) => {
					root.props.onKeyDown({ key, shiftKey: false, target: el, currentTarget: el, preventDefault() {}, stopPropagation() {}, ...more });
					flush();
				};
				const paste = (raw: string) => root.props.onPaste({ target: null, clipboardData: { getData: () => raw }, preventDefault() {} });
				try {
					flush();
					for (const key of ["ArrowDown", "ArrowRight"]) press(key);
					expect(await after(() => press("c", { ctrlKey: true }))).toEqual([]);
					press("ArrowDown", { shiftKey: true });
					expect(await after(() => press("c", { ctrlKey: true }))).toEqual([]);
					expect(held).toEqual(["open", "open\ndone"]);
					expect(await after(() => paste("late"))).toEqual([]);
					expect(await after(() => press("Delete"))).toEqual([]);
					expect(await after(() => paste("a\nb"))).toEqual([]);
					expect(await after(() => press("d", { ctrlKey: true }))).toEqual([]);
					expect(model.getValue()).toBe("id,state,by\n1,a,AB\n2,a,CD\n3,open,EF\n");
					expect(await after(() => paste("x\ty\tz"))).toEqual(["Pasted 2 × 2 cells (Ctrl+Z to undo). The last column copied was left out: there is no column for it after the last one shown."]);
					takes = false;
					expect((await after(() => press("c", { ctrlKey: true }))).join()).toStartWith("Could not reach the clipboard.");
				} finally {
					delete g.__sslCaptureJsx;
					dispose();
				}
			},
		);
	});

	test("[C2-D8][REQ-16][CTR-11] isPrimaryDatabaseRegistryPath uses longest-prefix folder ownership so nested Secondary inside Primary is never misclassified as Primary", () => {
		const primaryRoot = join("/ws", "main-repo");
		const nestedSecondary = join(primaryRoot, "vendor");
		const refRo = join("/ws", "frozen-ref");

		// Case 1: Secondary nested inside Primary
		stateMod.setState((s) => {
			s.workspace = {
				id: "nested-sec",
				root: primaryRoot,
				name: "NestedSec",
				folders: [
					{ path: primaryRoot, name: "Main", primary: true },
					{ path: nestedSecondary, name: "Vendor", primary: false },
				],
			};
		});
		flush();
		expect(tableMod.isPrimaryDatabaseRegistryPath(join(primaryRoot, "docs", "registries", "database.csv"))).toBe(true);
		expect(tableMod.isPrimaryDatabaseRegistryPath(join(primaryRoot, "docs", "registries", "database.tab"))).toBe(true);
		expect(tableMod.isPrimaryDatabaseRegistryPath(join(nestedSecondary, "docs", "registries", "database.csv"))).toBe(false);
		expect(tableMod.isPrimaryDatabaseRegistryPath(join(nestedSecondary, "docs", "registries", "database.tsv"))).toBe(false);
		expect(tableMod.isPrimaryDatabaseRegistryPath(join(primaryRoot, "docs", "registries", "files.csv"))).toBe(false);

		// Case 2: Primary at index 1 (secondary RO at index 0)
		stateMod.setState((s) => {
			s.workspace = {
				id: "primary-idx-1",
				root: primaryRoot,
				name: "PrimaryIdx1",
				folders: [
					{ path: refRo, name: "Frozen Ref", readOnly: true },
					{ path: primaryRoot, name: "Main", primary: true },
				],
			};
		});
		flush();
		expect(tableMod.isPrimaryDatabaseRegistryPath(join(primaryRoot, "docs", "registries", "database.tsv"))).toBe(true);
		expect(tableMod.isPrimaryDatabaseRegistryPath(join(refRo, "docs", "registries", "database.csv"))).toBe(false);
	});

	test("[C2-D9][REQ-04][REQ-06] keyToActiveCell initializes cell focus on navigation keys when activeCell is null without overwriting on stray letter keys", () => {
		const tvSrc = readSrc("src/view/editor/TableView.tsx");
		const block = extractFnBody(tvSrc, "const keyToActiveCell = (e: KeyboardEvent): boolean => {", 1300);
		expect(block).toContain("if (!ac) {");
		expect(block).toContain("const isNavKey =");
		expect(block).toContain("if (!isNavKey) return false;");
		expect(block).toContain("focusCell(row, col);");
		expect(block).toContain("if (!isReadOnly()) {");
		expect(block).toContain("focusGhostCell(cols[0]!);");
	});

	test("[C2-D10][REQ-05][REQ-09][CTR-05][STATE-08] real Solid 2.0.3 createRoot mounts of TableView (writable/RO/secondary), CsvFormatDialog & CsvCodeCheckDialog emit 0 dev diagnostics; picker & filter scroll clamping hold", async () => {
		const primaryRoot = join("/ws", "lab");
		const nestedRo = join(primaryRoot, "locked");
		const secondaryRoot = join("/ws", "shared");
		stateMod.setState((s) => {
			s.workspace = {
				id: "solid-mount-ws",
				root: primaryRoot,
				name: "Lab",
				folders: [
					{ path: secondaryRoot, name: "Shared" },
					{ path: primaryRoot, name: "Lab", primary: true },
					{ path: nestedRo, name: "Locked", readOnly: true },
				],
			};
		});
		const csvA = join(primaryRoot, "docs", "registries", "database.csv");
		const tabRo = join(nestedRo, "files.tab");
		const tsvSec = join(secondaryRoot, "settings.tsv");
		stateMod.documents.set(stateMod.canonical(csvA), { path: csvA, model: makeFakeModel("object,kind,status,note\nSAMPLES,table,active,Core\n", "csv"), mtime: 1, savedVersion: 1, binary: false } as any);
		stateMod.documents.set(stateMod.canonical(tabRo), { path: tabRo, model: makeFakeModel("path\tstatus\nsrc/a.ssl\tdone\n", "csv"), mtime: 1, savedVersion: 1, binary: false } as any);
		stateMod.documents.set(stateMod.canonical(tsvSec), { path: tsvSec, model: makeFakeModel("key\tvalue\nEQ-01\tBench Unit 01\n", "csv"), mtime: 1, savedVersion: 1, binary: false } as any);
		flush();

		const diags = await captureSolidDiagnostics(() => {
			for (const [idx, p] of [csvA, tabRo, tsvSec].entries()) {
				const m = trackRoot(() => tableMod.TableView({ path: p, group: idx }));
				flush();
				m.dispose();
				flush();
			}
			const sampleTable = parseCsv("object,status\nSAMPLES,active\nBATCHES,done\n");
			const mFmt = trackRoot(() => fmtDialogMod.CsvFormatDialog({ table: sampleTable, initialColumn: "status", onClose() {} }));
			flush();
			mFmt.dispose();
			const mChk = trackRoot(() =>
				chkDialogMod.CsvCodeCheckDialog({
					table: sampleTable,
					filteredRows: sampleTable.rows,
					hasActiveFilters: false,
					selectedRow: { index: 0, cells: sampleTable.rows[0]! },
					initialColumn: 0,
					defaultExclude: "docs/**",
					onRun() {},
					onClose() {},
				}),
			);
			flush();
			mChk.dispose();
		});
		expect(diags).toEqual([]);

		// Filter popover scroll guard: closes when column header scrolls outside .table-scroll bounds, remeasures while visible
		const scrollRect = { left: 100, right: 700, top: 60 };
		expect(tableMod.filterPopoverScrollAction({ left: 200, right: 320, bottom: 92 }, scrollRect)).toBe("remeasure");
		expect(tableMod.filterPopoverScrollAction({ left: 20, right: 100, bottom: 92 }, scrollRect)).toBe("close");
		expect(tableMod.filterPopoverScrollAction({ left: 700, right: 820, bottom: 92 }, scrollRect)).toBe("close");
		expect(tableMod.filterPopoverScrollAction({ left: 200, right: 320, bottom: 55 }, scrollRect)).toBe("close");

		// Cell picker viewport clamping + dynamic max-height + upward flip near bottom edge
		const nearBottom = tableMod.computeCellPickerStyle(
			{ left: 1120, top: 760, right: 1260, bottom: 788, width: 140, height: 28 },
			20,
			{ width: 1280, height: 800 },
		);
		expect(Number.parseInt(String(nearBottom.left), 10)).toBeLessThanOrEqual(1280 - 220 - 8);
		expect(Number.parseInt(String(nearBottom.top), 10)).toBeLessThan(760); // flipped upward
		expect(Number.parseInt(String(nearBottom["max-height"]), 10)).toBeGreaterThan(0);
		expect(Number.parseInt(String(nearBottom["max-height"]), 10)).toBeLessThanOrEqual(250);

		// Tight viewport clamps max-height below 250px so listbox scrolls inside viewport
		const tight = tableMod.computeCellPickerStyle(
			{ left: 40, top: 120, right: 200, bottom: 148, width: 160, height: 28 },
			20,
			{ width: 720, height: 280 },
		);
		expect(Number.parseInt(String(tight["max-height"]), 10)).toBeLessThanOrEqual(120);
	});

	test("[C2-D11][REQ-04][REQ-06][REQ-18][CTR-06] dynamic navigator.platform keyOs/modKeyLabel, ghost row Shift+Enter multiline, and untitled CSV ReviewView mount", async () => {
		currentPlatform = "MacIntel";
		expect(tableMod.currentKeyOs()).toBe("mac");
		expect(tableMod.tableModKeyLabel()).toBe("Cmd");

		currentPlatform = "Win32";
		expect(tableMod.currentKeyOs()).toBe("windows");
		expect(tableMod.tableModKeyLabel()).toBe("Ctrl");

		currentPlatform = "Linux x86_64";
		expect(tableMod.currentKeyOs()).toBe("other");
		expect(tableMod.tableModKeyLabel()).toBe("Ctrl");

		// Ghost row editor supports Shift+Enter / Alt+Enter multiline textarea upgrade
		const tvSrc = readSrc("src/view/editor/TableView.tsx");
		const ghostBlock = extractFnBody(tvSrc, "when={openGhostEdit()}", 5500);
		expect(ghostBlock).toContain('class="table-cell-multiline"');
		expect(ghostBlock).toContain('if (e.key === "Enter" && (e.shiftKey || e.altKey))');
		expect(ghostBlock).toContain("forceMultiline: true");

		// ReviewView detects untitled CSV by language === "csv" and mounts with 0 Solid diagnostics
		const revSrc = readSrc("src/view/editor/Review.tsx");
		expect(revSrc).toContain('const isCsvReview = /\\.(csv|tsv|tab)$/i.test(r.path ?? "") || r.language === "csv";');

		const diags = await captureSolidDiagnostics(async () => {
			await reviewMod.openComparison({
				title: "Untitled CSV Diff",
				path: "untitled:1",
				before: "id,status\nEQ-01,draft\n",
				after: "id,status\nEQ-01,active\n",
				beforeLabel: "Before",
				afterLabel: "After",
				language: "csv",
			});
			flush();
			const mounted = trackRoot(() => reviewMod.ReviewView());
			flush();
			mounted.dispose();
			reviewMod.closeReview();
			flush();
		});
		expect(diags).toEqual([]);
	});

	// =========================================================================
	// Cycle 3 Red->Green Behavioral Ratchets (C3-1, C3-2, C3-3, C3-5..C3-9)
	// =========================================================================

	test("[C3-1][REQ-04][REQ-05][REQ-09][REQ-10][STATE-02][STATE-08] TableView guards IME composition (isComposing / keyCode 229) across every keydown handler", () => {
		// 1. Exported IME helper recognizes both standard isComposing and legacy keyCode 229
		const isIme = (tableMod as any).isImeComposing as ((e: { isComposing?: boolean; keyCode?: number }) => boolean) | undefined;
		expect(typeof isIme).toBe("function");
		expect(isIme!({ isComposing: true, keyCode: 13 })).toBe(true);
		expect(isIme!({ isComposing: false, keyCode: 229 })).toBe(true);
		expect(isIme!({ isComposing: false, keyCode: 13 })).toBe(false);

		// 2. Every interactive keydown handler in TableView.tsx invokes isImeComposing before acting
		const tvSrc = readSrc("src/view/editor/TableView.tsx");
		const keyAnchors = [
			"const onCellKey = (e: KeyboardEvent,",
			"const keyToActiveCell = (e: KeyboardEvent): boolean => {",
			"const onGhostKey = (e: KeyboardEvent,",
			'placeholder="Find in table…"',
			'aria-label="Replace with"',
			'class="table-cell-multiline"',
			'role="combobox"',
		];
		for (const anchor of keyAnchors) {
			const slice = extractFnBody(tvSrc, anchor, 1800);
			expect(slice, `Missing isImeComposing guard near: ${anchor}`).toContain("isImeComposing(");
		}
		// Window Escape handlers (find/selection + filter popover) also guard IME composition
		expect(extractFnBody(tvSrc, "const hasSelectionOrFind =", 650)).toContain("isImeComposing(");
		expect(extractFnBody(tvSrc, "const hasFilterMenu =", 650)).toContain("isImeComposing(");
	});

	test("[C3-2][REQ-12][REQ-15][REQ-16][REQ-18][CTR-03][CTR-11][STATE-04][STATE-07][ERR-09] same-Primary untitled [A,B]->[A,C] workspaceResetEpoch() aborts in-flight export, badge save, and CsvFormatDialog save without relying on workspaceKey changes", async () => {
		const rootA = join("/ws", "same-prim-a");
		const rootB = join("/ws", "same-prim-b");
		const rootC = join("/ws", "same-prim-c");
		// Intentionally NO `id` and NO `file` -> workspaceKeyOf returns the EXACT SAME rootA for both!
		const wsAB: Workspace = {
			root: rootA,
			name: "Lab A",
			folders: [
				{ path: rootA, name: "Lab A", primary: true },
				{ path: rootB, name: "Lab B" },
			],
		};
		const wsAC: Workspace = {
			root: rootA,
			name: "Lab A",
			folders: [
				{ path: rootA, name: "Lab A", primary: true },
				{ path: rootC, name: "Lab C" },
			],
		};
		expect(stateMod.workspaceKey(wsAB)).toBe(stateMod.workspaceKey(wsAC));

		const srcCsv = join(rootA, "docs", "registries", "files.csv");
		const writes: string[] = [];
		const saveCalls: Array<{ scope: string; patch: any }> = [];
		let deferSettings = false;
		let deferSaveSettings = false;
		let settingsDeferred: { resolve: (v: any) => void } | null = null;
		let saveSettingsDeferred: { resolve: (v: any) => void } | null = null;

		await withMockBackendWs(
			(method, args) => {
				if (method === "workspace") return wsAB;
				if (method === "sizes") return {};
				if (method === "files") return [];
				if (method === "recent" || method === "docs" || method === "problems" || method === "themes") return [];
				if (method === "project") return { docs: "docs", registries: "docs/registries", tickets: "docs/tickets", schema: "schema", plans: "plans" };
				if (method === "gitStatus") return { branch: "", dirty: false, entries: [] };
				if (method === "write") {
					writes.push(String(args[0]));
					return { mtime: 2 };
				}
				if (method === "settings") {
					if (deferSettings) {
						deferSettings = false;
						return new Promise((resolve) => {
							settingsDeferred = { resolve };
						});
					}
					return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
				}
				if (method === "saveSettings") {
					saveCalls.push({ scope: String(args[0]), patch: args[1] });
					if (deferSaveSettings) {
						deferSaveSettings = false;
						return new Promise((resolve) => {
							saveSettingsDeferred = { resolve };
						});
					}
					return structuredClone(DEFAULT_SETTINGS);
				}
				return null;
			},
			async (pushEvent) => {
				stateMod.setState((s) => {
					s.workspace = wsAB;
					s.messages = [];
				});
				flush();

				// 1. exportTableRowsToFile suspended mid-ask while untitled [A,B]->[A,C] reset increments workspaceResetEpoch()
				const expP = tableMod.exportTableRowsToFile({
					path: srcCsv,
					owningRoot: rootA,
					headers: ["id"],
					bodyRows: [["EQ-1"]],
					hasHeader: true,
					hasActiveFilters: false,
					fmt: "csv",
					isDisposed: () => false,
				});
				expect(await waitForDialog()).toBeTruthy();
				const epochBefore = stateMod.workspaceResetEpoch();
				const changed = stateMod.handleRemoteWorkspaceChange(wsAC, "reset");
				await until(() => stateMod.workspaceResetEpoch() > epochBefore);
				expect(stateMod.workspaceResetEpoch()).toBeGreaterThan(epochBefore);
				finishDialog("docs/registries/leaked-epoch.csv");
				expect(await expP).toBe(false);
				expect(writes).toHaveLength(0);
				// The rest of the change reads the settings too: on a busy machine it took the answer that is held back below.
				await changed;

				// 2. disableColumnBadgeSetting suspended mid-backend.settings() aborts when workspaceResetEpoch() bumps
				stateMod.setState((s) => { s.workspace = wsAB; s.messages = []; });
				flush();
				deferSettings = true;
				const badgeP = tableMod.disableColumnBadgeSetting("status", DEFAULT_CSV_TABLE_CONFIG, () => false);
				await until(() => settingsDeferred !== null);
				const badgeEpoch = stateMod.workspaceResetEpoch();
				const changedAgain = stateMod.handleRemoteWorkspaceChange(wsAC, "reset");
				await until(() => stateMod.workspaceResetEpoch() > badgeEpoch);
				settingsDeferred?.resolve({ user: {}, workspace: { csvTable: DEFAULT_CSV_TABLE_CONFIG }, effective: structuredClone(DEFAULT_SETTINGS) });
				settingsDeferred = null;
				expect(await badgeP).toBe(false);
				expect(saveCalls).toHaveLength(0);
				await changedAgain;

				// 3. saveCsvFormatConfig suspended mid-saveSetting aborts without false success toast or closing dialog on epoch bump
				const saveFmt = (fmtDialogMod as any).saveCsvFormatConfig as
					| ((opts: { scope: "user" | "workspace"; enabled: boolean; rules: any[]; isMounted: () => boolean; onSuccess: () => void }) => Promise<boolean>)
					| undefined;
				expect(typeof saveFmt).toBe("function");
				let closed = false;
				stateMod.setState((s) => { s.workspace = wsAB; s.messages = []; });
				flush();
				deferSaveSettings = true;
				const fmtP = saveFmt!({
					scope: "workspace",
					enabled: true,
					rules: [],
					isMounted: () => true,
					onSuccess: () => { closed = true; },
				});
				await new Promise((r) => setTimeout(r, 20));
				pushEvent("workspaceChanged", { workspace: wsAC, reason: "reset" });
				await new Promise((r) => setTimeout(r, 30));
				flush();
				saveSettingsDeferred?.resolve(structuredClone(DEFAULT_SETTINGS));
				saveSettingsDeferred = null;
				expect(await fmtP).toBe(false);
				expect(closed).toBe(false);
				expect(stateMod.state.messages.some((m) => m.text.includes("Saved CSV column formatting"))).toBe(false);

				// 4. Mounted TableView clears pending persist timer, dialogs, active code check & ephemeral state on onWorkspaceFullReset
				const tvSrc = readSrc("src/view/editor/TableView.tsx");
				const resetBlock = extractFnBody(tvSrc, "onWorkspaceFullReset(() => {", 1200);
				expect(resetBlock).toContain("pendingPersist = null");
				expect(resetBlock).toContain("stopCodeCheck");
				expect(resetBlock).toContain("setFormatDialog");
				expect(resetBlock).toContain("setCheckDialog");
				expect(resetBlock).toContain("setEditingRaw(null)");
				expect(resetBlock).toContain("cancelActiveDrag?.()");
				expect(resetBlock).toContain("cancelActiveFillDrag?.()");
				expect(tvSrc).toContain("workspaceResetEpoch");
			},
		);
	});

	test("[C3-3][REQ-12][KNOB-02] CsvFormatDialog.fromDraft preserves literal __proto__/constructor/toString/hasOwnProperty without prototype pollution", () => {
		const cfg = fmtDialogMod.fromDraft(true, [
			{
				id: 1,
				columnsText: "prop",
				fallback: "none",
				search: "",
				entries: [
					{ id: 10, value: "__proto__", tone: "error" },
					{ id: 11, value: "constructor", tone: "warn" },
					{ id: 12, value: "toString", tone: "active" },
					{ id: 13, value: "hasOwnProperty", tone: "done" },
				],
			},
		]);
		const vals = cfg.rules[0]!.values;
		expect(Object.getPrototypeOf(vals)).toBe(Object.prototype);
		expect(Object.hasOwn(vals, "__proto__")).toBe(true);
		expect(vals["__proto__"]).toBe("error");
		expect(Object.getOwnPropertyDescriptor(vals, "constructor")?.value).toBe("warn");
		expect(Object.getOwnPropertyDescriptor(vals, "toString")?.value).toBe("active");
		expect(Object.getOwnPropertyDescriptor(vals, "hasOwnProperty")?.value).toBe("done");
	});

	test("[C3-5][REQ-04][REQ-06][CTR-04][CTR-12][STATE-02][ERR-06] live read-only transition or external column removal closes stranded ghost and body cell editors", () => {
		const shouldClose = (tableMod as any).shouldCloseActiveEditor as
			| ((ed: { ghost: boolean; row?: number; column: number } | null, ctx: { readOnly: boolean; colCount: number; rowCount: number; hiddenCols: ReadonlySet<number> }) => boolean)
			| undefined;
		expect(typeof shouldClose).toBe("function");
		expect(shouldClose!(null, { readOnly: true, colCount: 2, rowCount: 2, hiddenCols: new Set() })).toBe(false);
		// Live RO toggle closes BOTH ghost and body editors
		expect(shouldClose!({ ghost: true, column: 0 }, { readOnly: true, colCount: 2, rowCount: 2, hiddenCols: new Set() })).toBe(true);
		expect(shouldClose!({ ghost: false, row: 0, column: 0 }, { readOnly: true, colCount: 2, rowCount: 2, hiddenCols: new Set() })).toBe(true);
		// External column delete closes ghost and body editors past colCount
		expect(shouldClose!({ ghost: true, column: 2 }, { readOnly: false, colCount: 2, rowCount: 2, hiddenCols: new Set() })).toBe(true);
		expect(shouldClose!({ ghost: false, row: 0, column: 2 }, { readOnly: false, colCount: 2, rowCount: 2, hiddenCols: new Set() })).toBe(true);
		// External row delete closes body editor past rowCount, keeps ghost editor alive when column still exists
		expect(shouldClose!({ ghost: false, row: 3, column: 0 }, { readOnly: false, colCount: 2, rowCount: 2, hiddenCols: new Set() })).toBe(true);
		expect(shouldClose!({ ghost: true, column: 0 }, { readOnly: false, colCount: 2, rowCount: 0, hiddenCols: new Set() })).toBe(false);
		// Hiding the edited column closes the editor
		expect(shouldClose!({ ghost: true, column: 1 }, { readOnly: false, colCount: 2, rowCount: 2, hiddenCols: new Set([1]) })).toBe(true);

		// Wired into TableView's reactive prune effect so live setFolderReadOnly / model edits clear editing() immediately
		const tvSrc = readSrc("src/view/editor/TableView.tsx");
		const pruneBlock = extractFnBody(tvSrc, "// Prune column filters", 3200);
		expect(pruneBlock).toContain("shouldCloseActiveEditor(");
		expect(pruneBlock).toContain("setEditingRaw(null)");
	});

	test("[C3-6][REQ-12][KNOB-02][CTR-12][ERR-07] CsvFormatDialog refuses workspace-scope save when workspace settings become read-only instead of silently downgrading to user scope", async () => {
		const rootA = join("/ws", "fmt-ro-root");
		const nestedStudio = join(rootA, ".ssl-studio");
		const wsNestedRo: Workspace = {
			id: "fmt-nested-ro",
			root: rootA,
			name: "FmtRO",
			folders: [
				{ path: rootA, name: "FmtRO", primary: true, readOnly: false },
				{ path: nestedStudio, name: "StudioConfig", readOnly: true },
			],
		};
		const saveCalls: Array<{ scope: string; patch: any }> = [];
		const saveFmt = (fmtDialogMod as any).saveCsvFormatConfig as
			| ((opts: { scope: "user" | "workspace"; enabled: boolean; rules: any[]; isMounted: () => boolean; onSuccess: () => void }) => Promise<boolean>)
			| undefined;
		expect(typeof saveFmt).toBe("function");

		await withMockBackendWs(
			(method, args) => {
				if (method === "saveSettings") {
					saveCalls.push({ scope: String(args[0]), patch: args[1] });
					return structuredClone(DEFAULT_SETTINGS);
				}
				return null;
			},
			async () => {
				stateMod.setState((s) => {
					s.workspace = wsNestedRo;
					s.messages = [];
				});
				flush();
				expect(stateMod.isWorkspaceSettingsReadOnly()).toBe(true);

				let closed = false;
				const ok = await saveFmt!({
					scope: "workspace",
					enabled: true,
					rules: [],
					isMounted: () => true,
					onSuccess: () => { closed = true; },
				});
				expect(ok).toBe(false);
				expect(closed).toBe(false);
				expect(saveCalls).toHaveLength(0);
				expect(stateMod.state.messages.some((m) => m.kind === "error" && m.text.includes("read-only"))).toBe(true);

				// Radio UI keeps "Save for you" unchecked while scope() === "workspace" so clicking it actually switches scope
				const fmtSrc = readSrc("src/view/editor/CsvFormatDialog.tsx");
				expect(fmtSrc).not.toContain('scope() === "workspace" && workspaceReadOnly() ? "user"');
				expect(fmtSrc).not.toContain('checked={workspaceReadOnly() || scope() === "user"}');
			},
		);
	});

	test("[C3-7][REQ-04][REQ-07][REQ-10][REQ-13][CTR-06] TableView has zero hardcoded Ctrl+ UI labels and renders dynamic Cmd+ on macOS", () => {
		currentPlatform = "MacIntel";
		expect(tableMod.tableModKeyLabel()).toBe("Cmd");
		currentPlatform = "Linux x86_64";
		expect(tableMod.tableModKeyLabel()).toBe("Ctrl");

		// Strip comments from TableView.tsx and verify zero hardcoded "Ctrl+" remains in code/UI strings
		const tvSrc = readSrc("src/view/editor/TableView.tsx");
		const withoutComments = tvSrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
		const hardcodedCtrl = withoutComments.match(/Ctrl\+/g) ?? [];
		expect(hardcodedCtrl).toEqual([]);
	});

	test("[C3-8][REQ-13][REQ-18][CTR-10][ERR-08] resolveWorkspaceFileLink rejects NUL bytes and Windows drive-relative paths and normalizes UNC .. segments", () => {
		const posixRoot = "/ws/proj";
		const winRoot = "C:\\ws\\proj";
		const uncRoot = "\\\\server\\share\\proj";

		// NUL byte rejected
		expect(tableMod.resolveWorkspaceFileLink(posixRoot, "src/ok.ssl\0.txt")).toBeNull();
		// Single leading backslash (Windows drive-relative rooted path) rejected
		expect(tableMod.resolveWorkspaceFileLink(posixRoot, "\\foo\\bar.ssl")).toBeNull();
		expect(tableMod.resolveWorkspaceFileLink(winRoot, "\\foo\\bar.ssl")).toBeNull();
		// UNC internal `..` normalized cleanly inside root
		expect(tableMod.resolveWorkspaceFileLink(uncRoot, "\\\\server\\share\\proj\\sub\\..\\ok.ssl")).toBe("\\\\server\\share\\proj\\ok.ssl");
		expect(tableMod.resolveWorkspaceFileLink(uncRoot, "//server/share/proj/sub/../ok.ssl")).toBe("//server/share/proj/ok.ssl");
		// UNC traversal escaping root rejected
		expect(tableMod.resolveWorkspaceFileLink(uncRoot, "\\\\server\\share\\proj\\..\\escape.ssl")).toBeNull();
		expect(tableMod.resolveWorkspaceFileLink(uncRoot, "\\\\server\\share\\..\\escape.ssl")).toBeNull();
	});

	test("[C3-9][REQ-02][REQ-08][CTR-01][CTR-05] exportTableRowsToFile quotes bare commas/semicolons/pipes in record 1 of TSV exports so delimiter auto-detection stays tab", async () => {
		const rootA = join("/ws", "exp-tsv");
		const srcPath = join(rootA, "docs", "registries", "items.tsv");
		const ws: Workspace = {
			id: "ws-exp-tsv",
			root: rootA,
			name: "ExpTsv",
			folders: [{ path: rootA, name: "ExpTsv", primary: true }],
		};
		const written: Array<{ path: string; text: string }> = [];

		await withMockBackendWs(
			(method, args) => {
				if (method === "sizes") return {};
				if (method === "write") {
					written.push({ path: String(args[0]), text: String(args[1]) });
					return { mtime: 1 };
				}
				return null;
			},
			async () => {
				stateMod.setState((s) => { s.workspace = ws; });
				flush();

				// Headerful TSV with bare comma in header
				const p1 = tableMod.exportTableRowsToFile({
					path: srcPath,
					owningRoot: rootA,
					headers: ["id", "Last, First", "status"],
					bodyRows: [["1", "Doe, Jane", "done"]],
					hasHeader: true,
					hasActiveFilters: false,
					fmt: "tsv",
					isDisposed: () => false,
				});
				expect(await waitForDialog()).toBeTruthy();
				finishDialog("docs/registries/out-hdr.tsv");
				expect(await p1).toBe(true);
				expect(written).toHaveLength(1);
				// Even parsed WITHOUT extension hint, record 1 detects tab delimiter cleanly
				const parsed1 = parseCsv(written[0]!.text);
				expect(parsed1.delimiter).toBe("\t");
				expect(parsed1.header.map((c) => c.text)).toEqual(["id", "Last, First", "status"]);

				// Headerless TSV with bare semicolon/comma in row 0
				const p2 = tableMod.exportTableRowsToFile({
					path: srcPath,
					owningRoot: rootA,
					headers: ["Column 1", "Column 2"],
					bodyRows: [["a,b;c", "val"]],
					hasHeader: false,
					hasActiveFilters: false,
					fmt: "tsv",
					isDisposed: () => false,
				});
				expect(await waitForDialog()).toBeTruthy();
				finishDialog("docs/registries/out-nohdr.tsv");
				expect(await p2).toBe(true);
				expect(written).toHaveLength(2);
				const parsed2 = parseCsv(written[1]!.text, { hasHeader: false });
				expect(parsed2.delimiter).toBe("\t");
				expect(parsed2.rows[0]!.map((c) => c.text)).toEqual(["a,b;c", "val"]);
			},
		);
	});

	test("[C3-11][REQ-07][REQ-08][CTR-01] Option A: exportTableRowsToFile preserves formula-leading cells (=SUM, +1, @tag, -expr) verbatim across CSV and TSV exports", async () => {
		const rootA = join("/ws", "exp-verbatim");
		const srcPath = join(rootA, "docs", "registries", "formulas.csv");
		const ws: Workspace = {
			id: "ws-exp-verbatim",
			root: rootA,
			name: "ExpVerbatim",
			folders: [{ path: rootA, name: "ExpVerbatim", primary: true }],
		};
		const written: Array<{ path: string; text: string }> = [];
		const formulaRows = [
			["=SUM(A1:A2)", "+1", "@tag", "-cmd|' /C calc'!A0"],
			["=HYPERLINK(\"https://example.test\")", "-42", "plain", "—"],
		];

		await withMockBackendWs(
			(method, args) => {
				if (method === "sizes") return {};
				if (method === "write") {
					written.push({ path: String(args[0]), text: String(args[1]) });
					return { mtime: 1 };
				}
				return null;
			},
			async () => {
				stateMod.setState((s) => { s.workspace = ws; });
				flush();

				for (const fmt of ["csv", "tsv"] as const) {
					const p = tableMod.exportTableRowsToFile({
						path: srcPath,
						owningRoot: rootA,
						headers: ["formula", "num", "mention", "note"],
						bodyRows: formulaRows,
						hasHeader: true,
						hasActiveFilters: false,
						fmt,
						isDisposed: () => false,
					});
					expect(await waitForDialog()).toBeTruthy();
					finishDialog(`docs/registries/out-verbatim.${fmt}`);
					expect(await p).toBe(true);
				}

				expect(written).toHaveLength(2);
				for (const [idx, fmt] of (["csv", "tsv"] as const).entries()) {
					const parsed = parseCsv(written[idx]!.text, { prefer: fmt === "tsv" ? "\t" : "," });
					expect(parsed.rows.map((r) => r.map((c) => c.text))).toEqual(formulaRows);
					// No apostrophe prefix injected on formula-leading cells
					expect(parsed.rows[0]![0]!.text).toBe("=SUM(A1:A2)");
					expect(parsed.rows[0]![1]!.text).toBe("+1");
					expect(parsed.rows[0]![2]!.text).toBe("@tag");
					expect(parsed.rows[0]![3]!.text).toBe("-cmd|' /C calc'!A0");
				}
			},
		);
	});
});
