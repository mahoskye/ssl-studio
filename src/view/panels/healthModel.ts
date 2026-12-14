// Pure scoping, triage, and accordion state helpers for the Health panel.
// Separates active-document telemetry from workspace-wide project governance so
// the panel stays calm, scannable, and immediately relevant to the open file.
import { createSignal } from "solid-js";
import type { DocCheck } from "../../shared/docChecks";
import { baseName } from "../../shared/paths";
import type { AuditCitationIssue, DocFile, OpenTaskItem, SchemaDriftItem, UndocumentedSchemaRef, WorkspaceDocIssue } from "../../shared/protocol";
import { redactSecrets } from "../../shared/redact";

export type HealthScope = "file" | "project";

export type ActiveFileKind = "ssl" | "markdown" | "sql" | "registry" | "other" | "none";

export type ProjectSectionId =
	| "truncated"
	| "drift"
	| "work"
	| "citations"
	| "docIssues"
	| "tasks"
	| "undoc"
	| "orphans"
	| "registries"
	| "projectFiles";

export type HealthTone = "ok" | "warn" | "error" | "note";

export type ProjectSectionCounts = {
	truncated: number;
	drift: number;
	workTotal: number;
	workWarnings: number;
	citationsTotal: number;
	citationWarnings: number;
	docIssuesTotal: number;
	docIssueWarnings: number;
	tasks: number;
	undoc: number;
	orphans: number;
	registries: number;
	projectFilesTotal: number;
	projectFilesAttention: number;
};

export type ProjectHealthSummary = {
	warnings: number;
	tasks: number;
	notes: number;
	/** Total attention count excluding normal completed project files and registries. */
	attention: number;
	clean: boolean;
};

export type ActiveFileHealthInput = {
	path: string | null | undefined;
	canonicalize: (p: string) => string;
	hasSslSize: boolean;
	isRegistry: boolean;
	sizeAlert: "ok" | "near" | "over";
	findingsCount: number;
	findingErrors: number;
	findingWarnings: number;
	checks: readonly DocCheck[];
	docIssues: readonly WorkspaceDocIssue[];
	citations: readonly AuditCitationIssue[];
	schemaDrift: readonly SchemaDriftItem[];
	undocRefs: readonly UndocumentedSchemaRef[];
	openTasks: readonly OpenTaskItem[];
};

export type ActiveFileHealthSlice = {
	kind: ActiveFileKind;
	checks: DocCheck[];
	docIssues: WorkspaceDocIssue[];
	citations: AuditCitationIssue[];
	schemaDrift: SchemaDriftItem[];
	undocRefs: UndocumentedSchemaRef[];
	openTasks: OpenTaskItem[];
	warnings: number;
	errors: number;
	notes: number;
	/** Count shown on the Current File scope tab badge (0 hides badge). */
	badgeCount: number;
	tone: HealthTone;
	statusLabel: string;
	clean: boolean;
};

/**
 * Reactive request bridge so shell chrome (StatusBar size badge, EditorGroup banners,
 * and selftests) can focus the exact Health scope tab without circular imports.
 */
const [healthScopeReq, setHealthScopeReq] = createSignal<{ scope: HealthScope; seq: number } | null>(null);
let scopeSeq = 0;

export { healthScopeReq };

export function requestHealthScope(scope: HealthScope): void {
	setHealthScopeReq({ scope, seq: ++scopeSeq });
}

/** Clears any pending Health scope navigation request and resets the sequence counter on full workspace reset. */
export function clearHealthScopeRequest(): void {
	scopeSeq = 0;
	setHealthScopeReq(null);
}

/** Classifies the currently active file for tailored active-document health sections. */
export function classifyHealthFile(
	path: string | null | undefined,
	opts: { hasSslSize?: boolean; isRegistry?: boolean } = {},
): ActiveFileKind {
	if (!path) return "none";
	const name = baseName(path).toLowerCase();
	if (opts.hasSslSize || /\.(?:ssl|srvscr)(?:\.txt)?$/i.test(name)) return "ssl";
	if (/\.(?:md|markdown)$/i.test(name)) return "markdown";
	if (/\.(?:sql|ds|ddl|pks|pkb|pls|pgsql|mysql)$/i.test(name) || /\.ds\.txt$/i.test(name)) return "sql";
	if (opts.isRegistry || /\.(?:csv|tsv|tab)$/i.test(name)) return "registry";
	return "other";
}

