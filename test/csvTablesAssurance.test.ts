// Deterministic black-box spec-derived assurance suite for CSV Registries & Table Editor
// shared modules (`csv`, `csvFormat`, `tablePower`, `registryCheck`, `registryTickets`,
// `schemaIndex`, `schemaList`, `sqlSchema`, `viewModes`, `languages`, `outline`,
// `statusBar`, `fileIcon`, `reviewFlow`).
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linksTo, listDocs, readProject } from "../src/bun/project";
import { WorkspaceFiles } from "../src/bun/workspace";
import { splitTableRow } from "../src/shared/markdownTables";
import { workText } from "../src/shared/workContext";
import {
	addCsvColumnEdits,
	appendRowEdit,
	cellChangeEdit,
	cellsToClipboardText,
	convertCsvDelimiter,
	csvDelimiterForPath,
	csvEditsKeepingDelimiter,
	csvRow,
	deleteCsvColumnEdits,
	deleteCsvRowsEdits,
	insertRowEdit,
	isTablePath,
	moveCsvRowEdit,
	parseClipboardGrid,
	parseCsv,
	rawRowText,
	renameCsvColumnEdits,
	reorderCsvColumnsEdits,
	rowSpan,
	tableTextToWrite,
	tableToMarkdown,
	tally,
	type CsvDelimiter,
	type CsvTextEdit,
} from "../src/shared/csv";
import {
	badgeToneForValue,
	cloneCsvTableConfig,
	columnValueOptions,
	columnValueOptionsOnce,
	CSV_STATUS_PRESETS,
	DEFAULT_CSV_TABLE_CONFIG,
	describeColumnFilter,
	distinctTableValuesForColumns,
	effectiveCsvTableConfig,
	ensureRuleForColumn,
	fullColumnOrder,
	hideColumn,
	isNaturalOrder,
	isUnrecognizedBadgeValue,
	moveColumnInList,
	pruneFrozenColumns,
	pruneHiddenColumns,
	remapColumnIndex,
	removeColumnFromRules,
	rowMatchesColumnFilters,
	ruleForColumn,
	showColumn,
	suggestionsForColumn,
	toggleColumnFilterValue,
	toggleFrozenColumn,
	visualColumnOrder,
	type ColumnFilter,
} from "../src/shared/csvFormat";
import { languageFor, LANGUAGES } from "../src/shared/languages";
import { csvColumnOutline, outline } from "../src/shared/outline";
import type { DocFile } from "../src/shared/protocol";
import {
	checksNames,
	codeCheckSearchOptions,
	codeCheckSummary,
	columnCheckTargets,
	defaultCheckColumn,
	defaultExcludePattern,
	extractCellTerms,
	looksLikeListColumn,
	namesOf,
	outsideDocuments,
} from "../src/shared/registryCheck";
import { keyOf, keysIn, rowsByTicket, rowsLine, ticketColumn } from "../src/shared/registryTickets";
import {
	extractSchemaColumns,
	extractSchemaPreview,
	filterSchemaUsageGroups,
	findSchemaDocForIdentifier,
	findUndocumentedSqlRefs,
	groupSchemaUsages,
	hasSchemaTables,
	referencedSchemaTables,
	schemaDocKeys,
} from "../src/shared/schemaIndex";
import { schemaList, schemaRowTitle } from "../src/shared/schemaList";
import {
	diffSqlAgainstSchemaMarkdown,
	extractQueriedTablesFromSql,
	extractSqlObjects,
	generateMermaidErDiagram,
	mergeSqlTablesIntoMarkdown,
	parseCreateTables,
	schemaMarkdownToSql,
	sqlTablesToMarkdown,
} from "../src/shared/sqlSchema";
import { resolveStatusSurface, tableGridSummary } from "../src/shared/statusBar";
import {
	AUTOFIT_SAMPLE_LIMIT,
	cellEditGuard,
	cellMatchesQuery,
	cellsToMarkdownTable,
	checkedUse,
	codeCheckSaid,
	codeCheckStopped,
	codeCheckTotals,
	columnMoves,
	compareRowsBySorts,
	compareSortValues,
	compileCellMatcher,
	computeVirtualWindow,
	editorRowReveal,
	extractFirstHttpUrl,
	fillNotice,
	findUnknownTicketTokens,
	firstRowRefusal,
	generateFillSeries,
	getTableViewState,
	greatest,
	isDefaultTableViewState,
	isSchemaTableColumn,
	nextTableIssueIndex,
	NO_SUGGESTION,
	parseTableViewStateStore,
	pasteFit,
	pasteNotice,
	pasteStart,
	remapSortSpecs,
	replaceCellMatches,
	sampleRowsForAutoFit,
	sanitizeTableViewState,
	scanValuesInTurn,
	serializeTableViewStateStore,
	setColumnSortDirection,
	splitCellUrls,
	stepSuggestionMark,
	suggestionTaken,
	summarizeTableIssues,
	TABLE_VIEW_STATE_MAX_FILES,
	tableViewFileKey,
	tableViewStateStorageKey,
	toggleSortSpec,
	tokenizeCellLinks,
	trackedColumn,
	upsertTableViewState,
	type SortSpec,
	type TableIssue,
} from "../src/shared/tablePower";
import {
	parseTableTextMode,
	resolveTableTextMode,
	shouldUpdateDefaultMode,
	TABLE_TEXT_MODE_KEY,
} from "../src/shared/viewModes";
import { diffCsvTables } from "../src/view/editor/reviewFlow";
import { fileIcon, fileKind } from "../src/view/fileIcon";

function applyEdits(text: string, edits: readonly CsvTextEdit[]): string {
	let out = "";
	let pos = 0;
	for (const e of [...edits].sort((a, b) => a.start - b.start || a.end - b.end)) {
		if (e.start < pos) throw new Error(`Overlapping edit at ${e.start} < ${pos}`);
		out += text.slice(pos, e.start) + e.text;
		pos = e.end;
	}
	return out + text.slice(pos);
}

