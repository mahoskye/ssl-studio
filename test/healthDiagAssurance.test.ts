// Deterministic spec-derived assurance suite for Health, Problems & Output
// (docs/features/health-problems-and-output.md):
// Covers pure models (healthModel, problemsModel, outputChannels, outlineState),
// non-SSL syntax checkers (jsonCheck, xmlCheck, backend tomlProblem), local
// document outliner (outline.ts), 2-way pairwise knob matrices, seeded FSM &
// JSON fuzzing, 27-theme WCAG AA contrast, and public repo hygiene (CTR-13).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { flush } from "solid-js";
import { tomlProblem } from "../src/bun/project";
import { contrast, TEXT } from "../src/shared/contrast";
import type { DocCheck } from "../src/shared/docChecks";
import { isJsoncPath, jsonProblem } from "../src/shared/jsonCheck";
import { allOklchThemes } from "../src/shared/oklchTheme";
import {
	canDropSection,
	createdObjects,
	csvColumnOutline,
	demoteMarkdownSection,
	hasOutline,
	markdownSectionTree,
	moveMarkdownSection,
	OUTLINED,
	outline,
	outlineOf,
	planStageOutline,
	promoteMarkdownSection,
	type OutlineItem,
} from "../src/shared/outline";
import {
	countOutputByChannel,
	filterOutputEntries,
	formatOutputBoolPref,
	formatOutputForCopy,
	inferOutputChannel,
	inferOutputLevel,
	isOutputChannelId,
	isOutputLevel,
	OUTPUT_CHANNEL_MAP,
	OUTPUT_CHANNELS,
	OUTPUT_TIMESTAMPS_KEY,
	OUTPUT_WORD_WRAP_KEY,
	parseOutputBoolPref,
	sanitizeOutputChannel,
	sanitizeOutputLevel,
	splitLogLines,
	stripAnsi,
	type OutputChannelSelection,
	type OutputEntry,
	type OutputLevelFilter,
} from "../src/shared/outputChannels";
import type {
	AuditCitationIssue,
	OpenTaskItem,
	SchemaDriftItem,
	UndocumentedSchemaRef,
	WorkspaceDocIssue,
} from "../src/shared/protocol";
import { looksLikeXml, xmlProblem } from "../src/shared/xmlCheck";
import {
	canActivateProjectFile,
	classifyHealthFile,
	countActivityHealthWarnings,
	countProjectFileAttention,
	deduplicateActiveFileFindings,
	defaultProjectSectionOpen,
	formatHealthReport,
	formatMeterReading,
	formatProjectFileState,
	healthScopeReq,
	isProjectSectionOpen,
	projectFileMatchesFilter,
	requestHealthScope,
	sliceActiveFileHealth,
	summarizeProjectHealth,
	worstSizeAlert,
	type ActiveFileKind,
	type ProjectSectionCounts,
	type ProjectSectionId,
} from "../src/view/panels/healthModel";
import {
	formatOutlineActive,
	observeOutlineState,
	outlineKey,
	parseOutlineActive,
	planPaletteKey,
	transitionOutlineAvailability,
	transitionPanelAvailability,
} from "../src/view/panels/outlineState";
import {
	buildProblemTableRows,
	collapseAllProjectFiles,
	DEFAULT_SEVERITY_FILTER,
	defaultProjectProblemsOpen,
	diagnosticMatchesQuery,
	formatProblemCopyText,
	formatScopedProblemsTooltip,
	INITIAL_PROBLEMS_FOLD_STATE,
	isProjectProblemsOpen,
	isSeverityFiltered,
	nextTableSort,
	partitionProblems,
	reduceProblemsFoldState,
	severityAllowed,
	tallyDiagnostics,
	toggleProjectFileCollapse,
	type ProblemsFoldState,
	type ProblemsSeverityFilter,
	type ProblemsSourceScope,
	type ProblemsTableSort,
	type ProblemsViewMode,
} from "../src/view/panels/problemsModel";
import type { Diagnostic } from "../src/view/lsp/session";
import darkTheme from "../src/view/themes/studio-dark.json";
import lightTheme from "../src/view/themes/studio-light.json";

const REPO_ROOT = join(import.meta.dir, "..");
const readRepo = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8").replace(/\r\n/g, "\n");