/**
 * Counts Activity Bar Health badge warnings (`Q1`): includes Work warnings,
 * docAudit warnings, and truncated doc folders, while excluding unconfigured
 * project setup files (`projectFilesAttention`) so new folders aren't nagged.
 */
export function countActivityHealthWarnings(
	checks: readonly Pick<DocCheck, "level">[],
	auditIssues: readonly Pick<WorkspaceDocIssue, "level">[],
	truncatedFoldersCount: number,
): number {
	return (
		checks.filter((c) => c.level === "warn").length +
		auditIssues.filter((i) => i.level === "warn").length +
		Math.max(0, truncatedFoldersCount)
	);
}

/**
 * Filters active-file Monaco diagnostics before summing into `sliceActiveFileHealth`:
 * for Markdown files, `doc-tables` (`code: "table-rule", source: "docs"`) notes are
 * already emitted by `docAudit` (`kind: "table"`), so exclude them to prevent double-counting.
 */
export function deduplicateActiveFileFindings<T extends { code?: string; source?: string }>(
	kind: ActiveFileKind,
	findings: readonly T[],
	hasAuditTableIssues: boolean,
): T[] {
	if (kind !== "markdown" || !hasAuditTableIssues) return [...findings];
	return findings.filter((d) => !(d.code === "table-rule" && d.source === "docs"));
}

/**
 * Formats a house-style size meter reading and percentage width safely, handling
 * disabled limits (`<= 0` or non-finite) without dividing by zero (`NaN%` / `"/ 0"`).
 */
export function formatMeterReading(
	value: number,
	limit: number,
	unit?: string,
): { text: string; pct: number; disabled: boolean } {
	const fmtVal = unit === "KB" ? (value / 1024).toFixed(1) : String(value);
	const suffix = unit ? ` ${unit}` : "";
	if (!Number.isFinite(limit) || limit <= 0) {
		return { text: `${fmtVal}${suffix} (no limit)`, pct: 0, disabled: true };
	}
	const fmtLimit = unit === "KB" ? String(limit / 1024) : String(limit);
	const pct = Math.max(0, Math.min(100, (value / limit) * 100));
	return { text: `${fmtVal} / ${fmtLimit}${suffix}`, pct, disabled: false };
}

/** Counts workspace-wide warnings, open tasks, and notes for the Project overview strip and tab badge. */
export function summarizeProjectHealth(counts: ProjectSectionCounts): ProjectHealthSummary {
	const warnings =
		counts.truncated +
		counts.drift +
		counts.workWarnings +
		counts.citationWarnings +
		counts.docIssueWarnings +
		counts.projectFilesAttention;
	const notes =
		Math.max(0, counts.workTotal - counts.workWarnings) +
		Math.max(0, counts.citationsTotal - counts.citationWarnings) +
		Math.max(0, counts.docIssuesTotal - counts.docIssueWarnings) +
		counts.undoc +
		counts.orphans;
	const tasks = counts.tasks;
	const attention = warnings + notes + tasks;
	return { warnings, tasks, notes, attention, clean: attention === 0 };
}

/**
 * Computes calm, high-signal default expansion state for each Project accordion section.
 * Only sections carrying active warnings open by default; informational lists stay collapsed
 * with their count badges visible until expanded (or revealed automatically while filtering).
 */
export function defaultProjectSectionOpen(section: ProjectSectionId, counts: ProjectSectionCounts): boolean {
	const hasAnyWarning =
		counts.truncated > 0 ||
		counts.drift > 0 ||
		counts.workWarnings > 0 ||
		counts.citationWarnings > 0 ||
		counts.docIssueWarnings > 0 ||
		counts.projectFilesAttention > 0;

	switch (section) {
		case "truncated":
			return counts.truncated > 0;
		case "drift":
			return counts.drift > 0;
		case "work":
			return counts.workTotal > 0;
		case "citations":
			return counts.citationWarnings > 0;
		case "docIssues":
			return counts.docIssueWarnings > 0;
		case "projectFiles":
			return counts.projectFilesAttention > 0;
		case "registries":
			return counts.registries > 0 && !hasAnyWarning;
		case "tasks":
		case "undoc":
		case "orphans":
			return false;
	}
}

/**
 * Resolves whether a Project accordion section should be expanded right now.
 * Explicit user toggles win; active text search or ticket/warnings filtering auto-expands
 * non-empty sections so matching results are never hidden behind a closed chevron.
 */