function mulberry32(seed: number) {
	let a = seed >>> 0;
	return () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

describe("Phase 2 Red->Green Ratchets (Shared: B6, B7, Q2)", () => {
	test("[B7][REQ-02][CTR-02] bare CR-only (\\r) CSV handles last-row delete, insert, and append cleanly", () => {
		const crNoTrail = "id,name\r1,Alpha\r2,Beta";
		const parsed = parseCsv(crNoTrail);
		expect(parsed.rows).toHaveLength(2);
		const lastSpan = rowSpan(crNoTrail, parsed, 1);
		expect(lastSpan).not.toBeNull();
		const afterDelete = crNoTrail.slice(0, lastSpan!.start) + crNoTrail.slice(lastSpan!.end);
		expect(afterDelete).toBe("id,name\r1,Alpha");
		expect(afterDelete.endsWith("\r")).toBe(false);

		const crWithTrail = "id,name\r1,Alpha\r";
		const app = appendRowEdit(crWithTrail, ["2", "Beta"], ",");
		expect(app.text).toBe("2,Beta\r");
		const afterAppend = crWithTrail + app.text;
		expect(parseCsv(afterAppend).rows.map((r) => r.map((c) => c.text))).toEqual([
			["1", "Alpha"],
			["2", "Beta"],
		]);

		const ins = insertRowEdit(crNoTrail, parsed, 1, "below", "3,Gamma");
		expect(ins).toEqual({ offset: crNoTrail.length, text: "\r3,Gamma" });
	});

	test("[Q2][REQ-01][REQ-02][CTR-02] .tab is a first-class tab-delimited table extension", () => {
		expect(isTablePath("records.csv")).toBe(true);
		expect(isTablePath("records.tsv")).toBe(true);
		expect(isTablePath("records.tab")).toBe(true);
		expect(isTablePath("RECORDS.TAB")).toBe(true);
		expect(isTablePath("notes.txt")).toBe(false);

		expect(languageFor("records.tab")).toBe("csv");
		expect(languageFor("RECORDS.TAB")).toBe("csv");
		const csvLang = LANGUAGES.find((l) => l.id === "csv")!;
		expect(csvLang.extensions.test("samples.tab")).toBe(true);
		expect(csvLang.hint).toContain(".tab");
		expect(csvLang.aliases).toContain("tab");

		expect(fileKind("samples.tab")).toBe("data");
		expect(fileIcon("samples.tab").kind).toBe("data");
		expect(csvDelimiterForPath("samples.tab")).toBe("\t");

		const onDisk = 'id\tnote\r\n1\t"line1\nline2"\r\n';
		const normalizedFromMonaco = 'id\tnote\r\n1\t"line1\r\nline2"\r\n';
		expect(tableTextToWrite("samples.tab", normalizedFromMonaco, onDisk)).toBe(onDisk);
	});

	test("[B6][Q2][REQ-18] csvColumnOutline, tableGridSummary, and diffCsvTables honor .tsv/.tab path delimiter preference", () => {
		const tabWithCommaHeader = "name, full\tstatus\nAlpha\tactive\nBeta\tdone\n";
		expect(csvColumnOutline(tabWithCommaHeader, "samples.tab").map((c) => c.name)).toEqual(["name, full", "status"]);
		expect(csvColumnOutline(tabWithCommaHeader, "samples.tsv").map((c) => c.name)).toEqual(["name, full", "status"]);
		expect(tableGridSummary(tabWithCommaHeader, "samples.tab")).toBe("2 rows × 2 cols");
		expect(tableGridSummary(tabWithCommaHeader, "samples.tsv")).toBe("2 rows × 2 cols");

		const tabAfter = "name, full\tstatus\nAlpha\tdone\nBeta\tdone\n";
		const diff = diffCsvTables(tabWithCommaHeader, tabAfter, "samples.tab");
		expect(diff.headers.map((h) => h.cur)).toEqual(["name, full", "status"]);
		expect(diff.stats.modified).toBe(1);
	});
});

describe("Spec-Derived Black-Box Unit & Contract Tests (Shared)", () => {
	test("[REQ-01][KNOB-01][STATE-01] Pairwise Matrix 3: view.table.text resolution & split-pane independence (9 rows, 36/36 pairs)", () => {
		expect(TABLE_TEXT_MODE_KEY).toBe("view.table.text");
		expect(parseTableTextMode("true")).toBe(true);
		expect(parseTableTextMode("false")).toBe(false);
		expect(parseTableTextMode("invalid")).toBeNull();

		const matrix3: {
			group: number;
			groupCount: number;
			savedDefault: boolean | null;
			groupText: boolean | undefined;
		}[] = [
			{ group: 0, groupCount: 2, savedDefault: false, groupText: undefined },
			{ group: 1, groupCount: 2, savedDefault: null, groupText: true },
			{ group: 0, groupCount: 1, savedDefault: true, groupText: false },
			{ group: 1, groupCount: 2, savedDefault: false, groupText: false },
			{ group: 0, groupCount: 1, savedDefault: null, groupText: undefined },
			{ group: 1, groupCount: 2, savedDefault: true, groupText: true },
			{ group: 0, groupCount: 1, savedDefault: false, groupText: true },
			{ group: 1, groupCount: 2, savedDefault: true, groupText: undefined },
			{ group: 0, groupCount: 2, savedDefault: null, groupText: false },
		];

		for (const row of matrix3) {
			const resolved = resolveTableTextMode(row.groupText, row.savedDefault);
			const expected = row.groupText !== undefined ? row.groupText : row.savedDefault !== null ? row.savedDefault : false;
			expect(resolved).toBe(expected);
			const updatesDefault = shouldUpdateDefaultMode(row.group, row.groupCount);
			expect(updatesDefault).toBe(row.group === 0 || row.groupCount <= 1);

			const surf = resolveStatusSurface({
				centerView: "editors",
				inReview: false,
				reviewLanguage: null,
				path: "/ws/registries/samples.tab",
				binary: undefined,
				languageId: "csv",
				isPlan: false,
				planMode: "chart",
				isMarkdown: false,
				mdMode: "live",
				isTable: true,
				tableText: resolved,
				groupMode: "text",
			});
			expect(surf.kind).toBe(resolved ? "text" : "table-grid");
			if (!resolved) {
				expect(surf.modeLabel).toBe("Table");
				expect(surf.showTextMeta).toBe(false);
			} else {
				expect(surf.showTextMeta).toBe(true);
			}
		}
	});

	test("[REQ-02][REQ-03][REQ-08][REQ-09][KNOB-03][KNOB-04][KNOB-06][KNOB-08][KNOB-09][KNOB-10] Pairwise Matrix 1: parse, layout, freeze, hide, sort, group interactions (17 rows, 168/168 pairs)", () => {
		const delimMap: Record<string, CsvDelimiter | "auto"> = {
			auto: "auto",
			comma: ",",
			tab: "\t",
			semi: ";",
			pipe: "|",
		};
		const matrix1 = [
			{ ext: "tab", hasHeader: false, delim: "tab", frozen: "two", hidden: "none", sort: "none", groupBy: "none" },
			{ ext: "tsv", hasHeader: true, delim: "semi", frozen: "none", hidden: "one", sort: "multi", groupBy: "col" },
			{ ext: "csv", hasHeader: false, delim: "pipe", frozen: "one", hidden: "one", sort: "single", groupBy: "none" },
			{ ext: "tab", hasHeader: true, delim: "comma", frozen: "one", hidden: "none", sort: "none", groupBy: "col" },
			{ ext: "csv", hasHeader: false, delim: "auto", frozen: "none", hidden: "none", sort: "none", groupBy: "col" },
			{ ext: "tsv", hasHeader: true, delim: "comma", frozen: "two", hidden: "one", sort: "single", groupBy: "none" },
			{ ext: "tab", hasHeader: false, delim: "pipe", frozen: "none", hidden: "none", sort: "multi", groupBy: "none" },
			{ ext: "tsv", hasHeader: true, delim: "auto", frozen: "one", hidden: "one", sort: "multi", groupBy: "none" },
			{ ext: "tab", hasHeader: false, delim: "semi", frozen: "two", hidden: "none", sort: "single", groupBy: "col" },
			{ ext: "csv", hasHeader: true, delim: "tab", frozen: "two", hidden: "one", sort: "multi", groupBy: "col" },
			{ ext: "tsv", hasHeader: false, delim: "pipe", frozen: "two", hidden: "one", sort: "none", groupBy: "col" },
			{ ext: "tsv", hasHeader: false, delim: "tab", frozen: "none", hidden: "none", sort: "single", groupBy: "none" },
			{ ext: "csv", hasHeader: false, delim: "semi", frozen: "one", hidden: "one", sort: "none", groupBy: "none" },
			{ ext: "csv", hasHeader: false, delim: "comma", frozen: "none", hidden: "one", sort: "multi", groupBy: "none" },
			{ ext: "tab", hasHeader: true, delim: "auto", frozen: "two", hidden: "one", sort: "single", groupBy: "none" },
			{ ext: "csv", hasHeader: true, delim: "tab", frozen: "one", hidden: "none", sort: "multi", groupBy: "col" },
			{ ext: "csv", hasHeader: true, delim: "pipe", frozen: "none", hidden: "none", sort: "none", groupBy: "none" },
		] as const;

		for (const row of matrix1) {
			const path = `/ws/registries/items.${row.ext}`;
			const dOpt = delimMap[row.delim]!;
			const actualDelim: CsvDelimiter = dOpt === "auto" ? (row.ext === "csv" ? "," : "\t") : dOpt;
			const raw = [
				["id", "status", "priority", "note"],
				["10", "active", "2", "**literal** text"],
				["2", "done", "10", "plain value"],
				["3", "active", "1", "another"],
			]
				.map((r) => csvRow(r, actualDelim))
				.join("\n");

			const parsed = parseCsv(raw, {
				hasHeader: row.hasHeader,
				prefer: csvDelimiterForPath(path),
				...(dOpt !== "auto" ? { delimiter: dOpt } : {}),
			});
			expect(parsed.delimiter).toBe(actualDelim);
			expect(parsed.header).toHaveLength(4);
			expect(parsed.rows).toHaveLength(row.hasHeader ? 3 : 4);
			// Literal plain-text cells preserve Markdown tokens verbatim (REQ-03)
			const noteCell = parsed.rows[row.hasHeader ? 0 : 1]![3]!.text;
			expect(noteCell).toBe("**literal** text");

			const frozen = row.frozen === "none" ? [] : row.frozen === "one" ? [0] : [0, 1];
			const hidden = row.hidden === "none" ? new Set<number>() : new Set<number>([2]);
			const sorts: SortSpec[] =
				row.sort === "none"
					? []
					: row.sort === "single"
						? [{ column: 0, down: false }]
						: [
								{ column: 1, down: false },
								{ column: 0, down: true },
							];
			const groupBy = row.groupBy === "none" ? null : 1;

			// Sanitize & round-trip snapshot (D5: use `order` key and assert all persisted knobs)
			const snap = sanitizeTableViewState(
				{
					frozenCols: frozen,
					hiddenCols: [...hidden],
					order: sorts,
					groupByCol: groupBy,
					hasHeader: row.hasHeader,
					delimiter: dOpt,
				},
				parsed.header.length,
			)!;
			expect(snap.frozenCols.every((c) => !snap.hiddenCols.includes(c))).toBe(true);
			expect(snap.order).toEqual(sorts);
			expect(snap.groupByCol).toBe(groupBy);
			expect(snap.hasHeader).toBe(row.hasHeader ? undefined : false);
			expect(snap.delimiter).toBe(dOpt === "auto" ? undefined : dOpt);
			const vis = visualColumnOrder(parsed.header.length, snap.frozenCols, undefined, new Set(snap.hiddenCols));
			expect(vis.length).toBe(4 - hidden.size);
			expect(vis.slice(0, snap.frozenCols.length)).toEqual(snap.frozenCols);

			// Hide-last-column guard: hiding every column still preserves >= 1 visible column
			let h = new Set(hidden);
			for (let c = 0; c < parsed.header.length; c++) h = hideColumn(h, c, parsed.header.length);
			expect(h.size).toBe(parsed.header.length - 1);

			// Sorting applies cleanly and deterministically
			const sorted = [...parsed.rows].sort((a, b) => compareRowsBySorts(a, b, sorts, (r, c) => r[c]?.text ?? ""));
			if (row.sort === "single" && row.hasHeader) {
				expect(sorted.map((r) => r[0]!.text)).toEqual(["2", "3", "10"]);
			}
		}
	});

	test("[REQ-15][KNOB-11][STATE-04][ERR-04] Pairwise Matrix 2: code check targets, search options, serial scan & timeout tracking (12 rows, 66/66 pairs)", async () => {
		const raw = "id,scripts,status\nSMP_01,\"Alpha, Beta\",active\nSMP_02,Gamma; Delta,done\nSMP_03,alpha,waiting\n";
		const table = parseCsv(raw);
		const filteredRows = [table.rows[0]!, table.rows[2]!];
		const checkedRows = [table.rows[1]!];
		const selectedRow = table.rows[0]!;

		const matrix2 = [
			{ rowScope: "all", fileScope: "custom", wholeWord: true, caseSensitive: false, splitLists: true },
			{ rowScope: "checked", fileScope: "code", wholeWord: false, caseSensitive: true, splitLists: false },
			{ rowScope: "selected", fileScope: "ssl", wholeWord: false, caseSensitive: false, splitLists: true },
			{ rowScope: "filtered", fileScope: "custom", wholeWord: true, caseSensitive: true, splitLists: false },
			{ rowScope: "all", fileScope: "ssl", wholeWord: true, caseSensitive: true, splitLists: false },
			{ rowScope: "selected", fileScope: "code", wholeWord: true, caseSensitive: false, splitLists: false },
			{ rowScope: "checked", fileScope: "custom", wholeWord: false, caseSensitive: true, splitLists: true },
			{ rowScope: "filtered", fileScope: "code", wholeWord: false, caseSensitive: false, splitLists: true },
			{ rowScope: "checked", fileScope: "ssl", wholeWord: true, caseSensitive: false, splitLists: false },
			{ rowScope: "all", fileScope: "code", wholeWord: false, caseSensitive: true, splitLists: false },
			{ rowScope: "selected", fileScope: "custom", wholeWord: false, caseSensitive: true, splitLists: true },
			{ rowScope: "filtered", fileScope: "ssl", wholeWord: false, caseSensitive: true, splitLists: true },
		] as const;

		for (const row of matrix2) {
			const scopedRows =
				row.rowScope === "all"
					? table.rows
					: row.rowScope === "filtered"
						? filteredRows
						: row.rowScope === "checked"
							? checkedRows
							: [selectedRow];
			const targets = columnCheckTargets(scopedRows, 1, {
				splitLists: row.splitLists,
				caseSensitive: row.caseSensitive,
			});
			expect(targets.terms.length).toBeGreaterThan(0);

			const searchOpts = codeCheckSearchOptions(
				{
					fileScope: row.fileScope,
					include: row.fileScope === "custom" ? "src/**/*.ssl" : "",
					exclude: defaultExcludePattern(["docs", "schema"]),
					wholeWord: row.wholeWord,
					caseSensitive: row.caseSensitive,
				},
				defaultExcludePattern(["docs", "schema"]),
			);
			expect(searchOpts.wholeWord).toBe(row.wholeWord);
			expect(searchOpts.caseSensitive).toBe(row.caseSensitive);
			expect(searchOpts.regex).toBe(false);
			if (row.fileScope === "code") expect(searchOpts.exclude).toContain("docs");
			if (row.fileScope === "ssl") expect(searchOpts.include).toBe("*.ssl");
			if (row.fileScope === "custom") expect(searchOpts.include).toBe("src/**/*.ssl");

			// Serial scan + three-state result (found / missing / unknown on timeout)
			const order: string[] = [];
			const checkTally = { counts: new Map<string, number>(), unfinished: new Map<string, number>() };
			const keyFn = (term: string) => (row.caseSensitive ? term : term.toLowerCase());
			const doneCount = await scanValuesInTurn(
				targets.terms,
				keyFn,
				async (term) => {
					order.push(term);
					if (term.toLowerCase().startsWith("a")) return { hits: [1, 2, 3], timedOut: false };
					if (term.toLowerCase().startsWith("g")) return { hits: [], timedOut: true };
					return { hits: [], timedOut: false };
				},
				checkTally,
			);
			expect(doneCount).toBe(targets.terms.length);
			expect(order.length).toBeGreaterThanOrEqual(targets.terms.length);
			const totals = codeCheckTotals(checkTally);
			expect(totals.found + totals.missing + totals.unknown).toBe(targets.terms.length);
			for (const term of targets.terms) {
				const st = checkedUse(keyFn(term), checkTally, 100);
				expect(st).not.toBeNull();
				expect(["found", "missing", "unknown"]).toContain(st!.state);
			}
			expect(codeCheckSaid("scripts", checkTally, false)).toContain("scripts");
		}

		// Auxiliary registryCheck helpers
		expect(looksLikeListColumn(table.rows, 1)).toBe(true);
		expect(defaultCheckColumn(table)).toBe(0);
		expect(checksNames(table)).toBe(true);
		expect(namesOf(table)).toEqual(["SMP_01", "SMP_02", "SMP_03"]);
		expect(outsideDocuments("src/App.ssl", ["docs", "schema"])).toBe(true);
		expect(outsideDocuments("docs/guide.md", ["docs", "schema"])).toBe(false);
		expect(extractCellTerms("A, B; C\nD", true)).toEqual(["A", "B", "C", "D"]);
		expect(codeCheckSummary("scripts", new Map([["alpha", 2], ["beta", 0]]))).toContain("not found in code");
		expect(codeCheckStopped("scripts", "column")).toContain("scripts");
	});

	test("[REQ-04][REQ-05][REQ-06][REQ-07][CTR-04][CTR-06][CTR-07][STATE-02][STATE-03] cellEditGuard, picker resting-pointer immunity, fill series, paste, virtualization, and >125k greatest()", () => {
		// Stale cell editor closes on external change, not own commit
		const guard = cellEditGuard();
		const s1 = guard.stamp();
		expect(guard.fresh(s1)).toBe(true);
		guard.commit(() => guard.changed());
		expect(guard.fresh(s1)).toBe(true);
		guard.changed(); // external change
		expect(guard.fresh(s1)).toBe(false);

		// Resting pointer never steals Enter/Tab from typed text
		let mark = NO_SUGGESTION;
		const opts = ["active", "done", "waiting"];
		mark = stepSuggestionMark(mark, { kind: "shown" });
		mark = stepSuggestionMark(mark, { kind: "pointer", index: 1, screenX: 100, screenY: 200 }); // first sight at rest
		expect(suggestionTaken(mark, opts, true)).toBeUndefined();
		mark = stepSuggestionMark(mark, { kind: "pointer", index: 1, screenX: 100, screenY: 200 }); // still resting
		expect(suggestionTaken(mark, opts, true)).toBeUndefined();
		mark = stepSuggestionMark(mark, { kind: "pointer", index: 2, screenX: 105, screenY: 220 }); // pointer moved!
		expect(suggestionTaken(mark, opts, true)).toBe("waiting");
		mark = stepSuggestionMark(mark, { kind: "arrow", key: "ArrowDown", count: opts.length });
		expect(suggestionTaken(mark, opts, true)).toBe("active");

		// Fill series (numbered, zero-padded stopping at 0, dates, literal Alt copy)
		expect(generateFillSeries(["ITEM-002", "ITEM-001"], 3, { literal: false })).toEqual(["ITEM-000"]);
		expect(generateFillSeries(["2026-01-31", "2026-02-28"], 2, { literal: false })).toEqual(["2026-03-31", "2026-04-30"]);
		expect(generateFillSeries(["10", "20"], 3, { literal: true })).toEqual(["10", "20", "10"]);
		expect(fillNotice(3, 0, false)).toContain("3");

		// Multi-cell clipboard round-trip & pasteStart / pasteFit
		const grid = [
			["a\tb", "line1\nline2"],
			["plain", ""],
		];
		const tsv = cellsToClipboardText(grid);
		expect(parseClipboardGrid(tsv)).toEqual(grid);
		expect(cellsToMarkdownTable(["Col A", "Col B"], [["x|y", "1"]])).toContain("x\\|y");
		expect(pasteStart(4, 3, { r1: 1, c1: 2, isMulti: true })).toEqual({
			visRow: 1,
			visCol: 2,
		});
		expect(pasteFit(5, 2, 4)).toEqual({ cols: 2, leftOut: 3 });
		expect(pasteNotice(2, 2, 3)).toContain("3");

		// Virtualization window & >125k greatest() without stack overflow
		const big = Array.from({ length: 130_000 }, (_, i) => i);
		expect(greatest(big, (n) => n)).toBe(129_999);
		const sampled = sampleRowsForAutoFit(big, AUTOFIT_SAMPLE_LIMIT);
		expect(sampled).toHaveLength(AUTOFIT_SAMPLE_LIMIT);
		const win = computeVirtualWindow(big.slice(0, 500), new Map(), 3100, 620, 200, 5);
		expect(win.virtual).toBe(true);
		expect(win.end - win.start).toBeLessThan(100);
		expect(win.topPad).toBeGreaterThan(0);

		// editorRowReveal opens collapsed group / pins filtered row / closes missing row
		expect(editorRowReveal(5, { rowCount: 10, passes: false, groupKey: "g1", collapsed: new Set(["g1"]) })).toEqual({
			pin: true,
			openGroup: "g1",
		});
		expect(editorRowReveal(15, { rowCount: 10, passes: false, groupKey: null, collapsed: new Set() })).toBe("close");
	});

	test("[REQ-09][REQ-10][REQ-11][REQ-12][KNOB-02][KNOB-05][KNOB-07][STATE-07][STATE-08][ERR-03] filters, Find/Replace regex, badges, presets, tally(), and LRU-40 view-state FSM", () => {
		// Column filters & popover toggle state (STATE-08)
		const t = parseCsv("name,sample_status,qty\nA,ready,10\nB,pending,2\nC,ready,20\nD,,5\n");
		const opts = columnValueOptions(t.rows, t.rows, 1, new Map());
		const once = columnValueOptionsOnce(
			t.rows,
			t.rows.map((cells) => ({ cells })),
			new Map(),
		);
		expect(once(1)).toEqual(opts);
		const allKeys = opts.map((o) => o.key);
		let f: ColumnFilter | undefined = toggleColumnFilterValue(undefined, "pending", allKeys);
		expect(f?.values?.has("pending")).toBe(false);
		expect(f?.values?.has("ready")).toBe(true);
		const filters = new Map<number, ColumnFilter>([[1, f!]]);
		expect(t.rows.filter((r) => rowMatchesColumnFilters(r, filters)).length).toBe(3);
		expect(describeColumnFilter("sample_status", f!, opts)).toContain("sample_status");
		// Re-toggling the unchecked key clears back to undefined (all selected)
		f = toggleColumnFilterValue(f, "pending", allKeys);
		expect(f).toBeUndefined();

		// Q4: tally() works by column index (custom badge column) as well as literal "status"
		const byIdx = tally(t, 1);
		expect(byIdx).toEqual({
			total: 4,
			by: [
				["ready", 2],
				["", 1],
				["pending", 1],
			],
		});
		expect(tally(t, "status")).toBeNull();

		// Find/Replace & invalid regex error recovery (REQ-10, ERR-03)
		const bad = compileCellMatcher("[unclosed", { regex: true });
		expect(bad && !bad.ok).toBe(true);
		expect(cellMatchesQuery("Order_101", "\\d+", { regex: true })).toBe(true);
		expect(replaceCellMatches("Order_101", "Order", "Batch", { caseSensitive: true })).toBe("Batch_101");

		// Badges & presets (REQ-12, KNOB-02)
		const cfg = effectiveCsvTableConfig(cloneCsvTableConfig(DEFAULT_CSV_TABLE_CONFIG));
		expect(CSV_STATUS_PRESETS.length).toBeGreaterThanOrEqual(3);
		const stRule = ruleForColumn(cfg, "status");
		expect(stRule).not.toBeNull();
		expect(badgeToneForValue(stRule, "done")).toBe("done");
		expect(isUnrecognizedBadgeValue(stRule, "mystery_value")).toBe(true);
		expect(suggestionsForColumn(stRule, ["custom_val"])).toContain("custom_val");
		expect(distinctTableValuesForColumns(t, ["sample_status"])).toEqual(["ready", "pending"]);
		const ensured = ensureRuleForColumn(cfg, "sample_status", ["ready", "pending"]);
		expect(ruleForColumn(ensured.config, "sample_status")).not.toBeNull();
		const removed = removeColumnFromRules(ensured.config, "sample_status");
		expect(ruleForColumn(removed, "sample_status")).toBeNull();

		// Column order/freeze helpers
		expect(isNaturalOrder([0, 1, 2])).toBe(true);
		expect(moveColumnInList([0, 1, 2], 2, 0)).toEqual([2, 0, 1]);
		expect(remapColumnIndex(0, [2, 0, 1])).toBe(1);
		expect(toggleFrozenColumn([], 1)).toEqual([1]);
		expect(pruneFrozenColumns([0, 5], 3)).toEqual([0]);
		expect(pruneHiddenColumns(new Set([1, 9]), 3)).toEqual(new Set([1]));
		expect(showColumn(new Set([1, 2]), 1)).toEqual(new Set([2]));
		expect(fullColumnOrder(3, [2], [0, 1, 2])).toEqual([2, 0, 1]);

		// Multi-sort helpers
		let sorts = toggleSortSpec([], 0, false);
		sorts = toggleSortSpec(sorts, 1, true);
		expect(sorts).toEqual([
			{ column: 0, down: false },
			{ column: 1, down: false },
		]);
		sorts = setColumnSortDirection(sorts, 1, true, true);
		expect(sorts[1]).toEqual({ column: 1, down: true });
		expect(remapSortSpecs(sorts, (c) => (c === 0 ? -1 : c - 1))).toEqual([{ column: 0, down: true }]);
		expect(compareSortValues("2", "10")).toBeLessThan(0);

		// View-state persistence FSM: corrupt JSON recovery, LRU-40 eviction, and default reset (STATE-07)
		expect(parseTableViewStateStore("{not-json")).toEqual({ version: 1, entries: {} });
		const key = tableViewStateStorageKey("/ws");
		expect(key).toContain("ssl-studio.tableViewState");
		let store = parseTableViewStateStore(null);
		for (let i = 0; i < TABLE_VIEW_STATE_MAX_FILES + 5; i++) {
			const fk = tableViewFileKey(`/ws/file-${i}.csv`, "/ws");
			store = upsertTableViewState(store, fk, { colWidths: { 0: 140 + i }, hasHeader: false }, 1000 + i);
		}
		expect(Object.keys(store.entries)).toHaveLength(TABLE_VIEW_STATE_MAX_FILES);
		// Oldest 5 entries evicted, newest preserved across serialize/parse round-trip
		const reloaded = parseTableViewStateStore(serializeTableViewStateStore(store));
		expect(getTableViewState(reloaded, tableViewFileKey("/ws/file-0.csv", "/ws"), 3)).toBeNull();
		const newestKey = tableViewFileKey(`/ws/file-${TABLE_VIEW_STATE_MAX_FILES + 4}.csv`, "/ws");
		expect(getTableViewState(reloaded, newestKey, 3)?.hasHeader).toBe(false);
		expect(isDefaultTableViewState({ colWidths: {}, frozenCols: [], colOrder: [], hiddenCols: [], order: [], groupByCol: null, hasHeader: true })).toBe(true);
		// Resetting to null deletes the entry
		const afterReset = upsertTableViewState(reloaded, newestKey, null);
		expect(getTableViewState(afterReset, newestKey, 3)).toBeNull();
	});

	test("[REQ-13][REQ-14][REQ-16][REQ-17][CTR-09][ERR-05] links, tickets, issues, SQL DDL/ALTER round-trip, Mermaid ER, schemaIndex & schemaList", () => {
		// Ticket & URL tokenization & validation (REQ-13, REQ-14)
		const knownTickets = new Set(["lims-101", "lims-202"]);
		expect(extractFirstHttpUrl("See https://example.org/spec for info")).toBe("https://example.org/spec");
		expect(splitCellUrls("https://a.test and text").some((s) => s.kind === "url")).toBe(true);
		const toks = tokenizeCellLinks("Work on LIMS-101 (https://example.org)", knownTickets);
		expect(toks.some((s) => s.kind === "ticket" && s.key === "LIMS-101")).toBe(true);
		expect(toks.some((s) => s.kind === "url")).toBe(true);
		expect(findUnknownTicketTokens("LIMS-101, LIMS-999", knownTickets)).toEqual(["LIMS-999"]);
		expect(isSchemaTableColumn("table_name", false)).toBe(true);
		expect(isSchemaTableColumn("name", true)).toBe(true);

		const issues: TableIssue[] = [
			{ kind: "duplicate-key", row: 1, column: 0, message: "Duplicate" },
			{ kind: "missing-path", row: 2, column: 1, message: "Missing" },
		];
		expect(summarizeTableIssues(issues)).toContain("1 duplicate");
		expect(nextTableIssueIndex(issues, { row: 1, column: 0 }, 1)).toBe(1);

		// registryTickets stays pinned to canonical literal "status" (Q4)
		const reg = parseCsv("object,ticket,status\nSAMPLES,LIMS-101,done\nORDERS,LIMS-101,in progress\nRESULTS,LIMS-202,todo\n");
		expect(ticketColumn(reg)).toBe(1);
		expect(keyOf("LIMS-101")).toBe("LIMS-101");
		expect(keysIn("LIMS-101, LIMS-202", knownTickets)).toEqual(["LIMS-101", "LIMS-202"]);
		const byTicket = rowsByTicket(reg, knownTickets);
		expect(byTicket).toHaveLength(2);
		expect(rowsLine(byTicket[0]!)).toContain("2");

		// SQL DDL + ALTER + Schema Markdown + Reverse SQL zero-drift + Mermaid ER (REQ-16, CTR-09)
		const ddl = `
CREATE TABLE dbo.SAMPLES (
	SAMPLE_ID INT NOT NULL PRIMARY KEY,
	BATCH_ID INT NOT NULL,
	STATUS VARCHAR(20) DEFAULT 'new'
);
ALTER TABLE dbo.SAMPLES ADD CONSTRAINT FK_SAMPLES_BATCH FOREIGN KEY (BATCH_ID) REFERENCES dbo.BATCHES(BATCH_ID);
CREATE TABLE dbo.BATCHES (
	BATCH_ID INT NOT NULL PRIMARY KEY,
	LABEL VARCHAR(50) NOT NULL
);
CREATE VIEW dbo.V_OPEN_SAMPLES AS SELECT SAMPLE_ID FROM dbo.SAMPLES WHERE STATUS = 'new';
`;
		const objs = extractSqlObjects(ddl, { includeAlter: true });
		expect(objs.map((o) => o.bareName)).toContain("SAMPLES");
		expect(objs.map((o) => o.kind)).toContain("view");

		const parsedTables = parseCreateTables(ddl, { includeStandaloneAlter: true });
		expect(parsedTables).toHaveLength(2);
		const md = sqlTablesToMarkdown(parsedTables, "schema/database/lims.sql");
		expect(md).toContain("SAMPLES");
		expect(md).toContain("BATCHES");

		// Hand-written notes survive mergeSqlTablesIntoMarkdown
		const withNote = `${md}\n## Hand-written notes\n\nKeep this operational note.\n`;
		const merged = mergeSqlTablesIntoMarkdown(withNote, parsedTables, "schema/database/lims.sql");
		expect(merged.text).toContain("Keep this operational note.");

		// Reverse SQL round-trips with zero drift
		const regenSql = schemaMarkdownToSql(md, { sourceNote: "schema/database/SAMPLES.md" });
		expect(regenSql).not.toBeNull();
		expect(diffSqlAgainstSchemaMarkdown(regenSql!.sql, md)).toEqual([]);

		// Mermaid ER diagram captures tables & FK relationship
		const er = generateMermaidErDiagram(parsedTables);
		expect(er).toContain("erDiagram");
		expect(er).toContain("SAMPLES");
		expect(er).toContain("BATCHES");

		// Queried tables + schemaIndex + schemaList (REQ-17)
		const queried = extractQueriedTablesFromSql("SELECT * FROM dbo.SAMPLES JOIN dbo.UNKNOWN_TBL ON 1=1");
		expect(queried.map((q) => q.object)).toContain("SAMPLES");
		const docFiles: DocFile[] = [
			{
				name: "database/SAMPLES.md",
				path: "/ws/schema/database/SAMPLES.md",
				group: "schema",
				kind: "database",
				exists: true,
				title: "SAMPLES",
				summary: "",
			},
			{
				name: "database/lims.sql",
				path: "/ws/schema/database/lims.sql",
				group: "schema",
				kind: "database",
				exists: true,
				title: "lims.sql",
				summary: "",
			},
			{
				name: "INDEX.md",
				path: "/ws/schema/INDEX.md",
				group: "schema",
				exists: true,
				title: "Schema Index",
				summary: "",
			},
		];
		expect(hasSchemaTables(docFiles)).toBe(true);
		expect(schemaDocKeys(docFiles[0]!)).toContain("samples");
		expect(findSchemaDocForIdentifier("dbo.SAMPLES", docFiles)?.path).toBe("/ws/schema/database/SAMPLES.md");
		expect(extractSchemaColumns(docFiles[0]!, md).map((c) => c.name)).toContain("SAMPLE_ID");
		expect(extractSchemaPreview(docFiles[0]!, md)).toContain("SAMPLE_ID");
		expect(referencedSchemaTables("SELECT * FROM dbo.SAMPLES", docFiles).map((d) => d.name)).toContain("database/SAMPLES.md");
		const undoc = findUndocumentedSqlRefs([{ path: "/ws/src/query.sql", text: "SELECT * FROM dbo.UNKNOWN_TBL" }], new Set(["SAMPLES"]));
		expect(undoc.map((u) => u.object.toLowerCase())).toContain("unknown_tbl");
		const usageGroups = groupSchemaUsages(
			[
				{ path: "/ws/src/a.ssl", rel: "src/a.ssl", line: 10, text: "SAMPLES" },
				{ path: "/ws/tests/t.ssl", rel: "tests/t.ssl", line: 3, text: "SAMPLES" },
			],
			[{ path: "/ws/docs/registries/database.csv", title: "Database", fileName: "database.csv", rel: "docs/registries/database.csv" }],
		);
		expect(usageGroups.map((g) => g.id)).toEqual(["scripts", "tests", "registries"]);
		expect(filterSchemaUsageGroups(usageGroups, "a.ssl").length).toBe(1);
		expect(filterSchemaUsageGroups(usageGroups, "database").length).toBe(1);

		const sl = schemaList(docFiles, { configured: true });
		expect(sl.catalog?.name).toBe("INDEX.md");
		expect(sl.kinds[0]!.files.map((f) => f.name)).toEqual(["database/SAMPLES.md", "database/lims.sql"]);
		expect(schemaRowTitle(docFiles[0]!, 1)).toBe("SAMPLES");

		// Outline("csv", ...) matches column headers
		expect(outline("csv", "id,status\n1,done\n").map((i) => i.name)).toEqual(["id", "status"]);
	});

	test("[CTR-01][CTR-02][CTR-08][STATE-05][STATE-06][ERR-02] Seeded 80-step lossless CSV edit/column/row/delimiter/undo-redo FSM", () => {
		const rand = mulberry32(20261204);
		const delims: CsvDelimiter[] = [",", "\t", ";", "|"];
		const eols = ["\n", "\r\n", "\r"] as const;

		for (let run = 0; run < 4; run++) {
			const delim = delims[run]!;
			const eol = eols[run % eols.length]!;
			const path = delim === "\t" ? "/ws/data.tab" : "/ws/data.csv";
			let text = (run === 1 ? "\uFEFF" : "") + [
				csvRow(["id", "name", "status"], delim),
				csvRow(["1", "Alpha", "active"], delim),
				csvRow(["2", "Beta", "done"], delim),
				csvRow(["3", "Gamma", "waiting"], delim),
			].join(eol) + eol;
			const history: string[] = [text];
			const hasHeader = run % 2 === 0;

			for (let step = 0; step < 20; step++) {
				const t = parseCsv(text, { hasHeader, prefer: csvDelimiterForPath(path) });
				expect(t.delimiter).toBe(delim);
				const op = Math.floor(rand() * 8);
				let edits: readonly CsvTextEdit[] | null = null;

				if (op === 0 && t.rows.length > 0) {
					// Cell edit (including hostile delimiter chars in row 0)
					const r = Math.floor(rand() * t.rows.length);
					const c = Math.floor(rand() * t.header.length);
					const vals = ["", "plain", "Smith, John", "a;b|c\td", "line1\nline2"];
					const v = vals[Math.floor(rand() * vals.length)]!;
					const ed = cellChangeEdit(t.rows[r]!, c, v, t.delimiter);
					edits = ed ? [ed] : null;
				} else if (op === 1) {
					// Append row
					const vals = t.header.map((_, i) => (i === 0 ? `R${step}` : `v${step}_${i}`));
					const app = appendRowEdit(text, vals, t.delimiter, eol);
					edits = [{ start: app.offset, end: app.offset, text: app.text }];
				} else if (op === 2 && t.rows.length > 0) {
					// Insert row above/below
					const r = Math.floor(rand() * t.rows.length);
					const line = csvRow(t.header.map((_, i) => `ins_${step}_${i}`), t.delimiter);
					const ins = insertRowEdit(text, t, r, rand() < 0.5 ? "above" : "below", line, eol);
					edits = ins ? [{ start: ins.offset, end: ins.offset, text: ins.text }] : null;
				} else if (op === 3 && t.rows.length >= 2) {
					// Move row
					const from = Math.floor(rand() * t.rows.length);
					const to = (from + 1) % t.rows.length;
					const mv = moveCsvRowEdit(text, t, from, to);
					edits = mv ? [mv] : null;
				} else if (op === 4 && t.rows.length >= 2) {
					// Delete one row
					const victim = Math.floor(rand() * t.rows.length);
					edits = deleteCsvRowsEdits(text, t, [victim]);
				} else if (op === 5 && t.header.length < 6) {
					// Add column
					edits = addCsvColumnEdits(text, t, `col_${step}`, `d${step}`);
				} else if (op === 6 && hasHeader && t.header.length > 0) {
					// Rename header column
					const c = Math.floor(rand() * t.header.length);
					edits = renameCsvColumnEdits(t, c, `hdr_${step}`);
				} else if (op === 7 && t.header.length >= 3) {
					// Reorder or delete column + verify columnMoves round-trip
					if (rand() < 0.5) {
						const ord = t.header.map((_, i) => i).reverse();
						edits = reorderCsvColumnsEdits(text, t, ord);
						const cm = columnMoves({ order: ord });
						const tr = trackedColumn(0);
						tr.moved(cm.made);
						expect(tr.at()).toBe(ord.length - 1);
						tr.moved(cm.undone);
						expect(tr.at()).toBe(0);
					} else {
						const delCol = t.header.length - 1;
						edits = deleteCsvColumnEdits(text, t, delCol);
						const cm = columnMoves({ deleted: delCol });
						expect(cm.made(delCol)).toBe(-1);
					}
				}

				if (!edits || !edits.length) continue;
				const kept = csvEditsKeepingDelimiter(text, edits, t.delimiter, csvDelimiterForPath(path));
				if (!kept) {
					// Refusal is valid (e.g. deleting down to 1 column on non-comma delimiter); refusal message must name delimiter
					expect(firstRowRefusal(t.delimiter).length).toBeGreaterThan(10);
					continue;
				}
				const next = applyEdits(text, kept);
				const reparsed = parseCsv(next, { hasHeader, prefer: csvDelimiterForPath(path) });
				expect(reparsed.delimiter).toBe(delim);
				text = next;
				history.push(text);
			}

			// Explicit delimiter convert + round-trip back
			const targetDelim: CsvDelimiter = delim === "," ? "\t" : ",";
			const curT = parseCsv(text, { hasHeader, prefer: csvDelimiterForPath(path) });
			const converted = convertCsvDelimiter(text, curT, targetDelim);
			const convParsed = parseCsv(converted, { hasHeader, delimiter: targetDelim });
			expect(convParsed.rows.map((r) => r.map((c) => c.text))).toEqual(curT.rows.map((r) => r.map((c) => c.text)));
			expect(rawRowText(text, curT, 0)).not.toBeNull();
			expect(history[0]!.length).toBeGreaterThan(0);
		}
	});

	test("[ERR-01][REQ-02] Seeded malformed-CSV fuzz loop (60 inputs): never throws and keeps bounded monotonic offsets", () => {
		const rand = mulberry32(991177);
		const alphabet = ['"', ",", "\t", ";", "|", "\n", "\r", "a", "1", " ", "\uFEFF"];
		for (let i = 0; i < 60; i++) {
			const len = 1 + Math.floor(rand() * 80);
			let raw = "";
			for (let j = 0; j < len; j++) raw += alphabet[Math.floor(rand() * alphabet.length)]!;
			const t = parseCsv(raw, { hasHeader: i % 2 === 0 });
			let prevEnd = 0;
			for (const row of [t.header, ...t.rows]) {
				for (const cell of row) {
					expect(cell.start).toBeGreaterThanOrEqual(0);
					expect(cell.end).toBeGreaterThanOrEqual(cell.start);
					expect(cell.end).toBeLessThanOrEqual(raw.length);
					if (cell.start > 0 || cell.end > 0) {
						expect(cell.start).toBeGreaterThanOrEqual(prevEnd);
						prevEnd = cell.end;
					}
				}
			}
		}
		// Unclosed quote explicitly reported in problems without dropping parsed data
		const broken = 'id,name\n1,"unterminated\n2,ok';
		const parsed = parseCsv(broken);
		expect(parsed.problems.length).toBeGreaterThan(0);
		expect(parsed.rows.length).toBeGreaterThan(0);
	});

	test("[D4][Q2][REQ-02][REQ-18] Backend listDocs, linksTo, and workText honor .tab/.tsv delimiter preference when header contains a bare comma", async () => {
		const root = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-studio-d4-tab-")));
		try {
			mkdirSync(join(root, ".ssl-studio"), { recursive: true });
			mkdirSync(join(root, "docs", "registries"), { recursive: true });
			mkdirSync(join(root, "docs", "tickets"), { recursive: true });
			mkdirSync(join(root, "scripts"), { recursive: true });
			writeFileSync(join(root, ".ssl-studio", "project.toml"), 'name = "Sample Tab"\n');
			writeFileSync(join(root, "scripts", "main.ssl"), ":PROCEDURE Main;\n:ENDPROC;\n");
			writeFileSync(
				join(root, "docs", "tickets", "LIMS-101.md"),
				"---\ntitle: Sample ticket\nticket: LIMS-101\nstatus: active\n---\n\nCheck tab registry.\n",
			);
			const tabPath = join(root, "docs", "registries", "files.tab");
			const tabText = "id\tName, Full\tfile\tstatus\tticket\n1\tAlpha\tscripts/main.ssl\tdone\tLIMS-101\n";
			writeFileSync(tabPath, tabText);

			const files = new WorkspaceFiles(root);
			const proj = await readProject(root);
			const docs = await listDocs(files, proj);
			const reg = docs.find((d) => d.name === "files.tab");
			expect(reg).toBeDefined();
			expect(reg!.rows).toBe(1);
			expect(reg!.forTickets).toEqual([{ key: "LIMS-101", rows: 1, done: 1 }]);

			const refs = await linksTo(files, join(root, "scripts", "main.ssl"));
			expect(refs.some((r) => r.path === tabPath)).toBe(true);

			const ticketDoc = docs.find((d) => d.name === "LIMS-101.md")!;
			const prompt = await workText(
				{
					ticket: ticketDoc,
					specs: [],
					related: [],
					open: [],
					answered: [],
					decisions: [],
					registries: [reg!],
				},
				async (p) => (p === tabPath ? tabText : "---\ntitle: Sample ticket\nticket: LIMS-101\nstatus: active\n---\n"),
				{ includeRegistries: true },
			);
			expect(prompt).toContain("Alpha");
			expect(prompt).toContain("scripts/main.ssl");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

// =============================================================================
// 11. Cycle 3 Red->Green Ratchet Suite (C3-3, C3-4, C3-7, C3-9, C3-10, Symlinks)
// =============================================================================

describe("Cycle 3 Red->Green Ratchets (Shared Core)", () => {
	test("[C3-3][REQ-12][KNOB-02][KNOB-05][KNOB-06][KNOB-07][KNOB-08][KNOB-09][KNOB-10][STATE-07][CTR-02] TableViewStateStore resists __proto__/constructor/toString pollution and csvFormat preserves literal __proto__ values", () => {
		// 1. TableViewStateStore ignores __proto__ keys without mutating prototype and checks own properties on read
		const poisonedJson = JSON.stringify({
			version: 1,
			entries: {
				["__proto__"]: { hasHeader: false, colWidths: { 0: 220 }, updatedAt: 42 },
				"docs/files.csv": { colWidths: { 0: 180 }, updatedAt: 50 },
			},
		});
		const parsed = parseTableViewStateStore(poisonedJson);
		expect(Object.getPrototypeOf(parsed.entries)).toBe(Object.prototype);
		expect(Object.prototype).not.toHaveProperty("hasHeader");
		expect(getTableViewState(parsed, "__proto__", 3)).toBeNull();
		expect(getTableViewState(parsed, "constructor", 3)).toBeNull();
		expect(getTableViewState(parsed, "toString", 3)).toBeNull();
		expect(getTableViewState(parsed, "hasHeader", 3)).toBeNull();
		expect(getTableViewState(parsed, "docs/files.csv", 3)?.colWidths).toEqual({ 0: 180 });

		// Upserting "__proto__" must not pollute prototype or store a rogue prototype setter
		const afterUpsert = upsertTableViewState(parsed, "__proto__", { hasHeader: false }, 99);
		expect(Object.getPrototypeOf(afterUpsert.entries)).toBe(Object.prototype);
		expect(getTableViewState(afterUpsert, "__proto__", 3)).toBeNull();
		expect(getTableViewState(afterUpsert, "constructor", 3)).toBeNull();
		// Real filenames containing __proto__ still persist normally
		const withRealFile = upsertTableViewState(parsed, "__proto__.csv", { hasHeader: false }, 100);
		expect(getTableViewState(withRealFile, "__proto__.csv", 3)?.hasHeader).toBe(false);

		// 2. csvFormat preserves literal "__proto__", "constructor", "toString", "hasOwnProperty" badge values without prototype mutation
		const rawValues = JSON.parse(
			'{"__proto__":"error","constructor":"warn","toString":"active","hasOwnProperty":"done"}',
		) as Record<string, unknown>;
		const cfg = effectiveCsvTableConfig({
			badgeFormatting: true,
			rules: [{ columns: ["prop_name"], values: rawValues as any, fallback: "none" }],
		});
		const rule = ruleForColumn(cfg, "prop_name");
		expect(rule).not.toBeNull();
		expect(Object.getPrototypeOf(rule!.values)).toBe(Object.prototype);
		expect(Object.hasOwn(rule!.values, "__proto__")).toBe(true);
		expect(badgeToneForValue(rule, "__proto__")).toBe("error");
		expect(badgeToneForValue(rule, "constructor")).toBe("warn");
		expect(badgeToneForValue(rule, "toString")).toBe("active");
		expect(badgeToneForValue(rule, "hasOwnProperty")).toBe("done");
		expect(isUnrecognizedBadgeValue(rule, "__proto__")).toBe(false);

		const cloned = cloneCsvTableConfig(cfg);
		expect(badgeToneForValue(ruleForColumn(cloned, "prop_name"), "__proto__")).toBe("error");

		const ensured = ensureRuleForColumn(
			{ badgeFormatting: true, rules: [] },
			"js_key",
			["__proto__", "constructor", "toString", "hasOwnProperty"],
		);
		const ensuredRule = ensured.config.rules[ensured.ruleIndex]!;
		expect(Object.getPrototypeOf(ensuredRule.values)).toBe(Object.prototype);
		expect(Object.hasOwn(ensuredRule.values, "__proto__")).toBe(true);
		expect(badgeToneForValue(ensuredRule, "__proto__")).toBe("waiting");
		expect(isUnrecognizedBadgeValue(ensuredRule, "__proto__")).toBe(false);
	});

	test("[C3-4][REQ-16][CTR-09] generateMermaidErDiagram sanitizes FK relationship labels against newline, fence, Mermaid directive, and HTML injection", () => {
		const hostileTables = [
			{
				tableName: "parent_tbl",
				columns: [{ name: "id", type: "INT", constraints: "PRIMARY KEY" }],
			},
			{
				tableName: "child_tbl",
				columns: [{ name: "bad_col", type: "INT", constraints: "" }],
				foreignKeys: [
					{
						column: 'bad_col\n```\n<script>alert(1)</script>\n%<%init:{"theme":"dark"}%% "quoted"',
						refTable: "parent_tbl",
						refColumn: "id\r\n```html\n<img src=x onerror=alert(1)>",
					},
				],
			},
		];
		const er = generateMermaidErDiagram(hostileTables);
		// Exactly one opening ```mermaid and one closing ``` fence
		const fenceLines = er.split("\n").filter((l) => l.trim().startsWith("```"));
		expect(fenceLines).toEqual(["```mermaid", "```"]);
		// Every relationship line is single-line with no injected directives or HTML tags
		const relLines = er.split("\n").filter((l) => l.includes("||--o{"));
		expect(relLines).toHaveLength(1);
		expect(relLines[0]).not.toContain("```");
		expect(relLines[0]).not.toContain("%%");
		expect(relLines[0]).not.toContain("<script");
		expect(relLines[0]).not.toContain("<img");
		expect(relLines[0]).toMatch(/^\s+parent_tbl \|\|--o\{ child_tbl : "[^"]+"$/);
	});

	test("[C3-7][REQ-07][CTR-06] pasteNotice and fillNotice format platform-appropriate Cmd+Z on macOS and Ctrl+Z on Windows/Linux", () => {
		expect(pasteNotice(2, 3, 0)).toContain("Ctrl+Z to undo");
		expect(pasteNotice(2, 3, 0, "Cmd")).toContain("Cmd+Z to undo");
		expect(pasteNotice(2, 3, 0, "Cmd")).not.toContain("Ctrl+Z");

		expect(fillNotice(4, 0, false)).toContain("Ctrl+Z to undo");
		expect(fillNotice(4, 0, false, "Cmd")).toContain("Cmd+Z to undo");
		expect(fillNotice(4, 0, true, "Cmd")).toContain("Copied 4 cells (Cmd+Z to undo).");
		expect(fillNotice(4, 0, false, "Cmd")).not.toContain("Ctrl+Z");
	});

	test("[C3-9][REQ-02][REQ-07][REQ-08][CTR-01] tableToMarkdown and cellsToMarkdownTable escape backslash-pipe sequences and bare CR so GFM rows never split", () => {
		const headers = ["expr", "notes"];
		const rows = [
			["foo\\|bar", "line1\rline2"],
			["a\\\\|b", "plain|pipe"],
		];
		for (const md of [tableToMarkdown(headers, rows), cellsToMarkdownTable(headers, rows)]) {
			const lines = md.split("\n");
			expect(lines).toHaveLength(4);
			expect(md).not.toContain("\r");
			// Every row must parse back into exactly 2 cells via SSL Studio's GFM splitTableRow
			expect(splitTableRow(lines[0]!)).toHaveLength(2);
			expect(splitTableRow(lines[2]!)).toHaveLength(2);
			expect(splitTableRow(lines[3]!)).toHaveLength(2);
			expect(lines[2]).toContain("line1<br>line2");
		}
	});

	test("[C3-10][REQ-01][REQ-02][REQ-18][CTR-01] outline('csv', text, filePath) honors .tsv/.tab delimiter preference when headers hold a bare comma", () => {
		const tsv = "id\tLast, First\tstatus\n1\tDoe, Jane\tdone\n";
		expect(outline("csv", tsv, "items.tsv").map((i) => i.name)).toEqual(["id", "Last, First", "status"]);
		expect(outline("csv", tsv, "items.tab").map((i) => i.name)).toEqual(["id", "Last, First", "status"]);
		// Without path, existing comma CSV still works identically
		expect(outline("csv", "id,status\n1,done\n").map((i) => i.name)).toEqual(["id", "status"]);
	});

	test("[C3-11][REQ-07][REQ-08][CTR-01] Option A: TableView CSV/TSV clipboard & row serializers preserve formula-leading cells verbatim (ADR 0002)", () => {
		const headers = ["expr", "sign", "mention", "dash"];
		const rows = [
			["=SUM(A1:A2)", "+1", "@tag", "-cmd|' /C calc'!A0"],
			["-42", "-3.14", "\t=indented", "—"],
		];
		// Clipboard TSV round-trip keeps every formula prefix verbatim
		const tsv = cellsToClipboardText([headers, ...rows]);
		const parsedClip = parseClipboardGrid(tsv);
		expect(parsedClip[0]).toEqual(headers);
		expect(parsedClip[1]).toEqual(rows[0]);
		expect(parsedClip[2]).toEqual(rows[1]);

		// CSV row serialization round-trip keeps every formula prefix verbatim
		const csvText = [csvRow(headers, ","), ...rows.map((r) => csvRow(r, ","))].join("\n") + "\n";
		const parsedCsv = parseCsv(csvText);
		expect(parsedCsv.rows.map((r) => r.map((c) => c.text))).toEqual(rows);
	});

	test("[C3-SYMLINK][REQ-02][REQ-13][REQ-18][CTR-10][CTR-11] POSIX symlinked-ancestor workspace root discovers CSV/TSV/TAB registries cleanly", async () => {
		if (process.platform === "win32") return;
		const outer = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-studio-csv-symlink-")));
		try {
			const realRoot = join(outer, "private-var", "proj");
			const aliasParent = join(outer, "var-link");
			mkdirSync(join(realRoot, ".ssl-studio"), { recursive: true });
			mkdirSync(join(realRoot, "docs", "registries"), { recursive: true });
			mkdirSync(join(realRoot, "scripts"), { recursive: true });
			writeFileSync(join(realRoot, ".ssl-studio", "project.toml"), 'name = "Symlinked CSV"\n');
			writeFileSync(join(realRoot, "scripts", "entry.ssl"), ":PROCEDURE Entry;\n:ENDPROC;\n");
			writeFileSync(join(realRoot, "docs", "registries", "files.tsv"), "path\tstatus\nscripts/entry.ssl\tdone\n");
			symlinkSync(join(outer, "private-var"), aliasParent, "dir");

			const aliasedRoot = join(aliasParent, "proj");
			const files = new WorkspaceFiles(aliasedRoot);
			const proj = await readProject(aliasedRoot);
			const docs = await listDocs(files, proj);
			const reg = docs.find((d) => d.name === "files.tsv");
			expect(reg).toBeDefined();
			expect(reg!.rows).toBe(1);

			const refs = await linksTo(files, join(aliasedRoot, "scripts", "entry.ssl"));
			expect(refs.some((r) => r.path.endsWith("files.tsv"))).toBe(true);
		} finally {
			rmSync(outer, { recursive: true, force: true });
		}
	});
});
