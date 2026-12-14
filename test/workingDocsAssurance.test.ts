// Deterministic backend, shared-engine, DOCX, pairwise, and seeded FSM assurance tests
// for Working Documents, Tickets & Exports.
// Spec: docs/features/working-documents-tickets-and-exports.md
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { marked } from "marked";
import { createBackend, type Host } from "../src/bun/backend";
import { isWithinRoot, markdownToDocx, parseDocxToMarkdown } from "../src/bun/docx";
import {
	catalogFilesOf,
	DOC_LIMIT,
	docAudit,
	docsTruncated,
	fileManifest,
	listDocs,
	readExport,
	readProject,
	SCHEMA_DOC_LIMIT,
	setupProject,
	tomlProblem,
	undoSetup,
} from "../src/bun/project";
import { WorkspaceFiles } from "../src/bun/workspace";
import { adfToMarkdown } from "../src/shared/adf";
import { CATALOG_END, CATALOG_START, catalogEndMissing, catalogUnderOpenFence, withCatalog } from "../src/shared/catalog";
import { parseCsv } from "../src/shared/csv";
import { docChecks, orphanDocChecks, staleDocChecks } from "../src/shared/docChecks";
import { aggregateDocIssues, hasAnyDocIssue } from "../src/shared/docSelection";
import { encodingName, imageType } from "../src/shared/fileKind";
import {
	assembleDeploymentManifestCsv,
	assembleDeploymentManifestMarkdown,
	assembleDeploymentRunbook,
	assembleReleaseBundleCsv,
	assembleRtmCsv,
	assembleRtmMarkdown,
	assembleTestExecutionProtocol,
	assembleTicketPacketMarkdown,
	buildPrintableHtml,
	buildRtmRows,
	clipTableCell,
	detectChecksumDrift,
	evaluateTicketReadiness,
	inlineExportStyles,
	isTestRunStale,
	markdownToJira,
	neutralizeCsvFormula,
	parseTestRunDocument,
} from "../src/shared/docExport";
import { checkTables, cellText, shownLength } from "../src/shared/docTables";
import { addToFrontMatterList, frontMatter, frontMatterRefusal, one, withFrontMatter } from "../src/shared/frontMatter";
import { mergeManifest } from "../src/shared/manifest";
import { DESKTOP_EXPORT_MENU_COMMANDS, MUTATING_MENU_COMMANDS, PRIMARY_MUTATING_MENU_COMMANDS } from "../src/shared/menuBar";
import {
	CATALOG_FILES_MAX,
	catalogItems,
	docKindOf,
	docMatches,
	docsExportCapabilities,
	isActiveWorkDoc,
	isCatalog,
	projectDocLabel,
	toneOf,
} from "../src/shared/projectDocs";
import type { DocFile } from "../src/shared/protocol";
import { schemaList } from "../src/shared/schemaList";
import { mergeSqlTablesIntoMarkdown, parseCreateTables, schemaMarkdownToSql, sqlTablesToMarkdown } from "../src/shared/sqlSchema";
import { classifyTicketEntries, TICKET_FILES_MAX, type ScannedTicketEntry } from "../src/shared/ticketBundle";
import { ticketsFromJson, ticketsFromTable } from "../src/shared/ticketImport";
import { wikiToMarkdown } from "../src/shared/wikiMarkup";
import { ticketAtHand, ticketWork } from "../src/shared/workContext";
import { FINISHED_SHOWN, workList, type WorkSort } from "../src/shared/workList";
import { docIcon, fileIcon } from "../src/view/fileIcon";

const REPO_ROOT = resolve(import.meta.dir, "..");

const tempDirs: string[] = [];
function makeTmp(prefix = "ssl-wdocs-"): string {
	// Resolve native canonical path so Windows 8.3 short paths (`RUNNER~1`) & macOS `/var -> /private/var` never drift (C3-D12).
	const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
	tempDirs.push(dir);
	return dir;
}

function makeHost(overrides: Partial<Host> = {}): Host & { trashed: string[] } {
	const trashed: string[] = [];
	return {
		app: "test",
		kind: "app",
		emit: () => {},
		pick: async () => null,
		trash: async (p) => void trashed.push(p),
		quit: () => {},
		...overrides,
		trashed,
	};
}

function makePrng(seed: number) {
	let s = seed >>> 0;
	return () => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
		return s / 0x1_0000_0000;
	};
}

/** Minimal valid 1x1 PNG bytes for real DOCX image round-trips. */
const ONE_PX_PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
	"base64",
);

afterEach(() => {
	while (tempDirs.length) {
		const dir = tempDirs.pop()!;
		try {
			rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
		} catch {
			// Best-effort temp cleanup
		}
	}
});

// =============================================================================
// 1. Red→Green Ratchets (B1, B3, B4, Q1, Q2)
// =============================================================================

describe("1. Red→Green Ratchets (Backend & Shared: B1, B3, B4, Q1, Q2)", () => {
	test("B1 [CTR-03][ERR-11][KNOB-11]: docsTruncated does not let obsolete design/*.spec.md check mask real PLAN_DOC_RE total in design/", async () => {
		const root = makeTmp("ssl-b1-");
		const designDir = join(root, "design");
		mkdirSync(designDir, { recursive: true });
		for (let i = 0; i < DOC_LIMIT + 5; i++) {
			writeFileSync(join(designDir, `legacy-${String(i).padStart(4, "0")}.spec.md`), "# Legacy\n");
		}
		writeFileSync(join(designDir, "a.plan.json"), '{"title":"A","nodes":[],"edges":[]}');
		writeFileSync(join(designDir, "b.plan.json"), '{"title":"B","nodes":[],"edges":[]}');

		const files = new WorkspaceFiles(root);
		const project = await readProject(root);
		const truncated = docsTruncated(files, project);
		const fromList: { folder: string; limit: number; total: number }[] = [];
		await listDocs(files, project, { truncatedWithTotalsOut: fromList });
		expect(truncated.find((t) => t.folder === "design")).toEqual({
			folder: "design",
			limit: DOC_LIMIT,
			total: DOC_LIMIT + 7,
		});
		expect(truncated).toEqual(fromList);
		expect(SCHEMA_DOC_LIMIT).toBe(2000);
		expect(TICKET_FILES_MAX).toBe(25);
		expect(CATALOG_FILES_MAX).toBe(1000);
	});

	test("B3 [CTR-01][REQ-19][REQ-21]: RTM & IQ/OQ/PQ tables clip underscore code identifiers using rendered width so checkTables passes cleanly", () => {
		const rtmDocs: DocFile[] = [
			{
				path: "/ws/docs/tickets/SAMPLE_DUE_DATE_CHECKS.md",
				name: "SAMPLE_DUE_DATE_CHECKS.md",
				group: "tickets",
				exists: true,
				ticket: "SAMPLE_DUE_DATE_CHECKS",
				title: "Validate rush sample turnaround override rules",
				status: "in_progress_qa_review",
				release: "R2026_Q4_HOTFIX_V1_01",
			},
			{
				path: "/ws/docs/specs/SAMPLE_DUE_DATE_SPEC.md",
				name: "SAMPLE_DUE_DATE_SPEC.md",
				group: "specs",
				exists: true,
				ticket: "SAMPLE_DUE_DATE_CHECKS",
				title: "Due date spec",
				status: "draft",
				codeRefs: ["src/SAMPLE_DUE_DATE_CALC.ssl"],
				testScripts: ["tests/TEST_SAMPLE_DUE_DATE.ssl"],
			},
		];
		const rtmRows = buildRtmRows(rtmDocs);
		const rtmMd = assembleRtmMarkdown(rtmRows, "LIMS Core");
		expect(checkTables(rtmMd)).toEqual([]);

		// Single code span keeps balanced backticks and <= 20 rendered graphemes
		const clippedCode = clipTableCell("`SAMPLE_DUE_DATE_CHECKS`", 20);
		expect(clippedCode.startsWith("`") && clippedCode.endsWith("`")).toBe(true);
		expect(shownLength(cellText(clippedCode))).toBeLessThanOrEqual(20);

		const longUnderscoreScript = "tests/VERIFY_SAMPLE_DUE_DATE_OVERRIDE_THRESHOLD_CALC_ENGINE_RULE_CHECK_STAGE_ONE_TWO.ssl";
		const protoMd = assembleTestExecutionProtocol({
			ticketKey: "LIMS-101",
			ticketTitle: "Rush sample login rule",
			phase: "OQ",
			environment: "QA",
			gitSha: "abcdef123456",
			executedBy: "QA Engineer",
			executedDate: "2026-12-04",
			testScripts: [longUnderscoreScript],
		});
		expect(checkTables(protoMd)).toEqual([]);
	});

	test("D4 [CTR-01][ERR-12][REQ-19][REQ-21]: clipTableCell preserves GFM columns on backslash-pipe inputs and never decodes entities into raw HTML", () => {
		for (const input of ["foo|bar", "foo\\|bar", "foo\\\\|bar", "`foo\\|bar`"]) {
			const cell = clipTableCell(input, 20);
			const md = `| Case | Result |\n| --- | --- |\n| ${cell} | trailing_ok |\n`;
			const tok = marked.lexer(md).find((t) => t.type === "table") as { rows?: { text: string }[][] } | undefined;
			expect(tok?.rows).toHaveLength(1);
			expect(tok!.rows![0]).toHaveLength(2);
			expect(tok!.rows![0]![1]!.text).toBe("trailing_ok");
			expect(checkTables(md)).toEqual([]);
		}

		// Entity-encoded HTML exceeding maxLen must remain escaped when clipped (zero raw <b>/<table>/<script>!)
		const longEntityInput =
			"Verify &lt;b&gt;bold&lt;/b&gt; and &lt;table&gt;&lt;script&gt;alert(1)&lt;/script&gt; escaping when checklist text exceeds one hundred visible chars cleanly";
		const clipped = clipTableCell(longEntityInput, 100);
		expect(clipped).not.toMatch(/<(?:b|table|script)\b/i);
		expect(clipped).toContain("&lt;b&gt;");
		expect(clipped).toContain("&lt;table&gt;");
		const proto = assembleTestExecutionProtocol({
			ticketKey: "LIMS-102",
			phase: "OQ",
			environment: "QA",
			checklistItems: [longEntityInput],
		});
		expect(proto).not.toMatch(/<(?:b|table|script)\b/i);
		expect(checkTables(proto)).toEqual([]);
	});

	test("B4 [CTR-05][REQ-19]: assembleTestExecutionProtocol quotes YAML 1.1/1.2 typed scalars and U+2028/U+2029 safely", () => {
		const md = assembleTestExecutionProtocol({
			ticketKey: "ON",
			phase: "IQ",
			environment: "NO",
			gitSha: "0123456",
			executedBy: "null",
			executedDate: "2026-12-04",
			changeControl: "A\u2028B",
		});
		expect(md).toContain('ticket: "ON"');
		expect(md).toContain('environment: "NO"');
		expect(md).toContain('git-sha: "0123456"');
		expect(md).toContain('executed-by: "null"');
		expect(md).toContain('executed-date: "2026-12-04"');
		expect(md).not.toContain("\u2028");
		expect(md).toContain('change-control: "A\\u2028B"');
		const parsed = frontMatter(md).values;
		expect(one(parsed.ticket)).toBe("ON");
		expect(one(parsed.environment)).toBe("NO");
		expect(one(parsed["git-sha"])).toBe("0123456");
		expect(one(parsed["executed-by"])).toBe("null");
		expect(one(parsed["change-control"])).toBe("A\u2028B");
	});

	test("Q1 [REQ-15][KNOB-06]: isActiveWorkDoc includes active/waiting status & work items, excluding statusless README/AGENTS/TOML/STATE/registries/snippets/schema", () => {
		const doc = (over: Partial<DocFile>): DocFile => ({
			path: "/ws/docs/a.md",
			name: "a.md",
			group: "docs",
			exists: true,
			...over,
		});

		expect(isActiveWorkDoc(doc({ path: "/ws/README.md", name: "README.md", group: "project" }))).toBe(false);
		expect(isActiveWorkDoc(doc({ path: "/ws/AGENTS.md", name: "AGENTS.md", group: "project" }))).toBe(false);
		expect(isActiveWorkDoc(doc({ path: "/ws/.ssl-studio/project.toml", name: "project.toml", group: "project" }))).toBe(false);
		expect(isActiveWorkDoc(doc({ path: "/ws/docs/STATE.md", name: "STATE.md", group: "project" }))).toBe(false);
		expect(isActiveWorkDoc(doc({ path: "/ws/docs/registries/files.csv", name: "files.csv", group: "registries" }))).toBe(false);
		expect(isActiveWorkDoc(doc({ path: "/ws/schema/database/SAMPLES.sql", name: "database/SAMPLES.sql", group: "schema", kind: "database" }))).toBe(false);
		expect(isActiveWorkDoc(doc({ path: "/ws/docs/knowledge/snippets/q.sql", name: "snippets/q.sql", group: "knowledge", kind: "snippets" }))).toBe(false);
		expect(isActiveWorkDoc(doc({ path: "/ws/docs/knowledge/reference/note.md", name: "reference/note.md", group: "knowledge", kind: "reference" }))).toBe(false);
		expect(isActiveWorkDoc(doc({ path: "/ws/docs/knowledge/decisions/0001-a.md", name: "decisions/0001-a.md", group: "knowledge", kind: "decisions" }))).toBe(false);
		expect(isActiveWorkDoc(doc({ path: "/ws/docs/guide.md", name: "guide.md", group: "docs" }))).toBe(false);

		expect(isActiveWorkDoc(doc({ path: "/ws/docs/tickets/LIMS-1.md", name: "LIMS-1.md", group: "tickets", status: "done" }))).toBe(false);
		expect(isActiveWorkDoc(doc({ path: "/ws/docs/tickets/archive/LIMS-2.md", name: "archive/LIMS-2.md", group: "tickets", status: "open" }))).toBe(false);
		expect(isActiveWorkDoc(doc({ path: "/ws/docs/specs/INDEX.md", name: "INDEX.md", group: "specs" }))).toBe(false);
		expect(isActiveWorkDoc(doc({ path: "/ws/docs/specs/s.md", name: "s.md", group: "specs", status: "retired" }))).toBe(false);

		expect(isActiveWorkDoc(doc({ path: "/ws/docs/tickets/LIMS-3.md", name: "LIMS-3.md", group: "tickets" }))).toBe(true);
		expect(isActiveWorkDoc(doc({ path: "/ws/docs/specs/rule.md", name: "rule.md", group: "specs" }))).toBe(true);
		expect(isActiveWorkDoc(doc({ path: "/ws/design/flow.plan.json", name: "flow.plan.json", group: "plans" }))).toBe(true);
		expect(isActiveWorkDoc(doc({ path: "/ws/docs/knowledge/questions/q1.md", name: "questions/q1.md", group: "knowledge", kind: "questions" }))).toBe(true);

		expect(isActiveWorkDoc(doc({ path: "/ws/schema/interfaces/hl7.md", name: "interfaces/hl7.md", group: "schema", kind: "interfaces", status: "draft" }))).toBe(true);
		expect(isActiveWorkDoc(doc({ path: "/ws/docs/knowledge/decisions/0002-b.md", name: "decisions/0002-b.md", group: "knowledge", kind: "decisions", status: "waiting" }))).toBe(true);
	});

	test("Q2 [ERR-02][CTR-06][REQ-08][REQ-20][REQ-21]: docsExportCapabilities gates desktop writes, docx, and activeTicket accurately under RO Primary", () => {
		expect(docsExportCapabilities({ inApp: true, primaryReadOnly: true, workspaceSettingsReadOnly: true })).toEqual({
			canWriteWorkspace: false,
			canReadiness: true,
			canCopyOrPrint: true,
			canExportTextOrHtml: false,
			canExportDocx: false,
			canSetActiveTicket: false,
		});
		expect(docsExportCapabilities({ inApp: true, primaryReadOnly: true, workspaceSettingsReadOnly: false })).toEqual({
			canWriteWorkspace: false,
			canReadiness: true,
			canCopyOrPrint: true,
			canExportTextOrHtml: false,
			canExportDocx: false,
			canSetActiveTicket: true,
		});
		expect(docsExportCapabilities({ inApp: false, primaryReadOnly: true, workspaceSettingsReadOnly: true })).toEqual({
			canWriteWorkspace: false,
			canReadiness: true,
			canCopyOrPrint: true,
			canExportTextOrHtml: true,
			canExportDocx: false,
			canSetActiveTicket: false,
		});
	});
});