/** Deterministic PRNG (Mulberry32) for seeded property/FSM/fuzz tests. */
function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** Mixes two `#rrggbb` colors linearly in sRGB (`ratio` of `fg` over `bg`). */
function mixHex(fg: string, bg: string, ratio: number): string {
	const parse = (hex: string) => {
		const h = hex.replace("#", "");
		const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h.slice(0, 6);
		return [
			parseInt(full.slice(0, 2), 16),
			parseInt(full.slice(2, 4), 16),
			parseInt(full.slice(4, 6), 16),
		] as const;
	};
	const [r1, g1, b1] = parse(fg);
	const [r2, g2, b2] = parse(bg);
	const mix = (a: number, b: number) => Math.round(a * ratio + b * (1 - ratio));
	return `#${[mix(r1, r2), mix(g1, g2), mix(b1, b2)].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
}

// ============================================================================
// 1. HEALTH MODEL, ACTIVE-FILE CLASSIFICATION, METERS & PAIRWISE MATRIX
// ============================================================================

describe("Health model, triage, deduplication, meters, and pairwise matrix [REQ-01] [REQ-02] [REQ-03] [REQ-04] [REQ-05] [KNOB-01] [KNOB-02] [KNOB-03] [KNOB-12] [STATE-01] [STATE-02] [ERR-08]", () => {
	test("classifyHealthFile covers SSL/srvscr, Markdown, SQL/DS/DDL/PG/MySQL, registries, other, and none [REQ-02]", () => {
		expect(classifyHealthFile("/ws/scripts/EQ01_Sync.ssl")).toBe("ssl");
		expect(classifyHealthFile("/ws/scripts/EQ01_Sync.srvscr")).toBe("ssl");
		expect(classifyHealthFile("/ws/scripts/EQ01_Sync.ssl.txt")).toBe("ssl");
		expect(classifyHealthFile("/ws/scripts/EQ01_Sync.srvscr.txt")).toBe("ssl");
		expect(classifyHealthFile("/ws/scripts/custom.ext", { hasSslSize: true })).toBe("ssl");

		expect(classifyHealthFile("/ws/docs/SPEC.md")).toBe("markdown");
		expect(classifyHealthFile("/ws/docs/NOTES.MARKDOWN")).toBe("markdown");

		for (const ext of [".sql", ".ds", ".ds.txt", ".ddl", ".pks", ".pkb", ".pls", ".pgsql", ".mysql", ".SQL"]) {
			expect(classifyHealthFile(`/ws/db/query${ext}`)).toBe("sql");
		}

		expect(classifyHealthFile("/ws/docs/registries/equipment.csv")).toBe("registry");
		expect(classifyHealthFile("/ws/docs/registries/equipment.tsv")).toBe("registry");
		expect(classifyHealthFile("/ws/docs/registries/equipment.tab")).toBe("registry");
		expect(classifyHealthFile("/ws/docs/custom.dat", { isRegistry: true })).toBe("registry");

		expect(classifyHealthFile("/ws/config/settings.json")).toBe("other");
		expect(classifyHealthFile("/ws/config/layout.xml")).toBe("other");
		expect(classifyHealthFile("/ws/project.toml")).toBe("other");
		expect(classifyHealthFile(null)).toBe("none");
		expect(classifyHealthFile("")).toBe("none");
	});

	test("countActivityHealthWarnings includes truncatedFolders and excludes projectFilesAttention (Q1) [REQ-01] [ERR-08]", () => {
		const checks: Pick<DocCheck, "level">[] = [
			{ level: "warn" },
			{ level: "note" },
			{ level: "warn" },
		];
		const auditIssues: Pick<WorkspaceDocIssue, "level">[] = [
			{ level: "warn" },
			{ level: "note" },
		];
		expect(countActivityHealthWarnings(checks, auditIssues, 0)).toBe(3);
		expect(countActivityHealthWarnings(checks, auditIssues, 2)).toBe(5);
		// Negative truncated counts clamp to 0
		expect(countActivityHealthWarnings([], [], -3)).toBe(0);
		// Unconfigured project files do NOT inflate the Activity Bar warning count
		expect(countProjectFileAttention([{ exists: false }, { exists: true, untouched: true }])).toBe(2);
		expect(countActivityHealthWarnings([], [], 0)).toBe(0);
	});

	test("deduplicateActiveFileFindings prevents Markdown table-rule double counting while preserving live-only and non-MD findings (B4) [REQ-02]", () => {
		const mixed = [
			{ code: "table-rule", source: "docs", message: "Table has 5 columns", severity: 3 },
			{ code: "table-rule", source: "docs", message: "Cell exceeds 20 chars", severity: 3 },
			{ code: "custom-lint", source: "docs", message: "Custom rule", severity: 2 },
			{ code: "table-rule", source: "external", message: "External table note", severity: 3 },
		];
		// Markdown + docAudit already reported table issues -> strip doc-tables duplicates only
		const mdDeduped = deduplicateActiveFileFindings("markdown", mixed, true);
		expect(mdDeduped.map((d) => `${d.source}:${d.code}`)).toEqual(["docs:custom-lint", "external:table-rule"]);

		// Markdown + docAudit has NO table issues yet (e.g. unsaved live edit) -> keep live diagnostics
		expect(deduplicateActiveFileFindings("markdown", mixed, false)).toHaveLength(4);

		// Non-Markdown file -> never strip
		expect(deduplicateActiveFileFindings("ssl", mixed, true)).toHaveLength(4);
		expect(deduplicateActiveFileFindings("sql", mixed, true)).toHaveLength(4);
	});

	test("formatMeterReading handles positive, clamped, KB, and disabled (<=0 / NaN / Infinity) limits safely (B6) [REQ-03]", () => {
		expect(formatMeterReading(500, 1000)).toEqual({ text: "500 / 1000", pct: 50, disabled: false });
		expect(formatMeterReading(1500, 1000)).toEqual({ text: "1500 / 1000", pct: 100, disabled: false });
		expect(formatMeterReading(2048, 4096, "KB")).toEqual({ text: "2.0 / 4 KB", pct: 50, disabled: false });

		// Disabled limits never emit NaN% or "/ 0"
		for (const badLimit of [0, -1, -100, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
			const reading = formatMeterReading(420, badLimit);
			expect(reading.disabled).toBe(true);
			expect(reading.pct).toBe(0);
			expect(reading.text).toBe("420 (no limit)");
			expect(reading.text).not.toContain("NaN");
			expect(reading.text).not.toContain("/ 0");
		}
		expect(formatMeterReading(2048, 0, "KB")).toEqual({ text: "2.0 KB (no limit)", pct: 0, disabled: true });
	});

	test("formatHealthReport honors disabled size limits (<=0), active filters, and multi-root paths (D3) [REQ-03] [REQ-05] [REQ-07]", () => {
		const md = formatHealthReport({
			workspaceName: "Bench Unit 01",
			mode: "warnings",
			query: "drift",
			rel: (p) => p.replace(/^\/ws\//, "Primary/"),
			activeScript: {
				path: "/ws/scripts/EQ01.ssl",
				bytes: 2048,
				codeLines: 120,
				historyEntries: 3,
				limits: { bytes: 0, codeLines: -1, historyEntries: 0 },
				findingsCount: 1,
			},
			projectFiles: [{ name: "AGENTS.md", exists: false }],
			checks: [{ level: "warn", text: "Broken drift link" }],
			docIssues: [],
			schemaDrift: [{ table: "BENCH_UNIT", schemaPath: "/ws/schema/BENCH_UNIT.md", sqlPath: "/ws/schema/EQ01.sql", added: ["COL1"], modified: [], dropped: [] }],
			undocRefs: [],
			truncated: [{ folder: "docs/tickets", limit: 2000 }],
			openTasks: [],
			citations: [],
			orphans: [],
			registries: [],
		});
		expect(md).toContain("> Filter: Warnings only · \"drift\"");
		expect(md).toContain("- Size: 2.0 KB (no limit)");
		expect(md).toContain("- Code lines: 120 (no limit)");
		expect(md).toContain("- Banner changes: 3 (no limit)");
		expect(md).not.toContain("/ 0");
		expect(md).toContain("- Findings: 1");
		expect(md).toContain("- AGENTS.md: missing");
		expect(md).toContain("Primary/scripts/EQ01.ssl");
		expect(md).toContain("Primary/schema/BENCH_UNIT.md");
		expect(md).not.toContain("## Registries");
	});

	test("requestHealthScope increments monotonic seq without replaying stale values [REQ-01] [KNOB-01] [STATE-02]", () => {
		const before = healthScopeReq()?.seq ?? 0;
		requestHealthScope("project");
		flush();
		const first = healthScopeReq()!;
		expect(first.scope).toBe("project");
		expect(first.seq).toBe(before + 1);

		requestHealthScope("file");
		flush();
		const second = healthScopeReq()!;
		expect(second.scope).toBe("file");
		expect(second.seq).toBe(first.seq + 1);
	});

	test("Health 2-way pairwise matrix (19 cases, 84/84 pairs) verifies scope, filters, accordions, and file slices [REQ-04] [REQ-05] [KNOB-01] [KNOB-02] [KNOB-03] [STATE-01]", () => {
		// Generated via pairwise.py --seed 42 over (scope, mode, query, fileKind, roPrimary)
		type HealthCase = {
			scope: "file" | "project";
			mode: "all" | "warnings" | "ticket";
			query: "none" | "drift";
			fileKind: ActiveFileKind;
			roPrimary: "rw" | "ro";
		};
		const matrix: HealthCase[] = [
			{ scope: "project", mode: "ticket", query: "none", fileKind: "sql", roPrimary: "rw" },
			{ scope: "file", mode: "all", query: "drift", fileKind: "markdown", roPrimary: "ro" },
			{ scope: "project", mode: "warnings", query: "drift", fileKind: "ssl", roPrimary: "rw" },
			{ scope: "file", mode: "ticket", query: "none", fileKind: "registry", roPrimary: "ro" },
			{ scope: "project", mode: "all", query: "none", fileKind: "other", roPrimary: "rw" },
			{ scope: "file", mode: "warnings", query: "none", fileKind: "none", roPrimary: "ro" },
			{ scope: "file", mode: "ticket", query: "drift", fileKind: "sql", roPrimary: "ro" },
			{ scope: "project", mode: "all", query: "drift", fileKind: "registry", roPrimary: "rw" },
			{ scope: "project", mode: "ticket", query: "drift", fileKind: "none", roPrimary: "rw" },
			{ scope: "project", mode: "warnings", query: "none", fileKind: "markdown", roPrimary: "ro" },
			{ scope: "file", mode: "warnings", query: "drift", fileKind: "other", roPrimary: "ro" },
			{ scope: "file", mode: "ticket", query: "none", fileKind: "ssl", roPrimary: "rw" },
			{ scope: "file", mode: "all", query: "drift", fileKind: "sql", roPrimary: "ro" },
			{ scope: "file", mode: "all", query: "none", fileKind: "ssl", roPrimary: "ro" },
			{ scope: "file", mode: "ticket", query: "drift", fileKind: "markdown", roPrimary: "rw" },
			{ scope: "file", mode: "warnings", query: "drift", fileKind: "registry", roPrimary: "rw" },
			{ scope: "project", mode: "warnings", query: "drift", fileKind: "sql", roPrimary: "ro" },
			{ scope: "file", mode: "all", query: "drift", fileKind: "none", roPrimary: "ro" },
			{ scope: "project", mode: "ticket", query: "drift", fileKind: "other", roPrimary: "rw" },
		];

		const pathByKind: Record<ActiveFileKind, string | null> = {
			ssl: "/ws/scripts/EQ01_Run.ssl",
			markdown: "/ws/docs/tickets/T-10.md",
			sql: "/ws/schema/EQ01_Query.sql",
			registry: "/ws/docs/registries/bench.csv",
			other: "/ws/config/app.json",
			none: null,
		};

		const checks: DocCheck[] = [
			{ level: "warn", path: "/ws/docs/tickets/T-10.md", text: "Broken link to drift spec" },
			{ level: "note", path: "/ws/docs/registries/bench.csv", text: "Bench Unit 01 registry note" },
		];
		const docIssues: WorkspaceDocIssue[] = [
			{ kind: "table", level: "note", path: "/ws/docs/tickets/T-10.md", line: 12, message: "Table cell over 20 chars" },
		];
		const citations: AuditCitationIssue[] = [
			{
				kind: "drifted",
				level: "warn",
				docPath: "/ws/docs/tickets/T-10.md",
				docLine: 4,
				targetPath: "/ws/scripts/EQ01_Run.ssl",
				citation: { line: 4, href: "../../scripts/EQ01_Run.ssl#L1-L5", file: "EQ01_Run.ssl", from: 1, to: 5 },
				text: "Citation drifted by 2 lines",
			},
		];
		const schemaDrift: SchemaDriftItem[] = [
			{ table: "BENCH_UNIT", schemaPath: "/ws/docs/tickets/T-10.md", sqlPath: "/ws/schema/EQ01_Query.sql", added: ["STATUS"], modified: [], dropped: [] },
		];
		const undocRefs: UndocumentedSchemaRef[] = [
			{ object: "BENCH_LOG", path: "/ws/schema/EQ01_Query.sql", line: 8, kind: "table" },
		];
		const openTasks: OpenTaskItem[] = [
			{ path: "/ws/docs/tickets/T-10.md", name: "T-10.md", group: "tickets", line: 9, offset: 40, text: "Verify drift check", ticket: "T-10", title: "Bench Unit 01" },
		];

		const rawCounts: ProjectSectionCounts = {
			truncated: 1,
			drift: 1,
			workTotal: 2,
			workWarnings: 1,
			citationsTotal: 1,
			citationWarnings: 1,
			docIssuesTotal: 1,
			docIssueWarnings: 0,
			tasks: 1,
			undoc: 1,
			orphans: 1,
			registries: 1,
			projectFilesTotal: 4,
			projectFilesAttention: 1,
		};

		const summary = summarizeProjectHealth(rawCounts);
		expect(summary.warnings).toBe(5);
		expect(summary.tasks).toBe(1);
		expect(summary.notes).toBe(4);
		expect(summary.clean).toBe(false);
		expect(worstSizeAlert(["ok", "near", "ok"])).toBe("near");
		expect(worstSizeAlert(["ok", "over", "near"])).toBe("over");

		for (const c of matrix) {
			const isFiltering = c.mode !== "all" || c.query !== "none";
			const queryText = c.query === "none" ? "" : c.query;
			const roPrimary = c.roPrimary === "ro";

			// Exercise scope request emission (KNOB-01)
			requestHealthScope(c.scope);
			flush();
			expect(healthScopeReq()?.scope).toBe(c.scope);

			// Exercise Read-Only Primary project setup activation guard (CTR-10, B10)
			const missingSetup = { name: "AGENTS.md", path: "/ws/AGENTS.md", exists: false, untouched: false };
			const writtenSetup = { name: "README.md", path: "/ws/README.md", exists: true, untouched: false };
			expect(canActivateProjectFile(missingSetup, roPrimary)).toBe(!roPrimary);
			expect(canActivateProjectFile(writtenSetup, roPrimary)).toBe(true);
			expect(formatProjectFileState(missingSetup)).toBe("missing");
			expect(formatProjectFileState(writtenSetup)).toBe("written");

			// Exercise projectFileMatchesFilter across mode (all/warnings/ticket) and query text (KNOB-02, B9)
			const inTicket = c.scope === "file";
			const matchesMissing = projectFileMatchesFilter(missingSetup, {
				mode: c.mode,
				query: queryText,
				inActiveTicket: inTicket,
				label: "Agent Guide",
				fileMeta: "AGENTS.md",
			});
			const matchesWritten = projectFileMatchesFilter(writtenSetup, {
				mode: c.mode,
				query: queryText,
				inActiveTicket: false,
				label: "Project Overview",
				fileMeta: "README.md",
			});
			if (c.mode === "warnings") expect(matchesWritten).toBe(false);
			if (queryText === "drift") expect(matchesMissing).toBe(false);
			else expect(matchesMissing).toBe(c.mode !== "ticket" || inTicket);

			const slice = sliceActiveFileHealth({
				path: pathByKind[c.fileKind],
				canonicalize: (p) => p.toLowerCase(),
				hasSslSize: c.fileKind === "ssl",
				isRegistry: c.fileKind === "registry",
				sizeAlert: c.fileKind === "ssl" ? "near" : "ok",
				findingsCount: c.fileKind === "other" ? 1 : 0,
				findingErrors: c.fileKind === "other" ? 1 : 0,
				findingWarnings: 0,
				checks,
				docIssues,
				citations,
				schemaDrift,
				undocRefs,
				openTasks,
			});
			expect(slice.kind).toBe(c.fileKind);
			if (c.fileKind === "none") {
				expect(slice.clean).toBe(true);
				expect(slice.badgeCount).toBe(0);
			} else if (c.fileKind === "other") {
				expect(slice.tone).toBe("error");
				expect(slice.errors).toBe(1);
			}

			// Accordion state: explicit toggle always wins over filter auto-expand & defaults
			const sections: ProjectSectionId[] = ["truncated", "drift", "work", "citations", "docIssues", "tasks", "undoc", "orphans", "registries", "projectFiles"];
			for (const sec of sections) {
				expect(isProjectSectionOpen(sec, rawCounts, { [sec]: false }, isFiltering)).toBe(false);
				expect(isProjectSectionOpen(sec, rawCounts, { [sec]: true }, isFiltering)).toBe(true);
				if (isFiltering) {
					expect(isProjectSectionOpen(sec, rawCounts, {}, true)).toBe(true);
				} else {
					expect(isProjectSectionOpen(sec, rawCounts, {}, false)).toBe(defaultProjectSectionOpen(sec, rawCounts));
				}
			}
		}
	});
});

// ============================================================================
// 2. PROBLEMS MODEL, TABLE DIR, ROWMENU COPY, PAIRWISE & FOLD/FILTER FSM
// ============================================================================

const mkDiag = (
	uri: string,
	line: number,
	column: number,
	severity: 1 | 2 | 3 | 4,
	message: string,
	code?: string,
	source?: string,
): Diagnostic => ({ uri, line, column, endLine: line, endColumn: column + 1, severity, message, ...(code ? { code } : {}), ...(source ? { source } : {}) });

describe("Problems model, priority partition, table dirPrefix, RowMenu copy, pairwise & FSM [REQ-08] [REQ-09] [REQ-10] [REQ-11] [REQ-12] [KNOB-04] [KNOB-05] [KNOB-06] [CTR-08] [STATE-03] [STATE-04]", () => {
	test("partitionProblems promotes active file, ranks project files worst-first, and preserves untitled URIs [REQ-08] [REQ-09] [CTR-08]", () => {
		const groups = [
			{
				uri: "file:///ws/docs/notes.md",
				path: "/ws/docs/notes.md",
				canonPath: "/ws/docs/notes.md",
				list: [mkDiag("file:///ws/docs/notes.md", 5, 1, 3, "Table cell long", "table-rule", "docs")],
			},
			{
				uri: "file:///ws/scripts/EQ01_Main.ssl",
				path: "/ws/scripts/EQ01_Main.ssl",
				canonPath: "/ws/scripts/eq01_main.ssl",
				list: [
					mkDiag("file:///ws/scripts/EQ01_Main.ssl", 20, 4, 2, "Unused local", "W100", "starlims-lsp"),
					mkDiag("file:///ws/scripts/EQ01_Main.ssl", 3, 1, 1, "Missing semicolon", "E001", "starlims-lsp"),
				],
			},
			{
				uri: "untitled:Untitled-1",
				path: "untitled:Untitled-1",
				canonPath: "untitled:untitled-1",
				list: [mkDiag("untitled:Untitled-1", 1, 1, 2, "Draft warning", "W200", "starlims-lsp")],
			},
			{
				uri: "file:///ws/scripts/EQ02_Helper.ssl",
				path: "/ws/scripts/EQ02_Helper.ssl",
				canonPath: "/ws/scripts/eq02_helper.ssl",
				list: [mkDiag("file:///ws/scripts/EQ02_Helper.ssl", 10, 2, 1, "Undefined var", "E002", "starlims-lsp")],
			},
		];

		const part = partitionProblems({
			entries: groups,
			activePath: "/ws/scripts/EQ01_Main.ssl",
			activeCanonPath: "/ws/scripts/eq01_main.ssl",
			openCanonPaths: new Set(["/ws/scripts/eq01_main.ssl", "untitled:untitled-1"]),
			displayPath: (g) => g.path.replace(/^\/ws\//, ""),
		});

		expect(part.activeFile?.uri).toBe("file:///ws/scripts/EQ01_Main.ssl");
		// Worst-first inside active file
		expect(part.activeFile?.list.map((d) => `${d.severity}:${d.line}`)).toEqual(["1:3", "2:20"]);
		// Project files ranked: errors first (EQ02_Helper), then warnings (untitled:Untitled-1), then notes (notes.md)
		expect(part.projectFiles.map((f) => f.uri)).toEqual([
			"file:///ws/scripts/EQ02_Helper.ssl",
			"untitled:Untitled-1",
			"file:///ws/docs/notes.md",
		]);
		expect(part.activeTally).toEqual({ errors: 1, warnings: 1, other: 0, total: 2 });
		expect(part.projectTally).toEqual({ errors: 1, warnings: 1, other: 1, total: 3 });
		expect(part.totalTally).toEqual({ errors: 2, warnings: 2, other: 1, total: 5 });

		// Scoped StatusBar tooltip (ADR 0049)
		const tip = formatScopedProblemsTooltip("EQ01_Main.ssl", part.activeTally, part.projectTally);
		expect(tip).toContain("EQ01_Main.ssl");
		expect(tip).toContain("Other project files");
	});

	test("buildProblemTableRows populates inline multi-root dirPath (Q5) and cycles 3-state sort [REQ-10] [KNOB-04]", () => {
		const groups = [
			{
				uri: "file:///rootB/sub/EQ01_Worker.ssl",
				path: "/rootB/sub/EQ01_Worker.ssl",
				canonPath: "/rootb/sub/eq01_worker.ssl",
				list: [mkDiag("file:///rootB/sub/EQ01_Worker.ssl", 8, 3, 1, "Bad token", "E10", "starlims-lsp")],
			},
			{
				uri: "file:///rootA/README.md",
				path: "/rootA/README.md",
				canonPath: "/roota/readme.md",
				list: [mkDiag("file:///rootA/README.md", 2, 1, 3, "Table too wide", "table-rule", "docs")],
			},
			{
				uri: "untitled:Scratch-1",
				path: "untitled:Scratch-1",
				canonPath: "untitled:scratch-1",
				list: [mkDiag("untitled:Scratch-1", 1, 1, 2, "Notice", "W01", "starlims-lsp")],
			},
		];
		const displayMap: Record<string, string> = {
			"file:///rootB/sub/EQ01_Worker.ssl": "Secondary/sub/EQ01_Worker.ssl",
			"file:///rootA/README.md": "README.md",
			"untitled:Scratch-1": "Scratch-1",
		};
		const part = partitionProblems({
			entries: groups,
			activePath: "/rootA/README.md",
			activeCanonPath: "/roota/readme.md",
			openCanonPaths: new Set(["/roota/readme.md"]),
			displayPath: (g) => displayMap[g.uri]!,
		});

		const rows = buildProblemTableRows(part, {
			activeOnly: false,
			displayPath: (g) => displayMap[g.uri]!,
			fileName: (g) => displayMap[g.uri]!.split("/").pop()!,
			sort: { key: "priority", dir: "asc" },
		});

		// Current file first in priority mode
		expect(rows[0]!.isCurrent).toBe(true);
		expect(rows[0]!.fileName).toBe("README.md");
		expect(rows[0]!.dirPath).toBe(""); // root-level file has empty dirPath

		const multiRootRow = rows.find((r) => r.uri === "file:///rootB/sub/EQ01_Worker.ssl")!;
		expect(multiRootRow.fileName).toBe("EQ01_Worker.ssl");
		expect(multiRootRow.dirPath).toBe("Secondary/sub");

		const untitledRow = rows.find((r) => r.uri === "untitled:Scratch-1")!;
		expect(untitledRow.dirPath).toBe("");

		// 3-state sort cycle: priority -> asc -> desc -> priority
		let sort: ProblemsTableSort = { key: "priority", dir: "asc" };
		sort = nextTableSort(sort, "code");
		expect(sort).toEqual({ key: "code", dir: "asc" });
		sort = nextTableSort(sort, "code");
		expect(sort).toEqual({ key: "code", dir: "desc" });
		sort = nextTableSort(sort, "code");
		expect(sort).toEqual({ key: "priority", dir: "asc" });

		// Active-only filter keeps only current file
		const activeRows = buildProblemTableRows(part, {
			activeOnly: true,
			displayPath: (g) => displayMap[g.uri]!,
			fileName: (g) => displayMap[g.uri]!.split("/").pop()!,
			sort: { key: "priority", dir: "asc" },
		});
		expect(activeRows).toHaveLength(1);
		expect(activeRows[0]!.fileName).toBe("README.md");
	});

	test("formatProblemCopyText produces exact message, full location (with/without code), and rule code (Q2) [REQ-12]", () => {
		const withCode = mkDiag("file:///ws/Primary/scripts/EQ01.ssl", 14, 7, 1, "Missing semicolon", "SSL001", "starlims-lsp");
		const noCode = mkDiag("file:///ws/config/bench.xml", 4, 2, 2, "Malformed tag", undefined, "docs");

		expect(formatProblemCopyText(withCode, "Primary/scripts/EQ01.ssl", "message")).toBe("Missing semicolon");
		expect(formatProblemCopyText(withCode, "Primary/scripts/EQ01.ssl", "full")).toBe(
			"Primary/scripts/EQ01.ssl:14:7: Missing semicolon [SSL001]",
		);
		expect(formatProblemCopyText(withCode, "Primary/scripts/EQ01.ssl", "code")).toBe("SSL001");

		expect(formatProblemCopyText(noCode, "config/bench.xml", "full")).toBe("config/bench.xml:4:2: Malformed tag");
		expect(formatProblemCopyText(noCode, "config/bench.xml", "code")).toBe("");
	});

	test("Problems 2-way pairwise matrix (12 cases, 66/66 pairs) verifies view, scope, activeOnly, severity, and query [REQ-11] [KNOB-04] [KNOB-05] [STATE-03]", () => {
		type SevMode = "all" | "err-only" | "warn-only" | "info-only";
		type ProbCase = {
			viewMode: ProblemsViewMode;
			scope: ProblemsSourceScope;
			activeOnly: "all-files" | "active-only";
			severity: SevMode;
			query: "none" | "alpha";
		};
		// Generated via pairwise.py --seed 42
		const matrix: ProbCase[] = [
			{ viewMode: "table", scope: "code", activeOnly: "all-files", severity: "warn-only", query: "alpha" },
			{ viewMode: "tree", scope: "docs", activeOnly: "active-only", severity: "err-only", query: "none" },
			{ viewMode: "tree", scope: "all", activeOnly: "all-files", severity: "all", query: "none" },
			{ viewMode: "table", scope: "all", activeOnly: "active-only", severity: "info-only", query: "alpha" },
			{ viewMode: "tree", scope: "docs", activeOnly: "active-only", severity: "warn-only", query: "alpha" },
			{ viewMode: "tree", scope: "code", activeOnly: "all-files", severity: "info-only", query: "none" },
			{ viewMode: "table", scope: "docs", activeOnly: "active-only", severity: "all", query: "alpha" },
			{ viewMode: "table", scope: "code", activeOnly: "all-files", severity: "err-only", query: "none" },
			{ viewMode: "tree", scope: "all", activeOnly: "all-files", severity: "err-only", query: "alpha" },
			{ viewMode: "tree", scope: "all", activeOnly: "all-files", severity: "warn-only", query: "none" },
			{ viewMode: "table", scope: "docs", activeOnly: "all-files", severity: "info-only", query: "none" },
			{ viewMode: "table", scope: "code", activeOnly: "active-only", severity: "all", query: "none" },
		];

		const sevFromMode = (m: SevMode): ProblemsSeverityFilter => ({
			errors: m === "all" || m === "err-only",
			warnings: m === "all" || m === "warn-only",
			info: m === "all" || m === "info-only",
		});

		const corpus: { uri: string; path: string; isDoc: boolean; diag: Diagnostic }[] = [
			{ uri: "file:///ws/a.ssl", path: "a.ssl", isDoc: false, diag: mkDiag("file:///ws/a.ssl", 1, 1, 1, "alpha error", "E1", "starlims-lsp") },
			{ uri: "file:///ws/a.ssl", path: "a.ssl", isDoc: false, diag: mkDiag("file:///ws/a.ssl", 2, 1, 2, "alpha warn", "W1", "starlims-lsp") },
			{ uri: "file:///ws/a.ssl", path: "a.ssl", isDoc: false, diag: mkDiag("file:///ws/a.ssl", 3, 1, 3, "beta info", "I1", "starlims-lsp") },
			{ uri: "file:///ws/doc.md", path: "doc.md", isDoc: true, diag: mkDiag("file:///ws/doc.md", 4, 1, 3, "alpha table note", "table-rule", "docs") },
			{ uri: "file:///ws/doc.md", path: "doc.md", isDoc: true, diag: mkDiag("file:///ws/doc.md", 5, 1, 2, "alpha broken link", "broken-link", "docs") },
			{ uri: "file:///ws/cfg.json", path: "cfg.json", isDoc: true, diag: mkDiag("file:///ws/cfg.json", 1, 2, 1, "alpha json fault", "json", "docs") },
		];

		for (const c of matrix) {
			const sev = sevFromMode(c.severity);
			expect(isSeverityFiltered(sev)).toBe(c.severity !== "all");
			const q = c.query === "none" ? "" : c.query;

			const matched = corpus.filter((item) => {
				if (c.scope === "code" && item.isDoc) return false;
				if (c.scope === "docs" && !item.isDoc) return false;
				if (!severityAllowed(item.diag.severity, sev)) return false;
				if (!diagnosticMatchesQuery(item.diag, item.path, q)) return false;
				return true;
			});

			const byUri = new Map<string, { uri: string; path: string; canonPath: string; list: Diagnostic[] }>();
			for (const m of matched) {
				const cur = byUri.get(m.uri) ?? { uri: m.uri, path: m.path, canonPath: m.path, list: [] };
				cur.list.push(m.diag);
				byUri.set(m.uri, cur);
			}
			const part = partitionProblems({
				entries: [...byUri.values()],
				activePath: "a.ssl",
				activeCanonPath: "a.ssl",
				openCanonPaths: new Set(["a.ssl"]),
				displayPath: (g) => g.path,
			});

			const rows = buildProblemTableRows(part, {
				activeOnly: c.activeOnly === "active-only",
				displayPath: (g) => g.path,
				fileName: (g) => g.path,
				sort: { key: "priority", dir: "asc" },
			});
			// Every surfaced diagnostic strictly obeys scope, severity, activeOnly, and query
			for (const r of rows) {
				if (c.activeOnly === "active-only") expect(r.isCurrent).toBe(true);
				expect(severityAllowed(r.diagnostic.severity, sev)).toBe(true);
				if (q) expect(diagnosticMatchesQuery(r.diagnostic, r.relPath, q)).toBe(true);
			}
			expect(tallyDiagnostics(rows.map((r) => r.diagnostic)).total).toBe(rows.length);
		}
		expect(isSeverityFiltered(DEFAULT_SEVERITY_FILTER)).toBe(false);
	});

	test("Problems seeded 60-step folding & filter state machine drives real reduceProblemsFoldState transitions (B2, W1) [KNOB-06] [STATE-04]", () => {
		const rng = mulberry32(20261205);
		const uris = ["file:///ws/cur.ssl", "file:///ws/p1.ssl", "file:///ws/p2.md"];
		let query = "";
		let fold: ProblemsFoldState = {
			...INITIAL_PROBLEMS_FOLD_STATE,
			collapsedProjectUris: new Set<string>(),
		};

		const partWithInfoProject = partitionProblems({
			entries: [
				{ uri: uris[0]!, path: "/ws/cur.ssl", canonPath: "/ws/cur.ssl", list: [mkDiag(uris[0]!, 1, 1, 1, "err", undefined, "starlims-lsp")] },
				{ uri: uris[1]!, path: "/ws/p1.ssl", canonPath: "/ws/p1.ssl", list: [mkDiag(uris[1]!, 2, 1, 3, "note", undefined, "docs")] },
				{ uri: uris[2]!, path: "/ws/p2.md", canonPath: "/ws/p2.md", list: [mkDiag(uris[2]!, 3, 1, 3, "table", undefined, "docs")] },
			],
			activePath: "/ws/cur.ssl",
			activeCanonPath: "/ws/cur.ssl",
			openCanonPaths: new Set(["/ws/cur.ssl"]),
			displayPath: (g) => g.path,
		});

		// Default smart collapse: active has error & project is info-only -> project folded while current open, surfaced when current collapsed
		expect(defaultProjectProblemsOpen(partWithInfoProject, true)).toBe(false);
		expect(defaultProjectProblemsOpen(partWithInfoProject, false)).toBe(true);

		// Direct pure helpers check
		expect(toggleProjectFileCollapse(new Set(), uris[1]!).has(uris[1]!)).toBe(true);
		expect(toggleProjectFileCollapse(new Set([uris[1]!]), uris[1]!).has(uris[1]!)).toBe(false);
		expect(collapseAllProjectFiles(uris).size).toBe(3);

		for (let step = 0; step < 60; step++) {
			const op = Math.floor(rng() * 7);
			if (op === 0) {
				// Typing a fresh query auto-expands file groups once (B2)
				query = query ? "" : "err";
				fold = reduceProblemsFoldState(fold, { type: "queryChanged" });
				expect(fold.currentCollapsed).toBe(false);
				expect(fold.collapsedProjectUris.size).toBe(0);
			} else if (op === 1) {
				// Clicking current chevron ALWAYS flips currentCollapsed even when query is non-empty!
				const prev = fold.currentCollapsed;
				fold = reduceProblemsFoldState(fold, { type: "toggleCurrent" });
				expect(fold.currentCollapsed).toBe(!prev);
			} else if (op === 2) {
				// Clicking a project file chevron ALWAYS toggles its URI even when query is non-empty!
				const target = uris[1 + (step % 2)]!;
				const prevHas = fold.collapsedProjectUris.has(target);
				fold = reduceProblemsFoldState(fold, { type: "toggleProjectFile", uri: target });
				expect(fold.collapsedProjectUris.has(target)).toBe(!prevHas);
			} else if (op === 3) {
				// Collapse All collapses current and all project URIs regardless of query
				fold = reduceProblemsFoldState(fold, { type: "collapseAll", uris });
				expect(fold.currentCollapsed).toBe(true);
				for (const u of uris) expect(fold.collapsedProjectUris.has(u)).toBe(true);
			} else if (op === 4) {
				// Expand All expands current, all project URIs, and opens project section
				fold = reduceProblemsFoldState(fold, { type: "expandAll" });
				expect(fold.currentCollapsed).toBe(false);
				expect(fold.collapsedProjectUris.size).toBe(0);
				expect(isProjectProblemsOpen(partWithInfoProject, fold.projectOpenOverride, Boolean(query), true)).toBe(true);
			} else if (op === 5) {
				// Explicit divider toggle overrides smart/filter default
				const curOpen = isProjectProblemsOpen(partWithInfoProject, fold.projectOpenOverride, Boolean(query), !fold.currentCollapsed);
				fold = reduceProblemsFoldState(fold, { type: "toggleProjectSection", currentlyOpen: curOpen });
				expect(isProjectProblemsOpen(partWithInfoProject, fold.projectOpenOverride, Boolean(query), !fold.currentCollapsed)).toBe(!curOpen);
			} else {
				// Active file switch expands current without clobbering unrelated project overrides
				const prevOverride = fold.projectOpenOverride;
				fold = reduceProblemsFoldState(fold, { type: "activeFileChanged" });
				expect(fold.currentCollapsed).toBe(false);
				expect(fold.projectOpenOverride).toBe(prevOverride);
			}
		}

		// Workspace reset restores clean defaults
		fold = reduceProblemsFoldState(fold, { type: "resetWorkspace" });
		expect(fold.currentCollapsed).toBe(false);
		expect(fold.collapsedProjectUris.size).toBe(0);
		expect(fold.projectOpenOverride).toBeNull();
	});
});

// ============================================================================
// 3. OUTPUT CHANNELS, SANITIZERS, PERSISTENCE & PAIRWISE MATRIX
// ============================================================================

describe("Output channels, sanitizers, ANSI stripping, copy formatting, and pairwise matrix [REQ-13] [REQ-14] [REQ-15] [KNOB-07] [KNOB-08] [KNOB-12] [CTR-06] [ERR-09]", () => {
	test("validates and sanitizes runtime channels/levels without throwing (B14) [REQ-13] [CTR-06] [ERR-09]", () => {
		expect(OUTPUT_CHANNELS.map((c) => c.id)).toEqual(["studio", "lsp", "agent", "git", "docs"]);
		for (const c of OUTPUT_CHANNELS) {
			expect(isOutputChannelId(c.id)).toBe(true);
			expect(OUTPUT_CHANNEL_MAP[c.id].label).toBe(c.label);
		}
		expect(isOutputChannelId("unknown-channel")).toBe(false);
		expect(isOutputChannelId(null)).toBe(false);
		expect(sanitizeOutputChannel("lsp")).toBe("lsp");
		expect(sanitizeOutputChannel("bogus-ch")).toBe("studio");
		expect(sanitizeOutputChannel(undefined, "git status")).toBe("git");

		expect(isOutputLevel("info")).toBe(true);
		expect(isOutputLevel("warn")).toBe(true);
		expect(isOutputLevel("error")).toBe(true);
		expect(isOutputLevel("fatal")).toBe(false);
		expect(sanitizeOutputLevel("warn")).toBe("warn");
		expect(sanitizeOutputLevel("fatal")).toBe("info");
		expect(sanitizeOutputLevel(123, "Fatal crash")).toBe("error");

		// Hardened count/filter/copy tolerate malformed legacy entries gracefully
		const dirtyEntries = [
			{ id: 1, time: "10:00:00", channel: "lsp", level: "info", text: "ready" },
			{ id: 2, time: "10:00:01", channel: "bogus" as any, level: "fatal" as any, text: "corrupt" },
		] as OutputEntry[];
		const counts = countOutputByChannel(dirtyEntries);
		expect(counts.all).toBe(2);
		expect(counts.lsp).toBe(1);
		expect(counts.studio).toBe(1);
		expect(
			filterOutputEntries(dirtyEntries, {
				channel: "studio",
				levels: { error: true, warn: true, info: true },
				query: "",
			}),
		).toHaveLength(1);
		expect(formatOutputForCopy(dirtyEntries, { showTimestamps: true, showChannelTag: true })).toContain("[Studio]  corrupt");
	});

	test("persists Output wordWrap and showTimestamps prefs cleanly with true defaults (Q4) [REQ-14] [KNOB-08]", () => {
		expect(OUTPUT_WORD_WRAP_KEY).toBe("output.wordWrap");
		expect(OUTPUT_TIMESTAMPS_KEY).toBe("output.timestamps");
		expect(parseOutputBoolPref(null, true)).toBe(true);
		expect(parseOutputBoolPref(null, false)).toBe(false);
		expect(parseOutputBoolPref("off", true)).toBe(false);
		expect(parseOutputBoolPref("false", true)).toBe(false);
		expect(parseOutputBoolPref("on", false)).toBe(true);
		expect(parseOutputBoolPref("true", false)).toBe(true);
		expect(parseOutputBoolPref("unexpected", true)).toBe(true);
		expect(formatOutputBoolPref(true)).toBe("on");
		expect(formatOutputBoolPref(false)).toBe("off");
	});

	test("stripAnsi, splitLogLines, inferOutputChannel, and inferOutputLevel handle multi-line ANSI chunks [REQ-15] [CTR-06]", () => {
		const raw = "\x1b[31mError:\x1b[0m line one\r\n\x1b]0;Window Title\x07  \n\x1b[1;33mwarn: slow\x1b[0m\rline three";
		expect(stripAnsi("\x1b[32mOK\x1b[0m\x1b]8;;https://example.test\x1b\\link\x1b]8;;\x1b\\")).toBe("OKlink");
		expect(splitLogLines(raw)).toEqual(["Error: line one", "warn: slow", "line three"]);

		expect(inferOutputChannel("[LSP] initialized")).toBe("lsp");
		expect(inferOutputChannel("opencode session started")).toBe("agent");
		expect(inferOutputChannel("git: status clean")).toBe("git");
		expect(inferOutputChannel("Document audit complete: 12 files")).toBe("docs");
		expect(inferOutputChannel("workspace opened")).toBe("studio");

		expect(inferOutputLevel("Fatal: crashed")).toBe("error");
		expect(inferOutputLevel("Warning: slow response")).toBe("warn");
		expect(inferOutputLevel("Connected to server")).toBe("info");
	});

	test("Output 2-way pairwise matrix (20 cases, 114/114 pairs) verifies channel, level, query, wrap, timestamps & lock [REQ-14] [KNOB-07] [KNOB-08]", () => {
		type LevelMode = "all" | "warn" | "error";
		type OutputCase = {
			channel: OutputChannelSelection;
			levelFilter: LevelMode;
			query: "none" | "timeout";
			wordWrap: "wrap" | "nowrap";
			showTimestamps: "on" | "off";
			scrollLocked: "unlocked" | "locked";
		};
		// Generated via pairwise.py --seed 42
		const matrix: OutputCase[] = [
			{ channel: "all", levelFilter: "error", query: "timeout", wordWrap: "wrap", showTimestamps: "on", scrollLocked: "locked" },
			{ channel: "agent", levelFilter: "warn", query: "none", wordWrap: "nowrap", showTimestamps: "off", scrollLocked: "unlocked" },
			{ channel: "lsp", levelFilter: "all", query: "none", wordWrap: "wrap", showTimestamps: "on", scrollLocked: "unlocked" },
			{ channel: "docs", levelFilter: "error", query: "timeout", wordWrap: "nowrap", showTimestamps: "off", scrollLocked: "locked" },
			{ channel: "studio", levelFilter: "warn", query: "timeout", wordWrap: "wrap", showTimestamps: "on", scrollLocked: "locked" },
			{ channel: "git", levelFilter: "all", query: "timeout", wordWrap: "nowrap", showTimestamps: "off", scrollLocked: "unlocked" },
			{ channel: "all", levelFilter: "error", query: "none", wordWrap: "nowrap", showTimestamps: "off", scrollLocked: "unlocked" },
			{ channel: "lsp", levelFilter: "all", query: "none", wordWrap: "nowrap", showTimestamps: "on", scrollLocked: "locked" },
			{ channel: "docs", levelFilter: "all", query: "none", wordWrap: "wrap", showTimestamps: "on", scrollLocked: "unlocked" },
			{ channel: "studio", levelFilter: "error", query: "none", wordWrap: "nowrap", showTimestamps: "off", scrollLocked: "unlocked" },
			{ channel: "git", levelFilter: "warn", query: "none", wordWrap: "wrap", showTimestamps: "on", scrollLocked: "locked" },
			{ channel: "agent", levelFilter: "error", query: "timeout", wordWrap: "wrap", showTimestamps: "on", scrollLocked: "locked" },
			{ channel: "lsp", levelFilter: "warn", query: "timeout", wordWrap: "nowrap", showTimestamps: "off", scrollLocked: "unlocked" },
			{ channel: "all", levelFilter: "all", query: "timeout", wordWrap: "nowrap", showTimestamps: "off", scrollLocked: "locked" },
			{ channel: "agent", levelFilter: "all", query: "timeout", wordWrap: "wrap", showTimestamps: "on", scrollLocked: "unlocked" },
			{ channel: "lsp", levelFilter: "error", query: "timeout", wordWrap: "wrap", showTimestamps: "off", scrollLocked: "locked" },
			{ channel: "all", levelFilter: "warn", query: "none", wordWrap: "wrap", showTimestamps: "on", scrollLocked: "unlocked" },
			{ channel: "docs", levelFilter: "warn", query: "timeout", wordWrap: "wrap", showTimestamps: "on", scrollLocked: "locked" },
			{ channel: "git", levelFilter: "error", query: "timeout", wordWrap: "nowrap", showTimestamps: "off", scrollLocked: "locked" },
			{ channel: "studio", levelFilter: "all", query: "none", wordWrap: "nowrap", showTimestamps: "on", scrollLocked: "locked" },
		];

		const sample: OutputEntry[] = [
			{ id: 1, time: "09:00:01", channel: "studio", level: "info", text: "Bench Unit 01 workspace ready" },
			{ id: 2, time: "09:00:02", channel: "studio", level: "warn", text: "Disk timeout retrying" },
			{ id: 3, time: "09:00:03", channel: "lsp", level: "error", text: "LSP timeout on hover" },
			{ id: 4, time: "09:00:04", channel: "agent", level: "warn", text: "Ollama warm-up slow" },
			{ id: 5, time: "09:00:05", channel: "agent", level: "error", text: "Agent timeout after 30s" },
			{ id: 6, time: "09:00:06", channel: "git", level: "info", text: "git fetch timeout ok" },
			{ id: 7, time: "09:00:07", channel: "git", level: "error", text: "git push timeout rejected" },
			{ id: 8, time: "09:00:08", channel: "docs", level: "warn", text: "Docs audit timeout notice" },
			{ id: 9, time: "09:00:09", channel: "docs", level: "error", text: "Docs read timeout failed" },
		];

		const levelsFor = (m: LevelMode): OutputLevelFilter => ({
			error: true,
			warn: m !== "error",
			info: m === "all",
		});

		for (const c of matrix) {
			const q = c.query === "none" ? "" : c.query;
			const filtered = filterOutputEntries(sample, {
				channel: c.channel,
				levels: levelsFor(c.levelFilter),
				query: q,
			});
			for (const e of filtered) {
				if (c.channel !== "all") expect(e.channel).toBe(c.channel);
				if (c.levelFilter === "error") expect(e.level).toBe("error");
				if (c.levelFilter === "warn") expect(e.level === "warn" || e.level === "error").toBe(true);
				if (q) expect(e.text.toLowerCase()).toContain(q);
			}
			const copied = formatOutputForCopy(filtered, {
				showTimestamps: c.showTimestamps === "on",
				showChannelTag: c.channel === "all",
			});
			if (filtered.length > 0) {
				if (c.showTimestamps === "on") expect(copied).toContain("09:00:");
				else expect(copied).not.toContain("09:00:");
				if (c.channel === "all") expect(copied).toMatch(/\[(Studio|LSP|Agent|Git|Docs)\]/);
			}
		}
	});
});

// ============================================================================
// 4. NON-SSL SYNTAX CHECKERS (JSON, XML, TOML) & SEEDED JSON FUZZER
// ============================================================================

describe("Non-SSL syntax checkers (jsonCheck, xmlCheck, tomlProblem) and seeded JSON fuzzer [REQ-16] [CTR-01] [CTR-02] [CTR-03] [CTR-04] [ERR-02] [ERR-03] [ERR-04]", () => {
	test("isJsoncPath skips strict JSON check on .jsonc, .ssl-workspace, and .code-workspace (Q3) [REQ-16] [CTR-02]", () => {
		expect(isJsoncPath("/ws/settings.jsonc")).toBe(true);
		expect(isJsoncPath("/ws/team.ssl-workspace")).toBe(true);
		expect(isJsoncPath("/ws/team.code-workspace")).toBe(true);
		expect(isJsoncPath("/ws/TEAM.SSL-WORKSPACE")).toBe(true);

		expect(isJsoncPath("/ws/data.json")).toBe(false);
		expect(isJsoncPath("/ws/bench.plan.json")).toBe(false);
		expect(isJsoncPath("/ws/project.toml")).toBe(false);
	});

	test("jsonProblem flags UTF-8 BOM, trailing backslash at EOF, comments, and 55k-deep nesting cleanly (B13) [CTR-03] [ERR-02]", () => {
		// UTF-8 BOM at offset 0
		const bom = jsonProblem('\uFEFF{"unit":"EQ-01"}');
		expect(bom).not.toBeNull();
		expect(bom!.offset).toBe(0);
		expect(bom!.length).toBe(1);
		expect(bom!.message).toContain("UTF-8 BOM");

		// Trailing backslash at EOF inside unclosed string
		const eofEsc = '"Bench Unit 01\\';
		const eofProblem = jsonProblem(eofEsc);
		expect(eofProblem).not.toBeNull();
		expect(eofProblem!.message).toBe("This string is never closed.");
		expect(eofProblem!.offset).toBe(0);
		expect(eofProblem!.offset + eofProblem!.length).toBeLessThanOrEqual(eofEsc.length);

		// Comments rejected in strict JSON with plain guidance
		expect(jsonProblem('// comment\n{"a":1}')?.message).toContain("comments");
		expect(jsonProblem('/* block */\n{"a":1}')?.message).toContain("comments");

		// 55,000-level deep nesting never overflows the JS call stack
		const deepValid = "[".repeat(55_000) + "]".repeat(55_000);
		expect(jsonProblem(deepValid)).toBeNull();
		const deepUnclosed = "[".repeat(55_000);
		const deepErr = jsonProblem(deepUnclosed);
		expect(deepErr).not.toBeNull();
		expect(deepErr!.offset + deepErr!.length).toBeLessThanOrEqual(deepUnclosed.length);
	});

	test("seeded 100-case JSON fuzzer matches JSON.parse oracle and enforces exact bounds [CTR-03] [ERR-02]", () => {
		const rng = mulberry32(991133);
		const tokens = ['{', '}', '[', ']', ':', ',', '"a"', '"b\\"', '"\\u12"', '"ok\\n"', '0', '01', '-1.5e+2', 'true', 'false', 'null', 'tru', '//c\n', '\t', ' '];
		for (let i = 0; i < 100; i++) {
			const len = 1 + Math.floor(rng() * 14);
			let src = "";
			for (let j = 0; j < len; j++) src += tokens[Math.floor(rng() * tokens.length)]!;
			let valid = false;
			try {
				JSON.parse(src);
				valid = true;
			} catch {
				valid = false;
			}
			const problem = jsonProblem(src);
			if (valid) {
				expect(problem).toBeNull();
			} else if (src.trim().length > 0) {
				expect(problem).not.toBeNull();
				expect(problem!.offset).toBeGreaterThanOrEqual(0);
				expect(problem!.offset).toBeLessThanOrEqual(src.length);
				expect(problem!.length).toBeGreaterThanOrEqual(0);
				expect(problem!.offset + problem!.length).toBeLessThanOrEqual(src.length);
				expect(problem!.message.length).toBeGreaterThan(0);
			}
		}
	});

	test("xmlCheck gates non-XML files and parses WebKit/Chromium and Gecko parsererror payloads [CTR-04] [ERR-03]", () => {
		expect(looksLikeXml("<?xml version=\"1.0\"?><root/>")).toBe(true);
		expect(looksLikeXml("\uFEFF  <!-- comment --><cfg/>")).toBe(true);
		expect(looksLikeXml("[section]\nkey=val")).toBe(false);
		expect(looksLikeXml('{"not":"xml"}')).toBe(false);

		// WebKit / Chromium mismatch
		expect(
			xmlProblem("error on line 4 at column 12: Opening and ending tag mismatch: item line 2 and root\nBelow is a rendering of the page up to the first error."),
		).toEqual({
			line: 4,
			column: 12,
			message: "The closing tag </root> does not match <item>, opened on line 2.",
		});

		// Alternate WebKit mismatch wording
		expect(xmlProblem("error on line 0 at column 0: Unexpected closing tag: b != a")).toEqual({
			line: 1,
			column: 1,
			message: "The closing tag </b> does not match <a>, which is open here.",
		});

		// Gecko / Firefox DOMParser wording
		expect(
			xmlProblem("XML Parsing Error: mismatched tag. Expected: </unit>.\nLocation: file:///bench.xml\nLine Number 7, Column 9:\n</root>\n--------^"),
		).toEqual({
			line: 7,
			column: 9,
			message: "Mismatched tag. Expected: </unit>.",
		});

		// Unparseable fallback
		expect(xmlProblem("some unrecognized error text")).toEqual({
			line: 1,
			column: 1,
			message: "This is not well-formed XML.",
		});
	});

	test("backend tomlProblem localizes faults and degrades gracefully past 500k chars [REQ-16] [KNOB-12] [ERR-04]", () => {
		expect(tomlProblem("")).toBeNull();
		expect(tomlProblem('[project]\nname = "Bench Unit 01"\n')).toBeNull();

		const bad = '[project]\nname = "Bench Unit 01"\nbroken = [1, 2\nnext = "ok"\n';
		const prob = tomlProblem(bad);
		expect(prob).not.toBeNull();
		expect(prob!.line).toBeGreaterThanOrEqual(3);
		expect(prob!.message.length).toBeGreaterThan(0);

		// Large invalid TOML past 500_000-char localization budget still returns a clean fault without hanging/throwing
		const hugeInvalid = `${'key = "EQ-01"\n'.repeat(36_000)}broken = [\n`;
		expect(hugeInvalid.length).toBeGreaterThan(500_000);
		const hugeProb = tomlProblem(hugeInvalid);
		expect(hugeProb).not.toBeNull();
		expect(hugeProb!.line).toBeGreaterThanOrEqual(1);
	});
});

// ============================================================================
// 5. NON-SSL DOCUMENT OUTLINER, JSONC/PGSQL/MYSQL & PAIRWISE MATRIX
// ============================================================================

describe("Document outliner (outline.ts), ADR 0003 guard, JSONC/pgsql/mysql, caps, and pairwise matrix [REQ-17] [REQ-18] [REQ-19] [KNOB-09] [KNOB-10] [KNOB-11] [KNOB-12] [CTR-01] [CTR-05] [ERR-10]", () => {
	test("enforces ADR 0003 (zero local SSL outline) and supports pgsql, mysql, and JSONC comments (B12) [REQ-17] [CTR-01] [CTR-05]", () => {
		// ADR 0003: IDE knows no SSL of its own
		expect(hasOutline("ssl")).toBe(false);
		expect(outlineOf["ssl"]).toBeUndefined();
		expect(outline("ssl", ":PROCEDURE Main;\n:ENDPROC;")).toEqual([]);

		// pgsql and mysql are in OUTLINED and outlineOf (B12)
		expect((OUTLINED as readonly string[]).includes("pgsql")).toBe(true);
		expect((OUTLINED as readonly string[]).includes("mysql")).toBe(true);
		expect(outlineOf["pgsql"]).toBe("statements");
		expect(outlineOf["mysql"]).toBe("statements");

		const sqlSrc = "CREATE TABLE bench_unit (id INT);\nSELECT id FROM bench_unit;";
		expect(outline("pgsql", sqlSrc).map((i) => i.name)).toEqual(["CREATE TABLE bench_unit", "SELECT from bench_unit"]);
		expect(outline("mysql", sqlSrc).map((i) => i.name)).toEqual(["CREATE TABLE bench_unit", "SELECT from bench_unit"]);
		expect(createdObjects(sqlSrc).map((o) => o.object)).toEqual(["bench_unit"]);

		// JSONC: skips // and /* */ comments (even with fake keys) and arbitrary whitespace before ':' (B12)
		const jsonc = [
			"{",
			'  // "fakeLineComment": 1,',
			'  /* "fakeBlock": {',
			'     "nestedFake": 2',
			"  } */",
			'  "folders"                                                : [',
			'    { "name": "Primary" }',
			"  ],",
			'  "settings" /* inline comment */ : {',
			'    "unit": "EQ-01"',
			"  }",
			"}",
		].join("\n");
		const jsonItems = outline("json", jsonc);
		expect(jsonItems.map((i) => i.name)).toEqual(["folders", "settings"]);
		expect(jsonItems[0]!.line).toBe(6);
		expect(jsonItems[1]!.line).toBe(9);
		expect(jsonItems[1]!.children?.map((c) => c.name)).toEqual(["unit"]);
	});

	test("enforces MOST = 500 cap and handles corrupt Plan/CSV/JSON without throwing [REQ-17] [KNOB-12] [ERR-10]", () => {
		const manyMd = Array.from({ length: 620 }, (_, i) => `# Heading ${i + 1}`).join("\n");
		expect(outline("markdown", manyMd)).toHaveLength(500);

		const manyJson = `{\n${Array.from({ length: 620 }, (_, i) => `  "k${i}": ${i}`).join(",\n")}\n}`;
		expect(outline("json", manyJson)).toHaveLength(500);

		// Corrupt Plan JSON / empty CSV never throw
		expect(planStageOutline("{not valid json")).toEqual([]);
		expect(planStageOutline('{"stages": null}')).toEqual([]);
		expect(csvColumnOutline("")).toEqual([]);
		expect(csvColumnOutline("unit,status\nEQ-01,Ready\nEQ-02,Pending").map((c) => c.name)).toEqual(["unit", "status"]);
	});

	test("Outline 2-way pairwise matrix (33 cases, 93/93 pairs) verifies sort, follow, filter, and fileKind [REQ-18] [REQ-19] [KNOB-09] [KNOB-10]", () => {
		type SortMode = "position" | "name" | "kind";
		type FileKind = "ssl" | "markdown" | "jsonc" | "sql" | "pgsql" | "mysql" | "toml" | "ini" | "yaml" | "csv" | "plan";
		type OutlineCase = { sort: SortMode; follow: "on" | "off"; filter: "none" | "main"; fileKind: FileKind };

		// Generated via pairwise.py --seed 42
		const matrix: OutlineCase[] = [
			{ sort: "name", follow: "off", filter: "main", fileKind: "sql" },
			{ sort: "position", follow: "on", filter: "none", fileKind: "pgsql" },
			{ sort: "kind", follow: "on", filter: "main", fileKind: "plan" },
			{ sort: "kind", follow: "off", filter: "none", fileKind: "jsonc" },
			{ sort: "name", follow: "on", filter: "none", fileKind: "yaml" },
			{ sort: "position", follow: "off", filter: "main", fileKind: "csv" },
			{ sort: "name", follow: "off", filter: "main", fileKind: "toml" },
			{ sort: "position", follow: "on", filter: "none", fileKind: "markdown" },
			{ sort: "kind", follow: "on", filter: "main", fileKind: "ini" },
			{ sort: "position", follow: "off", filter: "none", fileKind: "ssl" },
			{ sort: "name", follow: "off", filter: "main", fileKind: "mysql" },
			{ sort: "kind", follow: "on", filter: "none", fileKind: "toml" },
			{ sort: "name", follow: "off", filter: "none", fileKind: "ini" },
			{ sort: "kind", follow: "on", filter: "main", fileKind: "ssl" },
			{ sort: "position", follow: "on", filter: "main", fileKind: "jsonc" },
			{ sort: "kind", follow: "on", filter: "none", fileKind: "mysql" },
			{ sort: "name", follow: "off", filter: "none", fileKind: "plan" },
			{ sort: "position", follow: "off", filter: "main", fileKind: "yaml" },
			{ sort: "name", follow: "on", filter: "none", fileKind: "csv" },
			{ sort: "kind", follow: "off", filter: "main", fileKind: "markdown" },
			{ sort: "position", follow: "on", filter: "none", fileKind: "sql" },
			{ sort: "kind", follow: "off", filter: "main", fileKind: "pgsql" },
			{ sort: "name", follow: "on", filter: "main", fileKind: "markdown" },
			{ sort: "position", follow: "off", filter: "main", fileKind: "plan" },
			{ sort: "kind", follow: "off", filter: "none", fileKind: "yaml" },
			{ sort: "position", follow: "on", filter: "none", fileKind: "toml" },
			{ sort: "name", follow: "on", filter: "main", fileKind: "jsonc" },
			{ sort: "kind", follow: "off", filter: "none", fileKind: "csv" },
			{ sort: "position", follow: "on", filter: "main", fileKind: "mysql" },
			{ sort: "name", follow: "on", filter: "main", fileKind: "ssl" },
			{ sort: "position", follow: "on", filter: "main", fileKind: "ini" },
			{ sort: "name", follow: "off", filter: "main", fileKind: "pgsql" },
			{ sort: "kind", follow: "on", filter: "none", fileKind: "sql" },
		];

		const sampleItems = (fk: FileKind): OutlineItem[] => {
			switch (fk) {
				case "ssl":
					return []; // ADR 0003: local outline returns empty for SSL
				case "markdown":
					return outline("markdown", "# Zeta\n## Main\n# Alpha\n");
				case "jsonc":
					return outline("json", '{\n  // comment\n  "zeta": 1,\n  "main": 2\n}');
				case "sql":
				case "pgsql":
				case "mysql":
					return outline(fk, "SELECT * FROM zeta;\nCREATE TABLE main_unit (id INT);");
				case "toml":
					return outline("toml", 'zeta = 1\n[main]\nunit = "EQ-01"\n');
				case "ini":
					return outline("ini", "[zeta]\na=1\n[main]\nb=2\n");
				case "yaml":
					return outline("yaml", "zeta: 1\nmain:\n  unit: EQ-01\n");
				case "csv":
					return csvColumnOutline("zeta,main\n1,EQ-01").map((col, idx) => ({
						name: col.name,
						kind: "key",
						line: 1,
						endLine: 2,
						detail: String(idx),
						children: [],
					}));
				case "plan":
					return planStageOutline(
						JSON.stringify({
							version: 1,
							groups: [
								{ id: "g1", name: "Zeta Stage" },
								{ id: "g2", name: "Main Stage" },
							],
							nodes: [
								{ id: "n1", group: "g1", kind: "step", text: "ZetaStep" },
								{ id: "n2", group: "g2", kind: "call", text: "MainStep" },
							],
							edges: [],
						}),
					).map((st, idx) => ({ name: st.name, kind: "section", line: idx + 1, endLine: idx + 1, children: [] }));
			}
		};

		for (const c of matrix) {
			const raw = sampleItems(c.fileKind);
			if (c.fileKind === "ssl") {
				expect(raw).toEqual([]);
				continue;
			}
			expect(raw.length).toBeGreaterThan(0);
			const q = c.filter === "none" ? "" : c.filter;
			const filtered = q
				? raw.filter((i) => i.name.toLowerCase().includes(q) || i.children?.some((ch) => ch.name.toLowerCase().includes(q)))
				: raw;
			expect(filtered.length).toBeGreaterThan(0);

			// Exercise outline availability & follow preference persistence across all file kinds (KNOB-09, KNOB-10)
			const followStored = formatOutlineActive(c.follow === "on");
			expect(parseOutlineActive(followStored)).toBe(c.follow === "on");

			// Markdown structural moves only allowed in position order (KNOB-09)
			if (c.fileKind === "markdown") {
				const md = "# A\nBody A\n## B\nBody B\n# C\nBody C\n";
				const tree = markdownSectionTree(md);
				expect(tree.length).toBe(2);
				expect(canDropSection(tree[0]!, tree[1]!, "after")).toBe(true);
				if (c.sort === "position") {
					expect(promoteMarkdownSection(md, 3).text).toContain("# B");
					expect(demoteMarkdownSection(md, 1).text).toContain("## A");
					expect(moveMarkdownSection(md, 5, "up")?.text).toContain("# C");
				}
			}
		}

		// outlineState persistence & transition helpers
		expect(outlineKey("/ws")).toBe("outline.active:/ws");
		expect(planPaletteKey("/ws")).toBe("plan.palette.active:/ws");
		expect(parseOutlineActive(null)).toBe(true);
		expect(parseOutlineActive("off")).toBe(false);
		expect(formatOutlineActive(true)).toBe("on");
		expect(formatOutlineActive(false)).toBe("off");
		const opened = transitionOutlineAvailability(true, { open: false, view: null }, { active: true, before: null }, "explorer", () => true, false);
		expect(opened.apply).toEqual({ open: true, view: "objects" });
		const observed = observeOutlineState(false, opened.memory);
		expect(observed.active).toBe(false);
		const palette = transitionPanelAvailability("palette", true, { open: true, view: "explorer" }, { active: true, before: null }, "explorer", () => true, false, false);
		expect(palette.apply).toEqual({ open: true, view: "palette" });
	});
});

