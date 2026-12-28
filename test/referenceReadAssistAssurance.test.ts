// Deterministic black-box, pairwise, seeded FSM, fuzz, contrast, and hygiene
// assurance suite for Reference Panel & Read Assist
// (docs/features/reference-panel-and-read-assist.md).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BOUNDARY, contrast, TEXT } from "../src/shared/contrast";
import {
	CODE_LANGUAGE_ALIASES,
	fenceContainerIndent,
	isFenceClose,
	normalizeFenceLang,
	parseFenceOpen,
	parseMonacoColorizedHtml,
	scanQuotePrefix,
	stripQuotePrefix,
} from "../src/shared/codeTokens";
import { matchingProjectDocsForReference } from "../src/shared/editorDocHelpers";
import {
	decodeNameTokens,
	isDataSourceName,
	isSslOwnWord,
	lineStarts,
	namesByLine,
	NO_FACTS,
	offsetAt,
	tokenAt,
	withoutComments,
	withoutSpans,
	withoutTokens,
	type LexToken,
	type SslFacts,
} from "../src/shared/lexicalTokens";
import { allOklchThemes } from "../src/shared/oklchTheme";
import type { DocFile } from "../src/shared/protocol";
import { resolveReadAssistActiveIndex } from "../src/shared/readAssist";
import { parseSafeHttpUrl } from "../src/shared/safeUrl";
import {
	buildReferenceEntries,
	CATALOG_ELEMENT_COUNTS,
	clearReferenceFilterOverrides,
	collapseAllReferenceFolds,
	createReferenceFoldState,
	filterReferenceEntries,
	flattenVisibleReferenceTree,
	groupReferenceTree,
	isFlatReferenceSection,
	isReferenceCategoryExpanded,
	isReferenceSectionExpanded,
	LISTED_LSP_COMPLETION_KINDS,
	matchingGuides,
	REFERENCE_GUIDE_MAP,
	REFERENCE_GUIDES,
	REFERENCE_SECTION_MAP,
	REFERENCE_SECTIONS,
	REFERENCE_SITE_URL,
	referenceUrl,
	relatedGuidesForEntry,
	stepReferenceTree,
	toggleReferenceCategory,
	toggleReferenceSection,
	type LspReferenceCompletion,
	type ReferenceSectionId,
} from "../src/shared/referenceCatalog";
import darkClassic from "../src/view/themes/studio-dark.json";
import lightClassic from "../src/view/themes/studio-light.json";
import { growth, LINEAR } from "./growth";