export function isProjectSectionOpen(
	section: ProjectSectionId,
	counts: ProjectSectionCounts,
	overrides: Readonly<Partial<Record<ProjectSectionId, boolean>>>,
	isFiltering: boolean,
): boolean {
	const explicit = overrides[section];
	if (typeof explicit === "boolean") return explicit;
	if (isFiltering) return true;
	return defaultProjectSectionOpen(section, counts);
}

/** Counts project root files needing setup (missing or untouched template). */
export function countProjectFileAttention(projectFiles: readonly Pick<DocFile, "exists" | "untouched">[]): number {
	return projectFiles.filter((f) => !f.exists || Boolean(f.untouched)).length;
}

/** Slices workspace checks and audit items down to only what pertains to the currently open file. */
export function sliceActiveFileHealth(input: ActiveFileHealthInput): ActiveFileHealthSlice {
	const kind = classifyHealthFile(input.path, {
		hasSslSize: input.hasSslSize,
		isRegistry: input.isRegistry,
	});
	if (!input.path || kind === "none") {
		return {
			kind: "none",
			checks: [],
			docIssues: [],
			citations: [],
			schemaDrift: [],
			undocRefs: [],
			openTasks: [],
			warnings: 0,
			errors: 0,
			notes: 0,
			badgeCount: 0,
			tone: "ok",
			statusLabel: "No file open",
			clean: true,
		};
	}

	const targetKey = input.canonicalize(input.path);
	const samePath = (p: string | undefined) => Boolean(p && input.canonicalize(p) === targetKey);

	const checks = input.checks.filter((c) => samePath(c.path));
	const docIssues = input.docIssues.filter((i) => samePath(i.path));
	const citations = input.citations.filter((c) => samePath(c.docPath) || samePath(c.targetPath));
	const schemaDrift = input.schemaDrift.filter((d) => samePath(d.schemaPath) || samePath(d.sqlPath));
	const undocRefs = input.undocRefs.filter((r) => samePath(r.path));
	const openTasks = input.openTasks.filter((t) => samePath(t.path));

	const errors = input.findingErrors + (input.sizeAlert === "over" ? 1 : 0);
	const warnings =
		input.findingWarnings +
		(input.sizeAlert === "near" ? 1 : 0) +
		checks.filter((c) => c.level === "warn").length +
		docIssues.filter((i) => i.level === "warn").length +
		citations.filter((c) => c.level === "warn").length +
		schemaDrift.length;
	const otherFindings = Math.max(0, input.findingsCount - input.findingErrors - input.findingWarnings);
	const notes =
		otherFindings +
		checks.filter((c) => c.level !== "warn").length +
		docIssues.filter((i) => i.level !== "warn").length +
		citations.filter((c) => c.level !== "warn").length +
		undocRefs.length;

	const badgeCount = errors + warnings > 0 ? errors + warnings : notes + openTasks.length;
	const clean = errors === 0 && warnings === 0 && notes === 0 && openTasks.length === 0;

	let tone: HealthTone = "ok";
	let statusLabel = "Healthy";
	if (input.sizeAlert === "over") {
		tone = "error";
		statusLabel = errors > 1 ? `Over limit · ${errors} errors` : "Over size limit";
	} else if (errors > 0) {
		tone = "error";
		statusLabel = `${errors} ${errors === 1 ? "error" : "errors"}`;
	} else if (input.sizeAlert === "near") {
		tone = "warn";
		statusLabel = warnings > 1 ? `Near limit · ${warnings} warnings` : "Near size limit";
	} else if (warnings > 0) {
		tone = "warn";
		statusLabel = `${warnings} ${warnings === 1 ? "warning" : "warnings"}`;
	} else if (notes > 0) {
		tone = "note";
		statusLabel = `${notes} ${notes === 1 ? "note" : "notes"}`;
	} else if (openTasks.length > 0) {
		tone = "note";
		statusLabel = `${openTasks.length} open ${openTasks.length === 1 ? "task" : "tasks"}`;
	}

	return {
		kind,
		checks,
		docIssues,
		citations,
		schemaDrift,
		undocRefs,
		openTasks,
		warnings,
		errors,
		notes,
		badgeCount,
		tone,
		statusLabel,
		clean,
	};
}