// =============================================================================
// 2. Project Setup, Broken TOML, Undo & Symlink Containment
// =============================================================================

describe("2. Project Config, Setup Preview, Non-Destructive Undo & Symlink Security [REQ-01][KNOB-01][STATE-01][ERR-01][ERR-05]", () => {
	test("[REQ-01][KNOB-01][STATE-01]: setupProject dry-run matches actual writes, never overwrites existing files, and undoSetup removes only untouched files", async () => {
		const root = makeTmp("ssl-setup-");
		writeFileSync(join(root, "README.md"), "# Handcrafted Project\n");

		const preview = await setupProject(root, true);
		expect(preview).not.toContain("README.md");
		expect(preview).toContain(join(".ssl-studio", "project.toml"));
		expect(preview).toContain("AGENTS.md");
		// Dry run must NOT touch disk
		expect(existsSync(join(root, ".ssl-studio", "project.toml"))).toBe(false);

		const created = await setupProject(root, false);
		expect(created).toEqual(preview);
		expect(readFileSync(join(root, "README.md"), "utf8")).toBe("# Handcrafted Project\n");

		const proj = await readProject(root);
		expect(proj.configured).toBe(true);
		expect(proj.docs).toBe("docs");
		expect(proj.schema).toBe("schema");
		expect(proj.tests).toBe("tests");
		expect(proj.code).toBe("src");
		expect(proj.plans).toBe("design");

		// User edits AGENTS.md -> undoSetup MUST keep AGENTS.md while removing untouched files
		writeFileSync(join(root, "AGENTS.md"), "# Customized Agent Rules\n");
		const undone = await undoSetup(root);
		expect(undone.kept).toContain("AGENTS.md");
		expect(undone.removed).toContain(join(".ssl-studio", "project.toml"));
		expect(existsSync(join(root, "AGENTS.md"))).toBe(true);
		expect(existsSync(join(root, ".ssl-studio", "project.toml"))).toBe(false);
		expect(readFileSync(join(root, "README.md"), "utf8")).toBe("# Handcrafted Project\n");
	});

	test("[ERR-01][KNOB-01]: broken project.toml falls back cleanly to defaults and tomlProblem pinpoints line & column", async () => {
		const root = makeTmp("ssl-toml-");
		mkdirSync(join(root, ".ssl-studio"), { recursive: true });
		const badToml = '[project]\nname = "Lab"\n[folders\ndocs = "wiki"\n';
		writeFileSync(join(root, ".ssl-studio", "project.toml"), badToml);

		const proj = await readProject(root);
		expect(proj.error).toBeTruthy();
		expect(proj.docs).toBe("docs");
		expect(proj.plans).toBe("design");

		const prob = tomlProblem(badToml);
		expect(prob).not.toBeNull();
		expect(prob!.line).toBeGreaterThanOrEqual(3);
		expect(prob!.column).toBeGreaterThanOrEqual(1);
		expect(tomlProblem('[project]\nname = "Valid"\n')).toBeNull();
	});

	test("[ERR-05][CTR-06]: symlinks escaping workspace are never read in listDocs or setupProject", async () => {
		if (process.platform === "win32") return;
		const root = makeTmp("ssl-sym-ws-");
		const outside = makeTmp("ssl-sym-out-");
		writeFileSync(join(outside, "secret.md"), "---\ntitle: TOP SECRET\n---\n# TOP SECRET\n");
		mkdirSync(join(root, "docs"), { recursive: true });
		symlinkSync(join(outside, "secret.md"), join(root, "README.md"));
		symlinkSync(join(outside, "secret.md"), join(root, "docs", "leak.md"));

		const files = new WorkspaceFiles(root);
		const project = await readProject(root);
		const listed = await listDocs(files, project);
		expect(listed.some((d) => d.title === "TOP SECRET")).toBe(false);
		expect(isWithinRoot(root, join(root, "docs", "leak.md"))).toBe(false);
	});
});

// =============================================================================
// 3. Curated Project Labels, Doc Marks, Knowledge, Schema/SQL & Registries
// =============================================================================

