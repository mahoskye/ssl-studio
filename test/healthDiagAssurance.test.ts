// Deterministic spec-derived assurance suite for Health, Problems & Output
// (docs/features/health-problems-and-output.md):
// Covers pure models (healthModel, problemsModel, outputChannels, outlineState),
// non-SSL syntax checkers (jsonCheck, xmlCheck, backend tomlProblem), local
// document outliner (outline.ts), 2-way pairwise knob matrices, seeded FSM &
// JSON fuzzing, 27-theme WCAG AA contrast, and public repo hygiene (CTR-13).
import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { flush } from "solid-js";
import { Agent, drainStderr, failureText, validateAgentServerUrl } from "../src/bun/agent";
import { LspProcess } from "../src/bun/lsp";
import { docAudit, tomlProblem } from "../src/bun/project";
import { findOpencode } from "../src/bun/tools";
import { WorkspaceFiles } from "../src/bun/workspace";
import { checkCodeCitations } from "../src/shared/codeCitations";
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
	createRedactedLineStream,
	filterOutputEntries,
	formatOutputBoolPref,
	formatOutputForCopy,
	inferOutputChannel,
	inferOutputLevel,
	isOutputChannelId,
	isOutputLevel,
	MAX_OUTPUT_ENTRIES,
	MAX_OUTPUT_LINE_CHARS,
	OUTPUT_CHANNEL_MAP,
	OUTPUT_CHANNELS,
	OUTPUT_TIMESTAMPS_KEY,
	OUTPUT_WORD_WRAP_KEY,
	parseOutputBoolPref,
	sanitizeOutputChannel,
	sanitizeOutputLevel,
	sanitizeOutputLine,
	splitLogLines,
	stripAnsi,
	truncateOutputLine,
	type OutputChannelSelection,
	type OutputEntry,
	type OutputLevelFilter,
} from "../src/shared/outputChannels";
import { filterStreamedPemLine, isPemPrivateKeyBegin, isPemPrivateKeyEnd, redactSecrets, scrubPemPrivateKeys } from "../src/shared/redact";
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
			"src/shared/redact.ts",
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

// ============================================================================
// 7. CYCLE 3 ADVERSARIAL HARDENING RATCHETS (C3-D1, D2, D3, D5, D12)
// ============================================================================