const REPO_ROOT = join(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8").replace(/\r\n/g, "\n");

function mixSrgb(fgHex: string, fgPct: number, bgHex: string): string {
	const p = (hex: string) => [
		parseInt(hex.slice(1, 3), 16),
		parseInt(hex.slice(3, 5), 16),
		parseInt(hex.slice(5, 7), 16),
	] as const;
	const [r1, g1, b1] = p(fgHex);
	const [r2, g2, b2] = p(bgHex);
	const a = fgPct / 100;
	const ch = (x: number, y: number) => Math.round(x * a + y * (1 - a)).toString(16).padStart(2, "0");
	return `#${ch(r1, r2)}${ch(g1, g2)}${ch(b1, b2)}`;
}

/** Deterministic xorshift32 PRNG for reproducible fuzz/FSM tests. */
function makeRng(seed: number) {
	let s = seed >>> 0;
	return () => {
		s ^= s << 13;
		s ^= s >>> 17;
		s ^= s << 5;
		return (s >>> 0) / 0x100000000;
	};
}

const SAMPLE_LSP: LspReferenceCompletion[] = [
	{ label: "AAdd", kind: 3, detail: "AAdd(aTarget, vValue)", doc: "Appends to array." },
	{ label: "SQLExecute", kind: 3, detail: "SQLExecute(sSql)", doc: "Runs SQL." },
	{ label: "BeginLimsTransaction", kind: 3, detail: "BeginLimsTransaction()", doc: "Starts transaction." },
	{ label: "EndLimsTransaction", kind: 3, detail: "EndLimsTransaction()", doc: "Commits transaction." },
	{ label: "RunDS", kind: 3, detail: "RunDS(sDs)", doc: "Runs data source." },
	{ label: "RaiseError", kind: 3, detail: "RaiseError(sMsg)", doc: "Raises error." },
	{ label: "GetSetting", kind: 3, detail: "GetSetting(sKey)", doc: "Reads setting." },
	{ label: "LimsType", kind: 3, detail: "LimsType(v)", doc: "Returns type." },
	{ label: "CreateUdObject", kind: 3, detail: "CreateUdObject(sClass)", doc: "Creates object." },
	{ label: "FutureBuiltinFn", kind: 3, detail: "FutureBuiltinFn()", doc: "New server function." },
	{ label: "SSLDataset", kind: 7, detail: "Built-in class", doc: "Tabular dataset." },
	{ label: "SSLError", kind: 7, detail: "Built-in class", doc: "Error object." },
	{ label: "FutureClass", kind: 7, detail: "Future class" },
	{ label: ":TRY", kind: 14, detail: "Keyword" },
	{ label: ":DECLARE", kind: 14, detail: "Keyword" },
	{ label: ":FUTUREKW", kind: 14, detail: "Future keyword" },
	{ label: ".AND.", kind: 24, detail: "Logical Operator", doc: "Logical AND." },
	{ label: ".T.", kind: 21, detail: "SSL Literal", doc: "Boolean true." },
	{ label: "OKTOSTART", kind: 21, detail: "Status Keyword", doc: "Installation status." },
	{ label: "MYUSERNAME", kind: 6, detail: "Predefined Global", doc: "Declared by a base STARLIMS installation; an installation may declare more or fewer." },
	{ label: "CRLF", kind: 6, detail: "Predefined Global", doc: "Declared by a base STARLIMS installation; an installation may declare more or fewer." },
	{ label: "DQ", kind: 6, detail: "Predefined Global", doc: "Declared by a base STARLIMS installation; an installation may declare more or fewer." },
	{ label: "PLATFORMA", kind: 6, detail: "Predefined Global", doc: "Declared by a base STARLIMS installation; an installation may declare more or fewer." },
	{ label: "glb_In_Batch", kind: 6, detail: "Predefined Global", doc: "Declared by a base STARLIMS installation; an installation may declare more or fewer." },
	{ label: "CustomGlobal", kind: 6, detail: "Custom Global", doc: "Custom verified global from newer LSP." },
	// Pending-qualification globals (all 13 withheld)
	{ label: "Session", kind: 6, detail: "Predefined Global" },
	{ label: "PublicConsts", kind: 6, detail: "Predefined Global" },
	{ label: "UserLang", kind: 6, detail: "Predefined Global" },
	{ label: "StarlimsDept", kind: 6, detail: "Predefined Global" },
	{ label: "StarlimsSiteCode", kind: 6, detail: "Predefined Global" },
	{ label: "MethodDeveloper", kind: 6, detail: "Predefined Global" },
	{ label: "StationName", kind: 6, detail: "Predefined Global" },
	{ label: "cGlobalStationId", kind: 6, detail: "Predefined Global" },
	{ label: "Transaction_Id", kind: 6, detail: "Predefined Global" },
	{ label: "CalDateFormat", kind: 6, detail: "Predefined Global" },
	{ label: "GlbDefaultWorkPath", kind: 6, detail: "Predefined Global" },
	{ label: "GlbDefaultTempDirectory", kind: 6, detail: "Predefined Global" },
	{ label: "GlbImpExpPath", kind: 6, detail: "Predefined Global" },
];

// ============================================================================
// 1. Reference Catalog — Strict ADR 0003 Gate, Taxonomy, Globals, URLs, Tree
// ============================================================================
describe("Reference Catalog — catalog, curation, search, grouping & B3/B5/B6 [REQ-01] [REQ-02] [REQ-03] [REQ-09] [KNOB-01] [KNOB-02] [KNOB-03] [KNOB-09] [KNOB-10] [CTR-01] [CTR-02] [STATE-02] [ERR-03] [ERR-05]", () => {
	test("strict ADR 0003 gate (Q1/B5): empty or non-listed LSP completions yield [] so empty-server retry surfaces", () => {
		expect(buildReferenceEntries([])).toEqual([]);
		expect(buildReferenceEntries([{ label: "snippetOnly", kind: 15, detail: "Snippet" }])).toEqual([]);
		expect(LISTED_LSP_COMPLETION_KINDS.has(15)).toBe(false);
		expect(LISTED_LSP_COMPLETION_KINDS.has(3)).toBe(true);
	});

	test("merges live LSP entries with 460 elements + 11 verified globals + 10 guides, valid URLs, and SSL comment probes (B6)", () => {
		expect(CATALOG_ELEMENT_COUNTS).toEqual({
			functions: 330,
			classes: 29,
			returns: 12,
			keywords: 38,
			operators: 32,
			types: 8,
			literals: 3,
			specialForms: 8,
			predefinedGlobals: 11,
			guides: 10,
		});
		expect(REFERENCE_SECTIONS).toHaveLength(9);
		expect(REFERENCE_GUIDES).toHaveLength(10);
		expect(referenceUrl("/guides/type-system/")).toBe(`${REFERENCE_SITE_URL}guides/type-system/`);

		const entries = buildReferenceEntries(SAMPLE_LSP);
		const keys = new Set(entries.map((e) => e.key));
		expect(keys.size).toBe(entries.length);

		// Every entry has a valid HTTPS URL under REFERENCE_SITE_URL and valid section metadata
		for (const e of entries) {
			expect(e.docUrl.startsWith(REFERENCE_SITE_URL)).toBe(true);
			expect(e.docUrl).not.toMatch(/\s/);
			expect(REFERENCE_SECTION_MAP[e.section]).toBeDefined();
		}

		// B6: Endpoint hover probes use SSL `;`-terminated comments, never C-style `*/` without `;`
		const endpointEntries = entries.filter((e) => e.hoverProbe?.endpoint);
		expect(endpointEntries.length).toBeGreaterThanOrEqual(4); // Request/Response in globals + special-forms
		for (const e of endpointEntries) {
			const firstLine = e.hoverProbe!.text.split("\n")[0]!;
			expect(firstLine.endsWith(";")).toBe(true);
			expect(firstLine).not.toContain("*/");
		}

		// Symbolic operators & conceptual special forms omit hoverProbe so describe() skips LSP (B4/ERR-05)
		expect(entries.find((e) => e.section === "operators" && e.label === "==")?.hoverProbe).toBeUndefined();
		expect(entries.find((e) => e.section === "operators" && e.label === ".AND.")?.hoverProbe?.text).toBe(".AND.");
		expect(entries.find((e) => e.section === "special-forms" && e.label === "Access Modifiers")?.hoverProbe).toBeUndefined();
		expect(entries.find((e) => e.section === "special-forms" && e.label === "Me:")?.hoverProbe?.text).toBe("Me");
	});

	test("withholds all 13 pending-qualification globals & non-literal status keys, overrides generic LSP docs, and preserves custom globals [REQ-02] [KNOB-09]", () => {
		const entries = buildReferenceEntries(SAMPLE_LSP);
		const globals = entries.filter((e) => e.section === "globals");
		const globalNames = new Set(globals.map((g) => g.label.toLowerCase()));

		for (const withheld of [
			"session",
			"publicconsts",
			"userlang",
			"starlimsdept",
			"starlimssitecode",
			"methoddeveloper",
			"stationname",
			"cglobalstationid",
			"transaction_id",
			"caldateformat",
			"glbdefaultworkpath",
			"glbdefaulttempdirectory",
			"glbimpexppath",
			"oktostart",
		]) {
			expect(globalNames.has(withheld)).toBe(false);
		}
		// Platform objects Request/Response injected when live globals exist
		expect(globalNames.has("request")).toBe(true);
		expect(globalNames.has("response")).toBe(true);
		// Generic LSP doc overridden by curated v12 docs
		expect(globals.find((g) => g.label === "DQ")?.doc).toContain("single quote");
		// Custom LSP global preserved in Other bucket
		const custom = globals.find((g) => g.label === "CustomGlobal")!;
		expect(custom.category).toBe("Other");
		expect(custom.doc).toBe("Custom verified global from newer LSP.");
		// Non-generic LSP doc on a known global wins over curated fallback
		const customDocBuilt = buildReferenceEntries([
			{ label: "MYUSERNAME", kind: 6, detail: "Updated sig", doc: "Custom verified server hover doc." },
		]);
		expect(customDocBuilt.find((e) => e.section === "globals" && e.label === "MYUSERNAME")?.doc).toBe(
			"Custom verified server hover doc.",
		);
	});

	test("maps related guides across all sections and flattens types & literals cleanly [REQ-03] [KNOB-10]", () => {
		const entries = buildReferenceEntries(SAMPLE_LSP);
		const by = (sec: ReferenceSectionId, label: string) => entries.find((e) => e.section === sec && e.label === label)!;

		expect(relatedGuidesForEntry(by("functions", "BeginLimsTransaction")).map((g) => g.id)).toEqual(["sql-transactions", "sql-queries"]);
		expect(relatedGuidesForEntry(by("functions", "RunDS")).map((g) => g.id)).toEqual(["data-sources", "sql-queries"]);
		expect(relatedGuidesForEntry(by("functions", "RaiseError")).map((g) => g.id)).toEqual(["error-handling"]);
		expect(relatedGuidesForEntry(by("functions", "GetSetting")).map((g) => g.id)).toEqual(["variable-scope"]);
		expect(relatedGuidesForEntry(by("functions", "LimsType")).map((g) => g.id)).toEqual(["type-system"]);
		expect(relatedGuidesForEntry(by("functions", "CreateUdObject")).map((g) => g.id)).toEqual(["native-members"]);
		expect(relatedGuidesForEntry(by("classes", "SSLError")).map((g) => g.id)).toEqual(["error-handling"]);
		expect(relatedGuidesForEntry(by("classes", "SSLDataset")).map((g) => g.id)).toEqual(["sql-queries"]);
		expect(relatedGuidesForEntry(by("returns", "SSLRequest")).map((g) => g.id)).toEqual(["predefined-globals"]);
		expect(relatedGuidesForEntry(by("keywords", ":DECLARE")).map((g) => g.id)).toEqual(["variable-scope"]);
		expect(relatedGuidesForEntry(by("types", "string")).map((g) => g.id)).toEqual(["type-system", "native-members"]);
		expect(relatedGuidesForEntry(by("literals", ".T.")).map((g) => g.id)).toEqual(["type-system"]);
		expect(relatedGuidesForEntry(by("special-forms", "Request")).map((g) => g.id)).toEqual(["predefined-globals"]);
		expect(relatedGuidesForEntry(by("globals", "MYUSERNAME")).map((g) => g.id)).toEqual(["predefined-globals", "variable-scope"]);

		const tree = groupReferenceTree(entries);
		const typesSec = tree.find((s) => s.meta.id === "types")!;
		const litsSec = tree.find((s) => s.meta.id === "literals")!;
		const funcsSec = tree.find((s) => s.meta.id === "functions")!;
		expect(isFlatReferenceSection(typesSec)).toBe(true);
		expect(isFlatReferenceSection(litsSec)).toBe(true);
		expect(isFlatReferenceSection(funcsSec)).toBe(false);
	});

	test("B3 manual fold overrides & Collapse All work both at rest and under active filters [KNOB-03] [STATE-02]", () => {
		let folds = createReferenceFoldState();
		expect(isReferenceSectionExpanded(folds, "functions", false)).toBe(true);
		expect(isReferenceSectionExpanded(folds, "classes", false)).toBe(false);
		expect(isReferenceCategoryExpanded(folds, "functions:Database", false)).toBe(false);

		// At rest: toggle sections/categories
		folds = toggleReferenceSection(folds, "classes", false);
		expect(isReferenceSectionExpanded(folds, "classes", false)).toBe(true);
		folds = toggleReferenceCategory(folds, "functions:Database", false);
		expect(isReferenceCategoryExpanded(folds, "functions:Database", false)).toBe(true);

		// Under active text filter: auto-expanded initially, then manual collapse wins!
		expect(isReferenceSectionExpanded(folds, "operators", true)).toBe(true);
		expect(isReferenceCategoryExpanded(folds, "operators:Unary", true)).toBe(true);
		folds = toggleReferenceSection(folds, "operators", true);
		expect(isReferenceSectionExpanded(folds, "operators", true)).toBe(false);
		folds = toggleReferenceCategory(folds, "operators:Unary", true);
		expect(isReferenceCategoryExpanded(folds, "operators:Unary", true)).toBe(false);

		// Collapse All while filtering collapses every visible section & category!
		folds = collapseAllReferenceFolds(["functions", "operators", "guides"], ["functions:Database", "operators:Unary"], true, true);
		expect(isReferenceSectionExpanded(folds, "functions", true)).toBe(false);
		expect(isReferenceSectionExpanded(folds, "operators", true)).toBe(false);
		expect(isReferenceSectionExpanded(folds, "guides", true)).toBe(false);
		expect(isReferenceCategoryExpanded(folds, "functions:Database", true)).toBe(false);

		// Clearing filter overrides (on query/section change) auto-expands fresh matches again
		folds = clearReferenceFilterOverrides(folds);
		expect(isReferenceSectionExpanded(folds, "functions", true)).toBe(true);
		expect(isReferenceCategoryExpanded(folds, "functions:Database", true)).toBe(true);
	});

	test("B2/Q4 WAI-ARIA tree flattening and Arrow/Home/End keyboard stepping [REQ-09]", () => {
		const entries = buildReferenceEntries(SAMPLE_LSP);
		const tree = groupReferenceTree(entries);
		let folds = createReferenceFoldState();
		folds = toggleReferenceCategory(folds, "functions:Database", false);

		const items = flattenVisibleReferenceTree(
			tree,
			REFERENCE_GUIDES,
			(id) => isReferenceSectionExpanded(folds, id, false),
			(key) => isReferenceCategoryExpanded(folds, key, false),
		);
		expect(items[0]).toMatchObject({ key: "sec:functions", kind: "section", level: 1, expanded: true });
		const dbIdx = items.findIndex((i) => i.key === "cat:functions:Database");
		expect(dbIdx).toBeGreaterThan(0);
		expect(items[dbIdx]).toMatchObject({ kind: "category", level: 2, parentKey: "sec:functions", expanded: true });
		const firstDbEntryIdx = dbIdx + 1;
		expect(items[firstDbEntryIdx]).toMatchObject({ kind: "entry", level: 3, parentKey: "cat:functions:Database" });

		// ArrowDown / ArrowUp / Home / End
		expect(stepReferenceTree(items, 0, "ArrowUp")).toEqual({ action: "none", index: 0 });
		expect(stepReferenceTree(items, 0, "ArrowDown")).toEqual({ action: "focus", index: 1 });
		expect(stepReferenceTree(items, 0, "End")).toEqual({ action: "focus", index: items.length - 1 });
		expect(stepReferenceTree(items, items.length - 1, "Home")).toEqual({ action: "focus", index: 0 });

		// ArrowRight on expanded section descends into first child; on collapsed section toggles open
		expect(stepReferenceTree(items, 0, "ArrowRight")).toEqual({ action: "focus", index: 1 });
		const clsIdx = items.findIndex((i) => i.key === "sec:classes");
		expect(items[clsIdx]!.expanded).toBe(false);
		expect(stepReferenceTree(items, clsIdx, "ArrowRight")).toEqual({ action: "toggle", index: clsIdx });

		// ArrowLeft on expanded category collapses it; on leaf entry jumps to parent category
		expect(stepReferenceTree(items, dbIdx, "ArrowLeft")).toEqual({ action: "toggle", index: dbIdx });
		expect(stepReferenceTree(items, firstDbEntryIdx, "ArrowLeft")).toEqual({ action: "focus", index: dbIdx });
		// ArrowLeft on collapsed child category jumps up to parent section
		const arrCatIdx = items.findIndex((i) => i.key === "cat:functions:Array");
		expect(items[arrCatIdx]!.expanded).toBe(false);
		expect(stepReferenceTree(items, arrCatIdx, "ArrowLeft")).toEqual({ action: "focus", index: 0 });
		// Empty/OOB safety
		expect(stepReferenceTree([], 0, "ArrowDown")).toEqual({ action: "none", index: 0 });
	});

	// Generated by pairwise.py: 19 rows covering 84/84 pairs across query x section x collapsed x lsp
	const REF_PAIRWISE = [
		{ query: "nomatch", section: "operators", collapsed: "none", lsp: "down" },
		{ query: "empty", section: "functions", collapsed: "category", lsp: "ready" },
		{ query: "multi", section: "globals", collapsed: "section", lsp: "empty" },
		{ query: "word", section: "all", collapsed: "section", lsp: "silent" },
		{ query: "word", section: "functions", collapsed: "none", lsp: "empty" },
		{ query: "multi", section: "all", collapsed: "category", lsp: "down" },
		{ query: "empty", section: "globals", collapsed: "none", lsp: "silent" },
		{ query: "multi", section: "operators", collapsed: "section", lsp: "ready" },
		{ query: "nomatch", section: "globals", collapsed: "category", lsp: "ready" },
		{ query: "word", section: "operators", collapsed: "category", lsp: "empty" },
		{ query: "empty", section: "all", collapsed: "section", lsp: "empty" },
		{ query: "nomatch", section: "functions", collapsed: "section", lsp: "silent" },
		{ query: "word", section: "globals", collapsed: "section", lsp: "down" },
		{ query: "nomatch", section: "all", collapsed: "none", lsp: "ready" },
		{ query: "multi", section: "operators", collapsed: "category", lsp: "silent" },
		{ query: "multi", section: "functions", collapsed: "none", lsp: "down" },
		{ query: "empty", section: "operators", collapsed: "section", lsp: "down" },
		{ query: "nomatch", section: "operators", collapsed: "section", lsp: "empty" },
		{ query: "word", section: "all", collapsed: "section", lsp: "ready" },
	] as const;

	test.each(REF_PAIRWISE)(
		"pairwise matrix (84/84 pairs): query=$query section=$section collapsed=$collapsed lsp=$lsp [KNOB-01] [KNOB-02] [KNOB-03]",
		({ query, section, collapsed, lsp }) => {
			const queryMap = { empty: "", word: "sql", multi: "strict equals", nomatch: "zzz_no_hit_999" };
			const q = queryMap[query];
			const rawEntries = lsp === "ready" || lsp === "silent" ? buildReferenceEntries(SAMPLE_LSP) : buildReferenceEntries([]);
			const filtered = filterReferenceEntries(rawEntries, { query: q, section });
			const tree = groupReferenceTree(filtered);
			const guides = section === "all" ? matchingGuides(q) : [];

			// Total grouped count must always equal filtered count (zero dropped entries)
			const groupedCount = tree.reduce((sum, s) => sum + s.total, 0);
			expect(groupedCount).toBe(filtered.length);
			if (section !== "all") {
				expect(tree.every((s) => s.meta.id === section)).toBe(true);
				expect(guides).toEqual([]);
			}
			if (lsp === "down" || lsp === "empty") {
				expect(rawEntries).toEqual([]);
				expect(tree).toEqual([]);
			}

			const hasQ = Boolean(q.trim());
			const isFilt = hasQ || section !== "all";
			let folds = createReferenceFoldState();
			if (collapsed === "section" && tree[0]) {
				folds = toggleReferenceSection(folds, tree[0].meta.id, isFilt);
				if (isFilt) expect(isReferenceSectionExpanded(folds, tree[0].meta.id, isFilt)).toBe(false);
			} else if (collapsed === "category" && tree[0]?.categories[0]) {
				folds = toggleReferenceCategory(folds, tree[0].categories[0].key, hasQ);
				if (hasQ) expect(isReferenceCategoryExpanded(folds, tree[0].categories[0].key, hasQ)).toBe(false);
			}

			const flat = flattenVisibleReferenceTree(
				tree,
				guides,
				(id) => isReferenceSectionExpanded(folds, id, isFilt),
				(k) => isReferenceCategoryExpanded(folds, k, hasQ),
			);
			const uniqueKeys = new Set(flat.map((it) => it.key));
			expect(uniqueKeys.size).toBe(flat.length);
		},
	);

	test("seeded Reference tree & filter FSM (150 deterministic steps, seed 20261205) preserves tree & focus invariants [STATE-02] [REQ-09]", () => {
		const seed = 20261205;
		const rand = makeRng(seed);
		const entries = buildReferenceEntries(SAMPLE_LSP);
		const queries = ["", "sql", "transaction", "equals", "zzz"];
		const sections: readonly (ReferenceSectionId | "all")[] = ["all", "functions", "classes", "operators", "types", "globals"];
		const navKeys = ["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Home", "End"];

		let query = "";
		let section: ReferenceSectionId | "all" = "all";
		let folds = createReferenceFoldState();
		let focusKey: string | null = null;

		for (let step = 0; step < 150; step++) {
			const hasQ = Boolean(query.trim());
			const isFilt = hasQ || section !== "all";
			const tree = groupReferenceTree(filterReferenceEntries(entries, { query, section }));
			const guides = section === "all" ? matchingGuides(query) : [];
			const flat = flattenVisibleReferenceTree(
				tree,
				guides,
				(id) => isReferenceSectionExpanded(folds, id, isFilt),
				(k) => isReferenceCategoryExpanded(folds, k, hasQ),
			);
			const activeIdx = focusKey ? Math.max(0, flat.findIndex((it) => it.key === focusKey)) : 0;

			const op = Math.floor(rand() * 5);
			if (op === 0) {
				query = queries[Math.floor(rand() * queries.length)]!;
				folds = clearReferenceFilterOverrides(folds);
			} else if (op === 1) {
				section = sections[Math.floor(rand() * sections.length)]!;
				folds = clearReferenceFilterOverrides(folds);
			} else if (op === 2) {
				const secIds = [...tree.map((s) => s.meta.id), ...(guides.length ? ["guides"] : [])];
				const catKeys = tree.flatMap((s) => s.categories.map((c) => c.key));
				folds = collapseAllReferenceFolds(secIds, catKeys, isFilt, hasQ);
				// Invariant: after collapseAll, ZERO sections or categories remain expanded!
				for (const sid of secIds) expect(isReferenceSectionExpanded(folds, sid, isFilt), `seed=${seed} step=${step}`).toBe(false);
				for (const ck of catKeys) expect(isReferenceCategoryExpanded(folds, ck, hasQ), `seed=${seed} step=${step}`).toBe(false);
			} else if (op === 3 && flat.length > 0) {
				const k = navKeys[Math.floor(rand() * navKeys.length)]!;
				const next = stepReferenceTree(flat, activeIdx, k);
				expect(next.index, `seed=${seed} step=${step}`).toBeGreaterThanOrEqual(0);
				expect(next.index, `seed=${seed} step=${step}`).toBeLessThan(flat.length);
				if (next.action === "focus") focusKey = flat[next.index]!.key;
				if (next.action === "toggle") {
					const item = flat[next.index]!;
					if (item.kind === "section" && item.sectionId) folds = toggleReferenceSection(folds, item.sectionId, isFilt);
					if (item.kind === "category" && item.categoryKey) folds = toggleReferenceCategory(folds, item.categoryKey, hasQ);
				}
			} else if (tree.length > 0) {
				const sec = tree[Math.floor(rand() * tree.length)]!;
				folds = toggleReferenceSection(folds, sec.meta.id, isFilt);
			}
		}
	});
});

// ============================================================================
// 2. Markdown Read Assist — Active Index, Pairwise Matrix & B11 Guards
// ============================================================================
describe("Markdown Read Assist — active index, pairwise matrix & B11 guards [REQ-10] [REQ-11] [KNOB-05] [KNOB-06] [CTR-06] [STATE-05] [STATE-06] [ERR-06]", () => {
	test("B11: non-finite unitCount/indices never leak NaN and fractional indices truncate safely", () => {
		expect(resolveReadAssistActiveIndex({ enabled: true, unitCount: Number.NaN, cursorIndex: 2, pointerIndex: 4 })).toBeNull();
		expect(resolveReadAssistActiveIndex({ enabled: true, unitCount: Number.POSITIVE_INFINITY, cursorIndex: 2, pointerIndex: 4 })).toBeNull();
		expect(resolveReadAssistActiveIndex({ enabled: true, unitCount: 0.5, cursorIndex: 0, pointerIndex: 0 })).toBeNull();
		expect(resolveReadAssistActiveIndex({ enabled: true, unitCount: 10, cursorIndex: Number.NaN, pointerIndex: 3 })).toBe(3);
		expect(resolveReadAssistActiveIndex({ enabled: true, unitCount: 10, cursorIndex: 5, pointerIndex: Number.NaN })).toBe(5);
		expect(resolveReadAssistActiveIndex({ enabled: true, unitCount: 10, cursorIndex: Number.NaN, pointerIndex: Number.NaN })).toBeNull();
		expect(resolveReadAssistActiveIndex({ enabled: true, unitCount: 10, cursorIndex: Number.POSITIVE_INFINITY, pointerIndex: 2 })).toBe(2);
		expect(resolveReadAssistActiveIndex({ enabled: true, unitCount: 10, cursorIndex: 2.9, pointerIndex: null })).toBe(2);
		expect(resolveReadAssistActiveIndex({ enabled: true, unitCount: 10, cursorIndex: -5, pointerIndex: -2 })).toBe(0);
		expect(resolveReadAssistActiveIndex({ enabled: true, unitCount: 10, cursorIndex: 50, pointerIndex: null })).toBe(9);
	});

	// Generated by pairwise.py: 17 rows covering 88/88 pairs across enabled x mode x cursor x pointer x overlay
	const ASSIST_PAIRWISE = [
		{ enabled: "true", mode: "live", cursor: "mid", pointer: "mid", overlay: "none" },
		{ enabled: "false", mode: "read", cursor: "end", pointer: "above", overlay: "mermaid" },
		{ enabled: "true", mode: "read", cursor: "none", pointer: "none", overlay: "lightbox" },
		{ enabled: "false", mode: "live", cursor: "top", pointer: "below", overlay: "none" },
		{ enabled: "false", mode: "live", cursor: "mid", pointer: "above", overlay: "lightbox" },
		{ enabled: "false", mode: "live", cursor: "none", pointer: "mid", overlay: "mermaid" },
		{ enabled: "true", mode: "read", cursor: "top", pointer: "none", overlay: "mermaid" },
		{ enabled: "true", mode: "read", cursor: "end", pointer: "below", overlay: "lightbox" },
		{ enabled: "false", mode: "live", cursor: "end", pointer: "none", overlay: "none" },
		{ enabled: "true", mode: "read", cursor: "mid", pointer: "mid", overlay: "none" },
		{ enabled: "true", mode: "live", cursor: "top", pointer: "above", overlay: "none" },
		{ enabled: "true", mode: "read", cursor: "mid", pointer: "below", overlay: "mermaid" },
		{ enabled: "false", mode: "read", cursor: "top", pointer: "mid", overlay: "lightbox" },
		{ enabled: "true", mode: "live", cursor: "none", pointer: "below", overlay: "none" },
		{ enabled: "false", mode: "read", cursor: "none", pointer: "above", overlay: "lightbox" },
		{ enabled: "false", mode: "live", cursor: "mid", pointer: "none", overlay: "none" },
		{ enabled: "true", mode: "read", cursor: "end", pointer: "mid", overlay: "lightbox" },
	] as const;

	test.each(ASSIST_PAIRWISE)(
		"pairwise matrix (88/88 pairs): enabled=$enabled mode=$mode cursor=$cursor pointer=$pointer overlay=$overlay",
		({ enabled, mode, cursor, pointer, overlay }) => {
			const unitCount = 20;
			const cursorMap = { none: null, top: 0, mid: 10, end: 19 };
			const pointerMap = { none: null, above: null, mid: 12, below: 19 };
			const isOn = enabled === "true" && overlay === "none";
			const curIdx = mode === "read" ? null : cursorMap[cursor];
			const ptrIdx = pointerMap[pointer];

			const active = resolveReadAssistActiveIndex({
				enabled: isOn,
				unitCount,
				cursorIndex: curIdx,
				pointerIndex: ptrIdx,
			});

			if (!isOn || (curIdx === null && ptrIdx === null)) {
				expect(active).toBeNull();
			} else {
				const expected = Math.max(curIdx ?? -1, ptrIdx ?? -1);
				expect(active).toBe(expected);
				// Invariant: active is always an integer in [0, unitCount - 1]
				expect(Number.isInteger(active)).toBe(true);
				expect(active!).toBeGreaterThanOrEqual(0);
				expect(active!).toBeLessThan(unitCount);
			}
		},
	);
});

// ============================================================================
// 3. Code Tokens — Prototype Safety (B8), Nested Quotes & Indents (B9), Fuzz
// ============================================================================
describe("Code Tokens — language aliases, fences, Monaco HTML & B8/B9 [REQ-12] [REQ-13] [REQ-14] [CTR-07] [ERR-07]", () => {
	test("B8: normalizeFenceLang is prototype-safe for Object.prototype keys", () => {
		for (const key of ["constructor", "__proto__", "toString", "valueOf", "hasOwnProperty", "isPrototypeOf"]) {
			const result = normalizeFenceLang(key);
			expect(typeof result).toBe("string");
			expect(result).toBe(key.toLowerCase());
		}
		expect(normalizeFenceLang(null)).toBe("");
		expect(normalizeFenceLang("   ")).toBe("");
		expect(normalizeFenceLang("  SSL title=demo ")).toBe("ssl");
		expect(CODE_LANGUAGE_ALIASES.srvscr).toBe("ssl");
	});

	test("B9/D3: fenceContainerIndent, exact numeric quoteDepth, CommonMark 0..3 indent cap, and list-indented closing fences", () => {
		expect(fenceContainerIndent("```ssl", "")).toBe("");
		expect(fenceContainerIndent("   ```ssl", "")).toBe("");
		expect(fenceContainerIndent(">   ```ssl", "> ")).toBe("");
		expect(fenceContainerIndent("    ```ssl", "")).toBe("    ");
		expect(fenceContainerIndent("\t```ssl", "")).toBe("\t");
		expect(fenceContainerIndent("> >     ~~~sql", "> > ")).toBe("    ");

		// D3: CommonMark 3-space top-level opening fence must NOT allow a 6-space closing line
		const top3Indent = fenceContainerIndent("   ```ssl", "");
		expect(top3Indent).toBe("");
		expect(isFenceClose("   ```", "`", 3, 0, top3Indent)).toBe(true);
		expect(isFenceClose("    ```", "`", 3, 0, top3Indent)).toBe(false);
		expect(isFenceClose("      ```", "`", 3, 0, top3Indent)).toBe(false);

		// Exact numeric quoteDepth prevents depth-1 closing a depth-2 fence and preserves extra `>` in code
		expect(isFenceClose("> ```", "`", 3, 2)).toBe(false);
		expect(isFenceClose("> > ```", "`", 3, 2)).toBe(true);
		expect(stripQuotePrefix("> > quoted-line", 1)).toEqual({ text: "> quoted-line", offset: 2 });
		expect(stripQuotePrefix("> > quoted-line", 2)).toEqual({ text: "quoted-line", offset: 4 });

		// List-indented 4-space fences close cleanly with containerIndent and reject deeper code lines
		expect(isFenceClose("    ```", "`", 3, 0, "    ")).toBe(true);
		expect(isFenceClose("       ```", "`", 3, 0, "    ")).toBe(true);
		expect(isFenceClose("        ```", "`", 3, 0, "    ")).toBe(false);

		// ReDoS linearity check on 2500 nested blockquote markers
		const q = scanQuotePrefix(`${"> ".repeat(2500)}code`);
		expect(q.depth).toBe(2500);
		expect(parseFenceOpen(`${"> ".repeat(2500)}\`\`\`ssl`)?.lang).toBe("ssl");
		expect(growth((n) => `${"> ".repeat(n)}code`, (text) => scanQuotePrefix(text))).toBeLessThan(LINEAR);
		expect(growth((n) => `${"> ".repeat(n)}\`\`\`ssl`, (text) => parseFenceOpen(text))).toBeLessThan(LINEAR);
	});

	test("seeded fuzz (100 cases): parseMonacoColorizedHtml produces sorted non-overlapping UTF-16 valid .mtk* spans [REQ-14] [ERR-07]", () => {
		const rand = makeRng(0x5512026);
		const classes = ["mtk1", "mtk5", "mtk6 mtkb", "mtk8 mtki", "mtkoverflow evil-class", "mtk7 mtku mtks", ""];
		const chunks = ["abc", "&lt;x&gt;", "&amp;&quot;&apos;", "&#128512;", "&#x1F600;", "&nbsp;&nbsp;", "😀a", "x"];

		for (let run = 0; run < 100; run++) {
			const lineCount = 1 + Math.floor(rand() * 4);
			const bomPrefix = rand() < 0.3;
			const htmlLines: string[] = [];
			for (let l = 0; l < lineCount; l++) {
				const spanCount = Math.floor(rand() * 6);
				const parts: string[] = [];
				for (let s = 0; s < spanCount; s++) {
					const cls = classes[Math.floor(rand() * classes.length)]!;
					const txt = chunks[Math.floor(rand() * chunks.length)]!;
					parts.push(cls ? `<span class="${cls}">${txt}</span>` : `<span>${txt}</span>`);
				}
				htmlLines.push(`<span>${parts.join("")}</span>`);
			}
			const parsed = parseMonacoColorizedHtml(`${htmlLines.join("<br/>")}<br/>`, { bomPrefix });
			expect(parsed).toHaveLength(lineCount);
			for (let l = 0; l < parsed.length; l++) {
				let lastTo = l === 0 && bomPrefix ? 1 : 0;
				for (const sp of parsed[l]!) {
					expect(sp.from).toBeGreaterThanOrEqual(lastTo);
					expect(sp.to).toBeGreaterThan(sp.from);
					for (const c of sp.className.split(" ")) {
						expect(c).toMatch(/^mtk(?:\d+|[bius])$/);
					}
					lastTo = sp.to;
				}
			}
		}
		expect(parseMonacoColorizedHtml("")).toEqual([]);
		expect(parseMonacoColorizedHtml("not-html-at-all")).toEqual([[]]);
	});
});

// ============================================================================
// 4. Lexical & Semantic Tokens — Unsorted Fix (B12) & Pairwise Matrix
// ============================================================================
describe("Lexical & Semantic Tokens — order safety (B12) & pairwise matrix [REQ-16] [REQ-17] [CTR-08] [ERR-08]", () => {
	const tok = (kind: string, sl: number, sc: number, el: number, ec: number): LexToken => ({
		kind,
		range: { start: { line: sl, character: sc }, end: { line: el, character: ec } },
	});

	test("B12: withoutTokens handles unsorted & overlapping tokens without skipping earlier ranges or changing length", () => {
		const text = "/* first; keep; /* second;\r\n/* third;";
		const unsorted = [
			tok("comment", 1, 0, 1, 9),
			tok("comment", 0, 16, 0, 26),
			tok("comment", 0, 0, 0, 9),
		];
		const out = withoutTokens(text, unsorted);
		expect(out).toBe(`${" ".repeat(9)} keep; ${" ".repeat(10)}\r\n${" ".repeat(9)}`);
		expect(out.length).toBe(text.length);
		expect(lineStarts(out)).toEqual(lineStarts(text));
	});

	// Generated by pairwise.py: 17 rows covering 62/62 pairs across lang x dataSource x lexical x eol
	const LEX_PAIRWISE = [
		{ lang: "ssl", dataSource: "false", lexical: "live", eol: "cr" },
		{ lang: "other", dataSource: "true", lexical: "empty", eol: "lf" },
		{ lang: "sql", dataSource: "false", lexical: "null", eol: "crlf" },
		{ lang: "markdown", dataSource: "true", lexical: "unsorted", eol: "crlf" },
		{ lang: "sql", dataSource: "true", lexical: "unsorted", eol: "cr" },
		{ lang: "markdown", dataSource: "false", lexical: "live", eol: "lf" },
		{ lang: "ssl", dataSource: "true", lexical: "empty", eol: "crlf" },
		{ lang: "other", dataSource: "false", lexical: "null", eol: "cr" },
		{ lang: "ssl", dataSource: "false", lexical: "unsorted", eol: "lf" },
		{ lang: "sql", dataSource: "true", lexical: "live", eol: "crlf" },
		{ lang: "markdown", dataSource: "false", lexical: "empty", eol: "cr" },
		{ lang: "sql", dataSource: "true", lexical: "null", eol: "lf" },
		{ lang: "other", dataSource: "false", lexical: "unsorted", eol: "crlf" },
		{ lang: "markdown", dataSource: "true", lexical: "null", eol: "lf" },
		{ lang: "sql", dataSource: "true", lexical: "empty", eol: "crlf" },
		{ lang: "other", dataSource: "false", lexical: "live", eol: "crlf" },
		{ lang: "ssl", dataSource: "false", lexical: "null", eol: "crlf" },
	] as const;

	test.each(LEX_PAIRWISE)(
		"pairwise matrix (62/62 pairs): lang=$lang ds=$dataSource lex=$lexical eol=$eol",
		({ lang, dataSource, lexical, eol }) => {
			const nl = eol === "crlf" ? "\r\n" : eol === "cr" ? "\r" : "\n";
			const text = [`/* c1;`, `select ID from ORDERS -- c2`, `x := 1;`].join(nl);
			const tokens: LexToken[] | null =
				lexical === "null"
					? null
					: lexical === "empty"
						? []
						: lexical === "unsorted"
							? [tok("keyword", 2, 0, 2, 1), tok("comment", 0, 0, 0, 6)]
							: [tok("comment", 0, 0, 0, 6)];
			const grammar = (lines: readonly string[]) => lines.map((l) => (l.startsWith("/*") ? [{ from: 0, to: l.length }] : []));

			const out = withoutComments(text, lang, tokens, grammar, dataSource === "true");
			// Universal invariant: exact character length and exact line start offsets preserved
			expect(out.length).toBe(text.length);
			expect(lineStarts(out)).toEqual(lineStarts(text));
			if (lang === "ssl" && (lexical === "live" || lexical === "unsorted" || lexical === "null")) {
				expect(out.startsWith("      ")).toBe(true);
			}
			if (lang === "sql" || (lang === "ssl" && dataSource === "true" && lexical === "empty")) {
				expect(out).not.toContain("-- c2");
			}
			if (lang === "markdown" || lang === "other") {
				expect(out).toBe(text);
			}
		},
	);

	test("offsetAt, withoutSpans, tokenAt, decodeNameTokens, namesByLine, isDataSourceName & isSslOwnWord edge cases", () => {
		const starts = lineStarts("ab\ncd");
		expect(offsetAt("ab\ncd", starts, { line: -5, character: 2 })).toBe(0);
		expect(offsetAt("ab\ncd", starts, { line: 99, character: 0 })).toBe(5);
		expect(withoutSpans("ab", () => null)).toBe("ab");
		expect(isDataSourceName("Query.ds")).toBe(true);
		expect(isDataSourceName("Query.DS.TXT")).toBe(true);
		expect(isDataSourceName("Query.ssl")).toBe(false);

		const legend = {
			tokenTypes: ["function", "method", "parameter", "variable", "property", "class", "label"],
			tokenModifiers: ["declaration", "public"],
		};
		const names = decodeNameTokens([0, 9, 5, 3, 1, 1, 4, 3, 1, 0], legend);
		const byLine = namesByLine(names);
		const facts: SslFacts = { lexical: [tok("keyword", 0, 0, 0, 8)], names };
		expect(tokenAt(facts.lexical!, 0, 0)?.kind).toBe("keyword");
		expect(tokenAt(facts.lexical!, 0, 8)).toBeUndefined();
		expect(isSslOwnWord(facts, 0, 1)).toBe(true);
		expect(isSslOwnWord(facts, 0, 9, byLine.get(0))).toBe(true);
		expect(isSslOwnWord(facts, 1, 4, byLine.get(1))).toBe(true); // method
		expect(isSslOwnWord(NO_FACTS, 0, 1)).toBe(false);
	});
});

// ============================================================================
// 5. Workspace Knowledge Matcher, 27-Theme WCAG AA Contrast & Public Hygiene
// ============================================================================
describe("Workspace knowledge matcher, 27-theme WCAG AA contrast & public hygiene [REQ-07] [KNOB-08] [CTR-12] [CTR-13]", () => {
	test("matchingProjectDocsForReference enforces length >= 2, word boundaries, and knowledge-only kinds [REQ-07] [KNOB-08]", () => {
		const docs: DocFile[] = [
			{ path: "/w/docs/knowledge/snippets/q.sql", name: "snippets/q.sql", group: "knowledge", kind: "snippets", exists: true, title: "Use SQLExecute safely" },
			{ path: "/w/docs/knowledge/decisions/0001.md", name: "decisions/0001.md", group: "knowledge", kind: "decisions", exists: true, summary: "Prefer SQLExecute" },
			{ path: "/w/docs/knowledge/reference/sql.md", name: "reference/sql.md", group: "knowledge", kind: "reference", exists: true, codeRefs: ["SQLExecute"] },
			{ path: "/w/docs/knowledge/snippets/INDEX.md", name: "snippets/INDEX.md", group: "knowledge", kind: "snippets", exists: true, title: "SQLExecute catalog" },
			{ path: "/w/docs/knowledge/questions/q1.md", name: "questions/q1.md", group: "knowledge", kind: "questions", exists: true, title: "SQLExecute?" },
			{ path: "/w/docs/tickets/DEMO-1.md", name: "tickets/DEMO-1.md", group: "tickets", exists: true, title: "SQLExecute ticket" },
		];
		const res = matchingProjectDocsForReference("SQLExecute", docs);
		expect(res.snippets.map((d) => d.name)).toEqual(["snippets/q.sql"]);
		expect(res.notes.map((d) => d.name)).toEqual(["decisions/0001.md", "reference/sql.md"]);
		expect(matchingProjectDocsForReference("!", docs)).toEqual({ snippets: [], notes: [] });
		expect(matchingProjectDocsForReference("Exec", docs)).toEqual({ snippets: [], notes: [] });
		expect(matchingProjectDocsForReference("SQL", docs).snippets).toEqual([]);
	});

	test("all 27 built-in themes (incl. Split Warm & Classic) meet WCAG AA for Reference & Read Assist [CTR-12] [KNOB-06]", () => {
		const themes = [
			...allOklchThemes().map((t) => ({ name: t.name, s: t.studio })),
			...(
				[
					["Classic Dark", darkClassic],
					["Classic Light", lightClassic],
				] as const
			).map(([name, t]) => ({
				name,
				s: {
					sideBg: t.colors["sideBar.background"]!,
					panelBg: t.colors["panel.background"] ?? t.colors["sideBar.background"]!,
					inputBg: t.colors["input.background"]!,
					fg: t.colors["editor.foreground"]!,
					strongFg: t.colors["tab.activeForeground"]!,
					muted: t.colors["descriptionForeground"]!,
					accent: t.colors["focusBorder"]!,
					hover: t.colors["list.hoverBackground"]!,
					selected: t.colors["list.activeSelectionBackground"]!,
					editorBg: t.colors["editor.background"]!,
					editorFg: t.colors["editor.foreground"]!,
				},
			})),
		];
		expect(themes).toHaveLength(27);

		for (const { name, s } of themes) {
			expect(contrast(s.strongFg, mixSrgb(s.accent, 13, s.panelBg)), `${name} ref-crumb-pill`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.accent, 11, s.sideBg)), `${name} ref-docs-chip`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.accent, 18, s.sideBg)), `${name} ref-docs-chip:hover`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.fg, s.selected), `${name} ref-count`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, s.selected), `${name} ref-row.selected`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.fg, s.inputBg), `${name} reference-doc code`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.accent, s.panelBg), `${name} reference-doc link`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.muted, s.panelBg), `${name} ref-silent-note`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.accent, mixSrgb(s.accent, 10, s.sideBg)), `${name} section chip`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.accent, mixSrgb(s.fg, 10, s.selected)), `${name} ref-row-act:hover UI`).toBeGreaterThanOrEqual(BOUNDARY);
			// Read Assist dimmed body text at opacity 0.68 stays WCAG AA readable across all 27 themes
			expect(contrast(mixSrgb(s.editorFg, 68, s.editorBg), s.editorBg), `${name} read-assist 0.68 body`).toBeGreaterThanOrEqual(TEXT);
		}
	});

	test("public repository hygiene: zero work identifiers, credentials, or legacy BAL demo strings [CTR-13]", () => {
		const files = [
			"src/shared/referenceCatalog.ts",
			"src/shared/readAssist.ts",
			"src/shared/safeUrl.ts",
			"src/shared/codeTokens.ts",
			"src/shared/lexicalTokens.ts",
			"src/view/panels/Reference.tsx",
			"src/view/panels/server.ts",
			"src/view/lsp/facts.ts",
			"src/view/editor/markdownCode.ts",
		];
		for (const rel of files) {
			const text = readSrc(rel);
			expect(text, `${rel} must not contain legacy BAL identifiers`).not.toMatch(/\bBAL(?:-\d+)?\b|analytical\s+balance/i);
			expect(text, `${rel} must not reference opencode service password`).not.toContain("service.json");
		}
	});
});