/** Computes worst house-style size alert across Bytes, Code lines, and Banner changes. */
export function worstSizeAlert(
	levels: readonly ("ok" | "near" | "over")[],
): "ok" | "near" | "over" {
	if (levels.includes("over")) return "over";
	if (levels.includes("near")) return "near";
	return "ok";
}

/** Human-readable status for a project setup file (`project.toml`, `README`, `AGENTS`, `STATE`). */
export function formatProjectFileState(file: Pick<DocFile, "exists" | "untouched">): string {
	return !file.exists ? "missing" : file.untouched ? "still the template text" : "written";
}

/** Whether activating a Project setup file row is allowed (missing files cannot be created when Primary is RO). */
export function canActivateProjectFile(file: Pick<DocFile, "exists">, primaryReadOnly: boolean): boolean {
	return file.exists || !primaryReadOnly;
}

/** Filters a Project setup file row against the Health filter mode (`all`/`warnings`/`ticket`) and query. */
export function projectFileMatchesFilter(
	file: Pick<DocFile, "exists" | "untouched" | "name" | "path">,
	opts: {
		mode: "all" | "ticket" | "warnings";
		query: string;
		inActiveTicket: boolean;
		label?: string;
		fileMeta?: string;
	},
): boolean {
	const needsAttention = !file.exists || Boolean(file.untouched);
	if (opts.mode === "warnings" && !needsAttention) return false;
	if (opts.mode === "ticket" && !opts.inActiveTicket) return false;
	const q = opts.query.trim().toLowerCase();
	if (!q) return true;
	const hay = [opts.label, opts.fileMeta, file.name, file.path, formatProjectFileState(file)]
		.filter(Boolean)
		.join(" ")
		.toLowerCase();
	return q.split(/\s+/).every((w) => hay.includes(w));
}

export type HealthReportInput = {
	workspaceName: string;
	mode: "all" | "ticket" | "warnings";
	activeTicketKey?: string;
	query: string;
	rel: (path: string) => string;
	activeScript?: {
		path: string;
		bytes: number;
		codeLines: number;
		historyEntries: number;
		limits: { bytes: number; codeLines: number; historyEntries: number };
		findingsCount: number;
	} | null;
	projectFiles: readonly Pick<DocFile, "name" | "exists" | "untouched">[];
	checks: readonly Pick<DocCheck, "level" | "text">[];
	docIssues: readonly Pick<WorkspaceDocIssue, "level" | "path" | "line" | "message">[];
	schemaDrift: readonly SchemaDriftItem[];
	undocRefs: readonly UndocumentedSchemaRef[];
	truncated: readonly { folder: string; limit: number }[];
	openTasks: readonly Pick<OpenTaskItem, "ticket" | "text" | "path" | "line">[];
	citations: readonly Pick<AuditCitationIssue, "kind" | "docPath" | "docLine" | "text">[];
	orphans: readonly string[];
	registries: readonly { title: string; counted: boolean; done: number; total: number }[];
};

function mdSingleLine(raw: string): string {
	return redactSecrets(raw)
		.replace(/[\r\n\u2028\u2029]+/g, " ")
		.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
		.trim();
}

