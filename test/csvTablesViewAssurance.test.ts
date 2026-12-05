// View, UI contract, source-invariant, 27-theme WCAG AA contrast, public hygiene,
// and state-machine assurance tests for CSV Registries & Table Editor.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { flush } from "solid-js";
import { contrast, TEXT } from "../src/shared/contrast";
import { allOklchThemes } from "../src/shared/oklchTheme";
import { askRows, rowsAsked, rowsShown } from "../src/view/editor/tableRows";
import darkTheme from "../src/view/themes/studio-dark.json";
import lightTheme from "../src/view/themes/studio-light.json";

const ROOT = resolve(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(resolve(ROOT, rel), "utf8");

function extractFnBody(src: string, anchor: string, maxLen = 8000): string {
	const idx = src.indexOf(anchor);
	expect(idx, `Missing anchor: ${anchor}`).toBeGreaterThan(-1);
	return src.slice(idx, idx + maxLen);
}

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

	test("[B1][REQ-12][KNOB-02][CTR-12][ERR-07] CsvFormatDialog and disableBadgeForColumn respect isWorkspaceSettingsReadOnly and verify saveSetting() succeeded", () => {
		expect(fmtSrc).toContain("isWorkspaceSettingsReadOnly");
		const settledBlock = extractFnBody(fmtSrc, "onSettled(() => {", 600);
		expect(settledBlock).toMatch(/!isWorkspaceSettingsReadOnly\(\)/);
		expect(settledBlock).toMatch(/scopeTouched|userPickedScope/);

		const saveBlock = extractFnBody(fmtSrc, "const save = async () => {", 900);
		expect(saveBlock).toMatch(/const\s+saved\s*=\s*await\s+saveSetting\(/);
		expect(saveBlock).toMatch(/if\s*\(\s*!saved\s*\)\s*return/);

		const footBlock = extractFnBody(fmtSrc, '<div class="csv-fmt-foot">', 900);
		expect(footBlock).toMatch(/disabled=\{workspaceReadOnly\(\)\}/);

		expect(tvSrc).toContain("isWorkspaceSettingsReadOnly");
		const disableBlock = extractFnBody(tvSrc, "const disableBadgeForColumn = async", 700);
		expect(disableBlock).toContain("isWorkspaceSettingsReadOnly");
		expect(disableBlock).toMatch(/const\s+saved\s*=\s*await\s+saveSetting\(/);
		expect(disableBlock).toMatch(/if\s*\(\s*!saved\s*\)\s*return/);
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

	test("[B4][CTR-10][CTR-11][ERR-08] multi-root fileLinkForCell, isMalformedFilePath, and exportVisibleToFile resolve against owning folder root with RO & ws-switch guards", () => {
		expect(tvSrc).toContain("const owningRoot = () => folderForPath(props.path)?.path ?? state.workspace?.root;");
		const fileLinkBlock = extractFnBody(tvSrc, "const fileLinkForCell =", 600);
		expect(fileLinkBlock).toMatch(/folderForPath\(props\.path\)\?\.path|owningRoot\(\)/);

		const malformedBlock = extractFnBody(tvSrc, "const isMalformedFilePath =", 500);
		expect(malformedBlock).toMatch(/folderForPath\(props\.path\)\?\.path|owningRoot\(\)/);

		const exportBlock = extractFnBody(tvSrc, "const exportVisibleToFile = async", 2400);
		expect(exportBlock).toMatch(/folderForPath\(props\.path\)\?\.path|owningRoot\(\)/);
		expect(exportBlock).toContain("isPathReadOnly(dest)");
		expect(exportBlock).toMatch(/startRoot|wsRoot/);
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
			const body = extractFnBody(tvSrc, sig, 2400);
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

	test("[D1][D2][D3][D4][D5][Q1][Q2][REQ-01][REQ-02][REQ-14][REQ-18][KNOB-03][KNOB-04][KNOB-09][KNOB-10][CTR-12][STATE-07][ERR-01][ERR-06] QA Pass 1 ratchets: RO undo/redo (TableView + MenuBar), .tab dupes, RO move/Delete guards, file-backed parseCsv prefer, and debounced view persistence", () => {
		// D1: TableView Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z guard writable before calling model.undo()/redo()
		const undoKeyBlock = extractFnBody(tvSrc, 'if (key === "z" && !e.shiftKey)', 360);
		expect(undoKeyBlock).toContain("guardWritable()");
		expect(undoKeyBlock.indexOf("guardWritable()")).toBeLessThan(undoKeyBlock.indexOf("model.undo()"));
		const redoIdx = undoKeyBlock.indexOf('key === "y"');
		expect(redoIdx).toBeGreaterThan(-1);
		expect(undoKeyBlock.slice(redoIdx)).toContain("guardWritable()");

		// D1 (holistic): MenuBar !shown undo/redo checks isPathReadOnly and Edit menu disables undo/redo when read-only
		const runEdBlock = extractFnBody(menuSrc, "function runEditor(id: string, shown: boolean)", 1800);
		expect(runEdBlock).toContain("isPathReadOnly(");
		expect(runEdBlock.indexOf("activeDoc()?.model.undo()")).toBeGreaterThan(-1);
		expect(runEdBlock.indexOf("isPathReadOnly(")).toBeLessThan(runEdBlock.indexOf("activeDoc()?.model.undo()"));
		const editWhyBlock = extractFnBody(menuSrc, "const behind = graphFind ?", 600);
		expect(editWhyBlock).toContain("isPathReadOnly(");

		// D2: duplicateKeyWarning recognizes .tab registries alongside .csv/.tsv
		const dupWarnBlock = extractFnBody(tvSrc, "const duplicateKeyWarning = createMemo(", 400);
		expect(dupWarnBlock).toMatch(/\.tab|csv\|tsv\|tab/);

		// D3: moveRowTo and onCellKey Delete/Backspace guard read-only up front
		const moveRowBlock = extractFnBody(tvSrc, "const moveRowTo = (", 400);
		expect(moveRowBlock).toContain("guardWritable()");
		expect(moveRowBlock.indexOf("guardWritable()")).toBeLessThan(moveRowBlock.indexOf("order().length > 0"));

		const delKeyBlock = extractFnBody(tvSrc, 'if ((e.key === "Delete" || e.key === "Backspace")', 320);
		expect(delKeyBlock).toContain("guardWritable()");
		expect(delKeyBlock.indexOf("guardWritable()")).toBeLessThan(delKeyBlock.indexOf("clearCellRange"));

		// D4: file-backed parseCsv callers pass `{ prefer: csvDelimiterForPath(...) }`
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

		// D5: TableView debounces localStorage view-state writes (~250ms) and flushes pending write on cleanup / beforeunload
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
		// CTR-01: only 1 applyFullText (delimiter convert) and all other writes go through keptEdits
		expect(tvSrc.split("getFullModelRange()").length - 1).toBe(1);
		expect(tvSrc.split("applyFullText(").length - 1).toBe(1);

		// CTR-03: TableView registers pending open cell edit via holdsPendingEdit, and state.ts writes mixed-EOL via tableTextToWrite
		expect(tvSrc).toContain("holdsPendingEdit(");
		expect(stateSrc).toContain("tableTextToWrite(path,");

		// CTR-05: Solid 2 keyed Show & stable For & one-shot untrack dialog signals
		expect(tvSrc).toContain("when={openEdit()}");
		expect(tvSrc).toContain("when={openGhostEdit()}");
		expect(tvSrc).toContain("each={drawnEntryIds()}");
		expect(fmtSrc).toContain("createSignal(untrack(");
		expect(chkSrc).toContain("createSignal(untrack(");

		// CTR-06: AltGr/Option typedCharacter, greatest(), rootEl focus hold
		expect(tvSrc).toContain("typedCharacter(e, keyOs)");
		expect(tvSrc).toContain("greatest(");

		// CTR-08: colSnapshotTransitionKey & columnMoves across schema undo/redo
		expect(tvSrc).toContain("colSnapshotTransitionKey(");
		expect(tvSrc).toContain("columnMoves(");

		// ERR-05: unreadFilesSaid & registryRowsGone in both TableView schema sync and generateErDiagramCommand
		expect(tvSrc).toContain("unreadFilesSaid(");
		expect(tvSrc).toContain("registryRowsGone(");
		expect(cmdSrc).toContain("generateMermaidErDiagram(");
		expect(cmdSrc).toContain("unreadFilesSaid(");

		// ERR-10: 20,000 workspace file index saturation guard
		expect(tvSrc).toContain("files.length >= 20_000");

		// Shell integration: EditorGroup Text|Table switch & MenuBar Find bridge
		expect(egSrc).toContain("<TableView path={path} group={props.index} />");
		expect(menuSrc).toContain("openTableFind(");

		// tableRows signal handoff (ticket -> table filter)
		askRows("/ws/registries/files.csv", "LIMS-101");
		flush();
		expect(rowsAsked()).toMatchObject({ path: "/ws/registries/files.csv", ticket: "LIMS-101" });
		rowsShown();
		flush();
		expect(rowsAsked()).toBeNull();
	});

	test("[CTR-13] all 27 built-in themes (including Split Warm dual polarity) meet WCAG AA (>= 4.5:1) across TableView, badges, and dialogs", () => {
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

		// B8 CSS source invariants + Split Warm .table-view scoping + z-index & reduced-motion guards
		expect(styleCss).toMatch(/\.table-view[^{]*\{[^}]*--bg:\s*var\(--editor-bg\)/);
		expect(styleCss).toMatch(/\.table-bar \.doc-status\.table-missing\[aria-pressed="true"\]\s*\{[^}]*color:\s*var\(--strong-fg\)/);
		expect(styleCss).toMatch(/\.table-bar \.table-reorder-apply\s*\{[^}]*color:\s*var\(--strong-fg\)/);
		expect(styleCss).toMatch(/\.table-bar \.doc-status\.table-col-chip\s*\{[^}]*color:\s*var\(--strong-fg\)/);
		expect(extraCss).toMatch(/\.table-find-toggle\[aria-pressed="true"\]\s*\{[^}]*color:\s*var\(--strong-fg\)/);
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
			expect(contrast(tFg, mix(tAccent, 14, tBg)), `${name} .row-selected`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tFg, mix(tFg, 12, tBg)), `${name} row hover`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tStrong, mix(tAccent, 10, tStrip)), `${name} .table-bulk-bar count`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tStrong, mix(tWarn, 12, tStrip)), `${name} .table-dupes-chip[aria-pressed=true]`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tStrong, mix(tWarn, 16, tStrip)), `${name} .table-missing[aria-pressed=true] (B8)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tWarn, tStrip), `${name} .table-dupes-chip`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tAccent, tBg), `${name} .table-cell-link`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(tWarn, tBg), `${name} .table-cell-link.table-val-warn`).toBeGreaterThanOrEqual(TEXT);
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
			expect(contrast(s.strongFg, s.sideBg), `${name} filter pop / dialog title`).toBeGreaterThanOrEqual(TEXT);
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