// ============================================================================
// 8. Cycle 3 Adversarial Ratchet Regressions (C3-1, C3-3, C3-4, C3-5)
// ============================================================================
describe("Cycle 3 Ratchet — safeUrl validation, lexicalTokens exact-length, malformed LSP completions, and prototype-chain hardening [REQ-01] [REQ-03] [REQ-04] [REQ-07] [REQ-16] [REQ-17] [CTR-02] [CTR-04] [CTR-08] [ERR-03] [ERR-05] [ERR-07] [ERR-08] [ERR-09]", () => {
	test("C3-1: parseSafeHttpUrl strictly accepts only safe http(s) URLs and rejects schemes, control chars, credentials, backslashes & oversized inputs [REQ-07] [CTR-04] [ERR-09]", () => {
		expect(parseSafeHttpUrl("https://mahoskye.github.io/starlims-ssl-reference/")).toBe(
			"https://mahoskye.github.io/starlims-ssl-reference/",
		);
		expect(parseSafeHttpUrl("HTTP://example.com:8080/a?x=1&y=2#frag")).toBe("http://example.com:8080/a?x=1&y=2#frag");
		expect(parseSafeHttpUrl("https://example.com/@docs/path")).toBe("https://example.com/@docs/path");
		expect(parseSafeHttpUrl("https://[::1]:8443/ok")).toBe("https://[::1]:8443/ok");

		for (const bad of [
			"",
			"   ",
			null,
			undefined,
			42,
			{ toString: () => "https://example.com/" },
			"javascript:alert(1)",
			"java\tscript:alert(1)",
			"vbscript:msgbox(1)",
			"file:///etc/passwd",
			"data:text/html,hi",
			"blob:https://example.com/1",
			"\x01https://example.com/",
			"https:javascript:alert(1)",
			"http:evil.com",
			"https://",
			"http:///etc/passwd",
			"https://\\evil.com",
			"https://example.com\\evil.com",
			"https:/\\evil.com",
			"https:\\/evil.com",
			"//evil.com",
			"/\\evil.com",
			"\\/evil.com",
			"https://[bad",
			"https://.",
			"https://..",
			"https://user:pass@example.com/",
			"https://token@example.com/",
			"https://@example.com/",
			"https://:@example.com/",
			"https://example.com/\r\nX-Inject: 1",
			"https://ex\tample.com/foo",
			"https://example.com/\x00foo",
			"https://example.com/\u0085foo",
			`https://example.com/${"a".repeat(4100)}`,
		]) {
			expect(parseSafeHttpUrl(bad), JSON.stringify(bad)).toBeNull();
		}
		// Non-finite maxLen falls back safely to 4096 instead of bypassing length cap; <= 0 fails closed
		expect(parseSafeHttpUrl(`https://example.com/${"a".repeat(4100)}`, Number.NaN)).toBeNull();
		expect(parseSafeHttpUrl(`https://example.com/${"a".repeat(4100)}`, Number.POSITIVE_INFINITY)).toBeNull();
		expect(parseSafeHttpUrl("https://example.com/ok", 0)).toBeNull();
		expect(parseSafeHttpUrl("https://example.com/ok", -10)).toBeNull();
	});

	test("C3-3: lexicalTokens guards NaN/Infinity/fractional positions, null/malformed tokens, unsorted tokenAt/isSslOwnWord, and non-finite spans while preserving exact length [REQ-16] [REQ-17] [CTR-08] [ERR-08]", () => {
		const text = "/* a; keep;\r\n/* b; tail;";
		const starts = lineStarts(text);

		// offsetAt never returns NaN or fractional numbers
		for (const badPos of [
			{ line: Number.NaN, character: 0 },
			{ line: 0, character: Number.NaN },
			{ line: 1.5, character: 2.7 },
			{ line: Number.POSITIVE_INFINITY, character: 0 },
			{ line: Number.NEGATIVE_INFINITY, character: 0 },
			{ line: 0, character: Number.POSITIVE_INFINITY },
			{ line: 0, character: Number.NEGATIVE_INFINITY },
		]) {
			const off = offsetAt(text, starts, badPos);
			expect(Number.isInteger(off), JSON.stringify(badPos)).toBe(true);
			expect(off).toBeGreaterThanOrEqual(0);
			expect(off).toBeLessThanOrEqual(text.length);
		}
		expect(offsetAt(text, starts, { line: 1.5, character: 2.7 })).toBe(starts[1]! + 2);

		// withoutTokens preserves exact length & lineStarts even on NaN, fractional, null, or malformed tokens
		const hostileTokens: any[] = [
			null,
			undefined,
			{ kind: "comment" },
			{ kind: "comment", range: {} },
			{ kind: "comment", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } } },
			{ kind: "comment", range: { start: { line: Number.NaN, character: 0 }, end: { line: 1, character: 5 } } },
			{ kind: "comment", range: { start: { line: 1.5, character: 0 }, end: { line: 1.9, character: 5 } } },
			{ kind: "comment", range: { start: { line: 0, character: Number.POSITIVE_INFINITY }, end: { line: 1, character: 5 } } },
		];
		const cleaned = withoutTokens(text, hostileTokens);
		expect(cleaned.length).toBe(text.length);
		expect(lineStarts(cleaned)).toEqual(starts);
		expect(cleaned.slice(0, 5)).toBe("     ");
		expect(cleaned).toContain("keep;");
		expect(cleaned).toContain("tail;");
		expect(withoutTokens(text, null as any)).toBe(text);

		// withoutSpans guards non-finite & fractional spans while preserving exact length
		const spanOut = withoutSpans(text, () => [
			[
				{ from: Number.NaN, to: 5 },
				{ from: 0, to: Number.NaN },
				{ from: 0.9, to: 4.9 },
				{ from: Number.POSITIVE_INFINITY, to: 5 },
			],
			[null as any, { from: 0, to: 5 }],
		]);
		expect(spanOut.length).toBe(text.length);
		expect(lineStarts(spanOut)).toEqual(starts);

		// tokenAt & isSslOwnWord handle unsorted and malformed token arrays cleanly
		const unsorted: any[] = [
			null,
			{ kind: "keyword", range: { start: { line: 2, character: 0 }, end: { line: 2, character: 7 } } },
			{ kind: "comment", range: { start: { line: Number.NaN, character: 0 }, end: { line: 0, character: 3 } } },
			{ kind: "keyword", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 8 } } },
			{ kind: "string", range: { start: { line: 1, character: 5 }, end: { line: 1, character: 12 } } },
		];
		expect(tokenAt(unsorted, 0, 1)?.kind).toBe("keyword");
		expect(tokenAt(unsorted, 1, 7)?.kind).toBe("string");
		expect(tokenAt(unsorted, 2, 3)?.kind).toBe("keyword");
		expect(tokenAt(unsorted, Number.NaN, 0)).toBeUndefined();
		expect(isSslOwnWord({ lexical: unsorted, names: null }, 0, 1)).toBe(true);
		expect(isSslOwnWord({ lexical: unsorted, names: null }, 2, 3)).toBe(true);
		expect(isSslOwnWord({ lexical: unsorted, names: null }, 1, 7)).toBe(false);

		// decodeNameTokens guards non-array and NaN entries
		expect(decodeNameTokens(null as any, { tokenTypes: [], tokenModifiers: [] })).toEqual([]);
		expect(
			decodeNameTokens([0, 2, 4, 0, 1, Number.NaN, 1, 2, 0, 0, 1, 0, 3, 0, 0], {
				tokenTypes: ["variable"],
				tokenModifiers: ["declaration"],
			}),
		).toEqual([
			{ line: 0, character: 2, length: 4, type: "variable", modifiers: ["declaration"] },
			{ line: 1, character: 0, length: 3, type: "variable", modifiers: [] },
		]);

		// P2-2: tokenAt handles in-place mutated arrays (no stale WeakMap cache) AND overlapping/nested ranges
		const mutableTokens: LexToken[] = [
			{ kind: "keyword", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } } },
			{ kind: "comment", range: { start: { line: 1, character: 0 }, end: { line: 1, character: 8 } } },
		];
		expect(tokenAt(mutableTokens, 0, 1)?.kind).toBe("keyword");
		mutableTokens[0] = { kind: "string", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } } };
		expect(tokenAt(mutableTokens, 0, 1)?.kind).toBe("string");
		mutableTokens.reverse();
		expect(tokenAt(mutableTokens, 1, 2)?.kind).toBe("comment");
		expect(tokenAt(mutableTokens, 0, 1)?.kind).toBe("string");

		const nestedTokens: LexToken[] = [
			{ kind: "codeBlock", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 20 } } },
			{ kind: "keyword", range: { start: { line: 0, character: 5 }, end: { line: 0, character: 10 } } },
			{ kind: "string", range: { start: { line: 0, character: 12 }, end: { line: 0, character: 14 } } },
		];
		expect(tokenAt(nestedTokens, 0, 15)?.kind).toBe("codeBlock");
		expect(tokenAt(nestedTokens, 0, 7)?.kind).toBe("keyword");
		expect(tokenAt(nestedTokens, 0, 13)?.kind).toBe("string");
		expect(tokenAt(nestedTokens, 0, 20)).toBeUndefined();

		// P2-3: namesByLine and isSslOwnWord survive malformed NameToken elements & truncate floats consistently
		expect(() => namesByLine([null as any, undefined as any, { line: Number.NaN } as any])).not.toThrow();
		expect(namesByLine([null as any, { line: 2, character: 0, length: 3, type: "variable", modifiers: [] }]).get(2)).toHaveLength(1);
		expect(() => isSslOwnWord({ lexical: null, names: [null as any, { line: 0, character: 0, length: 5, type: "variable" } as any] }, 0, 1)).not.toThrow();
		expect(
			isSslOwnWord(
				{ lexical: null, names: [{ line: 0, character: 0, length: 5, type: "variable", modifiers: ["declaration"] }] },
				0.5,
				1.5,
			),
		).toBe(true);
	});

	test("C3-4: buildReferenceEntries survives malformed LSP items, keeps empty-server gate on whitespace labels, and clamps 1-char hover probes [REQ-01] [REQ-05] [CTR-02] [ERR-03] [ERR-05]", () => {
		expect(buildReferenceEntries(null as any)).toEqual([]);
		expect(
			buildReferenceEntries([
				null as any,
				undefined as any,
				{ kind: 3 } as any,
				{ label: 123 as any, kind: 3 },
				{ label: "   \t\n ", kind: 3 },
			]),
		).toEqual([]);

		// Non-string doc/detail must not throw; 1-char items must clamp hoverProbe.character to 0
		const entries = buildReferenceEntries([
			{ label: "MYUSERNAME", kind: 6, detail: { bad: true } as any, doc: { value: "hi" } as any },
			{ label: "X", kind: 3, detail: "X()" },
			{ label: "C", kind: 7, detail: "Class C" },
			{ label: "G", kind: 6, detail: "Global G" },
			{ label: ":", kind: 14, detail: "Colon" },
		]);
		const x = entries.find((e) => e.section === "functions" && e.label === "X")!;
		expect(x.hoverProbe).toEqual({ text: "X", line: 0, character: 0 });
		const c = entries.find((e) => e.section === "classes" && e.label === "C")!;
		expect(c.hoverProbe).toEqual({ text: "C", line: 0, character: 0 });
		const g = entries.find((e) => e.section === "globals" && e.label === "G")!;
		expect(g.hoverProbe).toEqual({ text: "G", line: 0, character: 0 });
		const kw = entries.find((e) => e.section === "keywords" && e.label === ":")!;
		expect(kw.hoverProbe).toEqual({ text: ":", line: 0, character: 0 });
		const myUser = entries.find((e) => e.section === "globals" && e.label === "MYUSERNAME")!;
		expect(myUser.doc).toContain("GetUserData()");
	});

	test("C3-5: exported catalog maps are null-prototype hardened against __proto__/constructor/toString/hasOwnProperty [REQ-01] [REQ-03] [REQ-04] [CTR-02] [ERR-07]", () => {
		expect(Object.getPrototypeOf(REFERENCE_SECTION_MAP)).toBeNull();
		expect(Object.getPrototypeOf(REFERENCE_GUIDE_MAP)).toBeNull();
		for (const badKey of ["__proto__", "constructor", "prototype", "toString", "valueOf", "hasOwnProperty"]) {
			expect((REFERENCE_SECTION_MAP as any)[badKey]).toBeUndefined();
			expect((REFERENCE_GUIDE_MAP as any)[badKey]).toBeUndefined();
		}
		const sample = buildReferenceEntries([{ label: "AAdd", kind: 3, detail: "AAdd(a, v)" }]);
		const poisoned = [
			...sample,
			{ ...sample[0]!, key: "bad:1", section: "constructor" as any },
		];
		expect(() => filterReferenceEntries(poisoned, { query: "aadd", section: "all" })).not.toThrow();
		expect(() => groupReferenceTree(poisoned)).not.toThrow();
	});
});