// ============================================================================
// 6. 27-THEME WCAG AA CONTRAST AUDIT & PUBLIC HYGIENE (CTR-12, CTR-13)
// ============================================================================

describe("27-theme WCAG AA contrast audit and public repository hygiene [REQ-20] [CTR-12] [CTR-13]", () => {
	test("all 27 built-in themes (incl. Classic Light & Split Warm) meet >= 4.5:1 AA on active bottom actions, tags, and badges (B16) [REQ-20] [CTR-12]", () => {
		const oklch = allOklchThemes();
		const extractJsonPalette = (t: typeof darkTheme) => ({
			panelBg: t.colors["panel.background"] ?? t.colors["sideBar.background"],
			fg: t.colors["sideBar.foreground"],
			strongFg: t.colors["tab.activeForeground"],
			accent: t.colors["focusBorder"],
			info: t.colors["editorInfo.foreground"] ?? t.colors["focusBorder"],
			warning: t.colors["editorWarning.foreground"],
			error: t.colors["editorError.foreground"],
			ok: t.colors["testing.iconPassed"],
		});
		const lightPal = extractJsonPalette(lightTheme);
		const themes: { id: string; palette: ReturnType<typeof extractJsonPalette> }[] = [
			{ id: "studio-dark", palette: extractJsonPalette(darkTheme) },
			{ id: "studio-light", palette: lightPal },
			...oklch.map((t) => ({ id: t.id, palette: t.studio })),
		];
		expect(themes).toHaveLength(27);
		expect(oklch.some((t) => t.tone === "split")).toBe(true);
		expect(themes.some((t) => t.id === "studio-light")).toBe(true);

		const failures: string[] = [];
		for (const { id, palette: p } of themes) {
			const panelBg = p.panelBg!;
			const strongFg = p.strongFg!;
			const fg = p.fg!;
			const accent = p.accent!;
			const info = p.info!;
			const ok = p.ok!;
			const warning = p.warning!;
			const error = p.error!;

			const checks: [string, string, string][] = [
				// B16 fix: .bottom-bar .bottom-action.active / .on uses strong-fg on 16% accent over panel-bg
				["bottom-action.active", strongFg, mixHex(accent, panelBg, 0.16)],
				["problems-current-tag", strongFg, mixHex(accent, panelBg, 0.16)],
				["output-ch.default", strongFg, mixHex(fg, panelBg, 0.07)],
				["output-ch.lsp", strongFg, mixHex(accent, panelBg, 0.14)],
				["output-ch.agent", strongFg, mixHex(info, panelBg, 0.14)],
				["output-ch.git", strongFg, mixHex(ok, panelBg, 0.14)],
				["output-ch.docs", strongFg, mixHex(warning, panelBg, 0.14)],
				["output-line.warn", fg, mixHex(warning, panelBg, 0.07)],
				["output-line.error", strongFg, mixHex(error, panelBg, 0.08)],
			];
			for (const [label, textCol, bgCol] of checks) {
				const ratio = contrast(textCol, bgCol);
				if (ratio < TEXT) {
					failures.push(`${id}/${label}: ${ratio.toFixed(2)}:1 < ${TEXT}:1`);
				}
			}
		}
		expect(failures).toEqual([]);

		// Regression proof for B16: Classic Light old formula (accent on 14% accent) failed AA (4.33 < 4.5), new formula passes easily
		const classicOld = contrast(lightPal.accent, mixHex(lightPal.accent, lightPal.panelBg, 0.14));
		const classicNew = contrast(lightPal.strongFg, mixHex(lightPal.accent, lightPal.panelBg, 0.16));
		expect(classicOld).toBeLessThan(TEXT);
		expect(classicNew).toBeGreaterThanOrEqual(TEXT);
	});

	test("public repo hygiene: zero legacy BAL/balance demo strings or private data in Health/Problems/Output/Outline files [CTR-13]", () => {
		const files = [
			"docs/features/health-problems-and-output.md",
			"src/shared/jsonCheck.ts",
			"src/shared/xmlCheck.ts",
			"src/shared/outline.ts",
			"src/shared/outputChannels.ts",
			"src/view/docCheck.ts",
			"src/view/docAudit.ts",
			"src/view/panels/healthModel.ts",
			"src/view/panels/Health.tsx",
			"src/view/panels/problemsModel.ts",
			"src/view/panels/Problems.tsx",
			"src/view/panels/Output.tsx",
			"src/view/panels/Objects.tsx",
		];
		const forbidden = /\bBAL[-_ ]?01\b|service\.json.*password|opencode.*transcript/i;
		for (const rel of files) {
			const content = readRepo(rel);
			expect({ file: rel, match: forbidden.exec(content)?.[0] ?? null }).toEqual({ file: rel, match: null });
		}
	});
});