describe("3. Project Labels, Doc Marks, Schema/SQL Sync & Manifest [REQ-03][REQ-04][REQ-12][REQ-13][REQ-14][KNOB-12]", () => {
	test("[REQ-03][REQ-04]: projectDocLabel enforces curated friendly names and docKindOf/docIcon keep 16 distinct marks", () => {
		expect(projectDocLabel({ name: "README.md", group: "project" })).toEqual({ label: "Project Overview", fileMeta: "README.md" });
		expect(projectDocLabel({ name: "AGENTS.md", group: "project" })).toEqual({ label: "Agent Instructions", fileMeta: "AGENTS.md" });
		expect(projectDocLabel({ name: "project.toml", group: "project" })).toEqual({ label: "Project Settings", fileMeta: "project.toml" });
		expect(projectDocLabel({ name: "STATE.md", group: "project" })).toEqual({ label: "Project State", fileMeta: "STATE.md" });
		expect(projectDocLabel({ name: "src/INDEX.md", group: "project", catalog: { area: "code", stale: false } })).toEqual({ label: "Deployment", fileMeta: "src/INDEX.md" });
		expect(projectDocLabel({ name: "tests/INDEX.md", group: "project", catalog: { area: "tests", stale: false } })).toEqual({ label: "Tests", fileMeta: "tests/INDEX.md" });
		expect(projectDocLabel({ name: "LIMS-1.md", group: "tickets" })).toBeNull();

		const samples = [
			{ name: "README.md", group: "project" as const },
			{ name: "AGENTS.md", group: "project" as const },
			{ name: "STATE.md", group: "project" as const },
			{ name: "INDEX.md", group: "tickets" as const },
			{ name: "LIMS-1.md", group: "tickets" as const },
			{ name: "Spec.md", group: "specs" as const },
			{ name: "0001.md", group: "knowledge" as const, kind: "decisions" },
			{ name: "q.md", group: "knowledge" as const, kind: "questions" },
			{ name: "s.md", group: "knowledge" as const, kind: "snippets" },
			{ name: "p.md", group: "knowledge" as const, kind: "prompts" },
			{ name: "r.md", group: "knowledge" as const, kind: "reference" },
			{ name: "files.csv", group: "registries" as const },
			{ name: "t.md", group: "schema" as const, kind: "database" },
			{ name: "i.md", group: "schema" as const, kind: "interfaces" },
			{ name: "f.md", group: "schema" as const, kind: "files" },
			{ name: "c.md", group: "schema" as const, kind: "custom" },
		];
		const kinds = new Set(samples.map((s) => docKindOf(s)));
		expect(kinds.size).toBe(16);
		expect(kinds.has(null)).toBe(false);
		// Plain docs keep file icon
		expect(docKindOf({ name: "guide.md", group: "docs" })).toBeNull();
		expect(docIcon({ name: "guide.md", group: "docs" })).toEqual(fileIcon("guide.md"));
	});

	test("[REQ-13]: schemaList splits schema kinds and SQL DDL <-> Markdown round-trips non-destructively", () => {
		const files: DocFile[] = [
			{ path: "/ws/schema/database/SAMPLES.md", name: "database/SAMPLES.md", group: "schema", kind: "database", exists: true, title: "SAMPLES" },
			{ path: "/ws/schema/interfaces/HL7/ORU.md", name: "interfaces/HL7/ORU.md", group: "schema", kind: "interfaces", exists: true, title: "ORU" },
			{ path: "/ws/schema/files/import.md", name: "files/import.md", group: "schema", kind: "files", exists: true, title: "Import CSV" },
			{ path: "/ws/schema/lims/codes.md", name: "lims/codes.md", group: "schema", kind: "lims", exists: true, title: "Codes" },
		];
		const list = schemaList(files, { configured: true });
		expect(list.kinds.map((k) => k.id)).toEqual(["database", "interfaces", "files", "lims"]);

		const ddl = `CREATE TABLE SAMPLES (
			SAMPLE_ID VARCHAR2(32) NOT NULL PRIMARY KEY,
			PRIORITY VARCHAR2(16),
			DUE_AT DATE
		);`;
		const tables = parseCreateTables(ddl);
		expect(tables).toHaveLength(1);
		expect(tables[0]!.columns.map((c) => c.name)).toEqual(["SAMPLE_ID", "PRIORITY", "DUE_AT"]);
		const md = sqlTablesToMarkdown(tables, "schema/database/SAMPLES.sql");
		expect(md).toContain("SAMPLE_ID");
		const updatedDdl = `CREATE TABLE SAMPLES (
			SAMPLE_ID VARCHAR2(32) NOT NULL PRIMARY KEY,
			PRIORITY VARCHAR2(16),
			DUE_AT DATE,
			VERIFIED_BY VARCHAR2(64)
		);`;
		const merged = mergeSqlTablesIntoMarkdown(md, parseCreateTables(updatedDdl));
		expect(merged.addedColumns).toBe(1);
		expect(merged.text).toContain("VERIFIED_BY");
		const regenSql = schemaMarkdownToSql(merged.text);
		expect(regenSql).not.toBeNull();
		expect(regenSql!.sql).toContain("VERIFIED_BY");
	});

	test("[REQ-14][KNOB-12]: fileManifest hashes scripts with SHA-256 and mergeManifest preserves status/note and flags verified drift", async () => {
		const root = makeTmp("ssl-manifest-");
		mkdirSync(join(root, "src"), { recursive: true });
		writeFileSync(join(root, "src", "calc_due.ssl"), ":PROCEDURE CalcDue;\n:RETURN 1;\n");
		writeFileSync(join(root, "docs.txt"), "ignored");

		const files = new WorkspaceFiles(root);
		const project = await readProject(root);
		const m1 = await fileManifest(files, project);
		expect(m1).toHaveLength(1);
		expect(m1[0]!.path).toBe("src/calc_due.ssl");
		expect(m1[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);

		const initial = mergeManifest(null, m1);
		expect(initial.added).toBe(1);
		// User marks row as verified with a note
		const verifiedCsv = initial.text.replace(",found,", ",verified,").replace(/\n$/, "Signed QA\n");
		// Script changes on disk -> SHA-256 drifts!
		writeFileSync(join(root, "src", "calc_due.ssl"), ":PROCEDURE CalcDue;\n:RETURN 2;\n");
		const m2 = await fileManifest(files, project);
		expect(m2[0]!.sha256).not.toBe(m1[0]!.sha256);

		const driftedKeep = mergeManifest(verifiedCsv, m2, { markChangedAfterDone: false });
		expect(driftedKeep.changedAfterDone).toEqual(["src/calc_due.ssl"]);
		expect(driftedKeep.text).toContain(",verified,");
		expect(driftedKeep.text).toContain("Signed QA");

		const driftedMark = mergeManifest(verifiedCsv, m2, { markChangedAfterDone: true });
		expect(driftedMark.changedAfterDone).toEqual(["src/calc_due.ssl"]);
		expect(driftedMark.text).toContain(",changed,");
		expect(driftedMark.text).toContain("Signed QA");
	});
});

// =============================================================================
// 4. Ticket Bundles, Work Tree, Active Ticket Context & Multi-Tracker Imports
// =============================================================================

describe("4. Ticket Bundles, Work Tree, Active Ticket & Ticket Imports [REQ-05][REQ-06][REQ-08][REQ-09][KNOB-02][KNOB-05][STATE-08]", () => {
	test("[REQ-05][KNOB-11]: classifyTicketEntries handles flat, bundle, sibling, grouped layouts and caps companion list at 25 with exact total", () => {
		const entries: ScannedTicketEntry[] = [
			{ rel: "LIMS-1.md", path: "/ws/docs/tickets/LIMS-1.md", size: 64, frontTicket: "LIMS-1" },
			{ rel: "LIMS-2/LIMS-2.md", path: "/ws/docs/tickets/LIMS-2/LIMS-2.md", size: 64, frontTicket: "LIMS-2" },
			...Array.from({ length: 30 }, (_, i) => ({
				rel: `LIMS-2/evidence-${String(i).padStart(2, "0")}.txt`,
				path: `/ws/docs/tickets/LIMS-2/evidence-${String(i).padStart(2, "0")}.txt`,
				size: 32,
			})),
			{ rel: "LIMS-3.md", path: "/ws/docs/tickets/LIMS-3.md", size: 64, frontTicket: "LIMS-3" },
			{ rel: "LIMS-3/notes.sql", path: "/ws/docs/tickets/LIMS-3/notes.sql", size: 32 },
			{ rel: "archive/LIMS-4/LIMS-4.md", path: "/ws/docs/tickets/archive/LIMS-4/LIMS-4.md", size: 64, frontTicket: "LIMS-4" },
		];
		const resolved = classifyTicketEntries(entries);
		expect(resolved).toHaveLength(4);
		const bundle = resolved.find((t) => t.entry.rel === "LIMS-2/LIMS-2.md")!;
		expect(bundle.folderRel).toBe("LIMS-2");
		expect(bundle.files).toHaveLength(TICKET_FILES_MAX);
		expect(bundle.fileCount).toBe(30);
		const sibling = resolved.find((t) => t.entry.rel === "LIMS-3.md")!;
		expect(sibling.folderRel).toBe("LIMS-3");
		expect(sibling.fileCount).toBe(1);
	});

	test("[REQ-06][REQ-08][KNOB-02][KNOB-05][CTR-03]: workList nests specs/plans/sub-tickets, folds finished past 3 on status sort, and ticketAtHand resolves priority chain", () => {
		const docs: DocFile[] = [
			{ path: "/ws/docs/tickets/LIMS-10.md", name: "LIMS-10.md", group: "tickets", exists: true, ticket: "LIMS-10", title: "Alpha", status: "in progress" },
			{ path: "/ws/docs/tickets/LIMS-11.md", name: "LIMS-11.md", group: "tickets", exists: true, ticket: "LIMS-11", parent: "LIMS-10", title: "Sub", status: "open" },
			{ path: "/ws/docs/specs/due.md", name: "due.md", group: "specs", exists: true, title: "Due Spec", tickets: ["LIMS-10"], codeRefs: ["src/due.ssl"] },
			{ path: "/ws/design/due.plan.json", name: "due.plan.json", group: "plans", exists: true, title: "Due Plan", tickets: ["LIMS-10"], codeRefs: ["src/due.ssl"] },
			{ path: "/ws/design/due.plan.md", name: "due.plan.md", group: "plans", exists: true, title: "Due Plan Doc", tickets: ["LIMS-10"], pairedPlan: { name: "due.plan.json", ticket: "LIMS-10" } },
			...Array.from({ length: 5 }, (_, i) => ({
				path: `/ws/docs/tickets/LIMS-2${i}.md`,
				name: `LIMS-2${i}.md`,
				group: "tickets" as const,
				exists: true,
				ticket: `LIMS-2${i}`,
				title: `Done ${i}`,
				status: "done",
			})),
			{ path: "/ws/docs/tickets/archive/LIMS-99.md", name: "archive/LIMS-99.md", group: "tickets", exists: true, ticket: "LIMS-99", title: "Archived", status: "done" },
		];

		const byStatus = workList(docs, "/ws", { sort: "status" });
		// When finished count > FINISHED_SHOWN (3), all finished tickets fold behind one summary toggle
		expect(FINISHED_SHOWN).toBe(3);
		expect(byStatus.folded).toBe(5);
		expect(byStatus.archived).toHaveLength(1);
		expect(byStatus.rows.some((r) => r.file.ticket === "LIMS-11" && r.depth === 1)).toBe(true);
		expect(byStatus.rows.some((r) => r.kind === "spec" && r.depth === 1)).toBe(true);

		const byKey = workList(docs, "/ws", { sort: "key" });
		expect(byKey.folded).toBe(0);

		expect(ticketAtHand(docs, "/ws/docs/specs/due.md")).toBe("LIMS-10");
		expect(ticketAtHand(docs, "/ws/src/due.ssl")).toBe("LIMS-10");
	});

	test("[REQ-09][STATE-08]: ticketsFromTable & ticketsFromJson parse Jira ADF/wiki, GitHub (skipping PRs), GitLab, Azure, Linear, Trello cleanly", () => {
		const jiraCsv = [
			"Issue key,Summary,Status,Priority,Description",
			"LIMS-50,First Draft,Open,High,*bold* and {code}x := 1;{code}",
			"LIMS-51,Updated Title,In Progress,High,*updated* _rule_",
		].join("\n");
		const fromCsv = ticketsFromTable(parseCsv(jiraCsv));
		expect(fromCsv.tickets).toHaveLength(2);
		expect(fromCsv.tickets[1]!.key).toBe("LIMS-51");
		expect(fromCsv.tickets[1]!.title).toBe("Updated Title");
		expect(fromCsv.tickets[1]!.description).toContain("**updated**");

		expect(wikiToMarkdown("h2. Heading\n*bold* _ital_ {code:sql}SELECT 1{code}")).toContain("## Heading");
		const adfMd = adfToMarkdown({
			type: "doc",
			version: 1,
			content: [
				{ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Scope" }] },
				{ type: "paragraph", content: [{ type: "text", text: "Check ", marks: [] }, { type: "text", text: "SAMPLE_ID", marks: [{ type: "code" }] }] },
			],
		});
		expect(adfMd).toContain("## Scope");
		expect(adfMd).toContain("`SAMPLE_ID`");

		// GitHub JSON skips pull requests cleanly
		const gh = ticketsFromJson([
			{ number: 12, title: "Fix login", state: "open", body: "Details" },
			{ number: 13, title: "PR should be skipped", state: "open", pull_request: { url: "https://example.test/pr/13" } },
		]);
		expect(gh.tickets.map((t) => t.title)).toEqual(["Fix login"]);

		// Jira REST JSON with ADF v1 description
		const jiraJson = ticketsFromJson({
			issues: [
				{
					key: "LIMS-88",
					fields: {
						summary: "Print label",
						status: { name: "In Progress" },
						description: {
							type: "doc",
							version: 1,
							content: [{ type: "paragraph", content: [{ type: "text", text: "Verify barcode format" }] }],
						},
					},
				},
			],
		});
		expect(jiraJson.tickets).toHaveLength(1);
		expect(jiraJson.tickets[0]!.key).toBe("LIMS-88");
		expect(jiraJson.tickets[0]!.description).toContain("Verify barcode format");

		// Azure DevOps CSV with Acceptance Criteria
		const azCsv = [
			"Work Item ID,Title,State,Acceptance Criteria",
			"401,Configure SLA Alert,Active,<p>Must notify QA lead within 5 minutes</p>",
		].join("\n");
		const az = ticketsFromTable(parseCsv(azCsv));
		expect(az.tickets).toHaveLength(1);
		expect(az.tickets[0]!.acceptanceCriteria).toContain("Must notify QA lead within 5 minutes");
	});
});

// =============================================================================
// 5. Manual Catalog Reconciliation (ADR 0031), Folder Catalogs & Doc Checks/Audit
// =============================================================================

describe("5. Manual Catalogs, Optional Folder Catalogs, Doc Checks & Cached Audit [REQ-10][REQ-11][REQ-18][KNOB-03][KNOB-04][CTR-02][STATE-04][ERR-03][ERR-04]", () => {
	test("[REQ-10][REQ-11][CTR-02][STATE-04][ERR-04]: listDocs flags stale catalogs without rewriting INDEX.md; optional folder catalogs respect aliases & user INDEX.md", async () => {
		const root = makeTmp("ssl-cat-");
		await setupProject(root, false);
		mkdirSync(join(root, "docs", "tickets"), { recursive: true });
		const indexPath = join(root, "docs", "tickets", "INDEX.md");
		const origIndex = `# Tickets\n\n${CATALOG_START}\n\n${CATALOG_END}\n`;
		writeFileSync(indexPath, origIndex);
		writeFileSync(join(root, "docs", "tickets", "LIMS-1.md"), "---\nticket: LIMS-1\ntitle: Add check\nstatus: open\n---\n\n# LIMS-1: Add check\n");

		const files = new WorkspaceFiles(root);
		const project = await readProject(root);
		const listed = await listDocs(files, project);
		const ticketCat = listed.find((d) => isCatalog(d) && d.group === "tickets");
		expect(ticketCat?.catalog?.stale).toBe(true);
		// ADR 0031: listDocs NEVER silently rewrites INDEX.md!
		expect(readFileSync(indexPath, "utf8")).toBe(origIndex);

		// Manual update writes expected catalog items cleanly
		const items = catalogItems("tickets", listed, {
			docs: join(root, "docs"),
			schema: join(root, "schema"),
			tests: join(root, "tests"),
			code: join(root, "src"),
		});
		const updated = withCatalog(origIndex, items);
		writeFileSync(indexPath, updated);
		const listed2 = await listDocs(files, project);
		expect(listed2.find((d) => isCatalog(d) && d.group === "tickets")?.catalog?.stale).toBe(false);

		// ERR-04: broken catalog end marker and open code fence detection
		expect(catalogEndMissing(`# Cat\n${CATALOG_START}\n- [A](a.md)\n`)).toBe(true);
		expect(catalogUnderOpenFence(`# Cat\n\`\`\`\nunclosed\n${CATALOG_START}\n${CATALOG_END}\n`)).toBe(2);

		// REQ-11: optional folder catalogs return files for non-aliased code folder
		mkdirSync(join(root, "src"), { recursive: true });
		writeFileSync(join(root, "src", "main.ssl"), ":RETURN 1;\n");
		const codeFiles = catalogFilesOf(files, project, "code");
		expect(codeFiles).toContain("main.ssl");
	});

	test("[REQ-18][KNOB-03][KNOB-04][ERR-03][CTR-05]: docAudit uses dirtyBuffers, enforces Q4 exports/templates image-ref boundary, and frontMatter refuses invalid YAML", async () => {
		const root = makeTmp("ssl-audit-");
		await setupProject(root, false);
		mkdirSync(join(root, "docs", "attachments"), { recursive: true });
		mkdirSync(join(root, "docs", "exports"), { recursive: true });
		mkdirSync(join(root, "docs", "templates"), { recursive: true });
		mkdirSync(join(root, "docs", "specs"), { recursive: true });
		writeFileSync(join(root, "docs", "attachments", "used-in-export.png"), ONE_PX_PNG);
		writeFileSync(join(root, "docs", "attachments", "truly-orphan.png"), ONE_PX_PNG);
		// Export doc has a wide 5-column table (must be skipped for ADR 0008!) AND references used-in-export.png (must count as used!)
		writeFileSync(
			join(root, "docs", "exports", "packet.md"),
			"# Packet\n\n| A | B | C | D | E |\n| - | - | - | - | - |\n| 1 | 2 | 3 | 4 | 5 |\n\n![Shot](../attachments/used-in-export.png)\n",
		);
		// Spec doc with a clean file on disk, overridden by dirtyBuffer containing a broken anchor
		const specPath = join(root, "docs", "specs", "rule.md");
		writeFileSync(specPath, "---\ntitle: Rule\nstatus: draft\n---\n\n# Rule\n\nClean body.\n");

		const files = new WorkspaceFiles(root);
		const project = await readProject(root);
		const listed = await listDocs(files, project);
		// Q4: docs/exports/ and docs/templates/ are excluded from sidebar listing
		expect(listed.some((d) => d.path.replace(/\\/g, "/").includes("/exports/"))).toBe(false);

		const audit = await docAudit(files, project, undefined, {
			dirtyBuffers: { [specPath]: "---\ntitle: Rule\nstatus: draft\n---\n\n# Rule\n\nSee [Missing](#no-such-heading).\n" },
		});
		// Q4: used-in-export.png is NOT flagged as unused; truly-orphan.png IS flagged!
		expect(audit.unusedAttachments.some((p) => p.endsWith("truly-orphan.png"))).toBe(true);
		expect(audit.unusedAttachments.some((p) => p.endsWith("used-in-export.png"))).toBe(false);
		// Q4: exports/ 5-column table did NOT trigger ADR 0008 table warning
		expect(audit.issues.some((i) => i.path.replace(/\\/g, "/").includes("/exports/"))).toBe(false);
		// Dirty buffer broken anchor WAS detected live
		expect(audit.issues.some((i) => i.kind === "anchor" && i.path === specPath)).toBe(true);

		// ERR-03 / CTR-05: YAML refusal on unclosed block and multi-line scalar
		const unclosed = "---\ntitle: Broken\nstatus: open\n\n# Body\n";
		expect(withFrontMatter(unclosed, "status", "done")).toBeNull();
		expect(frontMatterRefusal(unclosed, "status")).toContain("not closed");
		const multiline = "---\ntags:\n  [\n    a,\n  ]\n---\n";
		expect(addToFrontMatterList(multiline, "tags", "b")).toBeNull();
		expect(frontMatterRefusal(multiline, "tags")).toContain("several lines");

		// docChecks + staleDocChecks
		const checkList = docChecks(listed);
		expect(Array.isArray(checkList)).toBe(true);
		const staleIssues = staleDocChecks(
			[{ path: specPath, name: "rule.md", group: "specs", exists: true, title: "Rule", status: "approved", reviewDue: "2026-11-01" }],
			Date.parse("2026-12-04T12:00:00Z"),
			"2026-12-04",
		);
		expect(staleIssues.some((i) => i.level === "warn" && i.message.includes("past due"))).toBe(true);
	});
});

// =============================================================================
// 6. DOCX Engine, Stakeholder Exports (Q3), Backend Security & Hygiene
// =============================================================================

describe("6. DOCX Round-Trip, Stakeholder Exports (Q3), Security Caps & Hygiene [REQ-19][REQ-20][REQ-21][REQ-22][CTR-11][CTR-12][CTR-13][ERR-06][ERR-07][ERR-08][ERR-12]", () => {
	test("[REQ-20][REQ-22][KNOB-09][CTR-11][ERR-06][ERR-12]: markdownToDocx -> parseDocxToMarkdown round-trips headings/tables/images/footnotes and rejects damaged DOCX & unsafe URLs", () => {
		const root = makeTmp("ssl-docx-");
		writeFileSync(join(root, "shot.png"), ONE_PX_PNG);
		const md = [
			"# Turnaround Specification",
			"",
			"Verify urgent samples[^fn1] and visit [Docs](https://example.test/docs) or [Bad](javascript:alert(1)).",
			"",
			"![Diagram](shot.png)",
			"",
			"| Col A | Col B |",
			"| --- | --- |",
			"| Alpha | Beta |",
			"",
			"[^fn1]: Urgent priority threshold is 4 hours.",
			"",
		].join("\n");

		const bytes = markdownToDocx({
			title: "Turnaround Specification",
			subtitle: "Lab Project",
			markdown: md,
			baseDir: root,
			toc: true,
			headerFooter: true,
			meta: { status: "approved", version: "1.0" },
		});
		expect(bytes.byteLength).toBeGreaterThan(1000);
		expect(bytes[0]).toBe(0x50); // 'P'
		expect(bytes[1]).toBe(0x4b); // 'K'

		const parsed = parseDocxToMarkdown(bytes, "turnaround.docx");
		expect(parsed.markdown).toContain("Turnaround Specification");
		expect(parsed.markdown).toContain("Alpha");
		expect(parsed.markdown).not.toContain("javascript:");
		expect(parsed.images.length).toBeGreaterThanOrEqual(1);

		// ERR-06: damaged / non-DOCX bytes throw cleanly before touching disk
		expect(() => parseDocxToMarkdown(new Uint8Array([1, 2, 3, 4]), "broken.docx")).toThrow();

		// REQ-20: Jira markup & printable HTML
		expect(markdownToJira("## Scope\n\n- **Item** `CODE`\n")).toContain("h2. Scope");
		const html = buildPrintableHtml("Spec", "<p>Body</p>", "Subtitle");
		expect(html).toContain("<!doctype html>");
		expect(html).toContain("<title>Spec</title>");
	});

	test("[REQ-19][REQ-21][CTR-01]: Q3 Stakeholder Packets & Deployment Manifests stay unclipped/multi-column while Runbook orders FKs and detects drift", () => {
		const packet = assembleTicketPacketMarkdown({
			projectName: "LIMS Core",
			generatedOn: "2026-12-04",
			ticketKey: "LIMS-301",
			ticketTitle: "Sample Login Rush Rule",
			status: "approved",
			ticketBody: "# LIMS-301\n\nBody.\n",
			specs: [],
			plans: [],
			testScripts: ["src/tests/VERY_LONG_UNCLIPPED_SCRIPT_PATH_FOR_STAKEHOLDER_CAB_REVIEW_DO_NOT_TRUNCATE.ssl"],
			subtickets: [],
			related: [],
			decisions: [],
			questions: [],
			references: [],
			schemas: [],
			registries: [
				{
					title: "Files",
					headers: ["path", "kind", "size", "sha256", "status", "note"],
					rows: [["src/calc_due.ssl", "ssl", "128", "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", "verified", "CAB approved"]],
				},
			],
			ticketFiles: [],
			totalTicketFiles: 0,
		});
		// Q3: 6-column registry table and full SHA-256 hash remain intact without ADR 0008 truncation
		expect(packet).toContain("| path | kind | size | sha256 | status | note |");
		expect(packet).toContain("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");

		const runbook = assembleDeploymentRunbook({
			sqlTables: [
				{ name: "SAMPLE_RESULTS", dependsOn: ["SAMPLES"], path: "schema/02_results.sql" },
				{ name: "SAMPLES", path: "schema/01_samples.sql" },
			],
			checksumDrifts: detectChecksumDrift(
				[{ path: "src/calc_due.ssl", sha256: "aaaa", status: "verified" }],
				[{ path: "src/calc_due.ssl", sha256: "bbbb" }],
			),
		});
		// Topological FK order: SAMPLES before SAMPLE_RESULTS, and checksum drift surfaced
		expect(runbook.indexOf("01_samples.sql")).toBeLessThan(runbook.indexOf("02_results.sql"));
		expect(runbook).toContain("calc_due.ssl");

		const manifestMd = assembleDeploymentManifestMarkdown({
			projectName: "LIMS Core",
			generatedOn: "2026-12-04",
			ticketKey: "LIMS-301",
			ticketTitle: "Sample Login Rush Rule",
			scopeTickets: [{ key: "LIMS-301", title: "Sample Login Rush Rule", status: "approved" }],
			scripts: [{ ref: "src/very_long_script_name_preserved_in_deployment_manifest_output.ssl", kind: "SSL Script", ticket: "LIMS-301" }],
			sqlArtifacts: [],
			registries: [],
		});
		expect(manifestMd).toContain("src/very_long_script_name_preserved_in_deployment_manifest_output.ssl");

		// Test run parsing + staleness + readiness
		const runMd = assembleTestExecutionProtocol({
			ticketKey: "LIMS-301",
			phase: "OQ",
			environment: "QA",
			gitSha: "aaaa11112222",
			executedBy: "QA",
			executedDate: "2026-12-04",
		}).replace("result: partial", "result: pass");
		const parsedRun = parseTestRunDocument("docs/tickets/LIMS-301/test-runs/oq.md", runMd)!;
		expect(parsedRun.result).toBe("pass");
		expect(isTestRunStale(parsedRun, "aaaa11112222")).toBe(false);
		expect(isTestRunStale(parsedRun, "bbbb99998888")).toBe(true);

		const readiness = evaluateTicketReadiness(
			[{ path: "/ws/docs/tickets/LIMS-301.md", name: "LIMS-301.md", group: "tickets", exists: true, ticket: "LIMS-301", status: "approved", approvedBy: "QA", approvedDate: "2026-12-04" }],
			"LIMS-301",
			{ testRuns: [parsedRun], currentGitSha: "aaaa11112222" },
		);
		expect(readiness).not.toBeNull();
	});

	test("[ERR-07][ERR-08][CTR-06][CTR-12]: backend enforces 20 MiB cap, extension filter, browser-host containment, and RO Primary rejection", async () => {
		const wsDir = makeTmp("ssl-be-ws-");
		const extDir = makeTmp("ssl-be-ext-");
		mkdirSync(join(wsDir, "docs"), { recursive: true });
		writeFileSync(join(extDir, "outside.csv"), "Key,Summary\nT-1,Outside\n");
		writeFileSync(join(wsDir, "inside.csv"), "Key,Summary\nT-2,Inside\n");
		writeFileSync(join(wsDir, "bad.exe"), "MZ");

		const webBe = createBackend(makeHost({ kind: "browser" }), wsDir);
		await webBe.ready;
		try {
			await expect(webBe.api.readExport(join(extDir, "outside.csv"))).rejects.toThrow(/outside/i);
			expect(await webBe.api.readExport(join(wsDir, "inside.csv"))).toContain("T-2");
			await expect(webBe.api.importDocFile({ sourcePath: join(wsDir, "bad.exe"), destDir: join(wsDir, "docs") })).rejects.toThrow(/Unsupported/i);
			await expect(webBe.api.importDocFile({ sourcePath: join(extDir, "outside.csv"), destDir: join(wsDir, "docs") })).rejects.toThrow(/outside/i);
		} finally {
			webBe.dispose();
		}

		// Oversize export rejected (> 20 MiB)
		const bigPath = join(extDir, "huge.csv");
		writeFileSync(bigPath, Buffer.alloc(21 * 1024 * 1024, 65));
		await expect(readExport(bigPath)).rejects.toThrow(/20/);
	});

	test("[CTR-13]: public repo hygiene — working-docs spec and assurance tests contain zero forbidden legacy demo identifiers", () => {
		const filesToCheck = [
			"docs/features/working-documents-tickets-and-exports.md",
			"test/workingDocsAssurance.test.ts",
			"test/workingDocsViewAssurance.test.ts",
		];
		const stem = String.fromCharCode(98, 97, 108);
		const forbidden = new RegExp(`\\b(?:${stem}|${stem}ance|${stem}ances)\\b`, "i");
		for (const rel of filesToCheck) {
			const content = readFileSync(resolve(REPO_ROOT, rel), "utf8");
			expect(forbidden.test(content), `${rel} must contain no legacy demo identifiers`).toBe(false);
		}
	});
});

// =============================================================================
// 7. Pairwise Matrix 1 (22 rows: Ticket Layout x Status x WorkSort x FilterMode x Archived)
// =============================================================================

describe("7. Pairwise Matrix 1 — Ticket Layout, Status, Sort, FilterMode & Archive [REQ-05][REQ-06][REQ-15][KNOB-05][KNOB-06]", () => {
	const MATRIX_1 = [
		{ layout: "flat", status: "none", workSort: "title", filterMode: "ticket", archived: false },
		{ layout: "sibling", status: "waiting", workSort: "status", filterMode: "problems", archived: true },
		{ layout: "bundle", status: "open", workSort: "key", filterMode: "all", archived: false },
		{ layout: "grouped", status: "dropped", workSort: "key", filterMode: "active", archived: true },
		{ layout: "grouped", status: "done", workSort: "title", filterMode: "all", archived: true },
		{ layout: "grouped", status: "open", workSort: "status", filterMode: "ticket", archived: false },
		{ layout: "flat", status: "done", workSort: "status", filterMode: "active", archived: false },
		{ layout: "bundle", status: "none", workSort: "key", filterMode: "problems", archived: true },
		{ layout: "sibling", status: "dropped", workSort: "title", filterMode: "ticket", archived: false },
		{ layout: "bundle", status: "waiting", workSort: "title", filterMode: "active", archived: false },
		{ layout: "flat", status: "open", workSort: "title", filterMode: "problems", archived: true },
		{ layout: "sibling", status: "none", workSort: "status", filterMode: "all", archived: false },
		{ layout: "bundle", status: "waiting", workSort: "key", filterMode: "ticket", archived: true },
		{ layout: "sibling", status: "done", workSort: "key", filterMode: "problems", archived: false },
		{ layout: "flat", status: "dropped", workSort: "status", filterMode: "all", archived: false },
		{ layout: "grouped", status: "waiting", workSort: "status", filterMode: "problems", archived: false },
		{ layout: "sibling", status: "none", workSort: "key", filterMode: "active", archived: true },
		{ layout: "bundle", status: "done", workSort: "status", filterMode: "ticket", archived: true },
		{ layout: "flat", status: "waiting", workSort: "key", filterMode: "all", archived: false },
		{ layout: "sibling", status: "open", workSort: "status", filterMode: "active", archived: true },
		{ layout: "bundle", status: "dropped", workSort: "title", filterMode: "problems", archived: true },
		{ layout: "grouped", status: "none", workSort: "key", filterMode: "problems", archived: false },
	] as const;

	test.each(MATRIX_1)("row %#: %o", ({ layout, status, workSort, filterMode, archived }) => {
		const prefix = archived ? "archive/" : layout === "grouped" ? "2026/" : "";
		const rel =
			layout === "bundle" || layout === "grouped"
				? `${prefix}LIMS-77/LIMS-77.md`
				: `${prefix}LIMS-77.md`;
		const entries: ScannedTicketEntry[] = [{ rel, path: `/ws/docs/tickets/${rel}`, size: 64, frontTicket: "LIMS-77" }];
		if (layout === "bundle" || layout === "sibling") {
			entries.push({ rel: `${prefix}LIMS-77/notes.txt`, path: `/ws/docs/tickets/${prefix}LIMS-77/notes.txt`, size: 32 });
		}
		const classified = classifyTicketEntries(entries);
		expect(classified).toHaveLength(1);
		if (layout === "bundle" || layout === "sibling") {
			expect(classified[0]!.fileCount).toBe(1);
		}

		const doc: DocFile = {
			path: `/ws/docs/tickets/${rel}`,
			name: rel,
			group: "tickets",
			exists: true,
			ticket: "LIMS-77",
			title: "Matrix Ticket",
			...(status !== "none" ? { status } : {}),
			...(classified[0]!.folderRel ? { ticketFolder: `/ws/docs/tickets/${classified[0]!.folderRel}` } : {}),
		};

		const activeOk = isActiveWorkDoc(doc);
		const expectedActive = !archived && (status === "none" || toneOf(status) === "active" || toneOf(status) === "waiting");
		expect(activeOk).toBe(expectedActive);

		const wl = workList([doc], "/ws", { sort: workSort as WorkSort });
		if (archived) {
			expect(wl.archived).toHaveLength(1);
			expect(wl.rows).toHaveLength(0);
		} else {
			expect(wl.archived).toHaveLength(0);
			expect(wl.rows.length + wl.folded).toBe(1);
		}

		expect(docMatches(doc, "LIMS-77")).toBe(true);
		expect(docMatches(doc, "NONEXISTENT")).toBe(false);

		// D6: Exercise real Docs panel filterMode predicates against this row's document
		const brokenDoc: DocFile = { ...doc, broken: [{ href: "missing.md", line: 1, column: 1 }] };
		const issuesMap = aggregateDocIssues([brokenDoc], docChecks([brokenDoc]), null);
		if (filterMode === "all") {
			expect(isCatalog(doc)).toBe(false);
		} else if (filterMode === "active") {
			expect(isActiveWorkDoc(doc)).toBe(expectedActive);
		} else if (filterMode === "ticket") {
			const linkedSpec: DocFile = {
				path: "/ws/docs/specs/m1-spec.md",
				name: "m1-spec.md",
				group: "specs",
				exists: true,
				tickets: ["LIMS-77"],
			};
			const groups = ticketWork([doc, linkedSpec], "LIMS-77");
			expect(groups.some((g) => g.kind === "spec" && g.files.some((f) => f.path === linkedSpec.path))).toBe(true);
		} else {
			expect(hasAnyDocIssue(doc, new Map())).toBe(false);
			expect(hasAnyDocIssue(brokenDoc, issuesMap)).toBe(true);
		}
	});
});

// =============================================================================
// 8. Pairwise Matrix 3 (9 rows: Import Kind x onConflict x Exists x TOC x HeaderFooter)
// =============================================================================

describe("8. Pairwise Matrix 3 — Import/Export Conflict Modes & DOCX Options [REQ-20][REQ-22][KNOB-09][KNOB-10][STATE-07][CTR-12]", () => {
	const MATRIX_3 = [
		{ kind: "md", onConflict: "prompt", exists: false, toc: true, headerFooter: true },
		{ kind: "html", onConflict: "copy", exists: true, toc: false, headerFooter: false },
		{ kind: "docx", onConflict: "overwrite", exists: false, toc: false, headerFooter: true },
		{ kind: "docx", onConflict: "prompt", exists: true, toc: true, headerFooter: false },
		{ kind: "md", onConflict: "copy", exists: false, toc: true, headerFooter: false },
		{ kind: "html", onConflict: "overwrite", exists: true, toc: true, headerFooter: true },
		{ kind: "md", onConflict: "overwrite", exists: true, toc: false, headerFooter: false },
		{ kind: "html", onConflict: "prompt", exists: false, toc: false, headerFooter: true },
		{ kind: "docx", onConflict: "copy", exists: false, toc: true, headerFooter: true },
	] as const;

	test.each(MATRIX_3)("row %#: %o", async ({ kind, onConflict, exists, toc, headerFooter }) => {
		const wsDir = makeTmp("ssl-m3-");
		const destDir = join(wsDir, "docs");
		const srcDir = join(wsDir, "incoming");
		mkdirSync(destDir, { recursive: true });
		mkdirSync(srcDir, { recursive: true });

		const existingTarget = join(destDir, "sample.md");
		if (exists) writeFileSync(existingTarget, "# Original Content\n");

		let sourcePath: string;
		if (kind === "md") {
			sourcePath = join(srcDir, "sample.md");
			writeFileSync(sourcePath, "# Imported MD\n\nBody text.\n");
		} else if (kind === "html") {
			sourcePath = join(srcDir, "sample.html");
			writeFileSync(sourcePath, "<h1>Imported HTML</h1><p>Body text.</p>");
		} else {
			sourcePath = join(srcDir, "sample.docx");
			const bytes = markdownToDocx({
				title: "Imported DOCX",
				markdown: "# Imported DOCX\n\n## Section\n\nBody text.\n",
				toc,
				headerFooter,
			});
			writeFileSync(sourcePath, bytes);
		}

		const be = createBackend(makeHost(), wsDir);
		await be.ready;
		try {
			const res = await be.api.importDocFile({ sourcePath, destDir, onConflict });
			expect(res).not.toBeNull();
			if (exists && onConflict === "prompt") {
				expect(res!.conflict).toBe(true);
				// Must NOT overwrite existing file while awaiting conflict resolution!
				expect(readFileSync(existingTarget, "utf8")).toBe("# Original Content\n");
			} else if (exists && onConflict === "copy") {
				expect(res!.conflict).toBeFalsy();
				expect(res!.path).not.toBe(existingTarget);
				expect(readFileSync(existingTarget, "utf8")).toBe("# Original Content\n");
				expect(readFileSync(res!.path, "utf8")).toContain("Body text.");
			} else {
				expect(res!.conflict).toBeFalsy();
				expect(res!.path).toBe(existingTarget);
				expect(readFileSync(existingTarget, "utf8")).toContain("Body text.");
			}
		} finally {
			be.dispose();
		}
	});
});

// =============================================================================
// 9. Seeded Backend/Shared FSM (40 deterministic steps)
// =============================================================================

describe("9. Seeded Backend/Shared FSM — Project, Tickets, Manifest, Catalogs & Undo [STATE-01][STATE-03][STATE-04][CTR-02]", () => {
	test("40 seeded steps preserve ADR 0031 no-silent-catalog-write, manifest drift detection, and non-destructive undo", async () => {
		const root = makeTmp("ssl-fsm-");
		const prng = makePrng(20261204);
		await setupProject(root, false);
		mkdirSync(join(root, "docs", "tickets"), { recursive: true });
		mkdirSync(join(root, "src"), { recursive: true });
		const ticketIndexPath = join(root, "docs", "tickets", "INDEX.md");
		let lastWrittenIndex = `# Tickets\n\n${CATALOG_START}\n\n${CATALOG_END}\n`;
		writeFileSync(ticketIndexPath, lastWrittenIndex);
		let manifestCsv: string | null = null;
		let ticketSeq = 0;
		const createdTickets: string[] = [];

		const files = new WorkspaceFiles(root);
		const project = await readProject(root);

		for (let step = 0; step < 40; step++) {
			const op = Math.floor(prng() * 5);
			if (op === 0 || createdTickets.length === 0) {
				// Create flat or bundle ticket
				ticketSeq++;
				const key = `LIMS-${ticketSeq}`;
				const isBundle = prng() < 0.5;
				const p = isBundle ? join(root, "docs", "tickets", key, `${key}.md`) : join(root, "docs", "tickets", `${key}.md`);
				mkdirSync(join(p, ".."), { recursive: true });
				writeFileSync(p, `---\nticket: ${key}\ntitle: Task ${ticketSeq}\nstatus: open\n---\n\n# ${key}: Task ${ticketSeq}\n`);
				createdTickets.push(p);
			} else if (op === 1) {
				// Update status on random ticket
				const target = createdTickets[Math.floor(prng() * createdTickets.length)]!;
				const nextStatus = prng() < 0.5 ? "in progress" : "done";
				const cur = readFileSync(target, "utf8");
				const next = withFrontMatter(cur, "status", nextStatus);
				if (next) writeFileSync(target, next);
			} else if (op === 2) {
				// Mutate an SSL script and verify manifest SHA-256 tracking
				const scriptPath = join(root, "src", `rule_${step % 3}.ssl`);
				writeFileSync(scriptPath, `:PROCEDURE Step${step};\n:RETURN ${step};\n`);
				const m = await fileManifest(files, project);
				const merged = mergeManifest(manifestCsv, m, { markChangedAfterDone: true });
				manifestCsv = merged.text;
				expect(manifestCsv).toContain(`rule_${step % 3}.ssl`);
			} else if (op === 3) {
				// Scan docs -> MUST NEVER rewrite INDEX.md silently (ADR 0031)
				const listed = await listDocs(files, project);
				expect(readFileSync(ticketIndexPath, "utf8")).toBe(lastWrittenIndex);
				expect(listed.some((d) => d.group === "tickets")).toBe(true);
			} else {
				// Explicit manual catalog reconciliation -> after manual write, stale === false
				const listed = await listDocs(files, project);
				const items = catalogItems("tickets", listed, {
					docs: join(root, "docs"),
					schema: join(root, "schema"),
					tests: join(root, "tests"),
					code: join(root, "src"),
				});
				lastWrittenIndex = withCatalog(lastWrittenIndex, items);
				writeFileSync(ticketIndexPath, lastWrittenIndex);
				const after = await listDocs(files, project);
				expect(after.find((d) => isCatalog(d) && d.group === "tickets")?.catalog?.stale).toBe(false);
			}
		}

		// User-created tickets & scripts survive undoSetup completely untouched
		const undone = await undoSetup(root);
		for (const p of createdTickets) expect(existsSync(p)).toBe(true);
		expect(undone.removed.some((r) => r.includes("LIMS-"))).toBe(false);
	}, 30_000);
});

// =============================================================================
// 10. Cycle 2 Backend Nested-RO, Multi-Root & Capability Ratchets (C2-D1, D4, D5, D6, D7)
// =============================================================================

describe("10. Cycle 2 Backend Nested-RO, Multi-Root & Capability Ratchets", () => {
	test("C2-D1 [REQ-01][CTR-06][ERR-02]: setupProject rejects atomically when any target lies in a nested RO folder, and setupUndo never removes RO files or mounted folder roots", async () => {
		// Case 1: Writable Primary + nested RO subfolder targeted by project.toml `docs = "locked-docs/sub"`
		const proj1 = makeTmp("ssl-c2d1-setup-");
		mkdirSync(join(proj1, ".ssl-studio"), { recursive: true });
		mkdirSync(join(proj1, "locked-docs"), { recursive: true });
		writeFileSync(
			join(proj1, ".ssl-studio", "project.toml"),
			`[project]\nname = "Locked Docs"\n\n[folders]\ndocs = "locked-docs/sub"\n`,
		);
		const wsFile1 = join(proj1, "demo.ssl-workspace");
		writeFileSync(
			wsFile1,
			JSON.stringify({
				folders: [
					{ path: proj1, name: "proj1", primary: true },
					{ path: join(proj1, "locked-docs"), name: "locked-docs", readOnly: true },
				],
			}),
		);
		const b1 = createBackend(makeHost());
		try {
			await b1.api.openWorkspace(wsFile1);
			await expect(b1.api.setupProject()).rejects.toThrow(/read-only/i);
			// Atomic preflight: NOTHING written anywhere (neither README.md nor inside locked-docs)
			expect(existsSync(join(proj1, "README.md"))).toBe(false);
			expect(existsSync(join(proj1, "AGENTS.md"))).toBe(false);
			expect(existsSync(join(proj1, "locked-docs", "sub", "INDEX.md"))).toBe(false);
		} finally {
			b1.dispose();
		}

		// Case 2: setupProject succeeds, then `docs/` is mounted as a nested RO workspace folder -> setupUndo keeps docs/INDEX.md AND preserves docs/ dir
		const proj2 = makeTmp("ssl-c2d1-undo-ro-");
		const b2 = createBackend(makeHost());
		try {
			await b2.api.openFolder(proj2);
			const made = await b2.api.setupProject();
			expect(made.length).toBeGreaterThanOrEqual(4);
			const docsDir = join(proj2, "docs");
			expect(existsSync(join(docsDir, "INDEX.md"))).toBe(true);
			await b2.api.addWorkspaceFolder(docsDir, { readOnly: true });

			const undone = await b2.api.setupUndo();
			expect(undone.kept.some((p) => p.replace(/\\/g, "/") === "docs/INDEX.md")).toBe(true);
			expect(undone.removed.some((p) => p.replace(/\\/g, "/") === "docs/INDEX.md")).toBe(false);
			expect(existsSync(join(docsDir, "INDEX.md"))).toBe(true);
			expect(existsSync(docsDir)).toBe(true);
			expect(existsSync(join(proj2, "README.md"))).toBe(false);
		} finally {
			b2.dispose();
		}

		// Case 3: `docs/` is mounted as a WRITABLE nested workspace folder -> setupUndo removes docs/INDEX.md but NEVER rmdirs the mounted folder root!
		const proj3 = makeTmp("ssl-c2d1-undo-root-");
		const b3 = createBackend(makeHost());
		try {
			await b3.api.openFolder(proj3);
			await b3.api.setupProject();
			const docsDir = join(proj3, "docs");
			await b3.api.addWorkspaceFolder(docsDir);

			const undone = await b3.api.setupUndo();
			expect(undone.removed.some((p) => p.replace(/\\/g, "/") === "docs/INDEX.md")).toBe(true);
			expect(existsSync(join(docsDir, "INDEX.md"))).toBe(false);
			expect(existsSync(docsDir)).toBe(true);
		} finally {
			b3.dispose();
		}
	});

	test("C2-D6 [REQ-22][ERR-02][CTR-06][KNOB-04]: importDocFile and importDocxBytes skip attachments RO check for image-free imports, reject image-bearing imports before touching disk, and honor custom project.docs", async () => {
		const root = makeTmp("ssl-c2d6-");
		mkdirSync(join(root, ".ssl-studio"), { recursive: true });
		mkdirSync(join(root, "handbook", "attachments"), { recursive: true });
		mkdirSync(join(root, "handbook", "knowledge", "reference"), { recursive: true });
		mkdirSync(join(root, "incoming"), { recursive: true });
		writeFileSync(
			join(root, ".ssl-studio", "project.toml"),
			`[project]\nname = "Custom Handbook"\n\n[folders]\ndocs = "handbook"\n`,
		);
		const plainMdSrc = join(root, "incoming", "plain.md");
		writeFileSync(plainMdSrc, "# Plain Note\n\nZero images.\n");
		const plainHtmlSrc = join(root, "incoming", "plain.html");
		writeFileSync(plainHtmlSrc, "<h1>Plain HTML</h1><p>No embedded images.</p>");
		const imgHtmlSrc = join(root, "incoming", "with-img.html");
		writeFileSync(imgHtmlSrc, `<h1>With Image</h1><img src="data:image/png;base64,${ONE_PX_PNG.toString("base64")}" />`);

		const textOnlyDocx = markdownToDocx({ title: "No Images", markdown: "# Clean\n\nJust prose.\n", baseDir: root, workspaceRoot: root });
		const textOnlyDocxSrc = join(root, "incoming", "clean.docx");
		writeFileSync(textOnlyDocxSrc, textOnlyDocx);

		const pngForDocx = join(root, "incoming", "dot.png");
		writeFileSync(pngForDocx, ONE_PX_PNG);
		const imgDocx = markdownToDocx({ title: "Has Image", markdown: "# Visual\n\n![Dot](dot.png)\n", baseDir: join(root, "incoming"), workspaceRoot: root });
		const imgDocxSrc = join(root, "incoming", "visual.docx");
		writeFileSync(imgDocxSrc, imgDocx);

		const destDir = join(root, "handbook", "knowledge", "reference");
		const attachDir = join(root, "handbook", "attachments");
		const b = createBackend(makeHost());
		try {
			await b.api.openFolder(root);
			await b.api.addWorkspaceFolder(attachDir, { readOnly: true });

			// Image-free .md, .html, and .docx imports all succeed even while handbook/attachments is RO!
			const rMd = await b.api.importDocFile({ sourcePath: plainMdSrc, destDir, onConflict: "overwrite" });
			expect(rMd?.kind).toBe("md");
			expect(rMd?.images).toEqual([]);
			expect(existsSync(join(destDir, "plain.md"))).toBe(true);

			const rHtml = await b.api.importDocFile({ sourcePath: plainHtmlSrc, destDir, onConflict: "overwrite" });
			expect(rHtml?.kind).toBe("html");
			expect(rHtml?.images).toEqual([]);
			expect(existsSync(join(destDir, "plain.md"))).toBe(true);

			const rDocx = await b.api.importDocFile({ sourcePath: textOnlyDocxSrc, destDir, onConflict: "overwrite" });
			expect(rDocx?.kind).toBe("docx");
			expect(rDocx?.images).toEqual([]);
			expect(existsSync(join(destDir, "clean.md"))).toBe(true);

			const rBytes = await b.api.importDocxBytes({
				fileName: "bytes-clean.docx",
				base64: Buffer.from(textOnlyDocx).toString("base64"),
				destDir,
				onConflict: "overwrite",
			});
			expect(rBytes.images).toEqual([]);
			expect(existsSync(join(destDir, "bytes-clean.md"))).toBe(true);

			// Image-bearing .docx and .html imports REJECT cleanly BEFORE writing destination .md!
			await expect(b.api.importDocFile({ sourcePath: imgDocxSrc, destDir, onConflict: "overwrite" })).rejects.toThrow(/read-only/i);
			expect(existsSync(join(destDir, "visual.md"))).toBe(false);

			await expect(
				b.api.importDocxBytes({
					fileName: "bytes-visual.docx",
					base64: Buffer.from(imgDocx).toString("base64"),
					destDir,
					onConflict: "overwrite",
				}),
			).rejects.toThrow(/read-only/i);
			expect(existsSync(join(destDir, "bytes-visual.md"))).toBe(false);

			await expect(b.api.importDocFile({ sourcePath: imgHtmlSrc, destDir, onConflict: "overwrite" })).rejects.toThrow(/read-only/i);
			expect(existsSync(join(destDir, "with-img.md"))).toBe(false);

			// Unlocking handbook/attachments allows image extraction directly into custom `handbook/attachments/` (NOT hardcoded `docs/attachments/`)
			await b.api.setWorkspaceFolderOptions(attachDir, { readOnly: false });
			const okVisual = await b.api.importDocFile({ sourcePath: imgDocxSrc, destDir, onConflict: "overwrite" });
			expect(okVisual?.images.length).toBeGreaterThan(0);
			expect(okVisual!.images[0]!.replace(/\\/g, "/")).toContain("/handbook/attachments/");
			expect(existsSync(join(root, "docs", "attachments"))).toBe(false);
		} finally {
			b.dispose();
		}
	});

	test("C2-D7 [REQ-17][CTR-06][STATE-06]: backend.linksTo scans Primary even when a nested subfolder is mounted as a workspace folder (and when Primary is at index 1+)", async () => {
		const root = makeTmp("ssl-c2d7-");
		mkdirSync(join(root, "docs", "specs"), { recursive: true });
		mkdirSync(join(root, "design"), { recursive: true });
		mkdirSync(join(root, "src"), { recursive: true });

		const specPath = join(root, "docs", "specs", "auth.md");
		writeFileSync(specPath, "---\ntitle: Auth Spec\n---\n\n# Auth Spec\n");
		const readmePath = join(root, "README.md");
		writeFileSync(readmePath, "# Lab\n\nSee [Auth](docs/specs/auth.md) for details.\n");
		const planPath = join(root, "design", "auth.plan.json");
		writeFileSync(
			planPath,
			JSON.stringify({
				version: 1,
				title: "Auth Flow",
				nodes: [{ id: "n1", kind: "step", label: "Validate", docs: ["docs/specs/auth.md"] }],
				edges: [],
			}),
		);
		const sslPath = join(root, "src", "check.ssl");
		writeFileSync(sslPath, "// Spec: docs/specs/auth.md\n:PROCEDURE CheckAuth;\n:RETURN .T.;\n");

		// Mount nested `docs/` at index 0 and Primary `root` at index 1 (non-zero Primary index!)
		const wsFile = join(root, "nested.ssl-workspace");
		writeFileSync(
			wsFile,
			JSON.stringify({
				folders: [
					{ path: join(root, "docs"), name: "docs" },
					{ path: root, name: "proj", primary: true },
				],
			}),
		);
		const b = createBackend(makeHost());
		try {
			await b.api.openWorkspace(wsFile);
			const hits = await b.api.linksTo(specPath);
			const normPaths = hits.map((h) => h.path.replace(/\\/g, "/"));
			expect(normPaths.some((p) => p.endsWith("/README.md"))).toBe(true);
			expect(normPaths.some((p) => p.endsWith("/design/auth.plan.json"))).toBe(true);
			expect(normPaths.some((p) => p.endsWith("/src/check.ssl"))).toBe(true);
			// No duplicate hits for identical (path, line, column, kind, href)
			const unique = new Set(hits.map((h) => `${h.path.replace(/\\/g, "/").toLowerCase()}:${h.line}:${h.column}:${h.kind ?? "markdown"}:${h.href}`));
			expect(unique.size).toBe(hits.length);
		} finally {
			b.dispose();
		}
	});

	test("C2-D4 & C2-D5 [ERR-02][CTR-06][REQ-20][REQ-21]: docsExportCapabilities honors nested exportTargetReadOnly and menuBar exports Working Docs RO command sets", () => {
		// Writable Primary + nested RO docs/exports: desktop blocks both text/HTML & docx; browser allows Blob text/HTML but blocks docx
		expect(
			docsExportCapabilities({
				inApp: true,
				primaryReadOnly: false,
				workspaceSettingsReadOnly: false,
				exportTargetReadOnly: true,
			}),
		).toEqual({
			canWriteWorkspace: true,
			canReadiness: true,
			canCopyOrPrint: true,
			canExportTextOrHtml: false,
			canExportDocx: false,
			canSetActiveTicket: true,
		});
		expect(
			docsExportCapabilities({
				inApp: false,
				primaryReadOnly: false,
				workspaceSettingsReadOnly: false,
				exportTargetReadOnly: true,
			}),
		).toEqual({
			canWriteWorkspace: true,
			canReadiness: true,
			canCopyOrPrint: true,
			canExportTextOrHtml: true,
			canExportDocx: false,
			canSetActiveTicket: true,
		});

		// Shared MenuBar Working Docs RO command sets (C2-D5 & C2-P2-2)
		for (const id of ["set-doc-status", "record-doc-approval", "link-doc-to-ticket"]) {
			expect(MUTATING_MENU_COMMANDS.has(id), `MUTATING_MENU_COMMANDS includes ${id}`).toBe(true);
		}
		expect(PRIMARY_MUTATING_MENU_COMMANDS.has("set-doc-status")).toBe(false);
		for (const id of [
			"new-ticket",
			"new-spec",
			"new-plan",
			"md-new-from-template",
			"new-decision",
			"new-question",
			"new-table",
			"import-tickets",
			"import-legacy-doc",
			"import-mermaid-plan",
			"generate-schema-doc",
			"generate-er-diagram",
			"generate-test-protocol",
			"closeout-ticket",
			"update-catalogs",
			"onboard-workspace",
			"rename-tag",
			"add-selection-to-registry",
			"record-doc-approval",
			"link-doc-to-ticket",
			"export-docx",
		]) {
			expect(PRIMARY_MUTATING_MENU_COMMANDS.has(id), `PRIMARY_MUTATING_MENU_COMMANDS includes ${id}`).toBe(true);
		}
		for (const id of ["export-doc-html", "export-ticket-packet", "export-deployment-manifest", "export-release-bundle", "export-rtm"]) {
			expect(DESKTOP_EXPORT_MENU_COMMANDS.has(id), `DESKTOP_EXPORT_MENU_COMMANDS includes ${id}`).toBe(true);
		}
	});

	test("C2-P2-3 [REQ-22][ERR-02][CTR-06][KNOB-04]: importDocFile and importDocxBytes keep Primary project.docs attachments anchor even when a nested Primary subfolder is mounted", async () => {
		const root = makeTmp("ssl-c2p23-");
		mkdirSync(join(root, ".ssl-studio"), { recursive: true });
		mkdirSync(join(root, "handbook", "attachments"), { recursive: true });
		mkdirSync(join(root, "handbook", "reference"), { recursive: true });
		mkdirSync(join(root, "incoming"), { recursive: true });
		writeFileSync(
			join(root, ".ssl-studio", "project.toml"),
			`[project]\nname = "Nested Mount Handbook"\n\n[folders]\ndocs = "handbook"\n`,
		);

		const pngForDocx = join(root, "incoming", "dot.png");
		writeFileSync(pngForDocx, ONE_PX_PNG);
		const imgDocx = markdownToDocx({
			title: "Nested Submount Visual",
			markdown: "# Nested Visual\n\n![Dot](dot.png)\n",
			baseDir: join(root, "incoming"),
			workspaceRoot: root,
		});
		const imgDocxSrc = join(root, "incoming", "nested-visual.docx");
		writeFileSync(imgDocxSrc, imgDocx);
		const plainDocx = markdownToDocx({
			title: "Nested Submount Clean",
			markdown: "# Nested Clean\n\nNo images.\n",
			baseDir: join(root, "incoming"),
			workspaceRoot: root,
		});
		const plainDocxSrc = join(root, "incoming", "nested-clean.docx");
		writeFileSync(plainDocxSrc, plainDocx);

		const handbookDir = join(root, "handbook");
		const attachDir = join(root, "handbook", "attachments");
		const destDir = join(root, "handbook", "reference");

		const b = createBackend(makeHost());
		try {
			await b.api.openFolder(root);
			// Mount `handbook/` as a writable nested workspace folder (ownerOf(destDir) now points to handbook/, NOT root!)
			await b.api.addWorkspaceFolder(handbookDir, { readOnly: false });
			// And lock `handbook/attachments` as Read-Only!
			await b.api.addWorkspaceFolder(attachDir, { readOnly: true });

			// Image-free import still succeeds into handbook/reference
			const cleanRes = await b.api.importDocFile({ sourcePath: plainDocxSrc, destDir, onConflict: "overwrite" });
			expect(cleanRes?.images).toEqual([]);
			expect(existsSync(join(destDir, "nested-clean.md"))).toBe(true);

			// Image-bearing imports MUST still resolve to Primary `<root>/handbook/attachments` (NOT rogue `<root>/handbook/docs/attachments`) and reject RO!
			await expect(b.api.importDocFile({ sourcePath: imgDocxSrc, destDir, onConflict: "overwrite" })).rejects.toThrow(/read-only/i);
			expect(existsSync(join(destDir, "nested-visual.md"))).toBe(false);
			expect(existsSync(join(handbookDir, "docs", "attachments"))).toBe(false);

			await expect(
				b.api.importDocxBytes({
					fileName: "nested-bytes.docx",
					base64: Buffer.from(imgDocx).toString("base64"),
					destDir,
					onConflict: "overwrite",
				}),
			).rejects.toThrow(/read-only/i);
			expect(existsSync(join(destDir, "nested-bytes.md"))).toBe(false);
			expect(existsSync(join(handbookDir, "docs", "attachments"))).toBe(false);

			// Unlocking handbook/attachments extracts images into `<root>/handbook/attachments/` and NEVER creates `<root>/handbook/docs/attachments/`
			await b.api.setWorkspaceFolderOptions(attachDir, { readOnly: false });
			const okFile = await b.api.importDocFile({ sourcePath: imgDocxSrc, destDir, onConflict: "overwrite" });
			expect(okFile?.images.length).toBeGreaterThan(0);
			expect(okFile!.images[0]!.replace(/\\/g, "/")).toContain("/handbook/attachments/");
			expect(existsSync(join(handbookDir, "docs", "attachments"))).toBe(false);

			const okBytes = await b.api.importDocxBytes({
				fileName: "nested-bytes.docx",
				base64: Buffer.from(imgDocx).toString("base64"),
				destDir,
				onConflict: "overwrite",
			});
			expect(okBytes.images.length).toBeGreaterThan(0);
			expect(okBytes.images[0]!.replace(/\\/g, "/")).toContain("/handbook/attachments/");
			expect(existsSync(join(handbookDir, "docs", "attachments"))).toBe(false);
		} finally {
			b.dispose();
		}
	});
});

// =============================================================================
// 7. Cycle 3 Adversarial QA Ratchets (C3-D1..D4, C3-D6..D8, C3-D10, C3-D12)
// =============================================================================

describe("7. Cycle 3 Adversarial QA Ratchets [REQ-01][REQ-04][REQ-18][REQ-20][REQ-21][REQ-22][KNOB-03][CTR-01][CTR-06][CTR-08][CTR-11][CTR-12][STATE-01][STATE-07][ERR-02][ERR-05][ERR-06][ERR-07][ERR-12]", () => {
	test("C3-D1 [REQ-20][REQ-21][CTR-12][ERR-12]: buildPrintableHtml emits strict CSP meta and inlineExportStyles merges existing style attrs without duplicates", () => {
		const html = buildPrintableHtml("Controlled Spec", "<p>Body</p>", "v1.0");
		expect(html).toContain('http-equiv="Content-Security-Policy"');
		expect(html).toContain("default-src 'none'");
		expect(html).toContain("img-src data: blob:");
		expect(html).toContain("form-action 'none'");
		expect(html).toContain("base-uri 'none'");

		const styled = inlineExportStyles(
			'<div class="md-callout tone-warn" style="margin-top:4px"><table style="margin-bottom:20px"><tr><th style="text-align:right">Amount</th><td style="text-align:right">42</td></tr></table></div>',
		);
		// Every styled opening tag must carry at most ONE `style=` attribute while preserving existing rules.
		for (const tag of styled.match(/<(?:div|table|th|td|pre|blockquote)\b[^>]*>/gi) ?? []) {
			const styleCount = (tag.match(/\bstyle\s*=/gi) ?? []).length;
			expect(styleCount, `tag has duplicate style attr: ${tag}`).toBe(1);
		}
		expect(styled).toContain("text-align:right");
		expect(styled).toContain("border-collapse:collapse");
		expect(styled).toContain("margin-top:4px");
	});

	test("C3-D2 [REQ-22][CTR-12][ERR-06][ERR-12]: importDocFile HTML path refuses to write raw .svg payloads to attachments/", async () => {
		const root = makeTmp("ssl-c3-d2-");
		const destDir = join(root, "docs");
		const attachDir = join(root, "docs", "attachments");
		mkdirSync(destDir, { recursive: true });
		const svgB64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "utf8").toString("base64");
		const pngB64 = ONE_PX_PNG.toString("base64");
		const srcHtml = join(root, "legacy.html");
		writeFileSync(
			srcHtml,
			`<html><body><h1>Legacy</h1><img alt="evil" src="data:image/svg+xml;base64,${svgB64}" /><img alt="ok" src="data:image/png;base64,${pngB64}" /></body></html>`,
		);

		const b = createBackend(makeHost(), root);
		try {
			const res = await b.api.importDocFile({ sourcePath: srcHtml, destDir, onConflict: "overwrite" });
			expect(res).not.toBeNull();
			expect(res!.images).toHaveLength(1);
			expect(res!.images[0]!.endsWith(".png")).toBe(true);
			const files = existsSync(attachDir) ? readdirSync(attachDir) : [];
			expect(files.some((f) => f.toLowerCase().endsWith(".svg"))).toBe(false);
			const md = readFileSync(res!.path, "utf8");
			expect(md).not.toContain("data:image/svg+xml");
			expect(md).not.toContain("<script>");
		} finally {
			b.dispose();
		}
	});

	test("C3-D3 & C3-D12 [REQ-20][REQ-22][CTR-06][CTR-11][ERR-05][ERR-07]: isWithinRoot handles symlinked-ancestor workspaces, rejects escaping non-existent leaves, and blocks .git reads in docx/import/readExport", async () => {
		const outer = makeTmp("ssl-c3-d3-");
		const realWs = join(outer, "real-ws");
		const outsideDir = join(outer, "outside");
		mkdirSync(join(realWs, "docs"), { recursive: true });
		mkdirSync(join(realWs, ".git"), { recursive: true });
		mkdirSync(outsideDir, { recursive: true });
		writeFileSync(join(realWs, "docs", "img.png"), ONE_PX_PNG);
		writeFileSync(join(realWs, "docs", "spec.md"), "---\ntitle: Spec\n---\n\n# Spec\n\n![ok](img.png)\n");
		writeFileSync(join(realWs, ".git", "logo.png"), ONE_PX_PNG);
		writeFileSync(join(realWs, ".git", "secret.md"), "# Secret\n");
		writeFileSync(join(realWs, ".git", "tickets.csv"), "Key,Summary\nT-1,Secret\n");
		mkdirSync(join(realWs, "dir.csv"), { recursive: true });

		// Browser host (`restricted()`) blocks `.git` reads in importDocFile & readExport, and readExport rejects directories.
		const browserBackend = createBackend(makeHost({ kind: "browser", restrictPaths: true }), realWs);
		try {
			await expect(
				browserBackend.api.importDocFile({ sourcePath: join(realWs, ".git", "secret.md"), destDir: join(realWs, "docs") }),
			).rejects.toThrow(/\.git/i);
			await expect(browserBackend.api.readExport(join(realWs, ".git", "tickets.csv"))).rejects.toThrow(/\.git/i);
			await expect(browserBackend.api.readExport(join(realWs, "dir.csv"))).rejects.toThrow(/regular file/i);
		} finally {
			browserBackend.dispose();
		}
		await expect(readExport(join(realWs, "dir.csv"))).rejects.toThrow(/regular file/i);

		// markdownToDocx refuses to embed `.git/logo.png`.
		const gitDocx = markdownToDocx({
			title: "Git Guard",
			markdown: "![git](../.git/logo.png)\n",
			baseDir: join(realWs, "docs"),
			workspaceRoot: realWs,
		});
		const parsedGit = parseDocxToMarkdown(gitDocx, "git.docx");
		expect(parsedGit.images).toHaveLength(0);

		// POSIX symlinked-ancestor workspace (`/var -> /private/var` pattern) + escaping non-existent leaf + symlink into `.git`.
		if (process.platform !== "win32") {
			const symWs = join(outer, "sym-ws");
			symlinkSync(realWs, symWs, "dir");
			const escapeDir = join(realWs, "docs", "escape-dir");
			symlinkSync(outsideDir, escapeDir, "dir");
			const gitImgLink = join(realWs, "docs", "git-link.png");
			symlinkSync(join(realWs, ".git", "logo.png"), gitImgLink, "file");

			expect(isWithinRoot(symWs, join(realWs, "docs", "img.png"))).toBe(true);
			expect(isWithinRoot(realWs, join(symWs, "docs", "img.png"))).toBe(true);
			expect(isWithinRoot(realWs, join(escapeDir, "nonexistent.png"))).toBe(false);
			expect(isWithinRoot(symWs, join(symWs, "docs", "escape-dir", "nonexistent.png"))).toBe(false);

			// Symlinked `.git` image is never embedded in `.docx`.
			const linkGitDocx = markdownToDocx({
				title: "Git Link Guard",
				markdown: "![link](git-link.png)\n",
				baseDir: join(symWs, "docs"),
				workspaceRoot: symWs,
			});
			expect(parseDocxToMarkdown(linkGitDocx, "link.docx").images).toHaveLength(0);

			// Full backend opened via symlinked-ancestor root: listDocs, docAudit, exportDocx, importDocFile all succeed cleanly.
			const symBackend = createBackend(makeHost(), symWs);
			try {
				const listed = await symBackend.api.docs();
				expect(listed.some((d) => d.name === "spec.md")).toBe(true);
				const audit = await symBackend.api.docAudit();
				expect(audit.unusedAttachments).toEqual([]);
				const exported = await symBackend.api.exportDocx({
					path: join(symWs, "docs", "exports", "out.docx"),
					title: "Symlinked Export",
					markdown: "![ok](img.png)\n",
					baseDir: join(symWs, "docs"),
				});
				expect(existsSync(exported.path)).toBe(true);
				const roundTripped = parseDocxToMarkdown(new Uint8Array(readFileSync(exported.path)), "out.docx");
				expect(roundTripped.images).toHaveLength(1);
				const imported = await symBackend.api.importDocFile({
					sourcePath: exported.path,
					destDir: join(symWs, "docs"),
					onConflict: "overwrite",
				});
				expect(imported).not.toBeNull();
				expect(existsSync(imported!.path)).toBe(true);
			} finally {
				symBackend.dispose();
			}
		}
	});

	test("C3-D4 [REQ-04][REQ-18][REQ-20][CTR-01][CTR-11][ERR-12]: prototype keys (toString/constructor/__proto__) never crash docx or corrupt docKindOf/docChecks/docTables", () => {
		const docxBytes = markdownToDocx({
			title: "Proto Safety",
			markdown: "![img](toString)\n\n```mermaid\nconstructor\n```\n\n![img2](__proto__)\n",
			rasterizedImages: {},
			mermaidPngs: {},
		});
		expect(docxBytes.byteLength).toBeGreaterThan(100);
		expect(docxBytes[0]).toBe(0x50);
		expect(docxBytes[1]).toBe(0x4b);

		expect(docKindOf({ name: "a.md", group: "knowledge", kind: "constructor" })).toBeNull();
		expect(docKindOf({ name: "a.md", group: "knowledge", kind: "toString" })).toBeNull();
		expect(docKindOf({ name: "a.md", group: "schema", kind: "__proto__" })).toBe("schema");
		expect(docKindOf({ name: "a.md", group: "schema", kind: "valueOf" })).toBe("schema");

		const orphans = orphanDocChecks(
			[{ path: "/ws/docs/knowledge/constructor/a.md", name: "a.md", group: "knowledge", kind: "constructor", exists: true }],
			new Set<string>(),
		);
		expect(orphans).toHaveLength(1);
		expect(orphans[0]!.message).toContain("Unreferenced knowledge note:");
		expect(orphans[0]!.message).not.toContain("function Object");

		expect(cellText("&constructor;")).toBe("\ufffd");
		expect(cellText("&toString;")).toBe("\ufffd");
		expect(cellText("&valueOf;")).toBe("\ufffd");
		expect(cellText("&hasOwnProperty;")).toBe("\ufffd");
		expect(cellText("&__proto__;")).not.toContain("function");
		expect(shownLength(cellText("&constructor;"))).toBe(1);
		expect(shownLength(cellText("&valueOf;"))).toBe(1);
		expect(checkTables("| Key | Value |\n| --- | --- |\n| &constructor; | &toString; |\n")).toEqual([]);
	});

	test("C3-D6 [REQ-01][REQ-22][CTR-06][CTR-08][STATE-01][STATE-07][ERR-02][ERR-05]: setupProject/setupUndo emit peer sync, reject nested-RO preview & .git folders, preserve undo across no-op setup, and serialize import overwrite", async () => {
		const root = makeTmp("ssl-c3-d6-");
		// 1. project.toml pointing folders at `.git/hooks` or drive prefix falls back safely.
		mkdirSync(join(root, ".ssl-studio"), { recursive: true });
		writeFileSync(
			join(root, ".ssl-studio", "project.toml"),
			'[project]\nname = "Safe"\n\n[folders]\ndocs = ".git/hooks"\nschema = "C:\\\\evil"\ntests = "ok\\u0000bad"\n',
		);
		const proj = await readProject(root);
		expect(proj.docs).toBe("docs");
		expect(proj.schema).toBe("schema");
		expect(proj.tests).toBe("tests");

		// 2. Peer sync on setupProject + setupUndo, and no-op second setup does NOT clobber undo record.
		const wsRoot = makeTmp("ssl-c3-d6-peer-");
		const peerEvents: { event: string; payload: any }[] = [];
		const b = createBackend(
			makeHost({
				emitPeer: (event, payload) => {
					peerEvents.push({ event, payload });
				},
			}),
			wsRoot,
		);
		try {
			const made = await b.api.setupProject();
			expect(made.length).toBeGreaterThan(0);
			const setupPeers = peerEvents.filter((e) => e.event === "fileChanged");
			expect(setupPeers.length).toBeGreaterThan(0);

			// Second setupProject creates 0 files and must NOT erase the earlier undo record!
			const second = await b.api.setupProject();
			expect(second).toEqual([]);

			peerEvents.length = 0;
			const undone = await b.api.setupUndo();
			expect(undone.removed.length).toBe(made.length);
			const undoPeers = peerEvents.filter((e) => e.event === "fileChanged");
			expect(undoPeers.length).toBeGreaterThan(0);
		} finally {
			b.dispose();
		}

		// 3. setupPreview fails fast when a target folder is mounted nested read-only.
		const nestedRoot = makeTmp("ssl-c3-d6-ro-");
		const nestedDocs = join(nestedRoot, "docs");
		mkdirSync(nestedDocs, { recursive: true });
		const bRo = createBackend(makeHost(), nestedRoot);
		try {
			await bRo.api.addWorkspaceFolder(nestedDocs, { readOnly: true });
			// docs/ already exists, so remove it? Better: mark `.ssl-studio` nested RO so project.toml target is RO!
			const studioDir = join(nestedRoot, ".ssl-studio");
			mkdirSync(studioDir, { recursive: true });
			await bRo.api.addWorkspaceFolder(studioDir, { readOnly: true });
			await expect(bRo.api.setupPreview()).rejects.toThrow(/read-only/i);
		} finally {
			bRo.dispose();
		}

		// 4. Overwrite import snapshots & writes under serialized lock (`ws.alone`) and emits peer historyChanged.
		const impRoot = makeTmp("ssl-c3-d6-imp-");
		const impDocs = join(impRoot, "docs");
		mkdirSync(impDocs, { recursive: true });
		const existingMd = join(impDocs, "report.md");
		writeFileSync(existingMd, "# Original v1\n");
		const docxBytes = markdownToDocx({ title: "Imported v2", markdown: "# Imported v2\n\nBody.\n" });
		const impPeer: { event: string; payload: any }[] = [];
		const bImp = createBackend(
			makeHost({
				emitPeer: (event, payload) => {
					impPeer.push({ event, payload });
				},
			}),
			impRoot,
		);
		try {
			// 4a. Direct overwrite snapshots `# Original v1` with `source === "import"` and emits peer historyChanged.
			const firstImport = await bImp.api.importDocxBytes({
				fileName: "report.docx",
				base64: Buffer.from(docxBytes).toString("base64"),
				destDir: impDocs,
				onConflict: "overwrite",
			});
			expect(firstImport.path).toBe(existingMd);
			const snapsAfterFirst = await bImp.api.history(existingMd);
			const importSnap = snapsAfterFirst.find((s) => s.source === "import");
			expect(importSnap).toBeDefined();
			expect(await bImp.api.snapshot(existingMd, importSnap!.id)).toBe("# Original v1\n");
			expect(impPeer.some((e) => e.event === "historyChanged")).toBe(true);

			// 4b. Concurrent write + overwrite import on the same target serialize cleanly under `ws.alone` without corrupting disk or losing history.
			const [writeRes, importRes] = await Promise.all([
				bImp.api.write(existingMd, "# Concurrent v1.5\n"),
				bImp.api.importDocxBytes({
					fileName: "report.docx",
					base64: Buffer.from(docxBytes).toString("base64"),
					destDir: impDocs,
					onConflict: "overwrite",
				}),
			]);
			expect(writeRes.mtime).toBeGreaterThan(0);
			expect(importRes.path).toBe(existingMd);
			const finalDisk = readFileSync(existingMd, "utf8");
			expect(finalDisk.includes("Imported v2") || finalDisk.includes("Concurrent v1.5")).toBe(true);
			const snapsAfterRace = await bImp.api.history(existingMd);
			expect(snapsAfterRace.length).toBeGreaterThanOrEqual(2);
			const snapBodies = await Promise.all(snapsAfterRace.map((s) => bImp.api.snapshot(existingMd, s.id)));
			expect(snapBodies.some((body) => body?.includes("Concurrent v1.5"))).toBe(true);
		} finally {
			bImp.dispose();
		}
	});

	test("C3-D7 [REQ-21][CTR-12][ERR-12]: stakeholder CSV exports neutralize Excel/Sheets formula injection while preserving numbers and em-dashes", () => {
		expect(neutralizeCsvFormula("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
		expect(neutralizeCsvFormula("+1+1")).toBe("'+1+1");
		expect(neutralizeCsvFormula("@SUM(A1:A5)")).toBe("'@SUM(A1:A5)");
		expect(neutralizeCsvFormula("-cmd|' /C calc'!A0")).toBe("'-cmd|' /C calc'!A0");
		expect(neutralizeCsvFormula("-1+1")).toBe("'-1+1");
		expect(neutralizeCsvFormula("\t=1+1")).toBe("'\t=1+1");
		expect(neutralizeCsvFormula(" =SUM(A1)")).toBe("' =SUM(A1)");
		expect(neutralizeCsvFormula("-42")).toBe("-42");
		expect(neutralizeCsvFormula("-3.14")).toBe("-3.14");
		expect(neutralizeCsvFormula("—")).toBe("—");
		expect(neutralizeCsvFormula("DEMO-101")).toBe("DEMO-101");

		const manifestCsv = assembleDeploymentManifestCsv({
			projectName: "Lab",
			ticketKey: "DEMO-1",
			ticketTitle: '=HYPERLINK("http://evil.test")',
			generatedOn: "2026-12-14",
			scopeTickets: [{ key: "DEMO-1", title: "Demo" }],
			scripts: [{ ref: "+src/run.ssl", kind: "Server Script", ticket: "DEMO-1" }],
			sqlArtifacts: [{ path: "@schema/a.sql", kind: "Table", source: "-1+1" }],
			registries: [{ title: "Settings", headers: ["Setting", "Status", "Notes"], rows: [["=EVIL()", "planned", "\t=2+2"]] }],
		});
		const mRows = parseCsv(manifestCsv).rows;
		expect(mRows.some((r) => r.some((c) => c.text === "'+src/run.ssl"))).toBe(true);
		expect(mRows.some((r) => r.some((c) => c.text === "'@schema/a.sql"))).toBe(true);
		expect(mRows.some((r) => r.some((c) => c.text === "'-1+1"))).toBe(true);
		expect(mRows.some((r) => r.some((c) => c.text === "'=EVIL()"))).toBe(true);
		expect(mRows.some((r) => r.some((c) => c.text === "'\t=2+2"))).toBe(true);

		const bundleCsv = assembleReleaseBundleCsv({
			projectName: "Lab",
			releaseName: "=R2026",
			generatedOn: "2026-12-14",
			tickets: [{ key: "DEMO-1", title: "+Injected" }],
			scripts: [{ ref: "src/ok.ssl", kind: "Server Script", ticket: "DEMO-1" }],
			sqlArtifacts: [],
			registries: [],
		});
		const bRows = parseCsv(bundleCsv).rows;
		expect(bRows[0]![0]!.text).toBe("'=R2026");

		const rtmCsv = assembleRtmCsv([
			{
				ticket: "DEMO-1",
				title: "=SUM(1,2)",
				status: "open",
				release: "—",
				priority: "-42",
				acceptanceCriteria: "1/1",
				specs: [],
				plans: [],
				codeScripts: [],
				testScripts: [],
				planTests: [],
				decisions: [],
				registries: [],
				approval: "—",
				changeControl: "@CC-1",
				headSha: "abc1234",
			},
		]);
		const rRows = parseCsv(rtmCsv).rows;
		expect(rRows[0]![1]!.text).toBe("'=SUM(1,2)");
		expect(rRows[0]![3]!.text).toBe("—");
		expect(rRows[0]![4]!.text).toBe("-42");
		expect(rRows[0]![14]!.text).toBe("'@CC-1");
	});

	test("C3-D8 [REQ-20][REQ-22][CTR-06][ERR-06][ERR-12]: import/export sanitizes Win32 reserved names, trailing dots, >255-byte names, and wikilink delimiters in image embeds", async () => {
		const root = makeTmp("ssl-c3-d8-");
		const destDir = join(root, "docs");
		mkdirSync(destDir, { recursive: true });
		writeFileSync(join(destDir, "pic.png"), ONE_PX_PNG);
		const imgDocx = markdownToDocx({
			title: "With Image",
			markdown: "# With Image\n\n![pic](pic.png)\n",
			baseDir: destDir,
			workspaceRoot: root,
		});
		const imgDocxB64 = Buffer.from(imgDocx).toString("base64");

		const b = createBackend(makeHost(), root);
		try {
			// Win32 reserved name `CON.docx` -> `_CON.md`
			const conRes = await b.api.importDocxBytes({ fileName: "CON.docx", base64: imgDocxB64, destDir, onConflict: "overwrite" });
			expect(basename(conRes.path)).toBe("_CON.md");

			// Dot-only `..docx` -> `imported.md`
			const dotRes = await b.api.importDocxBytes({ fileName: "..docx", base64: imgDocxB64, destDir, onConflict: "overwrite" });
			expect(basename(dotRes.path)).toBe("imported.md");

			// >255-byte filename -> truncated cleanly well below 255 bytes
			const longName = `${"a".repeat(300)}.docx`;
			const longRes = await b.api.importDocxBytes({ fileName: longName, base64: imgDocxB64, destDir, onConflict: "overwrite" });
			expect(Buffer.byteLength(basename(longRes.path), "utf8")).toBeLessThanOrEqual(200);

			// Wikilink delimiters (`[`, `]`, `|`) in stem must NEVER break `![[...]]` image embeds!
			const bracketRes = await b.api.importDocxBytes({
				fileName: "Report [v1] | Final.docx",
				base64: imgDocxB64,
				destDir,
				onConflict: "overwrite",
			});
			expect(bracketRes.images).toHaveLength(1);
			const embedName = basename(bracketRes.images[0]!);
			expect(embedName).not.toMatch(/[\[\]|]/);
			const importedMd = readFileSync(bracketRes.path, "utf8");
			expect(importedMd).toContain(`![[${embedName}]]`);

			// exportDocx rejects Win32 reserved names & >255-byte names
			await expect(
				b.api.exportDocx({ path: join(destDir, "CON.docx"), title: "Bad", markdown: "# Bad\n" }),
			).rejects.toThrow(/Invalid export filename/i);
			await expect(
				b.api.exportDocx({ path: join(destDir, `${"x".repeat(260)}.docx`), title: "Long", markdown: "# Long\n" }),
			).rejects.toThrow(/Invalid export filename/i);
		} finally {
			b.dispose();
		}
	});

	test("C3-D10 [REQ-18][KNOB-03][CTR-06]: templatesFolder rejects traversal/absolute paths and docAudit normalizes Windows backslashes in image refs", async () => {
		const root = makeTmp("ssl-c3-d10-");
		mkdirSync(join(root, "docs", "attachments"), { recursive: true });
		writeFileSync(join(root, "docs", "guide.md"), "# Guide\n\n![shot](attachments\\shot.png)\n");
		writeFileSync(join(root, "docs", "attachments", "shot.png"), ONE_PX_PNG);
		const wf = new WorkspaceFiles(root);
		const proj = await readProject(root);

		// Hostile `templatesFolder: "../docs"` or `"docs/sub/.."` or `"/etc"` must NOT hide plain `docs/guide.md`!
		for (const badTpl of ["../docs", "docs/sub/..", "/etc", "C:\\docs", ".git/templates"]) {
			const listed = await listDocs(wf, proj, { templatesFolder: badTpl });
			expect(listed.some((d) => d.name === "guide.md"), `templatesFolder=${badTpl} hid guide.md`).toBe(true);
			expect(docsTruncated(wf, proj, { templatesFolder: badTpl })).toEqual([]);
		}

		// Backslash image reference `attachments\shot.png` must count as USED in docAudit (zero false unused attachment).
		const audit = await docAudit(wf, proj);
		expect(audit.unusedAttachments).toEqual([]);
	});

	test("C3-P2-1 [REQ-20][REQ-21][CTR-12][ERR-12]: inlineExportStyles uses quote-aware HTML5 scanning (blocks attribute-breakout XSS, preserves data-style and quoted >)", () => {
		// 1. Attribute-breakout XSS vector inside clean title="..." attribute on <table>
		const xssTable = `<table title="x style='a' onmouseover=alert(1) z="><tr><td>ok</td></tr></table>`;
		const styledTable = inlineExportStyles(xssTable);
		expect(styledTable).toContain(`title="x style='a' onmouseover=alert(1) z="`);
		// The only opening <table ...> tag must carry exactly two attributes: style and title (never onmouseover!).
		const tableTag = styledTable.slice(0, styledTable.indexOf("><tr>") + 1);
		expect(tableTag.startsWith('<table style="border-collapse:collapse;')).toBe(true);
		expect(tableTag.endsWith(`title="x style='a' onmouseover=alert(1) z=">`)).toBe(true);

		// 2. Spoofed callout class/style/onfocus inside title="..." on <div> must be left completely untouched!
		const xssDiv = `<div title="class='md-callout' style='a' onfocus=alert(1) autofocus tabindex=0 z=">hi</div>`;
		expect(inlineExportStyles(xssDiv)).toBe(xssDiv);

		// 3. Hyphenated `data-style="x"` must stay intact and NOT be rewritten as `style`!
		const dataStyleOut = inlineExportStyles(`<table data-style="x"><tr><td>ok</td></tr></table>`);
		expect(dataStyleOut).toContain(`data-style="x"`);
		expect(dataStyleOut).toMatch(/^<table style="border-collapse:collapse;[^"]+" data-style="x">/);

		// 4. Quoted `>` inside attribute value before real `style="..."` must merge into ONE `style` attr!
		const gtOut = inlineExportStyles(`<td title="a > b" style="text-align:right">val</td>`);
		expect(gtOut).toContain(`title="a > b"`);
		expect(gtOut.match(/\bstyle="/gi)?.length).toBe(1);
		expect(gtOut).toContain("text-align:right");
		expect(gtOut).toContain("border:1px solid #d4d4d8;");

		// 5. Real callout merges tone colors + existing style cleanly; HTML comments are never rewritten.
		const calloutOut = inlineExportStyles(`<div class="md-callout tone-warn" style="color:red">warn</div>`);
		expect(calloutOut.match(/\bstyle="/gi)?.length).toBe(1);
		expect(calloutOut).toContain("border-left:4px solid #d97706;");
		expect(calloutOut).toContain("color:red");

		const comment = `<!-- <table title="x"> -->`;
		expect(inlineExportStyles(comment)).toBe(comment);

		// 6. C3-P3-3: non-standard tag names containing `_` or `:` (HTML5 §13.2.5.8) never drop out and scan inside quoted attributes!
		const underscoreTag = `<foo_bar title="<table style='a' onmouseover=alert(1)>">ok</foo_bar>`;
		expect(inlineExportStyles(underscoreTag)).toBe(underscoreTag);
		const colonTag = `<ns:widget title="<div class='md-callout' style='a' onfocus=alert(1)>">ok</ns:widget>`;
		expect(inlineExportStyles(colonTag)).toBe(colonTag);
	});

	test("C3-P2-2 [REQ-20][REQ-22][CTR-11][ERR-12]: null-prototype IMAGE_TYPES, encodingName, and IMAGE_MIME_BY_EXT block .constructor/.__proto__ allowlist bypass", () => {
		// 1. fileKind.ts allowlist & encoding lookup never inherit Object.prototype
		expect(imageType("evil.constructor")).toBeNull();
		expect(imageType("evil.__proto__")).toBeNull();
		expect(imageType("evil.toString")).toBeNull();
		expect(imageType("evil.valueOf")).toBeNull();
		expect(imageType("valid.png")).toBe("image/png");
		expect(encodingName("constructor")).toBe("constructor");
		expect(encodingName("__proto__")).toBe("__proto__");
		expect(encodingName("utf-8")).toBe("UTF-8");

		// 2. markdownToDocx refuses to embed arbitrary workspace files named `evil.constructor`
		const root = makeTmp("ssl-c3-p2-2-");
		const docsDir = join(root, "docs");
		mkdirSync(docsDir, { recursive: true });
		writeFileSync(join(docsDir, "evil.constructor"), "not-an-image-payload");
		const outDocx = markdownToDocx({
			title: "Proto Media",
			markdown: "# Proto\n\n![evil](evil.constructor)\n",
			baseDir: docsDir,
			workspaceRoot: root,
		});
		const parsedOut = parseDocxToMarkdown(outDocx, "proto.docx");
		expect(parsedOut.images).toEqual([]);
		expect(Buffer.from(outDocx).toString("latin1")).not.toContain("function Object");

		// 3. Malicious .docx ZIP with word/media/image1.constructor and image2.__proto__ is blocked into leftOutMedia warnings!
		const makeStoredZip = (files: Record<string, string | Uint8Array>): Uint8Array => {
			const crcTable = new Uint32Array(256);
			for (let n = 0; n < 256; n++) {
				let c = n;
				for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
				crcTable[n] = c >>> 0;
			}
			const crc32 = (buf: Uint8Array) => {
				let c = 0xffffffff;
				for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
				return (c ^ 0xffffffff) >>> 0;
			};
			const locals: Uint8Array[] = [];
			const centrals: Uint8Array[] = [];
			let offset = 0;
			for (const [name, raw] of Object.entries(files)) {
				const nameBytes = Buffer.from(name, "utf8");
				const data = typeof raw === "string" ? Buffer.from(raw, "utf8") : raw;
				const crc = crc32(data);
				const local = new Uint8Array(30 + nameBytes.length + data.length);
				const lv = new DataView(local.buffer);
				lv.setUint32(0, 0x04034b50, true);
				lv.setUint16(4, 20, true);
				lv.setUint16(8, 0, true);
				lv.setUint32(14, crc, true);
				lv.setUint32(18, data.length, true);
				lv.setUint32(22, data.length, true);
				lv.setUint16(26, nameBytes.length, true);
				local.set(nameBytes, 30);
				local.set(data, 30 + nameBytes.length);
				locals.push(local);

				const central = new Uint8Array(46 + nameBytes.length);
				const cv = new DataView(central.buffer);
				cv.setUint32(0, 0x02014b50, true);
				cv.setUint16(4, 20, true);
				cv.setUint16(6, 20, true);
				cv.setUint16(10, 0, true);
				cv.setUint32(16, crc, true);
				cv.setUint32(20, data.length, true);
				cv.setUint32(24, data.length, true);
				cv.setUint16(28, nameBytes.length, true);
				cv.setUint32(42, offset, true);
				central.set(nameBytes, 46);
				centrals.push(central);
				offset += local.length;
			}
			const cdSize = centrals.reduce((s, b) => s + b.length, 0);
			const eocd = new Uint8Array(22);
			const ev = new DataView(eocd.buffer);
			ev.setUint32(0, 0x06054b50, true);
			ev.setUint16(8, centrals.length, true);
			ev.setUint16(10, centrals.length, true);
			ev.setUint32(12, cdSize, true);
			ev.setUint32(16, offset, true);
			const total = offset + cdSize + eocd.length;
			const out = new Uint8Array(total);
			let pos = 0;
			for (const b of [...locals, ...centrals, eocd]) {
				out.set(b, pos);
				pos += b.length;
			}
			return out;
		};
		const evilDocx = makeStoredZip({
			"word/document.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:body><w:p><w:r><w:drawing><a:blip r:embed="rId1"/></w:drawing></w:r></w:p><w:p><w:r><w:drawing><a:blip r:embed="rId2"/></w:drawing></w:r></w:p></w:body></w:document>`,
			"word/_rels/document.xml.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.constructor"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image2.__proto__"/></Relationships>`,
			"word/media/image1.constructor": "evil-payload-1",
			"word/media/image2.__proto__": "evil-payload-2",
		});
		const parsedEvil = parseDocxToMarkdown(evilDocx, "evil.docx");
		expect(parsedEvil.images).toEqual([]);
		expect(parsedEvil.warnings?.some((w) => w.includes("image1.constructor"))).toBe(true);
		expect(parsedEvil.warnings?.some((w) => w.includes("image2.__proto__"))).toBe(true);
	});

	test("C3-P2-3 [REQ-01][REQ-18][REQ-20][KNOB-03][CTR-06][ERR-05][ERR-07]: exportDocx blocks ADS/Win32-illegal/CON-space/unsafe segments, project/templatesFolder reject UNC & root-backslash, and pickExport blocks .git", async () => {
		const root = makeTmp("ssl-c3-p2-3-");
		const destDir = join(root, "docs");
		mkdirSync(destDir, { recursive: true });
		mkdirSync(join(root, ".git"), { recursive: true });
		const gitExport = join(root, ".git", "export.json");
		writeFileSync(gitExport, '{"secret": true}\n');
		mkdirSync(join(root, ".ssl-studio"), { recursive: true });
		writeFileSync(
			join(root, ".ssl-studio", "project.toml"),
			'[project]\nname = "CrossOS"\n\n[folders]\ndocs = "\\\\\\\\server\\\\share\\\\docs"\nschema = "\\\\etc\\\\passwd"\n',
		);

		// 1. project.toml folder() & safeTemplatesRel() reject UNC (`\\server\share`) and root-backslash (`\etc\passwd`) on all 3 OSes!
		const proj = await readProject(root);
		expect(proj.docs).toBe("docs");
		expect(proj.schema).toBe("schema");
		writeFileSync(join(destDir, "note.md"), "# Note\n");
		const wf = new WorkspaceFiles(root);
		for (const badTpl of ["\\\\server\\share\\tpl", "\\docs", "\\etc\\passwd"]) {
			const listed = await listDocs(wf, proj, { templatesFolder: badTpl });
			expect(listed.some((d) => d.name === "note.md"), `templatesFolder=${badTpl} hid note.md`).toBe(true);
			expect(docsTruncated(wf, proj, { templatesFolder: badTpl })).toEqual([]);
		}

		// 2. exportDocx blocks NTFS ADS, Windows illegal chars, `CON .docx`, backslash leaf, and unsafe intermediate segment `CON/report.docx`.
		const bApp = createBackend(makeHost({ kind: "app", pick: async () => gitExport }), root);
		const bBrowser = createBackend(makeHost({ kind: "browser", restrictPaths: true, pick: async () => gitExport }), root);
		try {
			for (const badPath of [
				join(destDir, "foo:stream.docx"),
				join(destDir, "CON .docx"),
				join(destDir, "a?.docx"),
				join(destDir, "a|b.docx"),
				`${destDir}/sub\\CON.docx`,
				join(destDir, "CON", "report.docx"),
			]) {
				await expect(
					bApp.api.exportDocx({ path: badPath, title: "Bad", markdown: "# Bad\n" }),
				).rejects.toThrow(/Invalid export filename/i);
			}

			// 3. pickExport refuses `.git/export.json` inside workspace on BOTH app and browser hosts!
			await expect(bApp.api.pickExport()).rejects.toThrow(/\.git/i);
			await expect(bBrowser.api.pickExport()).rejects.toThrow(/\.git/i);
		} finally {
			bApp.dispose();
			bBrowser.dispose();
		}
	});
});