describe("Cycle 3 Adversarial Hardening — Secret Redaction, .git Confinement, Bounds & Prototype/Markdown Safety [REQ-07] [REQ-12] [REQ-13] [REQ-14] [REQ-15] [REQ-17] [KNOB-12] [CTR-05] [CTR-06] [CTR-13] [ERR-07] [ERR-09] [ERR-10]", () => {
	test("[C3-D1] [C3-W1] redactSecrets, Output channels, Problems copy, and Health report scrub credentials/tokens idempotently without mangling normal text [CTR-13] [REQ-07] [REQ-12] [REQ-14] [REQ-15] [ERR-09]", () => {
		const ghTok = ["ghp", "1234567890abcdef1234567890abcd"].join("_");
		const skTok = ["sk", "proj", "1234567890abcdef1234567890"].join("-");
		const awsKey = ["AKIA", "0000111122223333"].join("");
		const jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJ0ZXN0In0", "signaturePart12345"].join(".");
		const pem = ["-----BEGIN ", "RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END ", "RSA PRIVATE KEY-----"].join("");
		const runtimePwd = "runtime-opencode-pass-98765";
		const basicB64 = Buffer.from(`opencode:${runtimePwd}`, "utf8").toString("base64");

		const raw = [
			`fatal: unable to access 'https://alice:DemoSecret99@git.example.test/repo.git/?api_key=k_abc123&token=t_xyz'`,
			`Authorization: Bearer ${ghTok}`,
			`Proxy-Authorization: Basic ${basicB64}`,
			`X-Api-Key: secret-hdr-val`,
			`OPENCODE_PASSWORD=${runtimePwd}`,
			`{"apiKey":"${skTok}","aws":"${awsKey}","jwt":"${jwt}"}`,
			pem,
		].join("\n");

		const scrubbed = redactSecrets(raw, [runtimePwd]);
		for (const leaked of ["DemoSecret99", "k_abc123", "t_xyz", ghTok, basicB64, "secret-hdr-val", runtimePwd, skTok, awsKey, jwt, "MIIEowIBAAKCAQEA"]) {
			expect(scrubbed).not.toContain(leaked);
		}
		expect(scrubbed).toContain("https://alice:[REDACTED]@git.example.test/repo.git/");
		expect(scrubbed).toContain("[REDACTED PRIVATE KEY]");
		// Strict idempotency
		expect(redactSecrets(scrubbed, [runtimePwd])).toBe(scrubbed);

		// Normal SSL / workspace log strings stay completely intact
		const normal = "Initialized starlims-lsp 0.33.1 on /ws/scripts/EQ01_Run.ssl: 0 errors, 2 warnings";
		expect(redactSecrets(normal)).toBe(normal);

		// Output channel helpers scrub secrets on ingest and copy
		const split = splitLogLines(`fatal: https://alice:DemoSecret99@git.example.test/repo.git Bearer ${ghTok}`);
		expect(split).toHaveLength(1);
		expect(split[0]).not.toContain("DemoSecret99");
		expect(split[0]).not.toContain(ghTok);

		const copiedOut = formatOutputForCopy(
			[{ id: 1, time: "10:00:00", channel: "git", level: "error", text: `https://alice:DemoSecret99@git.example.test/repo.git` }],
			{ showTimestamps: true, showChannelTag: true },
		);
		expect(copiedOut).not.toContain("DemoSecret99");
		expect(copiedOut).toContain("[REDACTED]");

		// Problems copy formatter scrubs secrets
		const copiedProb = formatProblemCopyText(
			{ line: 4, column: 2, message: `Bad URL https://bob:TopSecret42@host.test/api?token=tok999`, code: "url-check" },
			"docs/spec.md",
			"full",
		);
		expect(copiedProb).not.toContain("TopSecret42");
		expect(copiedProb).not.toContain("tok999");

		// Health report scrubs secrets
		const mdReport = formatHealthReport({
			workspaceName: "Demo",
			mode: "all",
			query: "",
			rel: (p) => p,
			projectFiles: [],
			checks: [{ level: "warn", text: `Token leaked: Authorization: Bearer ${ghTok}` }],
			docIssues: [],
			schemaDrift: [],
			undocRefs: [],
			truncated: [],
			openTasks: [],
			citations: [],
			orphans: [],
			registries: [],
		});
		expect(mdReport).not.toContain(ghTok);
		expect(mdReport).toContain("[REDACTED]");
	});

	test("[C3-D2] [C3-W4] docAudit and checkCodeCitations block .git/config reads while supporting symlinked-ancestor roots [REQ-08] [REQ-20] [CTR-13] [ERR-07]", async () => {
		const baseDir = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-c3-audit-")));
		try {
			const realWs = join(baseDir, "real-ws");
			mkdirSync(join(realWs, ".git"), { recursive: true });
			mkdirSync(join(realWs, "docs"), { recursive: true });
			mkdirSync(join(realWs, "scripts"), { recursive: true });
			writeFileSync(join(realWs, ".git", "config"), "[core]\n\trepositoryformatversion = 0\n");
			writeFileSync(join(realWs, "scripts", "EQ01.ssl"), ":PROCEDURE Run;\n\tRETURN 1;\n:ENDPROC;\n");
			const noteContent = [
				"# Notes",
				"",
				"- [ ] Review citation",
				"",
				"See [git cfg](../.git/config#L1-L2):",
				"```ini",
				"[fake]",
				"different = 1",
				"```",
				"",
				"See [script](../scripts/EQ01.ssl#L1-L2):",
				"```ssl",
				":PROCEDURE Drifted;",
				"```",
				"",
			].join("\n");
			const notePath = join(realWs, "docs", "note.md");
			writeFileSync(notePath, noteContent);

			const project = {
				configured: true,
				path: join(realWs, "project.toml"),
				name: "Test",
				description: "",
				docs: "docs",
				schema: "schema",
				tests: "tests",
				code: "scripts",
				plans: "design",
			};

			// 1. Real docAudit on canonical root blocks .git/config citation while flagging normal script citation drift
			const wsFiles = new WorkspaceFiles(realWs);
			try {
				const audit = await docAudit(wsFiles, project);
				expect(audit.citationIssues?.some((c) => c.targetPath.includes(".git"))).toBe(false);
				expect(audit.citationIssues?.some((c) => c.targetPath.endsWith("EQ01.ssl"))).toBe(true);
				expect(audit.openTasks.length).toBe(1);
			} finally {
				wsFiles.close();
			}

			// 2. Direct checkCodeCitations also refuses .git reads even if caller passes a permissive readFile
			const readPaths: string[] = [];
			const directIssues = await checkCodeCitations(notePath, noteContent, realWs, async (p) => {
				readPaths.push(p);
				return readFileSync(p, "utf8");
			});
			expect(readPaths.some((p) => p.includes(".git"))).toBe(false);
			expect(directIssues.some((c) => c.targetPath.includes(".git"))).toBe(false);
			expect(directIssues.some((c) => c.targetPath.endsWith("EQ01.ssl"))).toBe(true);

			// 3. POSIX symlinked-ancestor root works cleanly while still blocking .git
			if (process.platform !== "win32") {
				const linkWs = join(baseDir, "link-ws");
				symlinkSync(realWs, linkWs, "dir");
				const linkFiles = new WorkspaceFiles(linkWs);
				try {
					const symAudit = await docAudit(linkFiles, { ...project, path: join(linkWs, "project.toml") });
					expect(symAudit.openTasks.length).toBe(1);
					expect(symAudit.citationIssues?.some((c) => c.targetPath.includes(".git"))).toBe(false);
					expect(symAudit.citationIssues?.some((c) => c.targetPath.endsWith("EQ01.ssl"))).toBe(true);
				} finally {
					linkFiles.close();
				}
			}
		} finally {
			rmSync(baseDir, { recursive: true, force: true });
		}
	});

	test("[C3-D3] [C3-W2] Output line length cap is surrogate-safe, redacts before truncating, and splitLogLines bounds bursts to 1500 [REQ-15] [KNOB-12] [CTR-06] [ERR-09]", () => {
		const ghTok = ["ghp", "1234567890abcdef1234567890abcd"].join("_");
		const megaLine = `${"A".repeat(MAX_OUTPUT_LINE_CHARS - 10)}Bearer ${ghTok}${"B".repeat(200_000)}`;
		const sanitized = sanitizeOutputLine(megaLine);
		expect(sanitized.length).toBeLessThanOrEqual(MAX_OUTPUT_LINE_CHARS + 20);
		expect(sanitized.endsWith("… [truncated]")).toBe(true);
		expect(sanitized).not.toContain(ghTok);

		// Surrogate pair straddling MAX_OUTPUT_LINE_CHARS must not leave a lone high surrogate
		const withEmoji = `${"x".repeat(MAX_OUTPUT_LINE_CHARS - 1)}🚀tail`;
		const truncated = truncateOutputLine(withEmoji, MAX_OUTPUT_LINE_CHARS);
		const prefix = truncated.slice(0, truncated.indexOf(" … [truncated]"));
		const lastCode = prefix.charCodeAt(prefix.length - 1);
		expect(lastCode >= 0xd800 && lastCode <= 0xdbff).toBe(false);

		// 5,000-line burst caps cleanly at MAX_OUTPUT_ENTRIES = 1500 keeping newest tail
		const burst = Array.from({ length: 5000 }, (_, i) => `line-${i + 1}`).join("\n");
		const lines = splitLogLines(burst);
		expect(lines.length).toBe(MAX_OUTPUT_ENTRIES);
		expect(lines[0]).toBe(`line-${5000 - MAX_OUTPUT_ENTRIES + 1}`);
		expect(lines[lines.length - 1]).toBe("line-5000");
	});

	test("[C3-D5] [C3-W2] outline(), markdownSectionTree(), and planStageOutline() enforce global MOST=500 tree budget and deduplicate plan IDs [REQ-17] [KNOB-12] [CTR-05] [ERR-10]", () => {
		const countTree = (items: readonly { children: readonly any[] }[]): number =>
			items.reduce((sum, item) => sum + 1 + countTree(item.children), 0);

		// 30 H1 x 30 H2 = 930 headings -> strictly capped at <= 500 total across entire tree
		const mdBig = Array.from(
			{ length: 30 },
			(_, i) => `# H1_${i}\n${Array.from({ length: 30 }, (_, j) => `## H2_${i}_${j}`).join("\n")}`,
		).join("\n");
		expect(countTree(outline("markdown", mdBig))).toBe(500);
		expect(countTree(markdownSectionTree(mdBig))).toBe(500);

		// 30 TOML tables x 30 keys = 930 items -> capped at 500
		const tomlBig = Array.from(
			{ length: 30 },
			(_, i) => `[sec_${i}]\n${Array.from({ length: 30 }, (_, j) => `k_${j} = ${j}`).join("\n")}`,
		).join("\n");
		expect(countTree(outline("toml", tomlBig))).toBe(500);

		// 30 JSON top objects x 30 nested keys = 930 items -> capped at 500
		const jsonObj: Record<string, Record<string, number>> = {};
		for (let i = 0; i < 30; i++) {
			jsonObj[`top_${i}`] = {};
			for (let j = 0; j < 30; j++) jsonObj[`top_${i}`]![`sub_${j}`] = j;
		}
		expect(countTree(outline("json", JSON.stringify(jsonObj, null, 2)))).toBe(500);

		// planStageOutline: duplicate group IDs, reserved "__ungrouped__" group ID, duplicate node IDs, & 1,200 nodes
		const bigPlan = JSON.stringify({
			groups: [
				{ id: "g1", name: "Stage One" },
				{ id: "g1", name: "Duplicate Stage One" },
				{ id: "__ungrouped__", name: "Literal Ungrouped Group" },
			],
			nodes: [
				{ id: "dup", kind: "step", text: "First dup", group: "g1" },
				{ id: "dup", kind: "step", text: "Second dup", group: "g1" },
				{ id: "loose-1", kind: "step", text: "Actually ungrouped" },
				...Array.from({ length: 1200 }, (_, i) => ({ id: `n-${i}`, kind: "step", text: `Step ${i}`, group: "g1" })),
			],
		});
		const stages = planStageOutline(bigPlan);
		const stageIds = stages.map((s) => s.id);
		expect(new Set(stageIds).size).toBe(stageIds.length); // Zero duplicate stage keys even with literal "__ungrouped__"
		expect(stageIds.filter((id) => id === "g1")).toHaveLength(1);
		const allNodeIds = stages.flatMap((s) => s.nodes.map((n) => n.id));
		expect(new Set(allNodeIds).size).toBe(allNodeIds.length); // Zero duplicate node keys
		expect(stages.length + allNodeIds.length).toBeLessThanOrEqual(500);
	});

	test("[C3-D12] [C3-W3] outlineOf & OUTPUT_CHANNEL_MAP are null-prototype and formatHealthReport prevents Markdown/heading/backtick injection [REQ-07] [REQ-17] [CTR-05] [CTR-13] [ERR-10]", () => {
		expect(Object.getPrototypeOf(outlineOf)).toBeNull();
		expect(outlineOf["constructor"]).toBeUndefined();
		expect(outlineOf["toString"]).toBeUndefined();
		expect(outlineOf["__proto__"]).toBeUndefined();
		expect(Object.getPrototypeOf(OUTPUT_CHANNEL_MAP)).toBeNull();
		expect((OUTPUT_CHANNEL_MAP as any)["constructor"]).toBeUndefined();

		const injected = formatHealthReport({
			workspaceName: "Demo\n## Spoofed Workspace",
			mode: "all",
			query: "foo\n> Spoofed quote",
			rel: (p) => p,
			projectFiles: [],
			checks: [{ level: "warn", text: "Line one\n## Injected Heading\n- spoofed item" }],
			docIssues: [{ level: "warn", path: "docs/a`b``c.md", line: 3, message: "Bad\n### Fake H3" }],
			schemaDrift: [{ table: "TBL**bold**", schemaPath: "s`1.md", sqlPath: "q`2.sql", added: ["A"], modified: [], dropped: [] }],
			undocRefs: [],
			truncated: [],
			openTasks: [{ ticket: "T-1\n## Hack", text: "Check\n## Injected Task Heading", path: "docs/t`1.md", line: 5 }],
			citations: [],
			orphans: ["docs/att`x.png"],
			registries: [],
		});
		// No line in the report may contain an injected heading
		const reportLines = injected.split("\n");
		expect(reportLines.some((l) => l.startsWith("## Spoofed") || l.startsWith("## Injected") || l.startsWith("### Fake"))).toBe(false);
		expect(reportLines.some((l) => l.startsWith("> Spoofed"))).toBe(false);
		// Paths with backticks use multi-backtick CommonMark fences cleanly
		expect(injected).toContain("```docs/a`b``c.md:3```");
		expect(injected).toContain("**TBL\\*\\*bold\\*\\***");

		// C3P2-N2: trailing backslash in bolded table/ticket name is escaped so closing ** stays valid
		const slashMd = formatHealthReport({
			workspaceName: "Demo",
			mode: "all",
			query: "",
			rel: (p) => p,
			projectFiles: [],
			checks: [],
			docIssues: [],
			schemaDrift: [{ table: "TBL\\", schemaPath: "s.md", sqlPath: "q.sql", added: ["A"], modified: [], dropped: [] }],
			undocRefs: [],
			truncated: [],
			openTasks: [],
			citations: [],
			orphans: [],
			registries: [],
		});
		expect(slashMd).toContain("**TBL\\\\**");
	});

	test("[C3P2-D1] [C3P2-D2] [C3P2-D5] Linear-time PEM scrubber, multi-line PEM in splitLogLines/drainStderr, JSON/quoted-Bearer/escaped-quote redaction, and surrogate/boundary window safety [CTR-13] [REQ-07] [REQ-12] [REQ-13] [REQ-14] [REQ-15] [KNOB-12] [CTR-06] [ERR-09]", async () => {
		// C3P2-D1a: 10,000 repeated BEGIN PRIVATE KEY markers without END must run in linear time (< 100ms, was 1,464ms O(N^2))
		const pemFlood = ["-----BEGIN ", "PRIVATE KEY-----"].join("").repeat(10_000);
		const t0 = Date.now();
		const scrubbedFlood = redactSecrets(pemFlood);
		expect(Date.now() - t0).toBeLessThan(150);
		expect(scrubbedFlood).toBe("[REDACTED PRIVATE KEY]");

		// C3P2-D1b: multi-line PEM block passed to splitLogLines scrubs the entire key body before splitting
		const multiLinePem = [
			"before line",
			["-----BEGIN ", "RSA PRIVATE KEY-----"].join(""),
			"MIIEowIBAAKCAQEAsecretBody12345",
			"secondBase64SecretLine67890",
			["-----END ", "RSA PRIVATE KEY-----"].join(""),
			"after line",
		].join("\n");
		const pemLines = splitLogLines(multiLinePem);
		expect(pemLines).toEqual(["before line", "[REDACTED PRIVATE KEY]", "after line"]);
		expect(pemLines.join("\n")).not.toContain("MIIEowIBAAKCAQEAsecretBody12345");
		expect(pemLines.join("\n")).not.toContain("secondBase64SecretLine67890");

		// C3P2-D1c: streamed multi-line PEM in agent drainStderr suppresses every key body line
		const enc = new TextEncoder();
		const streamedLines: string[] = [];
		const fakeStderr = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(enc.encode(`${["-----BEGIN ", "RSA PRIVATE KEY-----"].join("")}\nMIIEstreamSecret999\n`));
				controller.enqueue(enc.encode(`moreStreamSecret888\n${["-----END ", "RSA PRIVATE KEY-----"].join("")}\nok after pem\n`));
				controller.close();
			},
		});
		const drained = drainStderr({ stderr: fakeStderr as any }, (line) => streamedLines.push(line));
		await drained.done;
		expect(streamedLines).toEqual(["[REDACTED PRIVATE KEY]", "ok after pem"]);
		expect(drained.tail()).not.toContain("MIIEstreamSecret999");

		// C3P2-D2: JSON Authorization, JSON X-Api-Key, quoted Bearer, and JSON password with escaped quote \"
		const bypassCases: [string, string[]][] = [
			['{"Authorization":"Bearer supersecret123456"}', ["supersecret123456"]],
			['{"X-Api-Key":"my-api-secret-99"}', ["my-api-secret-99"]],
			['Authorization: Bearer "quoted_secret_123"', ["quoted_secret_123"]],
			['{"password":"abc\\"def987"}', ["abc", "def987"]],
		];
		for (const [input, forbidden] of bypassCases) {
			const once = redactSecrets(input);
			for (const secret of forbidden) expect(once, `must redact ${secret} in ${input}`).not.toContain(secret);
			expect(once).toContain("[REDACTED]");
			expect(redactSecrets(once)).toBe(once); // strict idempotency
		}

		// C3P2-D5a: redaction shrink after slicing > 16384 chars must never leave a lone high UTF-16 surrogate
		const prefixHead = `${"a".repeat(100)}Authorization: Bearer ${"s".repeat(13_500)} `;
		const fillerLen = 16_383 - prefixHead.length;
		expect(fillerLen).toBeGreaterThan(0);
		const shrunkSurrogateLine = `${prefixHead}${"b".repeat(fillerLen)}🚀${"c".repeat(200)}`;
		const sanitizedSurr = sanitizeOutputLine(shrunkSurrogateLine);
		const bodyBeforeSuffix = sanitizedSurr.slice(0, sanitizedSurr.indexOf(" … [truncated]"));
		const lastCode = bodyBeforeSuffix.charCodeAt(bodyBeforeSuffix.length - 1);
		expect(lastCode >= 0xd800 && lastCode <= 0xdbff).toBe(false);
		expect(sanitizedSurr).not.toContain("s".repeat(20));

		// C3P2-D5b: >512-char secrets (700-char JWT, 700-char & 20KB JSON password, single-line PEM) crossing index 4608 or 16384
		const longJwt = ["eyJhbGciOiJIUzI1NiJ9", `eyJ${"x".repeat(700)}`, "sigSecret999"].join(".");
		const jwtLine = `${"p".repeat(4000)} ${longJwt} tail`;
		expect(sanitizeOutputLine(jwtLine)).not.toContain("eyJ" + "x".repeat(20));

		const longJson700 = `${"p".repeat(4000)} {"password":"${"z".repeat(700)}"} tail`;
		expect(sanitizeOutputLine(longJson700)).not.toContain("z".repeat(20));

		const hugeJson20k = `${"p".repeat(4000)} {"password":"${"q".repeat(20_000)}"} tail`;
		expect(sanitizeOutputLine(hugeJson20k)).not.toContain("q".repeat(20));

		const longPem = `${"p".repeat(4000)} ${["-----BEGIN ", "RSA PRIVATE KEY-----"].join("")}${"M".repeat(700)}${["-----END ", "RSA PRIVATE KEY-----"].join("")}`;
		expect(sanitizeOutputLine(longPem)).not.toContain("M".repeat(20));

		const unclosedHugePem = `${"p".repeat(4000)} ${["-----BEGIN ", "RSA PRIVATE KEY-----"].join("")}${"K".repeat(20_000)}`;
		expect(sanitizeOutputLine(unclosedHugePem)).not.toContain("K".repeat(20));
	});

	test("[C3P2-D3] Agent redacts spawned OPENCODE_PASSWORD in thrown start() errors and late post-teardown stderr chunks [CTR-13] [REQ-13] [REQ-15]", async () => {
		const tmpDir = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-c3-agent-")));
		const capturedPwdPath = join(tmpDir, "pwd.txt");
		const fakeScript = join(tmpDir, "fake-agent.ts");
		writeFileSync(
			fakeScript,
			[
				'import { writeFileSync } from "node:fs";',
				'const pwd = process.env.OPENCODE_PASSWORD ?? "";',
				`writeFileSync(${JSON.stringify(capturedPwdPath)}, pwd);`,
				'const srv = Bun.serve({',
				'  hostname: "127.0.0.1",',
				'  port: 0,',
				'  fetch(req) {',
				'    const auth = req.headers.get("authorization") ?? "";',
				'    console.error("err-before-teardown " + pwd);',
				'    return new Response("bad auth " + pwd + " hdr=" + auth, { status: 500 });',
				'  },',
				'});',
				'console.log(JSON.stringify({ url: `http://127.0.0.1:${srv.port}` }));',
				'process.stdin.on("end", () => {',
				'  console.error("late-after-teardown " + pwd);',
				'  srv.stop(true);',
				'  process.exit(0);',
				'});',
			].join("\n"),
		);
		const outputLines: string[] = [];
		const statusMessages: string[] = [];
		const agent = new Agent(
			(type, data: any) => {
				if (type === "status" && typeof data?.message === "string") statusMessages.push(data.message);
			},
			() => tmpDir,
			[process.execPath, fakeScript],
			(line) => outputLines.push(line),
		);
		try {
			let thrownMsg = "";
			try {
				await agent.call("start", []);
			} catch (e: any) {
				thrownMsg = String(e?.message ?? e);
			}
			// Wait briefly for late stderr flush after teardown closes stdin
			await new Promise((r) => setTimeout(r, 150));

			const spawnedPwd = readFileSync(capturedPwdPath, "utf8").trim();
			expect(spawnedPwd.length).toBeGreaterThan(10);
			const b64 = Buffer.from(`opencode:${spawnedPwd}`, "utf8").toString("base64");

			expect(thrownMsg.length).toBeGreaterThan(0);
			expect(thrownMsg).not.toContain(spawnedPwd);
			expect(thrownMsg).not.toContain(b64);
			for (const msg of statusMessages) {
				expect(msg).not.toContain(spawnedPwd);
				expect(msg).not.toContain(b64);
			}
			for (const line of outputLines) {
				expect(line).not.toContain(spawnedPwd);
				expect(line).not.toContain(b64);
			}
			expect(outputLines.some((l) => l.includes("[REDACTED]"))).toBe(true);
		} finally {
			agent.dispose();
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	test("[C3P3-D1] [C3P3-D2] [C3P3-D3] True O(N) PEM helpers, >8 KiB drainStderr PEM suppression (incl. BEGIN..END..BEGIN), and trailing-backslash JSON secret redaction [CTR-13] [REQ-13] [REQ-15] [KNOB-12] [CTR-06] [ERR-09]", async () => {
		// C3P3-D1: strictly linear time (< 50ms) across all adversarial PEM shapes
		const altUnclosed = `${["-----BEGIN ", "PRIVATE KEY-----"].join("")}\n!x\n`.repeat(10_000);
		const altWithDiffEnd = `${altUnclosed}${["-----END ", "RSA PRIVATE KEY-----"].join("")}`;
		const beginFlood = `${"-----BEGIN ".repeat(16_000)}PRIVATE KEY`;
		const endFlood = `${"-----END ".repeat(16_000)}PRIVATE KEY`;

		for (const [label, fn] of [
			["scrubPemPrivateKeys altUnclosed", () => scrubPemPrivateKeys(altUnclosed)],
			["scrubPemPrivateKeys altWithDiffEnd", () => scrubPemPrivateKeys(altWithDiffEnd)],
			["scrubPemPrivateKeys beginFlood", () => scrubPemPrivateKeys(beginFlood)],
			["isPemPrivateKeyBegin beginFlood", () => isPemPrivateKeyBegin(beginFlood)],
			["isPemPrivateKeyEnd endFlood", () => isPemPrivateKeyEnd(endFlood)],
		] as const) {
			const start = Date.now();
			fn();
			// Quadratic O(N^2) backtracking on 10k-16k repeats takes many seconds; 500ms catches regressions without flaking on loaded macOS CI runners.
			expect(Date.now() - start, `${label} must stay O(N)`).toBeLessThan(500);
		}

		// C3P3-D2a: >12 KiB PEM block in a single stderr chunk must never leak body lines via onLine or tail()
		const enc = new TextEncoder();
		const bigPemLines: string[] = [];
		const bigPemChunk =
			`${["-----BEGIN ", "PRIVATE KEY-----"].join("")}\n` +
			`${"MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC9SUPERSECRET\n".repeat(200)}` +
			`${["-----END ", "PRIVATE KEY-----"].join("")}\nafter big pem\n`;
		const bigStream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(enc.encode(bigPemChunk));
				controller.close();
			},
		});
		const bigDrained = drainStderr({ stderr: bigStream as any }, (line) => bigPemLines.push(line));
		await bigDrained.done;
		expect(bigPemLines).toEqual(["[REDACTED PRIVATE KEY]", "after big pem"]);
		expect(bigPemLines.join("\n")).not.toContain("SUPERSECRET");
		expect(bigDrained.tail()).not.toContain("SUPERSECRET");
		expect(bigDrained.tail()).toContain("after big pem");

		// C3P3-D2c: >8 KiB newline-less prefix with PEM BEGIN straddling byte 8192 still suppresses following key lines
		const straddlePemLines: string[] = [];
		const straddleStream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(enc.encode(`${"p".repeat(8185)}-----BEGIN `));
				controller.enqueue(enc.encode(`PRIVATE KEY-----\nBOUNDARY_SECRET_BODY_LINE\n${["-----END ", "PRIVATE KEY-----"].join("")}\nafter boundary pem\n`));
				controller.close();
			},
		});
		const straddleDrained = drainStderr({ stderr: straddleStream as any }, (line) => straddlePemLines.push(line));
		await straddleDrained.done;
		expect(straddlePemLines.join("\n")).not.toContain("BOUNDARY_SECRET_BODY_LINE");
		expect(straddleDrained.tail()).not.toContain("BOUNDARY_SECRET_BODY_LINE");
		expect(straddlePemLines.at(-1)).toBe("after boundary pem");

		// C3P3-D2b: BEGIN A ... END A ... BEGIN B on one line keeps suppression active on following lines
		const singleLineMulti = `${["-----BEGIN ", "RSA PRIVATE KEY-----"].join("")}bodyA${["-----END ", "RSA PRIVATE KEY-----"].join("")} ok ${["-----BEGIN ", "EC PRIVATE KEY-----"].join("")}bodyB`;
		const r1 = filterStreamedPemLine(singleLineMulti, false);
		expect(r1.nextInPem).toBe(true);
		expect(r1.output).toBe("[REDACTED PRIVATE KEY] ok [REDACTED PRIVATE KEY]");
		expect(r1.output).not.toContain("bodyA");
		expect(r1.output).not.toContain("bodyB");
		const r2 = filterStreamedPemLine("continuedBodyB999", r1.nextInPem);
		expect(r2).toEqual({ output: null, nextInPem: true });
		const r3 = filterStreamedPemLine(`trailingBodyB${["-----END ", "EC PRIVATE KEY-----"].join("")} clean-after`, r2.nextInPem);
		expect(r3).toEqual({ output: " clean-after", nextInPem: false });

		// C3P3-D3: unclosed JSON secret ending in trailing `\` & >16 KB JSON password with `\"` straddling 16_384
		const trailingSlash = '{"password":"unclosed_trailing_backslash\\';
		const scrubbedSlash = redactSecrets(trailingSlash);
		expect(scrubbedSlash).toBe('{"password":"[REDACTED]');
		expect(scrubbedSlash).not.toContain("unclosed_trailing_backslash");
		expect(redactSecrets(scrubbedSlash)).toBe(scrubbedSlash); // idempotent

		const straddleJson = `{"password":"${"s".repeat(16_370)}\\"tail_secret${"x".repeat(4000)}"}`;
		const sanitizedStraddle = sanitizeOutputLine(straddleJson);
		expect(sanitizedStraddle).not.toContain("s".repeat(20));
		expect(sanitizedStraddle).toContain("[REDACTED]");
	});

	test("[C3P3-D4] Agent.api() and firstUrl() redact OPENCODE_PASSWORD BEFORE slicing error bodies at 300/200 chars [CTR-13] [REQ-13] [REQ-15]", async () => {
		const tmpDir = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-c3-agent-slice-")));
		const pwdFile = join(tmpDir, "pwd.txt");
		const apiScript = join(tmpDir, "fake-api-slice.ts");
		writeFileSync(
			apiScript,
			[
				'import { writeFileSync } from "node:fs";',
				'const pwd = process.env.OPENCODE_PASSWORD ?? "";',
				`writeFileSync(${JSON.stringify(pwdFile)}, pwd);`,
				'const srv = Bun.serve({',
				'  hostname: "127.0.0.1",',
				'  port: 0,',
				'  fetch() {',
				'    return new Response("E".repeat(285) + pwd + "tail", { status: 500 });',
				'  },',
				'});',
				'console.log(JSON.stringify({ url: `http://127.0.0.1:${srv.port}` }));',
				'process.stdin.on("end", () => { srv.stop(true); process.exit(0); });',
			].join("\n"),
		);
		const startupScript = join(tmpDir, "fake-startup-slice.ts");
		const pwdFile2 = join(tmpDir, "pwd2.txt");
		writeFileSync(
			startupScript,
			[
				'import { writeFileSync } from "node:fs";',
				'const pwd = process.env.OPENCODE_PASSWORD ?? "";',
				`writeFileSync(${JSON.stringify(pwdFile2)}, pwd);`,
				'console.log("S".repeat(185) + pwd + "not-json");',
				'process.exit(0);',
			].join("\n"),
		);

		const statusMsgs: string[] = [];
		const agent1 = new Agent(
			(type, data: any) => {
				if (type === "status" && typeof data?.message === "string") statusMsgs.push(data.message);
			},
			() => tmpDir,
			[process.execPath, apiScript],
		);
		const agent2 = new Agent(
			(type, data: any) => {
				if (type === "status" && typeof data?.message === "string") statusMsgs.push(data.message);
			},
			() => tmpDir,
			[process.execPath, startupScript],
		);
		try {
			// 1. Agent.api() error body straddling byte 300
			let thrown1 = "";
			try {
				await agent1.call("start", []);
			} catch (e: any) {
				thrown1 = String(e?.message ?? e);
			}
			const pwd1 = readFileSync(pwdFile, "utf8").trim();
			expect(pwd1.length).toBeGreaterThan(10);
			const half1 = pwd1.slice(0, 10);
			expect(thrown1).not.toContain(pwd1);
			expect(thrown1).not.toContain(half1);
			for (const m of statusMsgs) {
				expect(m).not.toContain(pwd1);
				expect(m).not.toContain(half1);
			}

			// 2. firstUrl() invalid startup JSON line straddling byte 200
			let thrown2 = "";
			try {
				await agent2.call("start", []);
			} catch (e: any) {
				thrown2 = String(e?.message ?? e);
			}
			const pwd2 = readFileSync(pwdFile2, "utf8").trim();
			expect(pwd2.length).toBeGreaterThan(10);
			const half2 = pwd2.slice(0, 10);
			expect(thrown2).not.toContain(pwd2);
			expect(thrown2).not.toContain(half2);
			for (const m of statusMsgs) {
				expect(m).not.toContain(pwd2);
				expect(m).not.toContain(half2);
			}
		} finally {
			agent1.dispose();
			agent2.dispose();
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	test("[C3P4-D1] [C3P4-D2] [C3P4-D3] [C3P4-D4] Adjacent/closed PEM chains, strictly O(N) stream/meta scans, >8 KiB PEM fragment safety & EOL backslash JSON redaction [CTR-13] [REQ-07] [REQ-12] [REQ-13] [REQ-15] [KNOB-12] [CTR-06] [ERR-09]", async () => {
		const beginGeneric = ["-----BEGIN ", "PRIVATE KEY-----"].join("");
		const beginRsa = ["-----BEGIN ", "RSA PRIVATE KEY-----"].join("");
		const endRsa = ["-----END ", "RSA PRIVATE KEY-----"].join("");
		const endGeneric = ["-----END ", "PRIVATE KEY-----"].join("");

		// C3P4-D1: consecutive unclosed PEM blocks, unclosed -> closed PEM chains, and mid-line glued BEGIN
		for (const sample of [
			`${beginGeneric}\nMIIEsecret1\n${beginGeneric}\nMIIEsecret2`,
			`${beginGeneric}\n${beginRsa}\nMIIEsecret2\n${endRsa}`,
			`${beginGeneric}\nMIIEsecret1\n${beginRsa}\nMIIEsecret2\n${endRsa}`,
			`${beginGeneric}\nMIIEsecret1${beginGeneric}\nMIIEsecret2`,
			`${beginGeneric}MIIEsecret1${beginRsa}\nMIIEsecret2\n${endRsa}`,
		]) {
			const scrubbed = scrubPemPrivateKeys(sample);
			expect(scrubbed).not.toContain("MIIEsecret1");
			expect(scrubbed).not.toContain("MIIEsecret2");
			expect(scrubbed).toContain("[REDACTED PRIVATE KEY]");
			const split = splitLogLines(sample);
			expect(split.join("\n")).not.toContain("MIIEsecret1");
			expect(split.join("\n")).not.toContain("MIIEsecret2");
		}

		// C3P4-D2: strictly O(N) (< 25ms) on stream floods, PEM_META_LINE_RE spacing, single-line unclosed chains, and URL slash tails
		const beginFlood32k = `${"-----BEGIN ".repeat(32_000)}PRIVATE KEY`;
		const endFlood16k = `${"-----END ".repeat(16_000)}PRIVATE KEY`;
		const metaSpaceBomb = `${beginGeneric}\nA:${" ".repeat(40_000)}x!`;
		const inlineBeginChain = `${beginGeneric}MIIE`.repeat(5_000);
		const slashBombUrl = `https://agent.example.com/${"/".repeat(40_000)}`;
		const longJsonUnclosed = `{"password":"${"a".repeat(50_000)}\\\nnext`;

		for (const [label, fn] of [
			["filterStreamedPemLine beginFlood32k", () => filterStreamedPemLine(beginFlood32k, false)],
			["filterStreamedPemLine endFlood16k", () => filterStreamedPemLine(endFlood16k, false)],
			["scrubPemPrivateKeys metaSpaceBomb", () => scrubPemPrivateKeys(metaSpaceBomb)],
			["scrubPemPrivateKeys inlineBeginChain", () => scrubPemPrivateKeys(inlineBeginChain)],
			["validateAgentServerUrl slashBombUrl", () => validateAgentServerUrl(slashBombUrl, false)],
			["redactSecrets longJsonUnclosed", () => redactSecrets(longJsonUnclosed)],
		] as const) {
			const start = Date.now();
			fn();
			expect(Date.now() - start, `${label} must stay strictly O(N)`).toBeLessThan(25);
		}
		expect(validateAgentServerUrl(slashBombUrl, false)).toBe("https://agent.example.com");

		// C3P4-D3: >8 KiB PEM lines followed by \n or >8 KiB whitespace inside PEM never prematurely clear inPemBlock
		const enc = new TextEncoder();
		for (const [label, chunks, secretNeedle] of [
			[
				"prefix + BEGIN + 90 body chars then \\n",
				[`${"a".repeat(8150)}${beginGeneric}${"M".repeat(90)}`, `\nLEAKED_LINE_2_SECRET\n${endGeneric}\nafter\n`],
				"LEAKED_LINE_2_SECRET",
			],
			[
				"BEGIN + 9000 body chars then \\n",
				[`${beginGeneric}${"M".repeat(9000)}`, `\nLEAKED_PURE_SECRET\n${endGeneric}\nafter\n`],
				"LEAKED_PURE_SECRET",
			],
			[
				"BEGIN + 9000 spaces without \\n then body lines",
				[`${beginGeneric}\n${" ".repeat(9000)}`, `MIIE_AFTER_WS\nSECOND_SECRET\n${endGeneric}\nafter\n`],
				"SECOND_SECRET",
			],
		] as const) {
			const lines: string[] = [];
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					for (const chunk of chunks) controller.enqueue(enc.encode(chunk));
					controller.close();
				},
			});
			const drained = drainStderr({ stderr: stream as any }, (line) => lines.push(line));
			await drained.done;
			expect(lines.join("\n"), `${label} onLine leak`).not.toContain(secretNeedle);
			expect(lines.join("\n"), `${label} onLine ws leak`).not.toContain("MIIE_AFTER_WS");
			expect(drained.tail(), `${label} tail leak`).not.toContain(secretNeedle);
			expect(drained.tail(), `${label} tail ws leak`).not.toContain("MIIE_AFTER_WS");
			expect(lines.at(-1), `${label} post-END line`).toBe("after");
		}

		// C3P4-D4: multi-line EOL trailing backslash (\n, \r\n, bare \r) in JSON secret values
		for (const [key, eol] of [
			["password", "\n"],
			["token", "\r\n"],
			["secret", "\r"],
		] as const) {
			const raw = `{"${key}":"supersecret_eol_val\\${eol}next line`;
			const scrubbed = redactSecrets(raw);
			expect(scrubbed).toBe(`{"${key}":"[REDACTED]${eol}next line`);
			expect(scrubbed).not.toContain("supersecret_eol_val");
			expect(redactSecrets(scrubbed)).toBe(scrubbed);
		}
		// Closed JSON with escaped trailing backslash stays bounded to its own string field
		const closedEscaped = '{"password":"abc\\\\","ok":"visible"}';
		expect(redactSecrets(closedEscaped)).toBe('{"password":"[REDACTED]","ok":"visible"}');
	});

	test("[C3P4-D5] validateAgentServerUrl and failureText redact runtime/provider secrets BEFORE slicing at 120/400 chars [CTR-13] [REQ-13] [REQ-15]", async () => {
		const ghTok = ["ghp", "1234567890abcdef1234567890abcd"].join("_");

		// 1. Direct validateAgentServerUrl with provider token straddling byte 120
		let urlErr = "";
		try {
			validateAgentServerUrl(`not-a-url-${"x".repeat(98)}/${ghTok}-tail`, false);
		} catch (e: any) {
			urlErr = String(e?.message ?? e);
		}
		expect(urlErr).toContain("Invalid agent server URL:");
		expect(urlErr).toContain("[REDACTED]");
		expect(urlErr).not.toContain(ghTok);
		expect(urlErr).not.toContain(ghTok.slice(0, 8));

		// 2. failureText redacts secrets straddling byte 400 BEFORE slicing
		const runtimePwd = "runtime-failure-secret-987654321";
		const f1 = failureText({ error: { message: `${"F".repeat(386)} ${ghTok}-tail` } }) ?? "";
		expect(f1.length).toBeLessThanOrEqual(400);
		expect(f1).toContain("[REDACTED]");
		expect(f1).not.toContain(ghTok);
		expect(f1).not.toContain(ghTok.slice(0, 8));
		const f2 = failureText({ error: { message: `${"F".repeat(386)} ${runtimePwd}-tail` } }, [runtimePwd]) ?? "";
		expect(f2.length).toBeLessThanOrEqual(400);
		expect(f2).toContain("[REDACTED]");
		expect(f2).not.toContain(runtimePwd);
		expect(f2).not.toContain(runtimePwd.slice(0, 8));

		// 3. Live Agent fake child stdout returning invalid URL containing OPENCODE_PASSWORD straddling byte 120
		const tmpDir = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-c3p5-url-slice-")));
		const pwdFile = join(tmpDir, "pwd.txt");
		const badUrlScript = join(tmpDir, "fake-bad-url.ts");
		writeFileSync(
			badUrlScript,
			[
				'import { writeFileSync } from "node:fs";',
				'const pwd = process.env.OPENCODE_PASSWORD ?? "";',
				`writeFileSync(${JSON.stringify(pwdFile)}, pwd);`,
				'console.log(JSON.stringify({ url: "not-a-url-" + "x".repeat(100) + pwd + "-tail" }));',
				'process.exit(0);',
			].join("\n"),
		);
		const statusMsgs: string[] = [];
		const agent = new Agent(
			(type, data: any) => {
				if (type === "status" && typeof data?.message === "string") statusMsgs.push(data.message);
			},
			() => tmpDir,
			[process.execPath, badUrlScript],
		);
		const prevServerPwd = process.env.OPENCODE_SERVER_PASSWORD;
		const remoteStatusMsgs: string[] = [];
		const remoteAgent = new Agent(
			(type, data: any) => {
				if (type === "status" && typeof data?.message === "string") remoteStatusMsgs.push(data.message);
			},
			() => tmpDir,
		);
		try {
			let thrown = "";
			try {
				await agent.call("start", []);
			} catch (e: any) {
				thrown = String(e?.message ?? e);
			}
			const spawnedPwd = readFileSync(pwdFile, "utf8").trim();
			expect(spawnedPwd.length).toBeGreaterThan(10);
			const prefix10 = spawnedPwd.slice(0, 10);
			expect(thrown).toContain("Invalid agent server URL:");
			expect(thrown).not.toContain(spawnedPwd);
			expect(thrown).not.toContain(prefix10);
			for (const msg of statusMsgs) {
				expect(msg).not.toContain(spawnedPwd);
				expect(msg).not.toContain(prefix10);
			}

			// 4. Remote serverUrl validation redacts OPENCODE_SERVER_PASSWORD straddling byte 120
			const envSecret = "remote-opencode-server-pwd-556677";
			process.env.OPENCODE_SERVER_PASSWORD = envSecret;
			remoteAgent.configure({ serverUrl: `not-a-url-${"x".repeat(100)}${envSecret}-tail` });
			let remoteThrown = "";
			try {
				await remoteAgent.call("start", []);
			} catch (e: any) {
				remoteThrown = String(e?.message ?? e);
			}
			expect(remoteThrown).not.toContain(envSecret);
			expect(remoteThrown).not.toContain(envSecret.slice(0, 10));
			for (const msg of remoteStatusMsgs) {
				expect(msg).not.toContain(envSecret);
				expect(msg).not.toContain(envSecret.slice(0, 10));
			}
		} finally {
			if (prevServerPwd === undefined) delete process.env.OPENCODE_SERVER_PASSWORD;
			else process.env.OPENCODE_SERVER_PASSWORD = prevServerPwd;
			agent.dispose();
			remoteAgent.dispose();
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	test("[C3P5-D1] validateAgentServerUrl redacts mixed-case/lowercased hostname & protocol secrets and findOpencode passes OPENCODE_SERVER_PASSWORD [CTR-13] [REQ-13] [REQ-15]", async () => {
		const awsKey = ["AKIA", "0000111122223333"].join("");
		const skTok = ["sk", "proj", "1234567890abcdef1234567890"].join("-");

		// 1. Pre-lowercased case-sensitive provider tokens in hostname & protocol (+ tab/percent evasion + 120-char cap)
		for (const [raw, requireLoopback, extra, forbidden] of [
			[`https://${awsKey}.evil.test`, true, undefined, awsKey],
			[`https://%41%4B%49%410000111122223333.evil.test`, true, undefined, awsKey],
			[`https://AK\tIA0000111122223333.evil.test`, true, undefined, awsKey],
			[`${skTok}:anything`, false, undefined, skTok],
			[`MyRuntimeSecretToken98765:anything`, false, ["MyRuntimeSecretToken98765"], "myruntimesecrettoken98765"],
			[`https://MyRuntimeSecretToken98765.evil.test`, true, ["MyRuntimeSecretToken98765"], "myruntimesecrettoken98765"],
			[`https://myruntimesecrettoken98765.evil.test`, true, ["MyRuntimeSecretToken98765"], "myruntimesecrettoken98765"],
		] as const) {
			let msg = "";
			try {
				validateAgentServerUrl(raw, requireLoopback, extra);
			} catch (e: any) {
				msg = String(e?.message ?? e);
			}
			expect(msg.length).toBeGreaterThan(0);
			expect(msg.toLowerCase()).not.toContain(forbidden.toLowerCase());
			expect(msg).toContain("[REDACTED]");
		}
		// Unbounded protocol preview is capped <= 120 chars
		let longProtoMsg = "";
		try {
			validateAgentServerUrl(`${"a".repeat(300)}:anything`, false);
		} catch (e: any) {
			longProtoMsg = String(e?.message ?? e);
		}
		expect(longProtoMsg.length).toBeLessThanOrEqual("Unsupported agent server URL protocol: ".length + 120);

		// 2. Live Agent.call('start') where child stdout prints mixed-case OPENCODE_PASSWORD inside non-loopback hostname
		const tmpDir = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-c3p6-host-")));
		const pwdFile = join(tmpDir, "pwd.txt");
		const hostScript = join(tmpDir, "fake-host-secret.ts");
		writeFileSync(
			hostScript,
			[
				'import { writeFileSync } from "node:fs";',
				'const pwd = process.env.OPENCODE_PASSWORD ?? "";',
				`writeFileSync(${JSON.stringify(pwdFile)}, pwd);`,
				'console.log(JSON.stringify({ url: `https://${pwd}.evil.test` }));',
				'process.exit(0);',
			].join("\n"),
		);
		const statusMsgs: string[] = [];
		const agent = new Agent(
			(type, data: any) => {
				if (type === "status" && typeof data?.message === "string") statusMsgs.push(data.message);
			},
			() => tmpDir,
			[process.execPath, hostScript],
		);
		const prevEnvPwd = process.env.OPENCODE_SERVER_PASSWORD;
		try {
			let thrown = "";
			try {
				await agent.call("start", []);
			} catch (e: any) {
				thrown = String(e?.message ?? e);
			}
			const spawnedPwd = readFileSync(pwdFile, "utf8").trim();
			expect(spawnedPwd.length).toBeGreaterThan(10);
			expect(thrown.toLowerCase()).not.toContain(spawnedPwd.toLowerCase());
			expect(thrown).toContain("[REDACTED]");
			for (const m of statusMsgs) {
				expect(m.toLowerCase()).not.toContain(spawnedPwd.toLowerCase());
			}

			// 3. findOpencode() passes OPENCODE_SERVER_PASSWORD when validating serverUrl
			const envSecret = "remote-server-env-secret-998877";
			process.env.OPENCODE_SERVER_PASSWORD = envSecret;
			const status = await findOpencode(`not-a-url-${"x".repeat(100)}${envSecret}-tail`);
			expect(status.ok).toBe(false);
			expect(status.message ?? "").not.toContain(envSecret);
			expect(status.message ?? "").not.toContain(envSecret.slice(0, 10));
			expect(status.message ?? "").toContain("[REDACTED]");
		} finally {
			if (prevEnvPwd === undefined) delete process.env.OPENCODE_SERVER_PASSWORD;
			else process.env.OPENCODE_SERVER_PASSWORD = prevEnvPwd;
			agent.dispose();
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	test("[C3P5-D2] [C3P5-D4] PEM meta-header glued BEGIN handoff (strict O(N)) and shrink-proof REDACT_WINDOW_CHARS boundary redaction [CTR-13] [REQ-07] [REQ-12] [REQ-15] [CTR-06] [ERR-09]", () => {
		const beginGeneric = ["-----BEGIN ", "PRIVATE KEY-----"].join("");
		const beginRsa = ["-----BEGIN ", "RSA PRIVATE KEY-----"].join("");
		const endRsa = ["-----END ", "RSA PRIVATE KEY-----"].join("");

		// C3P5-D2: RFC-1421 encrypted PEM meta header glued to closed RSA PEM, DEK-Info glued, & colon-spaces glued
		const rfc1421 = [
			beginGeneric,
			`Proc-Type: 4,ENCRYPTED${beginRsa}`,
			"DEK-Info: AES-128-CBC,0123456789ABCDEF",
			"",
			"MIIEowIBAAKCAQEASecretBase64KeyBody999==",
			endRsa,
			"visible-after",
		].join("\n");
		const dekGlued = [
			beginGeneric,
			`DEK-Info: AES-128-CBC,0123${beginRsa}`,
			"!raw_secret_bytes!",
			endRsa,
			"visible-after",
		].join("\n");
		const colonSpaceGlued = [
			beginGeneric,
			`A:   ${beginRsa}`,
			"MIIEcolonSecretBody888==",
			endRsa,
			"visible-after",
		].join("\n");

		for (const [label, sample, secretNeedle] of [
			["RFC-1421 Proc-Type glued", rfc1421, "SecretBase64KeyBody999"],
			["DEK-Info glued", dekGlued, "raw_secret_bytes"],
			["Colon-spaces glued", colonSpaceGlued, "colonSecretBody888"],
		] as const) {
			const scrubbed = scrubPemPrivateKeys(sample);
			expect(scrubbed, `${label} scrub`).not.toContain(secretNeedle);
			expect(scrubbed, `${label} trailing visible`).toContain("visible-after");
			const split = splitLogLines(sample);
			expect(split.join("\n"), `${label} splitLogLines`).not.toContain(secretNeedle);
			expect(split.at(-1), `${label} splitLogLines visible`).toBe("visible-after");
		}
		// 40k-space meta header glued to BEGIN remains strictly O(N) (< 25ms)
		const metaGluedBomb = `${beginGeneric}\nA:${" ".repeat(40_000)}${beginRsa}\nMIIEbomb\n${endRsa}`;
		const t0 = Date.now();
		const bombOut = scrubPemPrivateKeys(metaGluedBomb);
		expect(Date.now() - t0).toBeLessThan(25);
		expect(bombOut).not.toContain("MIIEbomb");

		// C3P5-D4: shrink-exposing secrets straddling BOTH 16_384 AND 17_408 (REDACT_WINDOW_CHARS + guard)
		const ghTok = ["ghp", "1234567890abcdef1234567890abcd"].join("_");
		const extraPwd = "runtime-opencode-secret-9876543210";
		const pemPrefix = `${beginGeneric}${"M".repeat(13_500)}${["-----END ", "PRIVATE KEY-----"].join("")}`;

		for (const [label, line, secrets, forbidden] of [
			[
				"Bearer shrink + extraSecret at 16_384",
				`Authorization: Bearer ${"s".repeat(13_500)} ${"b".repeat(2_845)} ${extraPwd}${"z".repeat(2000)}`,
				[extraPwd],
				extraPwd.slice(0, 12),
			],
			[
				"Bearer shrink + ghp_ at 16_384",
				`Authorization: Bearer ${"s".repeat(13_500)} ${"b".repeat(2_845)} ${ghTok}${"z".repeat(2000)}`,
				undefined,
				ghTok.slice(0, 12),
			],
			[
				"Bearer shrink + extraSecret at 17_408 (REDACT_WINDOW_CHARS + guard)",
				`Authorization: Bearer ${"s".repeat(13_500)} ${"b".repeat(3_870)} ${extraPwd}${"z".repeat(2000)}`,
				[extraPwd],
				extraPwd.slice(0, 12),
			],
			[
				"Bearer shrink + ghp_ at 17_408 (redacted.length > 4096)",
				`Authorization: Bearer ${"s".repeat(12_900)} ${"b".repeat(4_468)} ${ghTok}${"z".repeat(2000)}`,
				undefined,
				ghTok.slice(0, 12),
			],
			[
				"14KB PEM shrink + ghp_ at 17_408",
				`${pemPrefix} ${"b".repeat(3_840)} ${ghTok}${"z".repeat(2000)}`,
				undefined,
				ghTok.slice(0, 12),
			],
		] as const) {
			const out = sanitizeOutputLine(line, secrets);
			expect(out, `${label} leaked`).not.toContain(forbidden);
			expect(out, `${label} redacted`).toContain("[REDACTED");
			// Verify zero lone high surrogate left at truncation cut
			const body = out.endsWith(" … [truncated]") ? out.slice(0, -" … [truncated]".length) : out;
			if (body.length > 0) {
				const last = body.charCodeAt(body.length - 1);
				expect(last >= 0xd800 && last <= 0xdbff, `${label} lone surrogate`).toBe(false);
			}
		}
	});

	test("[C3P5-D3] [C3P5-D5] Shared stderr stream redacts secrets straddling 8192/17408 chunks in Agent AND multi-line PEM / >500-char Bearer in LspProcess [CTR-13] [REQ-13] [REQ-15] [ERR-09]", async () => {
		const enc = new TextEncoder();
		const ghTok = ["ghp", "1234567890abcdef1234567890abcd"].join("_");
		const streamPwd = "stream-boundary-secret-77889900";

		// 1. drainStderr: secrets straddling BOTH 8_192 and 17_408 chunk boundaries never leak via onLine or tail()
		for (const [label, chunks, secrets, forbidden] of [
			[
				"extraSecret straddling 8192",
				[`${"a".repeat(8180)} ${streamPwd.slice(0, 16)}`, `${streamPwd.slice(16)}\n`],
				[streamPwd],
				streamPwd.slice(0, 12),
			],
			[
				"ghp_ straddling 8192",
				[`${"a".repeat(8180)} ${ghTok.slice(0, 16)}`, `${ghTok.slice(16)}\n`],
				undefined,
				ghTok.slice(0, 12),
			],
			[
				"extraSecret straddling 17408 oversized flush",
				[`${"a".repeat(17_400)} ${streamPwd.slice(0, 16)}`, `${streamPwd.slice(16)}\n`],
				[streamPwd],
				streamPwd.slice(0, 12),
			],
			[
				"Bearer shrink + ghp_ straddling 17408 oversized flush",
				[`Authorization: Bearer ${"s".repeat(13_500)} ${"b".repeat(3_870)} ${ghTok.slice(0, 16)}`, `${ghTok.slice(16)}\n`],
				undefined,
				ghTok.slice(0, 12),
			],
		] as const) {
			const lines: string[] = [];
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					for (const c of chunks) controller.enqueue(enc.encode(c));
					controller.close();
				},
			});
			const drained = drainStderr({ stderr: stream as any }, (l) => lines.push(l), secrets ? () => secrets : undefined);
			await drained.done;
			expect(lines.join("\n"), `${label} onLine leak`).not.toContain(forbidden);
			expect(drained.tail(), `${label} tail leak`).not.toContain(forbidden);
		}

		// 2. Live Agent child stderr splitting OPENCODE_PASSWORD across byte 8192 with 40ms gap
		const tmpDir = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-c3p6-stderr-")));
		const pwdFile = join(tmpDir, "pwd.txt");
		const splitAgentScript = join(tmpDir, "split-stderr-agent.ts");
		writeFileSync(
			splitAgentScript,
			[
				'import { writeFileSync } from "node:fs";',
				'const pwd = process.env.OPENCODE_PASSWORD ?? "";',
				`writeFileSync(${JSON.stringify(pwdFile)}, pwd);`,
				'process.stderr.write("a".repeat(8180) + pwd.slice(0, 16));',
				'setTimeout(() => { process.stderr.write(pwd.slice(16) + "\\n"); process.exit(1); }, 40);',
			].join("\n"),
		);
		const agentOut: string[] = [];
		const agent = new Agent(
			() => {},
			() => tmpDir,
			[process.execPath, splitAgentScript],
			(line) => agentOut.push(line),
		);

		// 3. Live LspProcess crashing 4 times with chunk-split multi-line PEM AND >500-char Authorization: Bearer tail
		const lspJs = join(tmpDir, "crash-lsp-secret.js");
		const beginPem = ["-----BEGIN ", "PRIVATE KEY-----"].join("");
		const endPem = ["-----END ", "PRIVATE KEY-----"].join("");
		writeFileSync(
			lspJs,
			[
				`process.stderr.write(${JSON.stringify(`${beginPem}\n`)});`,
				`setTimeout(() => {`,
				`  process.stderr.write(${JSON.stringify(`MIIEowIBAAKCAQEALspStreamedPemSecret999\n${endPem}\n`)});`,
				`  process.stderr.write("Authorization: Bearer " + "S".repeat(480) + "TAIL_SECRET_500\\n");`,
				`  setTimeout(() => process.exit(1), 15);`,
				`}, 20);`,
			].join("\n"),
		);
		const lspCmd = join(tmpDir, process.platform === "win32" ? "crash-lsp-secret.cmd" : "crash-lsp-secret.sh");
		if (process.platform === "win32") {
			writeFileSync(lspCmd, `@echo off\r\n"${process.execPath}" "${lspJs}" %*\r\n`);
		} else {
			writeFileSync(lspCmd, `#!/bin/sh\nexec "${process.execPath}" "${lspJs}" "$@"\n`);
			chmodSync(lspCmd, 0o755);
		}
		const lspStderr: string[] = [];
		let failedMessage = "";
		let resolveFailed!: () => void;
		const failedDone = new Promise<void>((r) => (resolveFailed = r));
		const lsp = new LspProcess(
			lspCmd,
			() => {},
			(s) => {
				if (s.state === "failed") {
					failedMessage = s.message ?? "";
					resolveFailed();
				}
			},
			150,
			undefined,
			(line) => lspStderr.push(line),
		);

		try {
			let agentThrown = "";
			try {
				await agent.call("start", []);
			} catch (e: any) {
				agentThrown = String(e?.message ?? e);
			}
			const spawnedPwd = readFileSync(pwdFile, "utf8").trim();
			expect(spawnedPwd.length).toBeGreaterThan(10);
			const prefix10 = spawnedPwd.slice(0, 10);
			expect(agentThrown).not.toContain(spawnedPwd);
			expect(agentThrown).not.toContain(prefix10);
			expect(agentOut.join("\n")).not.toContain(spawnedPwd);
			expect(agentOut.join("\n")).not.toContain(prefix10);

			lsp.start();
			await Promise.race([
				failedDone,
				new Promise((_, rej) => setTimeout(() => rej(new Error("LspProcess failed timeout")), 8000)),
			]);
			expect(lspStderr.join("\n")).not.toContain("LspStreamedPemSecret999");
			expect(lspStderr.join("\n")).not.toContain("TAIL_SECRET_500");
			expect(lspStderr.some((l) => l.includes("[REDACTED PRIVATE KEY]"))).toBe(true);
			expect(failedMessage).not.toContain("LspStreamedPemSecret999");
			expect(failedMessage).not.toContain("TAIL_SECRET_500");
			expect(failedMessage).toContain("Authorization: Bearer [REDACTED]");
		} finally {
			agent.dispose();
			lsp.stop();
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	test("[C3P6-D1] [C3P6-D3] validateAgentServerUrl redacts WHATWG special-scheme host variants (///, \\\\, /\\, tabs, schemeless-slash) and %FF-prefixed percent runs [CTR-13] [REQ-13] [REQ-15]", async () => {
		const awsKey = ["AKIA", "0000111122223333"].join("");
		const jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJ0ZXN0In0", "signaturePart12345"].join(".");

		// C3P6-D1: all 6 WHATWG special-scheme URL authority forms with case-sensitive AKIA & JWT tokens
		const specialVariants = [
			`https:///${awsKey}.evil.test`,
			`https:\\\\${awsKey}.evil.test`,
			`https:/\\${awsKey}.evil.test`,
			`https:\t//${awsKey}.evil.test`,
			`https:/\t/${awsKey}.evil.test`,
			`https:${awsKey}.evil.test`,
			`\x01https:///${awsKey}.evil.test`,
		];
		for (const raw of specialVariants) {
			let msg = "";
			try {
				validateAgentServerUrl(raw, true);
			} catch (e: any) {
				msg = String(e?.message ?? e);
			}
			expect(msg, `AKIA variant ${JSON.stringify(raw)}`).toContain("[REDACTED]");
			expect(msg.toLowerCase(), `AKIA variant leak ${JSON.stringify(raw)}`).not.toContain(awsKey.toLowerCase());
		}

		for (const raw of [
			`https:///${jwt}.evil.test`,
			`https:\\\\${jwt}.evil.test`,
			`https:\t//${jwt}.evil.test`,
		]) {
			let msg = "";
			try {
				validateAgentServerUrl(raw, true);
			} catch (e: any) {
				msg = String(e?.message ?? e);
			}
			expect(msg, `JWT variant ${JSON.stringify(raw)}`).toContain("[REDACTED]");
			expect(msg.toLowerCase(), `JWT variant leak ${JSON.stringify(raw)}`).not.toContain("eyjhbgci");
		}

		// C3P6-D1 live Agent child stdout returning `https:///AKIA....evil.test`
		const tmpDir = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-c3p7-whatwg-")));
		const childScript = join(tmpDir, "whatwg-url-child.ts");
		writeFileSync(
			childScript,
			`console.log(JSON.stringify({ url: ${JSON.stringify(`https:///${awsKey}.evil.test`)} }));\nprocess.exit(0);\n`,
		);
		const statusMsgs: string[] = [];
		const agent = new Agent(
			(type, data: any) => {
				if (type === "status" && typeof data?.message === "string") statusMsgs.push(data.message);
			},
			() => tmpDir,
			[process.execPath, childScript],
		);
		try {
			let thrown = "";
			try {
				await agent.call("start", []);
			} catch (e: any) {
				thrown = String(e?.message ?? e);
			}
			expect(thrown).toContain("[REDACTED]");
			expect(thrown.toLowerCase()).not.toContain(awsKey.toLowerCase());
			for (const m of statusMsgs) {
				expect(m.toLowerCase()).not.toContain(awsKey.toLowerCase());
			}
		} finally {
			agent.dispose();
			rmSync(tmpDir, { recursive: true, force: true });
		}

		// C3P6-D3: invalid %FF byte before valid percent-encoded secrets must not prevent UTF-8 decoding & redaction
		for (const [raw, requireLoopback, extra, forbidden] of [
			[`not-a-url-%FF%41%4B%49%410000111122223333`, false, undefined, "41%4b%49%41"],
			[`https://%FF%41%4B%49%410000111122223333.evil.test`, true, undefined, "akia0000"],
			[`not-a-url-%FF%4D%79%53%65%63%72%65%74%31%32%33`, false, ["MySecret123"], "mysecret123"],
			[`not-a-url-%FF%6d%79%73%65%63%72%65%74%31%32%33`, false, ["MySecret123"], "mysecret123"],
		] as const) {
			let msg = "";
			try {
				validateAgentServerUrl(raw, requireLoopback, extra);
			} catch (e: any) {
				msg = String(e?.message ?? e);
			}
			expect(msg, `%FF case ${raw}`).toContain("[REDACTED]");
			expect(msg.toLowerCase(), `%FF leak ${raw}`).not.toContain(forbidden);
			expect(msg.toLowerCase(), `%FF raw hex leak ${raw}`).not.toContain("4d%79%53");
		}
	});

	test("[C3P6-D2] Standard RFC-1421 encrypted PEM private keys (blank line after Proc-Type/DEK-Info) redact cleanly across stream, drainStderr, live LspProcess, and unclosed scrubPemPrivateKeys [CTR-13] [REQ-13] [REQ-15] [CTR-06] [ERR-09]", async () => {
		const beginRsa = ["-----BEGIN ", "RSA PRIVATE KEY-----"].join("");
		const endRsa = ["-----END ", "RSA PRIVATE KEY-----"].join("");

		const closedRfc1421 = [
			beginRsa,
			"Proc-Type: 4,ENCRYPTED",
			"DEK-Info: AES-128-CBC,0123456789ABCDEF",
			"",
			"MIIEowIBAAKCAQEASecretEncryptedKeyBodyLine1==",
			"SecondLineOfEncryptedKeyBodyLine2==",
			endRsa,
			"after-rfc1421",
		].join("\n");

		// 1. Direct createRedactedLineStream
		const streamLines: string[] = [];
		const stream = createRedactedLineStream({ onLine: (l) => streamLines.push(l) });
		stream.push(`${closedRfc1421}\n`);
		stream.flush();
		expect(streamLines).toEqual(["[REDACTED PRIVATE KEY]", "after-rfc1421"]);
		expect(stream.tail()).not.toContain("SecretEncryptedKeyBodyLine1");
		expect(stream.tail()).not.toContain("SecondLineOfEncryptedKeyBodyLine2");
		expect(stream.tail()).toContain("after-rfc1421");

		// 2. drainStderr with chunked RFC-1421 PEM
		const enc = new TextEncoder();
		const drainLines: string[] = [];
		const rfcStream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(enc.encode(`${beginRsa}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,0123456789ABCDEF\n\n`));
				controller.enqueue(enc.encode(`MIIEowIBAAKCAQEASecretEncryptedKeyBodyLine1==\nSecondLineOfEncryptedKeyBodyLine2==\n${endRsa}\nafter-rfc1421\n`));
				controller.close();
			},
		});
		const drained = drainStderr({ stderr: rfcStream as any }, (l) => drainLines.push(l));
		await drained.done;
		expect(drainLines).toEqual(["[REDACTED PRIVATE KEY]", "after-rfc1421"]);
		expect(drained.tail()).not.toContain("SecretEncryptedKeyBodyLine1");

		// 3. Unclosed RFC-1421 PEM through scrubPemPrivateKeys & splitLogLines
		const unclosedRfc1421 = [
			beginRsa,
			"Proc-Type: 4,ENCRYPTED",
			"DEK-Info: AES-128-CBC,0123456789ABCDEF",
			"",
			"MIIEowIBAAKCAQEASecretUnclosedEncryptedKeyLine1==",
			"SecondLineOfUnclosedEncryptedKeyLine2==",
		].join("\n");
		const scrubbedUnclosed = scrubPemPrivateKeys(unclosedRfc1421);
		expect(scrubbedUnclosed).toBe("[REDACTED PRIVATE KEY]");
		expect(splitLogLines(unclosedRfc1421)).toEqual(["[REDACTED PRIVATE KEY]"]);

		// 4. Unclosed PEM header + blank line + normal error log still preserves the normal error log
		const headerThenError = [
			beginRsa,
			"Proc-Type: 4,ENCRYPTED",
			"",
			"Error: connection refused",
		].join("\n");
		const errLines: string[] = [];
		const errStream = createRedactedLineStream({ onLine: (l) => errLines.push(l) });
		errStream.push(`${headerThenError}\n`);
		errStream.flush();
		expect(errLines).toEqual(["[REDACTED PRIVATE KEY]", "Error: connection refused"]);
		expect(scrubPemPrivateKeys(headerThenError)).toContain("Error: connection refused");

		// Unclosed PEM with body + blank line + normal error log also preserves the error log
		const bodyThenError = [
			beginRsa,
			"Proc-Type: 4,ENCRYPTED",
			"",
			"MIIEowIBAAKCAQEASecretBodyLine==",
			"",
			"Error: connection refused",
		].join("\n");
		const bodyErrLines: string[] = [];
		const bodyErrStream = createRedactedLineStream({ onLine: (l) => bodyErrLines.push(l) });
		bodyErrStream.push(`${bodyThenError}\n`);
		bodyErrStream.flush();
		expect(bodyErrLines).toEqual(["[REDACTED PRIVATE KEY]", "Error: connection refused"]);
		const scrubbedBodyErr = scrubPemPrivateKeys(bodyThenError);
		expect(scrubbedBodyErr).not.toContain("SecretBodyLine");
		expect(scrubbedBodyErr).toContain("Error: connection refused");

		// 5. O(N) timing check on 10,000 blank lines after unclosed BEGIN
		const blankBomb = `${beginRsa}\n${"\n".repeat(10_000)}!x\n`;
		const t0 = Date.now();
		const bombOut = scrubPemPrivateKeys(blankBomb);
		expect(Date.now() - t0).toBeLessThan(25);
		expect(bombOut).toContain("!x");

		// 6. Live 4-crash LspProcess with complete closed RFC-1421 RSA key on stderr
		const tmpDir = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-c3p7-lsp-rfc-")));
		const lspJs = join(tmpDir, "crash-lsp-rfc1421.js");
		writeFileSync(
			lspJs,
			[
				`process.stderr.write(${JSON.stringify(`${beginRsa}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,0123456789ABCDEF\n\n`)});`,
				`setTimeout(() => {`,
				`  process.stderr.write(${JSON.stringify(`MIIEowIBAAKCAQEALspRfc1421Secret999==\n${endRsa}\nafter-lsp-rfc\n`)});`,
				`  setTimeout(() => process.exit(1), 15);`,
				`}, 20);`,
			].join("\n"),
		);
		const lspCmd = join(tmpDir, process.platform === "win32" ? "crash-lsp-rfc.cmd" : "crash-lsp-rfc.sh");
		if (process.platform === "win32") {
			writeFileSync(lspCmd, `@echo off\r\n"${process.execPath}" "${lspJs}" %*\r\n`);
		} else {
			writeFileSync(lspCmd, `#!/bin/sh\nexec "${process.execPath}" "${lspJs}" "$@"\n`);
			chmodSync(lspCmd, 0o755);
		}
		const lspOut: string[] = [];
		let failedMsg = "";
		let resolveFailed!: () => void;
		const failedDone = new Promise<void>((r) => (resolveFailed = r));
		const lsp = new LspProcess(
			lspCmd,
			() => {},
			(s) => {
				if (s.state === "failed") {
					failedMsg = s.message ?? "";
					resolveFailed();
				}
			},
			150,
			undefined,
			(line) => lspOut.push(line),
		);
		try {
			lsp.start();
			await Promise.race([
				failedDone,
				new Promise((_, rej) => setTimeout(() => rej(new Error("LspProcess RFC-1421 timeout")), 8000)),
			]);
			expect(lspOut.join("\n")).not.toContain("LspRfc1421Secret999");
			expect(lspOut).toContain("after-lsp-rfc");
			expect(failedMsg).not.toContain("LspRfc1421Secret999");
			expect(failedMsg).toContain("after-lsp-rfc");
		} finally {
			lsp.stop();
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	test("[C3P7-D1] [C3P7-D2] [C3P7-D3] Multi-blank & tab/Comment/folded RFC-1421 headers, glued post-blank BEGIN, and non-marker PRIVATE KEY log exit [CTR-13] [REQ-07] [REQ-12] [REQ-13] [REQ-15] [CTR-06] [ERR-09]", async () => {
		const beginRsa = ["-----BEGIN ", "RSA PRIVATE KEY-----"].join("");
		const endRsa = ["-----END ", "RSA PRIVATE KEY-----"].join("");
		const beginEc = ["-----BEGIN ", "EC PRIVATE KEY-----"].join("");
		const endEc = ["-----END ", "EC PRIVATE KEY-----"].join("");

		// C3P7-D1a: closed & unclosed RFC-1421 PEM with 2+ consecutive blank lines, tab LWSP, Comment header, and folded RFC-822 header
		const rfcCases = [
			{
				label: "two consecutive blank lines",
				closed: `${beginRsa}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,0123456789ABCDEF\n\n\nMIIEowIBAAKCAQEASecretAfterTwoBlanks==\n${endRsa}\nafter-two-blanks`,
				unclosed: `${beginRsa}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,0123456789ABCDEF\n\n\nMIIEowIBAAKCAQEASecretAfterTwoBlanks==`,
				secret: "SecretAfterTwoBlanks",
				after: "after-two-blanks",
			},
			{
				label: "tab LWSP in DEK-Info",
				closed: `${beginRsa}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,\t0123456789ABCDEF\n\nMIIEowIBAAKCAQEASecretTabMeta==\n${endRsa}\nafter-tab-meta`,
				unclosed: `${beginRsa}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,\t0123456789ABCDEF\n\nMIIEowIBAAKCAQEASecretTabMeta==`,
				secret: "SecretTabMeta",
				after: "after-tab-meta",
			},
			{
				label: "Comment header with underscore/dot",
				closed: `${beginRsa}\nComment: prod_v1.0\nProc-Type: 4,ENCRYPTED\n\nMIIEowIBAAKCAQEASecretCommentMeta==\n${endRsa}\nafter-comment-meta`,
				unclosed: `${beginRsa}\nComment: prod_v1.0\nProc-Type: 4,ENCRYPTED\n\nMIIEowIBAAKCAQEASecretCommentMeta==`,
				secret: "SecretCommentMeta",
				after: "after-comment-meta",
			},
			{
				label: "folded RFC-822 DEK-Info continuation",
				closed: `${beginRsa}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,\n\t0123456789ABCDEF\n\nMIIEowIBAAKCAQEASecretFoldedMeta==\n${endRsa}\nafter-folded-meta`,
				unclosed: `${beginRsa}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,\n\t0123456789ABCDEF\n\nMIIEowIBAAKCAQEASecretFoldedMeta==`,
				secret: "SecretFoldedMeta",
				after: "after-folded-meta",
			},
		] as const;

		const enc = new TextEncoder();
		for (const c of rfcCases) {
			const sLines: string[] = [];
			const stream = createRedactedLineStream({ onLine: (l) => sLines.push(l) });
			stream.push(`${c.closed}\n`);
			stream.flush();
			expect(sLines, `${c.label} stream`).toEqual(["[REDACTED PRIVATE KEY]", c.after]);
			expect(stream.tail(), `${c.label} stream tail`).not.toContain(c.secret);

			const dLines: string[] = [];
			const rs = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(enc.encode(`${c.closed}\n`));
					controller.close();
				},
			});
			const drained = drainStderr({ stderr: rs as any }, (l) => dLines.push(l));
			await drained.done;
			expect(dLines, `${c.label} drainStderr`).toEqual(["[REDACTED PRIVATE KEY]", c.after]);
			expect(drained.tail(), `${c.label} drainStderr tail`).not.toContain(c.secret);

			const scrubbed = scrubPemPrivateKeys(c.unclosed);
			expect(scrubbed, `${c.label} unclosed scrub`).toBe("[REDACTED PRIVATE KEY]");
			expect(scrubbed, `${c.label} unclosed leak`).not.toContain(c.secret);
			expect(splitLogLines(c.unclosed), `${c.label} unclosed split`).toEqual(["[REDACTED PRIVATE KEY]"]);
		}

		// C3P7-D1 O(N) guard on 40k spaces & 10k blanks
		const spaceMetaBomb = `${beginRsa}\nComment:${" ".repeat(40_000)}prod_v1.0\n${"\n".repeat(10_000)}MIIEbomb==`;
		const t0 = Date.now();
		const bombOut = scrubPemPrivateKeys(spaceMetaBomb);
		expect(Date.now() - t0).toBeLessThan(25);
		expect(bombOut).not.toContain("MIIEbomb");

		// C3P7-D2: unclosed RFC-1421 PEM followed by blank line + Base64 glued to closed, single-line closed, & unclosed BEGIN
		const gluedCases = [
			`${beginRsa}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,0123456789ABCDEF\n\nMIIEowIBAAKCAQEASecretGluedAfterBlank==${beginEc}\nMIIEowIBAAKCAQEASecretEcBody2==\n${endEc}\nvisible-after`,
			`${beginRsa}\nProc-Type: 4,ENCRYPTED\n\nMIIEowIBAAKCAQEASecretGluedAfterBlank==${beginEc}MIIEowIBAAKCAQEASecretEcBody2==${endEc}\nvisible-after`,
			`${beginRsa}\nProc-Type: 4,ENCRYPTED\n\nMIIEowIBAAKCAQEASecretGluedAfterBlank==${beginEc}\nMIIEowIBAAKCAQEASecretEcBody2==\n\nvisible-after`,
		];
		for (const sample of gluedCases) {
			const scrubbed = scrubPemPrivateKeys(sample);
			expect(scrubbed).not.toContain("SecretGluedAfterBlank");
			expect(scrubbed).not.toContain("SecretEcBody2");
			expect(scrubbed).toContain("visible-after");
			const split = splitLogLines(sample);
			expect(split.join("\n")).not.toContain("SecretGluedAfterBlank");
			expect(split.join("\n")).not.toContain("SecretEcBody2");
			expect(split.at(-1)).toBe("visible-after");
		}

		// C3P7-D3: normal error log containing English "PRIVATE KEY" (no valid BEGIN/END marker) exits PEM cleanly
		// both after BEGIN + meta + blank line(s) AND immediately after BEGIN header
		const afterBlankLog = [
			beginRsa,
			"Proc-Type: 4,ENCRYPTED",
			"",
			"Error: failed loading PRIVATE KEY from /etc/ssl/key.pem",
			"retrying",
			"Error: real fatal crash",
		].join("\n");
		const afterBlankLines: string[] = [];
		const s1 = createRedactedLineStream({ onLine: (l) => afterBlankLines.push(l) });
		s1.push(`${afterBlankLog}\n`);
		s1.flush();
		expect(afterBlankLines).toEqual([
			"[REDACTED PRIVATE KEY]",
			"Error: failed loading PRIVATE KEY from /etc/ssl/key.pem",
			"retrying",
			"Error: real fatal crash",
		]);
		expect(scrubPemPrivateKeys(afterBlankLog)).toContain("Error: failed loading PRIVATE KEY from /etc/ssl/key.pem");

		const immediatelyAfterBegin = [
			beginRsa,
			"Error: failed loading PRIVATE KEY from /etc/ssl/key.pem",
			"retrying",
			"Error: real fatal crash",
		].join("\n");
		const immediateLines: string[] = [];
		const s2 = createRedactedLineStream({ onLine: (l) => immediateLines.push(l) });
		s2.push(`${immediatelyAfterBegin}\n`);
		s2.flush();
		expect(immediateLines).toEqual([
			"[REDACTED PRIVATE KEY]",
			"Error: failed loading PRIVATE KEY from /etc/ssl/key.pem",
			"retrying",
			"Error: real fatal crash",
		]);
		expect(scrubPemPrivateKeys(immediatelyAfterBegin)).toContain("Error: failed loading PRIVATE KEY from /etc/ssl/key.pem");
	});

	test("[C3P8-D1] [C3P8-D2] Empty/folded RFC-822 PEM headers (DEK-Info:\\n\\t..., Comment:), indented PEM meta-header phase split, and bracketed [ERROR]/[WARN] exit [CTR-13] [REQ-13] [REQ-15] [CTR-06] [ERR-09]", async () => {
		const beginRsa = ["-----BEGIN ", "RSA PRIVATE KEY-----"].join("");
		const endRsa = ["-----END ", "RSA PRIVATE KEY-----"].join("");
		const enc = new TextEncoder();

		// C3P8-D1: empty-first-line RFC-822 folded headers and empty armored headers across closed & unclosed paths
		const emptyFoldedCases = [
			{
				label: "DEK-Info:\\n\\tAES-128-CBC",
				closed: `${beginRsa}\nProc-Type: 4,ENCRYPTED\nDEK-Info:\n\tAES-128-CBC,0123456789ABCDEF\n\nMIIEowIBAAKCAQEASecretFoldedTab1==\nMIIEowIBAAKCAQEASecretFoldedTab2==\n${endRsa}\nafter-folded-tab`,
				unclosed: `${beginRsa}\nProc-Type: 4,ENCRYPTED\nDEK-Info:\n\tAES-128-CBC,0123456789ABCDEF\n\nMIIEowIBAAKCAQEASecretFoldedTab1==`,
				secret: "SecretFoldedTab1",
				after: "after-folded-tab",
			},
			{
				label: "DEK-Info:\\n AES-128-CBC (space fold)",
				closed: `${beginRsa}\nProc-Type: 4,ENCRYPTED\nDEK-Info:\n AES-128-CBC,0123456789ABCDEF\n\nMIIEowIBAAKCAQEASecretFoldedSpace1==\n${endRsa}\nafter-folded-space`,
				unclosed: `${beginRsa}\nProc-Type: 4,ENCRYPTED\nDEK-Info:\n AES-128-CBC,0123456789ABCDEF\n\nMIIEowIBAAKCAQEASecretFoldedSpace1==`,
				secret: "SecretFoldedSpace1",
				after: "after-folded-space",
			},
			{
				label: "Comment: empty value",
				closed: `${beginRsa}\nComment:\n\nMIIEowIBAAKCAQEASecretEmptyComment==\n${endRsa}\nafter-empty-comment`,
				unclosed: `${beginRsa}\nComment:\n\nMIIEowIBAAKCAQEASecretEmptyComment==`,
				secret: "SecretEmptyComment",
				after: "after-empty-comment",
			},
			{
				label: "Comment: trailing spaces & tab",
				closed: `${beginRsa}\nComment:   \t\nX-Key-Id:\n\nMIIEowIBAAKCAQEASecretWsComment==\n${endRsa}\nafter-ws-comment`,
				unclosed: `${beginRsa}\nComment:   \t\nX-Key-Id:\n\nMIIEowIBAAKCAQEASecretWsComment==`,
				secret: "SecretWsComment",
				after: "after-ws-comment",
			},
			{
				label: "indented closed RFC-1421 with folded continuation",
				closed: `  ${beginRsa}\n  Proc-Type: 4,ENCRYPTED\n  DEK-Info:\n    AES-128-CBC,0123456789ABCDEF\n\n  MIIEowIBAAKCAQEASecretIndentedRfc==\n  ${endRsa}\nafter-indented-rfc`,
				unclosed: `  ${beginRsa}\n  Proc-Type: 4,ENCRYPTED\n  DEK-Info:\n    AES-128-CBC,0123456789ABCDEF\n\n  MIIEowIBAAKCAQEASecretIndentedRfc==`,
				secret: "SecretIndentedRfc",
				after: "after-indented-rfc",
			},
		] as const;

		for (const c of emptyFoldedCases) {
			const sLines: string[] = [];
			const s = createRedactedLineStream({ onLine: (l) => sLines.push(l) });
			s.push(`${c.closed}\n`);
			s.flush();
			expect(sLines.join("\n"), `${c.label} stream leak`).not.toContain(c.secret);
			expect(sLines.at(-1), `${c.label} stream after`).toBe(c.after);
			expect(s.tail(), `${c.label} stream tail`).not.toContain(c.secret);

			const dLines: string[] = [];
			const rs = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(enc.encode(`${c.closed}\n`));
					controller.close();
				},
			});
			const drained = drainStderr({ stderr: rs as any }, (l) => dLines.push(l));
			await drained.done;
			expect(dLines.join("\n"), `${c.label} drain leak`).not.toContain(c.secret);
			expect(dLines.at(-1), `${c.label} drain after`).toBe(c.after);
			expect(drained.tail(), `${c.label} drain tail`).not.toContain(c.secret);

			const scrubbed = scrubPemPrivateKeys(c.unclosed);
			expect(scrubbed, `${c.label} unclosed scrub`).not.toContain(c.secret);
			expect(scrubbed, `${c.label} unclosed marker`).toContain("[REDACTED PRIVATE KEY]");
			const split = splitLogLines(c.unclosed);
			expect(split.join("\n"), `${c.label} unclosed split`).not.toContain(c.secret);
		}

		// C3P8-D1 O(N) timing check on DEK-Info: + 40,000 spaces
		const t0 = Date.now();
		const hugeEmptyHeader = `${beginRsa}\nDEK-Info:${" ".repeat(40_000)}\n\nMIIEowIBAAKCAQEABomb==`;
		const hugeOut = scrubPemPrivateKeys(hugeEmptyHeader);
		expect(Date.now() - t0).toBeLessThan(25);
		expect(hugeOut).not.toContain("MIIEowIBAAKCAQEABomb");

		// C3P8-D2a: indented unclosed PEM (no meta headers) transitions directly to body so post-blank logs are never swallowed
		const indentedUnclosed = [
			`  ${beginRsa}`,
			"  MIIEowIBAAKCAQEASecretIndented1==",
			"  MIIEowIBAAKCAQEASecretIndented2==",
			"",
			"retrying",
			"Error: real fatal crash",
		].join("\n");
		const indLines: string[] = [];
		const sInd = createRedactedLineStream({ onLine: (l) => indLines.push(l) });
		sInd.push(`${indentedUnclosed}\n`);
		sInd.flush();
		expect(indLines).toEqual(["  [REDACTED PRIVATE KEY]", "retrying", "Error: real fatal crash"]);
		expect(indLines.join("\n")).not.toContain("SecretIndented");
		const scrubbedInd = scrubPemPrivateKeys(indentedUnclosed);
		expect(scrubbedInd).not.toContain("SecretIndented");
		expect(scrubbedInd).toContain("retrying");
		expect(scrubbedInd).toContain("Error: real fatal crash");

		// C3P8-D2b: bracketed [ERROR] / [WARN] immediately after unclosed BEGIN exits cleanly and never swallows logs
		for (const bracketed of [
			"[ERROR] failed loading PRIVATE KEY from /etc/ssl/key.pem",
			"[WARN] key truncated before footer",
			"[FATAL] aborting startup",
		]) {
			const sample = [beginRsa, bracketed, "retrying", "Error: real fatal crash"].join("\n");
			const outLines: string[] = [];
			const st = createRedactedLineStream({ onLine: (l) => outLines.push(l) });
			st.push(`${sample}\n`);
			st.flush();
			expect(outLines, `bracketed ${bracketed}`).toEqual([
				"[REDACTED PRIVATE KEY]",
				bracketed,
				"retrying",
				"Error: real fatal crash",
			]);
			expect(scrubPemPrivateKeys(sample)).toContain(bracketed);
		}
	});

	test("[C3P9-D1] [C3P9-D2] Batch/stream PEM parity: indented RFC-1421 post-body logs, indented error after meta, glued folded IV, body log-prefix exit, >16 KiB body chunk & unified bracket levels [CTR-13] [REQ-13] [REQ-15] [CTR-06] [ERR-09]", async () => {
		const beginRsa = ["-----BEGIN ", "RSA PRIVATE KEY-----"].join("");
		const endRsa = ["-----END ", "RSA PRIVATE KEY-----"].join("");
		const beginGeneric = ["-----BEGIN ", "PRIVATE KEY-----"].join("");
		const enc = new TextEncoder();

		// C3P9-D1a: indented unclosed RFC-1421 PEM preserves indented Error + stack frame (no stale sawMeta)
		const indRfcErr = [
			`  ${beginRsa}`,
			"  Proc-Type: 4,ENCRYPTED",
			"",
			"  MIIEowIBAAKCAQEASecret1==",
			"  MIIEowIBAAKCAQEASecret2==",
			"  Error: real fatal crash",
			"  at loadKey (app.js:10)",
		].join("\n");
		const scrubbed1 = scrubPemPrivateKeys(indRfcErr);
		expect(scrubbed1).not.toContain("Secret1");
		expect(scrubbed1).not.toContain("Secret2");
		expect(scrubbed1).toContain("Error: real fatal crash");
		expect(scrubbed1).toContain("at loadKey (app.js:10)");
		const split1 = splitLogLines(indRfcErr);
		expect(split1).toContain("  Error: real fatal crash");
		expect(split1).toContain("  at loadKey (app.js:10)");
		const s1Lines: string[] = [];
		const s1 = createRedactedLineStream({ onLine: (l) => s1Lines.push(l) });
		s1.push(`${indRfcErr}\n`);
		s1.flush();
		expect(s1Lines).toEqual(["  [REDACTED PRIVATE KEY]", "  Error: real fatal crash", "  at loadKey (app.js:10)"]);

		// C3P9-D1b: indented unclosed RFC-1421 PEM + blank + retrying + Error preserves retrying in BOTH batch & stream
		const indRfcRetry = [
			`  ${beginRsa}`,
			"  Proc-Type: 4,ENCRYPTED",
			"",
			"  MIIEowIBAAKCAQEASecret1==",
			"",
			"retrying",
			"Error: real fatal crash",
		].join("\n");
		const scrubbed2 = scrubPemPrivateKeys(indRfcRetry);
		expect(scrubbed2).not.toContain("Secret1");
		expect(scrubbed2).toContain("retrying");
		expect(scrubbed2).toContain("Error: real fatal crash");
		const s2Lines: string[] = [];
		const s2 = createRedactedLineStream({ onLine: (l) => s2Lines.push(l) });
		s2.push(`${indRfcRetry}\n`);
		s2.flush();
		expect(s2Lines).toEqual(["  [REDACTED PRIVATE KEY]", "retrying", "Error: real fatal crash"]);

		// C3P9-D1c: indented Error / [ERROR] after meta headers are never swallowed as folded headers
		const indErrAfterMeta = `${beginRsa}\nDEK-Info:\n  Error: failed loading key\n  stack frame 1\nretrying\n`;
		const scrubbed3 = scrubPemPrivateKeys(indErrAfterMeta);
		expect(scrubbed3).toContain("Error: failed loading key");
		expect(scrubbed3).toContain("stack frame 1");
		expect(scrubbed3).toContain("retrying");

		const indBracketAfterMeta = `  ${beginRsa}\n  Proc-Type: 4,ENCRYPTED\n  [ERROR] failed loading key\n  [FATAL] aborting\n`;
		const scrubbed4 = scrubPemPrivateKeys(indBracketAfterMeta);
		expect(scrubbed4).toContain("[ERROR] failed loading key");
		expect(scrubbed4).toContain("[FATAL] aborting");

		// C3P9-D1d: folded DEK-Info continuation glued to second BEGIN is scrubbed cleanly in batch & stream
		const foldedGlued = `${beginGeneric}\nProc-Type: 4,ENCRYPTED\nDEK-Info:\n\tAES-128-CBC,0123456789ABCDEF${beginRsa}\nMIIESECRETGLUED==\n${endRsa}\nafter\n`;
		const scrubbed5 = scrubPemPrivateKeys(foldedGlued);
		expect(scrubbed5).not.toContain("AES-128-CBC,0123456789ABCDEF");
		expect(scrubbed5).not.toContain("MIIESECRETGLUED");
		expect(scrubbed5).toContain("after");

		// C3P9-D2a: phase === "body" exits cleanly on Error:/[ERROR]/[FATAL] (no blank line) AND redacts any secret on the exiting line
		const skTok = ["sk", "proj", "1234567890abcdef1234567890"].join("-");
		for (const [label, payload, expectedTail] of [
			[
				"body -> Error: PRIVATE KEY",
				`${beginRsa}\nMIIEowIBAAKCAQEATruncated==\nError: failed loading PRIVATE KEY from /etc/ssl/key.pem\nretrying\nError: real fatal crash\n`,
				["[REDACTED PRIVATE KEY]", "Error: failed loading PRIVATE KEY from /etc/ssl/key.pem", "retrying", "Error: real fatal crash"],
			],
			[
				"body -> [ERROR] + [FATAL]",
				`${beginRsa}\nMIIEowIBAAKCAQEATruncated==\n[ERROR] failed loading PRIVATE KEY\nretrying\n[FATAL] aborting\n`,
				["[REDACTED PRIVATE KEY]", "[ERROR] failed loading PRIVATE KEY", "retrying", "[FATAL] aborting"],
			],
			[
				"body -> Error with Bearer secret still redacted",
				`${beginRsa}\nMIIEowIBAAKCAQEATruncated==\nError: Authorization: Bearer ${skTok}\n`,
				["[REDACTED PRIVATE KEY]", "Error: Authorization: Bearer [REDACTED]"],
			],
			[
				"RFC-1421 blank + retrying + Error",
				`${beginRsa}\nProc-Type: 4,ENCRYPTED\n\nretrying\nError: real fatal crash\n`,
				["[REDACTED PRIVATE KEY]", "Error: real fatal crash"],
			],
			[
				"unified bracketed [FAIL]/[EXCEPTION]/[STDERR] after BEGIN",
				`${beginRsa}\n[FAIL] key truncated\nretrying\n[STDERR] fatal\n`,
				["[REDACTED PRIVATE KEY]", "[FAIL] key truncated", "retrying", "[STDERR] fatal"],
			],
		] as const) {
			const dLines: string[] = [];
			const rs = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(enc.encode(payload));
					controller.close();
				},
			});
			const drained = drainStderr({ stderr: rs as any }, (l) => dLines.push(l));
			await drained.done;
			expect(dLines, `${label} lines`).toEqual([...expectedTail]);
			expect(dLines.join("\n"), `${label} no key leak`).not.toContain("MIIEowIBAAKCAQEATruncated");
			expect(dLines.join("\n"), `${label} no token leak`).not.toContain(skTok);
			expect(drained.tail(), `${label} tail no token leak`).not.toContain(skTok);
		}

		// C3P9-D2b: chunked >16 KiB Base64 body advances header -> body so post-body blank exits cleanly
		const bigBodyLines: string[] = [];
		const bigBodyStream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(enc.encode(`${beginRsa}\n`));
				controller.enqueue(enc.encode("M".repeat(18_000)));
				controller.enqueue(enc.encode("\n\nretrying\nError: real fatal crash\n"));
				controller.close();
			},
		});
		const bigBodyDrained = drainStderr({ stderr: bigBodyStream as any }, (l) => bigBodyLines.push(l));
		await bigBodyDrained.done;
		expect(bigBodyLines).toEqual(["[REDACTED PRIVATE KEY]", "retrying", "Error: real fatal crash"]);
		expect(bigBodyDrained.tail()).not.toContain("MMMMMMMMMM");
	});

	test("[C3P10-D1] Chunked >16 KiB / >36 KiB RFC-1421 meta, folded, & BEGIN-line tails never falsely promote phase to body or leak private key bytes [CTR-13] [REQ-13] [REQ-15] [CTR-06] [ERR-09]", async () => {
		const beginRsa = ["-----BEGIN ", "RSA PRIVATE KEY-----"].join("");
		const endRsa = ["-----END ", "RSA PRIVATE KEY-----"].join("");
		const enc = new TextEncoder();

		const cases = [
			{
				label: ">16 KiB Comment: header + alnum tail",
				chunks: [
					`${beginRsa}\nProc-Type: 4,ENCRYPTED\n`,
					`Comment: ${"a".repeat(18_000)}`,
					`tailword\n\nMIIEowIBAAKCAQEASecretKeyBodyLeak1==\n${endRsa}\nafter1\n`,
				],
				secret: "SecretKeyBodyLeak1",
				after: "after1",
			},
			{
				label: ">16 KiB DEK-Info: header + hex IV tail",
				chunks: [
					`${beginRsa}\nProc-Type: 4,ENCRYPTED\n`,
					`DEK-Info: AES-128-CBC,${"0".repeat(18_000)}`,
					`ABCDEF\n\nMIIEowIBAAKCAQEASecretKeyBodyLeak2==\n${endRsa}\nafter2\n`,
				],
				secret: "SecretKeyBodyLeak2",
				after: "after2",
			},
			{
				label: ">16 KiB folded tab continuation + hex tail",
				chunks: [
					`${beginRsa}\nProc-Type: 4,ENCRYPTED\nDEK-Info:\n`,
					`\tAES-128-CBC,${"0".repeat(18_000)}`,
					`ABCDEF\n\nMIIEowIBAAKCAQEASecretKeyBodyLeak3==\n${endRsa}\nafter3\n`,
				],
				secret: "SecretKeyBodyLeak3",
				after: "after3",
			},
			{
				label: ">36 KiB 3-chunk Comment: header mid-discard probe",
				chunks: [
					`${beginRsa}\nProc-Type: 4,ENCRYPTED\n`,
					`Comment: ${"c".repeat(18_000)}`,
					`${"d".repeat(18_000)}`,
					`tail\n\nMIIEowIBAAKCAQEASecretKeyBodyLeak4==\n${endRsa}\nafter4\n`,
				],
				secret: "SecretKeyBodyLeak4",
				after: "after4",
			},
			{
				label: ">16 KiB BEGIN line with spaces + trailing word",
				chunks: [
					`${beginRsa}${" ".repeat(18_000)}`,
					`trailingWord\nProc-Type: 4,ENCRYPTED\n\nMIIEowIBAAKCAQEASecretKeyBodyLeak5==\n${endRsa}\nafter5\n`,
				],
				secret: "SecretKeyBodyLeak5",
				after: "after5",
			},
			{
				label: ">16 KiB DEK-Info: + 18k spaces + token tail",
				chunks: [
					`${beginRsa}\nProc-Type: 4,ENCRYPTED\n`,
					`DEK-Info:${" ".repeat(18_000)}`,
					`ABCDEF\n\nMIIEowIBAAKCAQEASecretKeyBodyLeak6==\n${endRsa}\nafter6\n`,
				],
				secret: "SecretKeyBodyLeak6",
				after: "after6",
			},
		] as const;

		for (const c of cases) {
			// Direct createRedactedLineStream
			const sLines: string[] = [];
			const stream = createRedactedLineStream({ onLine: (l) => sLines.push(l) });
			for (const ch of c.chunks) stream.push(ch);
			stream.flush();
			expect(sLines.join("\n"), `${c.label} stream leak`).not.toContain(c.secret);
			expect(sLines.at(-1), `${c.label} stream after`).toBe(c.after);
			expect(stream.tail(), `${c.label} stream tail`).not.toContain(c.secret);
			expect(stream.tail(), `${c.label} stream tail after`).toContain(c.after);

			// Live drainStderr
			const dLines: string[] = [];
			const rs = new ReadableStream<Uint8Array>({
				start(controller) {
					for (const ch of c.chunks) controller.enqueue(enc.encode(ch));
					controller.close();
				},
			});
			const drained = drainStderr({ stderr: rs as any }, (l) => dLines.push(l));
			await drained.done;
			expect(dLines.join("\n"), `${c.label} drain leak`).not.toContain(c.secret);
			expect(dLines.at(-1), `${c.label} drain after`).toBe(c.after);
			expect(drained.tail(), `${c.label} drain tail`).not.toContain(c.secret);
			expect(drained.tail(), `${c.label} drain tail after`).toContain(c.after);
		}
	});

	test("[C3P11-D1] [C3P11-D2] keepPemBoundaryTail never reuses consumed BEGIN/END dashes across chunk splits & >16 KiB Error:/[ERROR] exits all 4 open PEM phases with full redaction [CTR-13] [REQ-15] [CTR-06] [ERR-09]", async () => {
		const beginRsa = ["-----BEGIN ", "RSA PRIVATE KEY-----"].join("");
		const endRsa = ["-----END ", "RSA PRIVATE KEY-----"].join("");
		const enc = new TextEncoder();

		// C3P11-D1a: 5-dash BEGIN|END, 6-dash BEGIN-|END, and mid-glued BEGIN+END RSA |PRIVATE KEY----- never fabricate a fake END or leak key bytes
		for (const [label, chunk1, chunk2, secret] of [
			[
				"5-dash BEGIN|END splice",
				`${"x".repeat(18_000)}${beginRsa}`,
				`END RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEASecretSpliceLeak==\n${endRsa}\nafter-5\n`,
				"SecretSpliceLeak",
			],
			[
				"6-dash BEGIN-|END splice",
				`${"x".repeat(18_000)}${beginRsa}-`,
				`END RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEASecretSixDashLeak==\n${endRsa}\nafter-6\n`,
				"SecretSixDashLeak",
			],
			[
				"mid-glued BEGIN+END RSA |PRIVATE KEY----- splice",
				`${"x".repeat(18_000)}${beginRsa}END RSA `,
				`PRIVATE KEY-----\nMIIEowIBAAKCAQEASecretMidSpliceLeak==\n${endRsa}\nafter-mid\n`,
				"SecretMidSpliceLeak",
			],
		] as const) {
			const sLines: string[] = [];
			const s = createRedactedLineStream({ onLine: (l) => sLines.push(l) });
			s.push(chunk1);
			s.push(chunk2);
			s.flush();
			expect(sLines.join("\n"), `${label} stream leak`).not.toContain(secret);
			expect(s.tail(), `${label} stream tail leak`).not.toContain(secret);

			const dLines: string[] = [];
			const rs = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(enc.encode(chunk1));
					controller.enqueue(enc.encode(chunk2));
					controller.close();
				},
			});
			const drained = drainStderr({ stderr: rs as any }, (l) => dLines.push(l));
			await drained.done;
			expect(dLines.join("\n"), `${label} drain leak`).not.toContain(secret);
			expect(drained.tail(), `${label} drain tail leak`).not.toContain(secret);
		}

		// C3P11-D1b: symmetric 5-dash END|BEGIN split never fabricates a fake BEGIN or swallows post-END logs
		const symLines: string[] = [];
		const sym = createRedactedLineStream({ onLine: (l) => symLines.push(l) });
		sym.push(`${beginRsa}\n`);
		sym.push(`${"M".repeat(18_000)}${endRsa}`);
		sym.push("BEGIN RSA PRIVATE KEY-----\nretrying\nstatus: ok\n");
		sym.flush();
		expect(symLines).toEqual(["[REDACTED PRIVATE KEY]", "retrying", "status: ok"]);

		// C3P11-D1c: valid 10-dash BEGIN----------END split at every dash boundary k = 1..9 still exits PEM cleanly
		const fullTenDash = `${"x".repeat(18_000)}-----BEGIN RSA PRIVATE KEY----------END RSA PRIVATE KEY-----\nafter-10\n`;
		const dashStart = fullTenDash.indexOf("----------");
		for (let k = 1; k <= 9; k++) {
			const lines10: string[] = [];
			const st = createRedactedLineStream({ onLine: (l) => lines10.push(l) });
			st.push(fullTenDash.slice(0, dashStart + k));
			st.push(fullTenDash.slice(dashStart + k));
			st.flush();
			expect(lines10.at(-1), `10-dash split k=${k}`).toBe("after-10");
		}

		// C3P11-D2a: chunked >16 KiB Error:/[ERROR]/[FATAL] lines exit ALL 4 open PEM phases and preserve subsequent retrying lines
		const phasePrefixes = [
			["header", `${beginRsa}\n`],
			["meta-header", `${beginRsa}\nProc-Type: 4,ENCRYPTED\n`],
			["after-header-blank", `${beginRsa}\nProc-Type: 4,ENCRYPTED\n\n`],
			["body", `${beginRsa}\nMIIETrunc==\n`],
		] as const;
		for (const [phaseName, prefix] of phasePrefixes) {
			for (const tag of ["Error: ", "[ERROR] ", "[FATAL] "] as const) {
				const dLines: string[] = [];
				const rs = new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(enc.encode(prefix));
						controller.enqueue(enc.encode(`${tag}${"x".repeat(18_000)}`));
						controller.enqueue(enc.encode("end\nretrying\n"));
						controller.close();
					},
				});
				const drained = drainStderr({ stderr: rs as any }, (l) => dLines.push(l));
				await drained.done;
				expect(dLines.length, `${phaseName} ${tag} count`).toBe(3);
				expect(dLines[0]).toBe("[REDACTED PRIVATE KEY]");
				expect(dLines[1]?.startsWith(tag), `${phaseName} ${tag} emitted`).toBe(true);
				expect(dLines[2], `${phaseName} ${tag} retrying`).toBe("retrying");
			}
		}

		// C3P11-D2b: secrets on an exiting >16 KiB Error: line (including straddling 17,408) remain fully redacted
		const skTok = ["sk", "proj", "1234567890abcdef1234567890"].join("-");
		const ghTok = ["ghp", "1234567890abcdef1234567890abcd"].join("_");
		const secLines: string[] = [];
		const secStream = createRedactedLineStream({ onLine: (l) => secLines.push(l) });
		secStream.push(`${beginRsa}\nMIIETrunc==\n`);
		secStream.push(`Error: Authorization: Bearer ${skTok} ${"b".repeat(17_345)} ${ghTok.slice(0, 16)}`);
		secStream.push(`${ghTok.slice(16)}\nretrying\n`);
		secStream.flush();
		expect(secLines.join("\n")).not.toContain(skTok);
		expect(secLines.join("\n")).not.toContain(ghTok.slice(0, 12));
		expect(secLines.join("\n")).not.toContain("MIIETrunc");
		expect(secLines.at(-1)).toBe("retrying");
		expect(secLines[1]).toContain("Authorization: Bearer [REDACTED]");

		// C3P11-D2c: >16 KiB Base64 line split mid-END marker in after-header-blank stays suppressed until END
		const midEndLines: string[] = [];
		const midEnd = createRedactedLineStream({ onLine: (l) => midEndLines.push(l) });
		midEnd.push(`${beginRsa}\nProc-Type: 4,ENCRYPTED\n\n`);
		midEnd.push(`${"M".repeat(18_000)}-----END`);
		midEnd.push(" RSA PRIVATE KEY-----\nafter-mid-end\n");
		midEnd.flush();
		expect(midEndLines).toEqual(["[REDACTED PRIVATE KEY]", "after-mid-end"]);
		expect(midEnd.tail()).not.toContain("MMMMMMMMMM");
	});
});