function mdCodeSpan(raw: string): string {
	const clean = mdSingleLine(raw);
	let maxRun = 0;
	for (const m of clean.matchAll(/`+/g)) {
		if (m[0].length > maxRun) maxRun = m[0].length;
	}
	const fence = "`".repeat(maxRun + 1);
	const pad =
		clean.startsWith("`") ||
		clean.endsWith("`") ||
		(clean.startsWith(" ") && clean.endsWith(" ") && clean.trim().length > 0)
			? " "
			: "";
	return `${fence}${pad}${clean}${pad}${fence}`;
}

function mdBold(raw: string): string {
	return `**${mdSingleLine(raw).replace(/\\/g, "\\\\").replace(/\*/g, "\\*")}**`;
}

/** Formats a Markdown Health report honoring disabled size limits (`<= 0`), active Health filters (`D3`), secret redaction, and Markdown injection safety. */
export function formatHealthReport(input: HealthReportInput): string {
	const lines: string[] = [`# Health Report — ${mdSingleLine(input.workspaceName)}`, ""];
	const trimmedQuery = mdSingleLine(input.query);
	if (input.mode !== "all" || trimmedQuery) {
		const modeLabel =
			input.mode === "ticket"
				? `Active ticket (${mdSingleLine(input.activeTicketKey ?? "")})`
				: input.mode === "warnings"
					? "Warnings only"
					: "All";
		lines.push(`> Filter: ${modeLabel}${trimmedQuery ? ` · "${trimmedQuery}"` : ""}`, "");
	}
	if (input.activeScript) {
		const s = input.activeScript;
		lines.push(`## Active script (${mdSingleLine(input.rel(s.path))})`, "");
		lines.push(`- Size: ${formatMeterReading(s.bytes, s.limits.bytes, "KB").text}`);
		lines.push(`- Code lines: ${formatMeterReading(s.codeLines, s.limits.codeLines).text}`);
		lines.push(`- Banner changes: ${formatMeterReading(s.historyEntries, s.limits.historyEntries).text}`);
		lines.push(`- Findings: ${s.findingsCount}`);
		lines.push("");
	}
	if (input.projectFiles.length) {
		lines.push("## Project files", "");
		for (const f of input.projectFiles) lines.push(`- ${mdSingleLine(f.name)}: ${formatProjectFileState(f)}`);
		lines.push("");
	}
	if (input.checks.length) {
		lines.push(`## Work checks (${input.checks.length})`, "");
		for (const c of input.checks) lines.push(`- [${mdSingleLine(c.level)}] ${mdSingleLine(c.text)}`);
		lines.push("");
	}
	if (input.docIssues.length) {
		lines.push(`## Document checks (${input.docIssues.length})`, "");
		for (const i of input.docIssues) lines.push(`- [${mdSingleLine(i.level)}] ${mdCodeSpan(`${input.rel(i.path)}:${i.line}`)} — ${mdSingleLine(i.message)}`);
		lines.push("");
	}
	if (input.schemaDrift.length) {
		lines.push(`## Schema drift (${input.schemaDrift.length})`, "");
		for (const d of input.schemaDrift) {
			const parts = [
				d.added.length ? `+${d.added.length} added` : "",
				d.modified.length ? `~${d.modified.length} changed` : "",
				d.dropped.length ? `-${d.dropped.length} dropped` : "",
			].filter(Boolean);
			lines.push(`- ${mdBold(d.table)} (${mdCodeSpan(input.rel(d.schemaPath))} vs ${mdCodeSpan(input.rel(d.sqlPath))}): ${parts.join(", ")}`);
		}
		lines.push("");
	}
	if (input.undocRefs.length) {
		lines.push(`## Undocumented SQL / .ds tables (${input.undocRefs.length})`, "");
		for (const r of input.undocRefs) lines.push(`- ${mdCodeSpan(r.object)} in ${mdCodeSpan(`${input.rel(r.path)}:${r.line}`)}`);
		lines.push("");
	}
	if (input.truncated.length) {
		lines.push(`## Truncated doc folders (${input.truncated.length})`, "");
		for (const t of input.truncated) lines.push(`- ${mdCodeSpan(`${t.folder}/`)} reached the ${t.limit}-file scan limit`);
		lines.push("");
	}
	if (input.openTasks.length) {
		lines.push(`## Open tasks (${input.openTasks.length})`, "");
		for (const t of input.openTasks) {
			lines.push(`- [ ] ${t.ticket ? `${mdBold(t.ticket)} ` : ""}${mdSingleLine(t.text)} (${mdCodeSpan(`${input.rel(t.path)}:${t.line}`)})`);
		}
		lines.push("");
	}
	if (input.citations.length) {
		lines.push(`## Code citations (${input.citations.length})`, "");
		for (const c of input.citations) lines.push(`- [${mdSingleLine(c.kind)}] ${mdCodeSpan(`${input.rel(c.docPath)}:${c.docLine}`)} — ${mdSingleLine(c.text)}`);
		lines.push("");
	}
	if (input.orphans.length) {
		lines.push(`## Unused attachments (${input.orphans.length})`, "");
		for (const p of input.orphans) lines.push(`- ${mdCodeSpan(input.rel(p))}`);
		lines.push("");
	}
	if (input.registries.length) {
		lines.push("## Registries", "");
		for (const r of input.registries) {
			const rowWord = r.total === 1 ? "row" : "rows";
			lines.push(`- ${mdSingleLine(r.title)}: ${r.counted ? `${r.done} of ${r.total} done` : `${r.total} ${rowWord}`}`);
		}
		lines.push("");
	}
	return `${redactSecrets(lines.join("\n").trimEnd())}\n`;
}
