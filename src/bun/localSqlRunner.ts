// Built-in local SQL Data Source & `.sql` fixture runner using ephemeral in-memory bun:sqlite (ADR 0015, 0038, 0055).
// Operates strictly on SQL text and SQL-mode data source directives — contains no SSL parser.
import { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
	coerceDebugParamValue,
	type DebugDataSourceResult,
	type DebugDbDiff,
	type DebugParamInput,
	type DebugSqlEvent,
	type DebugTableDiff,
} from "../shared/debugProtocol";
import { splitAtLine } from "../shared/sqlDataSource";
import { decode } from "./encoding";
import { fileKey, isPathInsideRoot } from "./workspace";

const DEFAULT_MAX_ROWS = 1000;
const HARD_MAX_ROWS = 10_000;
const MAX_SQL_FILE_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_FIXTURE_BYTES = 16 * 1024 * 1024;
const MAX_WORKER_STDOUT_BYTES = 16 * 1024 * 1024;
const MAX_WORKER_STDERR_BYTES = 256 * 1024;
const SNAPSHOT_MAX_ROWS_PER_TABLE = 5000;
const DEFAULT_LOCAL_SQL_TIMEOUT_MS = 15_000;

export type LocalSqlRunOptions = {
	sqlText: string;
	isDataSource: boolean;
	/** Optional 0-based line where SQL body starts (from `sqlBodyStart` / LSP lexical tokens, ADR 0038). */
	sqlStartLine?: number | null;
	parameters: DebugParamInput[];
	fixturePaths: string[];
	/** The files were ticked by hand, not found: what a missing table's message says to do about it. */
	fixturesChosen?: boolean;
	/** Optional workspace root used to re-verify fixture confinement inside worker/direct calls. */
	workspaceRoot?: string;
	/** Optional list of workspace roots for multi-root workspaces. */
	workspaceRoots?: string[];
	rollback?: boolean;
	maxRows?: number;
};

export type LocalSqlRunOutput = {
	result: DebugDataSourceResult;
	sqlEvents: DebugSqlEvent[];
	dbDiff: DebugDbDiff;
	elapsedMs: number;
	warnings: string[];
	/** Which of the files the tables come from were not run, or not in full, and why. One line, or none. */
	note?: string;
};

/** Thrown when a target SQL statement fails after partial SQL trace events have been recorded. */
export class LocalSqlExecutionError extends Error {
	constructor(
		message: string,
		readonly sqlEvents: DebugSqlEvent[],
		readonly elapsedMs: number,
		readonly note?: string,
	) {
		super(message);
		this.name = "LocalSqlExecutionError";
	}
}

function stripInlineSqlComment(val: string): string {
	let out = "";
	let i = 0;
	while (i < val.length) {
		const ch = val[i]!;
		const next = i + 1 < val.length ? val[i + 1]! : "";
		if (ch === "'" || ch === '"' || ch === "[" || ch === "`") {
			const end = skipQuotedSqlToken(val, i);
			out += val.slice(i, end);
			i = end;
			continue;
		}
		if (ch === "-" && next === "-") {
			const nl = val.indexOf("\n", i + 2);
			if (nl < 0) break;
			out += "\n";
			i = nl + 1;
			continue;
		}
		if (ch === "/" && next === "*") {
			const end = val.indexOf("*/", i + 2);
			if (end < 0) break;
			i = end + 2;
			continue;
		}
		out += ch;
		i++;
	}
	return out.trim().replace(/;+\s*$/, "").trim();
}

/** Finds the first `;` starting at `start` outside quotes/comments, or `-1` if none. */
function findDirectiveSemicolon(raw: string, start: number): number {
	let i = start;
	const len = raw.length;
	while (i < len) {
		const ch = raw[i]!;
		const next = i + 1 < len ? raw[i + 1]! : "";
		if (ch === "-" && next === "-") {
			const nl = raw.indexOf("\n", i + 2);
			i = nl < 0 ? len : nl + 1;
			continue;
		}
		if (ch === "/" && next === "*") {
			const end = raw.indexOf("*/", i + 2);
			i = end < 0 ? len : end + 2;
			continue;
		}
		if (ch === "'" || ch === '"' || ch === "[" || ch === "`") {
			i = skipQuotedSqlToken(raw, i);
			continue;
		}
		if (ch === ";") return i;
		i++;
	}
	return -1;
}

const SQL_STMT_START_RE =
	/^\(*\s*(?:SELECT|WITH|INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|REPLACE|VALUES|PRAGMA|EXPLAIN|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|ATTACH|DETACH|VACUUM|ANALYZE|REINDEX|MERGE|EXEC|EXECUTE|CALL)\b/i;
const SQL_NON_STANDALONE_BARE_KW_RE =
	/^\s*(?:SELECT|WITH|INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|REPLACE|VALUES|PRAGMA|EXPLAIN|ATTACH|DETACH|SAVEPOINT|RELEASE|MERGE|EXEC|EXECUTE|CALL)\s*(?:,|;|$)/i;
const SQL_STANDALONE_BARE_KW_RE = /^\s*(?:BEGIN|COMMIT|ROLLBACK|VACUUM|ANALYZE|REINDEX)\s*(?:,|;|$)/i;

/**
 * Scans a leading data-source directive starting at `directiveStart` (up to `semi` or EOF),
 * tracking SQL quotes and single-/multi-line comments accurately across newlines.
 * Detects cleanly when a semicolon-less directive crosses into a subsequent `:DIRECTIVE`
 * or SQL statement (even on the same line after an inline `/* ... *\/` comment, across multi-line
 * block comments, or across multi-line quoted string defaults).
 */
function inspectDirectiveBoundary(
	text: string,
	directiveStart: number,
	lineEnd: number,
	semi: number,
): { crosses: boolean; fallbackEnd: number; fallbackNext: number } {
	const len = text.length;
	const limit = semi >= 0 ? semi : len;
	let fallbackEnd = lineEnd < 0 ? len : lineEnd;
	let fallbackNext = lineEnd < 0 ? len : lineEnd + 1;

	let i = directiveStart;
	let atLineStart = false;
	let afterBlockComment = false;
	let lastSigChar = "";

	while (i < limit) {
		const ch = text[i]!;
		const next = i + 1 < limit ? text[i + 1]! : "";
		if (ch === "\n") {
			atLineStart = true;
			afterBlockComment = false;
			i++;
			continue;
		}
		if (ch === " " || ch === "\t" || ch === "\r") {
			i++;
			continue;
		}
		if (ch === "-" && next === "-") {
			const nl = text.indexOf("\n", i + 2);
			if (nl < 0 || nl >= limit) break;
			i = nl + 1;
			atLineStart = true;
			afterBlockComment = false;
			continue;
		}
		if (ch === "/" && next === "*") {
			const openedBeforeLineEnd = lineEnd >= 0 && i < lineEnd;
			const closeIdx = text.indexOf("*/", i + 2);
			if (closeIdx < 0 || closeIdx >= limit) {
				if (openedBeforeLineEnd) {
					fallbackEnd = limit;
					fallbackNext = limit;
				}
				break;
			}
			if (text.slice(i + 2, closeIdx).includes("\n")) {
				atLineStart = true;
			}
			const afterComment = closeIdx + 2;
			if (openedBeforeLineEnd && afterComment > fallbackEnd) {
				fallbackEnd = afterComment;
				fallbackNext = afterComment;
			}
			afterBlockComment = true;
			i = afterComment;
			continue;
		}
		if (ch === "'" || ch === '"' || ch === "[" || ch === "`") {
			const openedBeforeLineEnd = lineEnd >= 0 && i < lineEnd;
			const afterQuote = Math.min(limit, skipQuotedSqlToken(text, i));
			if (openedBeforeLineEnd && afterQuote > fallbackEnd) {
				fallbackEnd = afterQuote;
				fallbackNext = afterQuote;
			}
			atLineStart = false;
			afterBlockComment = false;
			lastSigChar = ch;
			i = afterQuote;
			continue;
		}
		const pastFirstLine = lineEnd >= 0 && i > lineEnd && atLineStart;
		if (i > directiveStart && (pastFirstLine || afterBlockComment)) {
			// Another directive (`:NULLASBLANK`, `:PARAMETERS`) — not assignment operator `:=`!
			if (ch === ":" && next !== "=") {
				return { crosses: true, fallbackEnd: i, fallbackNext: i };
			}
			const rest = text.slice(i, limit);
			if (SQL_STMT_START_RE.test(rest)) {
				const isParamIdent =
					SQL_NON_STANDALONE_BARE_KW_RE.test(rest) ||
					(lastSigChar === "," && SQL_STANDALONE_BARE_KW_RE.test(rest));
				if (!isParamIdent) {
					return { crosses: true, fallbackEnd: i, fallbackNext: i };
				}
			}
		}
		atLineStart = false;
		afterBlockComment = false;
		lastSigChar = ch;
		i++;
	}
	return { crosses: false, fallbackEnd, fallbackNext };
}

/**
 * Splits a SQL-mode `.ds` file into leading data-source directives (`:NULLASBLANK := true;`,
 * `:INVARIANTDATECOLUMNS := ...;`, `:PARAMETERS ...;`) and the SQL body, preserving SQL
 * on the same line after a directive or `/* ... *\/` comment and handling `;` inside quotes.
 */
export function stripSqlDataSourceDirectives(
	raw: string,
	sqlStartLine?: number | null,
): { sql: string; nullAsBlank: boolean; directives: string[] } {
	const directives: string[] = [];
	let nullAsBlank = false;

	const scanDirectives = (text: string, sslHeader = false, fullHeader = false): number => {
		let i = 0;
		const len = text.length;
		while (i < len) {
			while (i < len && /\s/.test(text[i]!)) i++;
			if (i >= len) break;
			if (text[i] === "-" && text[i + 1] === "-") {
				const nl = text.indexOf("\n", i + 2);
				i = nl < 0 ? len : nl + 1;
				continue;
			}
			if (text[i] === "/" && text[i + 1] === "*") {
				const end = text.indexOf("*/", i + 2);
				if (end < 0) {
					if (sslHeader) {
						const semi = text.indexOf(";", i + 2);
						if (semi >= 0) {
							i = semi + 1;
							continue;
						}
					}
					return len;
				}
				i = end + 2;
				while (i < len && (text[i] === " " || text[i] === "\t")) i++;
				if (text[i] === ";") i++;
				continue;
			}
			if (text[i] === ":") {
				const semi = findDirectiveSemicolon(text, i);
				const lineEnd = text.indexOf("\n", i);
				const bound = inspectDirectiveBoundary(text, i, lineEnd, semi);
				const useSemi = !bound.crosses && semi >= 0;
				const endPos = useSemi ? semi : bound.fallbackEnd;
				const nextPos = useSemi ? semi + 1 : bound.fallbackNext;
				const snippet = text.slice(i, endPos).trim();
				const assignMatch = /^:([A-Za-z_][A-Za-z0-9_]*)\s*:=\s*([\s\S]+)$/.exec(snippet);
				if (assignMatch) {
					const name = assignMatch[1]!.toUpperCase();
					const cleaned = stripInlineSqlComment(assignMatch[2]!);
					directives.push(`${name}=${cleaned}`);
					if (name === "NULLASBLANK") {
						const low = cleaned.toLowerCase();
						nullAsBlank = low === "true" || low === ".t." || low === "1";
					}
					i = nextPos;
					continue;
				}
				const kwMatch = /^:(PARAMETERS|DEFAULT)\b/i.exec(snippet);
				if (kwMatch) {
					directives.push(kwMatch[1]!.toUpperCase());
					i = nextPos;
					continue;
				}
				// When LSP already isolated the SSL header above `sqlStartLine`, skip past any other `:DIRECTIVE ...;`
				// statement (e.g. `:DECLARE`, `:INCLUDE`) rather than breaking early and dropping `:NULLASBLANK := true;`.
				if (fullHeader) {
					i = nextPos > i ? nextPos : i + 1;
					continue;
				}
			}
			if (fullHeader) {
				// Advance past any non-colon statement inside the LSP-identified header so later directives still parse.
				const semi = findDirectiveSemicolon(text, i);
				const nl = text.indexOf("\n", i);
				if (semi >= 0 && (nl < 0 || semi < nl)) i = semi + 1;
				else if (nl >= 0) i = nl + 1;
				else break;
				continue;
			}
			break;
		}
		return i;
	};

	// When LSP / sqlDataSource.ts already identified the SQL start line (ADR 0038), honor it directly.
	if (typeof sqlStartLine === "number" && Number.isInteger(sqlStartLine) && sqlStartLine > 0) {
		const { above, body } = splitAtLine(raw, sqlStartLine);
		scanDirectives(above, true, true);
		return { sql: body.trim(), nullAsBlank, directives };
	}

	// Even without LSP `sqlStartLine`, allow STARLIMS SSL `;`-terminated header banners (`/* ...;` with no `*/`).
	const bodyOffset = scanDirectives(raw, true, false);
	return {
		sql: raw.slice(bodyOffset).trim(),
		nullAsBlank,
		directives,
	};
}

/**
 * Skips a quoted/bracketed SQL token starting at `i` (`'...'`, `"..."`, `[...]`, or `` `...` ``),
 * returning the index immediately after its closing delimiter.
 */
function skipQuotedSqlToken(sql: string, start: number): number {
	const len = sql.length;
	const open = sql[start]!;
	const close = open === "[" ? "]" : open;
	let i = start + 1;
	while (i < len) {
		if (sql[i] === close) {
			if (i + 1 < len && sql[i + 1] === close) {
				i += 2;
				continue;
			}
			return i + 1;
		}
		i++;
	}
	return len;
}

/**
 * Splits a SQL script into individual statements on `;` outside SQL string literals, quoted/bracketed
 * identifiers, comments, and `CREATE TRIGGER ... BEGIN ... END` bodies.
 */
export function splitSqlStatements(sql: string): string[] {
	const out: string[] = [];
	let start = 0;
	let i = 0;
	const len = sql.length;
	let inTrigger = false;
	let triggerBeginDepth = 0;
	let triggerCaseDepth = 0;
	let seenCreate = false;

	const resetStmtState = () => {
		inTrigger = false;
		triggerBeginDepth = 0;
		triggerCaseDepth = 0;
		seenCreate = false;
	};

	while (i < len) {
		const ch = sql[i]!;
		const next = i + 1 < len ? sql[i + 1]! : "";
		if (ch === "-" && next === "-") {
			const nl = sql.indexOf("\n", i + 2);
			i = nl < 0 ? len : nl + 1;
			continue;
		}
		if (ch === "/" && next === "*") {
			const end = sql.indexOf("*/", i + 2);
			i = end < 0 ? len : end + 2;
			continue;
		}
		if (ch === "'" || ch === '"' || ch === "[" || ch === "`") {
			i = skipQuotedSqlToken(sql, i);
			continue;
		}
		// Track keywords for `CREATE [TEMP|TEMPORARY] TRIGGER ... BEGIN ... END;`
		// Only transition after `CREATE [TEMP|TEMPORARY]`; any other keyword (e.g. `TABLE`) clears `seenCreate`
		// so columns named `trigger`/`begin` inside `CREATE TABLE` never swallow subsequent statements.
		if (/[A-Za-z_]/.test(ch)) {
			const wordStart = i;
			i++;
			while (i < len && /[A-Za-z0-9_]/.test(sql[i]!)) i++;
			const word = sql.slice(wordStart, i).toUpperCase();
			if (!inTrigger) {
				if (word === "CREATE") {
					seenCreate = true;
				} else if (seenCreate && (word === "TEMP" || word === "TEMPORARY")) {
					// Stay in CREATE [TEMP|TEMPORARY] state.
				} else if (seenCreate && word === "TRIGGER") {
					inTrigger = true;
					seenCreate = false;
				} else {
					seenCreate = false;
				}
			} else {
				if (word === "BEGIN") {
					triggerBeginDepth++;
				} else if (word === "CASE") {
					triggerCaseDepth++;
				} else if (word === "END") {
					if (triggerCaseDepth > 0) triggerCaseDepth--;
					else if (triggerBeginDepth > 0) triggerBeginDepth--;
				}
			}
			continue;
		}
		if (ch === ";" && (!inTrigger || triggerBeginDepth === 0)) {
			const stmt = sql.slice(start, i).trim();
			if (stmt && hasExecutableSqlContent(stmt)) out.push(stmt);
			start = i + 1;
			resetStmtState();
		}
		i++;
	}
	const tail = sql.slice(start).trim();
	if (tail && hasExecutableSqlContent(tail)) out.push(tail);
	return out;
}

function hasExecutableSqlContent(sql: string): boolean {
	const stripped = stripLeadingSqlNoise(sql);
	return stripped.length > 0;
}

function stripLeadingSqlNoise(sql: string): string {
	let i = 0;
	const len = sql.length;
	while (i < len) {
		while (i < len && /\s/.test(sql[i]!)) i++;
		if (i >= len) break;
		if (sql[i] === "-" && sql[i + 1] === "-") {
			const nl = sql.indexOf("\n", i + 2);
			i = nl < 0 ? len : nl + 1;
			continue;
		}
		if (sql[i] === "/" && sql[i + 1] === "*") {
			const end = sql.indexOf("*/", i + 2);
			i = end < 0 ? len : end + 2;
			continue;
		}
		break;
	}
	return sql.slice(i);
}

function leadingSqlKeyword(sql: string): string {
	let rest = stripLeadingSqlNoise(sql);
	while (rest.startsWith("(")) {
		rest = stripLeadingSqlNoise(rest.slice(1));
	}
	const m = /^([A-Za-z_][A-Za-z0-9_]*)/.exec(rest);
	return m ? m[1]!.toUpperCase() : "";
}

const NO_ARG_READONLY_PRAGMAS = new Set(["DATABASE_LIST", "ENCODING"]);
const ARG_READONLY_PRAGMAS = new Set(["TABLE_INFO", "TABLE_XINFO", "INDEX_LIST", "INDEX_INFO", "INDEX_XINFO", "FOREIGN_KEY_LIST"]);
const SAFE_PRAGMA_ARG_RE = /^\(\s*(?:"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[(?:\]\]|[^\]])*\]|[A-Za-z_][A-Za-z0-9_]*)\s*\)$/;

function stripExplainPrefix(sql: string): string {
	let rest = stripLeadingSqlNoise(sql);
	const m = /^EXPLAIN\b/i.exec(rest);
	if (!m) return rest;
	rest = stripLeadingSqlNoise(rest.slice(m[0].length));
	const qp = /^QUERY\b/i.exec(rest);
	if (qp) {
		const afterQ = stripLeadingSqlNoise(rest.slice(qp[0].length));
		const pl = /^PLAN\b/i.exec(afterQ);
		if (pl) return stripLeadingSqlNoise(afterQ.slice(pl[0].length));
	}
	return rest;
}

/**
 * Enforces in-memory SQLite sandbox invariants (blocks host filesystem access via
 * `ATTACH DATABASE`, `DETACH`, `VACUUM INTO`, `load_extension`, and mutating `PRAGMA`s).
 */
export function assertSafeLocalSqlStatement(stmt: string, isFixture: boolean): void {
	const unwrapped = stripExplainPrefix(stmt);
	const kw = leadingSqlKeyword(unwrapped);
	if (kw === "ATTACH" || kw === "DETACH" || kw === "VACUUM") {
		throw new Error(`SQL statement "${kw}" is blocked in the local in-memory SQLite sandbox.`);
	}
	if (kw === "PRAGMA") {
		const rest = stripLeadingSqlNoise(unwrapped).slice(6);
		const afterPragma = stripLeadingSqlNoise(rest);
		const m = /^(?:main\s*\.\s*)?([A-Za-z_][A-Za-z0-9_]*)([\s\S]*)$/i.exec(afterPragma);
		const pragmaName = m ? m[1]!.toUpperCase() : "";
		const cleanTail = m ? stripLeadingSqlNoise(m[2]!).trim() : "";
		if (isFixture && pragmaName === "FOREIGN_KEYS") return;
		if (!isFixture && NO_ARG_READONLY_PRAGMAS.has(pragmaName) && cleanTail === "") return;
		if (!isFixture && ARG_READONLY_PRAGMAS.has(pragmaName) && SAFE_PRAGMA_ARG_RE.test(cleanTail)) return;
		throw new Error(`PRAGMA "${pragmaName || "unknown"}" is blocked in the local in-memory SQLite sandbox.`);
	}
	// Defense-in-depth scan outside string literals/comments for load_extension(
	let i = 0;
	const len = stmt.length;
	while (i < len) {
		const ch = stmt[i]!;
		const next = i + 1 < len ? stmt[i + 1]! : "";
		if (ch === "-" && next === "-") {
			const nl = stmt.indexOf("\n", i + 2);
			i = nl < 0 ? len : nl + 1;
			continue;
		}
		if (ch === "/" && next === "*") {
			const end = stmt.indexOf("*/", i + 2);
			i = end < 0 ? len : end + 2;
			continue;
		}
		if (ch === "'") {
			i = skipQuotedSqlToken(stmt, i);
			continue;
		}
		if (ch === '"' || ch === "[" || ch === "`") {
			const end = skipQuotedSqlToken(stmt, i);
			const close = ch === "[" ? "]" : ch;
			const inner = stmt.slice(i + 1, end > i + 1 && stmt[end - 1] === close ? end - 1 : end).replaceAll(close + close, close);
			if (inner.toLowerCase() === "load_extension") {
				throw new Error(`SQL function "load_extension" is blocked in the local in-memory SQLite sandbox.`);
			}
			i = end;
			continue;
		}
		if (/[A-Za-z_]/.test(ch)) {
			const start = i;
			i++;
			while (i < len && /[A-Za-z0-9_]/.test(stmt[i]!)) i++;
			const word = stmt.slice(start, i).toLowerCase();
			if (word === "load_extension") {
				throw new Error(`SQL function "load_extension" is blocked in the local in-memory SQLite sandbox.`);
			}
			continue;
		}
		i++;
	}
}

function toSqliteBindValue(val: unknown): string | number | bigint | boolean | Uint8Array | null {
	if (val === undefined || val === null) return null;
	if (typeof val === "string" || typeof val === "number" || typeof val === "bigint" || typeof val === "boolean") {
		return val;
	}
	if (val instanceof Uint8Array) return val;
	return JSON.stringify(val);
}

function normalizeCellValue(cell: unknown): unknown {
	if (cell instanceof Uint8Array) {
		const hex = Array.from(cell.subarray(0, 64), (b) => b.toString(16).padStart(2, "0")).join("");
		return cell.length > 64 ? `0x${hex}… (${cell.length} bytes)` : `0x${hex}`;
	}
	if (typeof cell === "number" && !Number.isFinite(cell)) {
		return String(cell);
	}
	return cell;
}

function rawCellKey(cell: unknown): string {
	if (cell === null || cell === undefined) return "N";
	if (cell instanceof Uint8Array) {
		if (cell.length <= 64) {
			return `B:${cell.length}:${Buffer.from(cell).toString("hex")}`;
		}
		const digest = new Bun.CryptoHasher("sha256").update(cell).digest("hex");
		return `B:${cell.length}:${digest}`;
	}
	if (typeof cell === "number") {
		if (!Number.isFinite(cell)) return `NF:${String(cell)}`;
		return `F:${Object.is(cell, -0) ? "0" : String(cell)}`;
	}
	if (typeof cell === "string") return `S:${JSON.stringify(cell)}`;
	if (typeof cell === "bigint") return `I:${cell.toString()}`;
	return `O:${JSON.stringify(cell)}`;
}

function rawRowKey(row: unknown[]): string {
	return row.map(rawCellKey).join("\u001f");
}

/**
 * Rewrites STARLIMS `?paramName?` and T-SQL `@paramName` placeholders (excluding `@@system` variables,
 * SQL strings, quoted/bracketed/backtick identifiers, and comments) into positional `?` and resolves
 * values safely from `paramMap` (case-insensitive).
 */
export function bindStarlimsSqlParams(
	sql: string,
	paramMap: ReadonlyMap<string, unknown>,
): { sql: string; values: unknown[]; boundRecord: Record<string, unknown>; missing: string[] } {
	let out = "";
	const values: unknown[] = [];
	const boundRecord: Record<string, unknown> = {};
	const missing: string[] = [];
	const missingSet = new Set<string>();
	const len = sql.length;
	let i = 0;

	const bindName = (name: string) => {
		const key = name.toLowerCase();
		if (paramMap.has(key)) {
			const rawVal = paramMap.get(key);
			const boundVal = toSqliteBindValue(rawVal);
			values.push(boundVal);
			Object.defineProperty(boundRecord, name, {
				value: rawVal === undefined ? null : rawVal,
				enumerable: true,
				writable: true,
				configurable: true,
			});
		} else {
			values.push(null);
			Object.defineProperty(boundRecord, name, {
				value: null,
				enumerable: true,
				writable: true,
				configurable: true,
			});
			if (!missingSet.has(key)) {
				missingSet.add(key);
				missing.push(name);
			}
		}
		out += "?";
	};

	while (i < len) {
		const ch = sql[i]!;
		const next = i + 1 < len ? sql[i + 1]! : "";
		if (ch === "-" && next === "-") {
			const nl = sql.indexOf("\n", i + 2);
			const end = nl < 0 ? len : nl + 1;
			out += sql.slice(i, end);
			i = end;
			continue;
		}
		if (ch === "/" && next === "*") {
			const endIdx = sql.indexOf("*/", i + 2);
			const end = endIdx < 0 ? len : endIdx + 2;
			out += sql.slice(i, end);
			i = end;
			continue;
		}
		if (ch === "'" || ch === '"' || ch === "[" || ch === "`") {
			const end = skipQuotedSqlToken(sql, i);
			out += sql.slice(i, end);
			i = end;
			continue;
		}
		if (ch === "?" && (i === 0 || sql[i - 1] !== "?")) {
			const re = /\?([A-Za-z_][A-Za-z0-9_]*)\?/y;
			re.lastIndex = i;
			const match = re.exec(sql);
			if (match) {
				bindName(match[1]!);
				i += match[0].length;
				continue;
			}
		}
		if (ch === "@") {
			if (next === "@") {
				const startAt = i;
				i += 2;
				while (i < len && (sql[i] === "@" || /[A-Za-z0-9_]/.test(sql[i]!))) i++;
				out += sql.slice(startAt, i);
				continue;
			}
			if (i === 0 || !/[A-Za-z0-9_.$@]/.test(sql[i - 1]!)) {
				const re = /@([A-Za-z_][A-Za-z0-9_]*)/y;
				re.lastIndex = i;
				const match = re.exec(sql);
				if (match) {
					bindName(match[1]!);
					i += match[0].length;
					continue;
				}
			}
		}
		out += ch;
		i++;
	}

	return { sql: out, values, boundRecord, missing };
}

type TableSnapshot = { columns: string[]; rows: unknown[][]; rowKeys: string[]; totalCount: number };

function quoteSqliteIdent(name: string): string {
	return `"${name.replace(/"/g, '""')}"`;
}

function snapshotDatabase(db: Database): Map<string, TableSnapshot> {
	// Always qualify with `main` so `CREATE TEMP TABLE <name>` never shadows real `main` tables in DB Diff.
	const tables = db
		.query("SELECT name FROM main.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
		.all() as { name: string }[];
	const map = new Map<string, TableSnapshot>();
	for (const { name } of tables) {
		const quoted = quoteSqliteIdent(name);
		// Use main.table_xinfo (hidden !== 1) so GENERATED ALWAYS STORED/VIRTUAL columns returned by SELECT * stay aligned.
		const pragma = db.query(`PRAGMA main.table_xinfo(${quoted})`).all() as { name: string; hidden: number }[];
		const columns = pragma.filter((c) => c.hidden !== 1).map((c) => c.name);
		const countRow = db.query(`SELECT COUNT(*) AS c FROM main.${quoted}`).get() as { c: number } | null;
		const totalCount = Number(countRow?.c ?? 0);
		const rawRows = (db.query(`SELECT * FROM main.${quoted} LIMIT ${SNAPSHOT_MAX_ROWS_PER_TABLE}`).values() as unknown[][] | null) ?? [];
		const rows = rawRows.map((r) => r.map(normalizeCellValue));
		const rowKeys = rawRows.map(rawRowKey);
		map.set(name, { columns, rows, rowKeys, totalCount });
	}
	return map;
}

function diffDatabaseSnapshots(before: Map<string, TableSnapshot>, after: Map<string, TableSnapshot>): DebugDbDiff {
	const allNames = new Set([...before.keys(), ...after.keys()]);
	const tables: DebugTableDiff[] = [];
	let changed = false;

	for (const name of [...allNames].sort()) {
		const b = before.get(name) ?? { columns: after.get(name)?.columns ?? [], rows: [], rowKeys: [], totalCount: 0 };
		const a = after.get(name) ?? { columns: b.columns, rows: [], rowKeys: [], totalCount: 0 };
		const beforeCounts = new Map<string, { row: unknown[]; count: number }>();
		for (let i = 0; i < b.rows.length; i++) {
			const k = b.rowKeys[i]!;
			const hit = beforeCounts.get(k);
			if (hit) hit.count++;
			else beforeCounts.set(k, { row: b.rows[i]!, count: 1 });
		}
		const inserted: unknown[][] = [];
		for (let i = 0; i < a.rows.length; i++) {
			const k = a.rowKeys[i]!;
			const hit = beforeCounts.get(k);
			if (hit && hit.count > 0) {
				hit.count--;
			} else {
				inserted.push(a.rows[i]!);
			}
		}
		const deleted: unknown[][] = [];
		for (const { row, count } of beforeCounts.values()) {
			for (let i = 0; i < count; i++) deleted.push(row);
		}
		const columnsChanged = b.columns.length !== a.columns.length || b.columns.some((col, idx) => col !== a.columns[idx]);
		if (inserted.length > 0 || deleted.length > 0 || !before.has(name) || !after.has(name) || b.totalCount !== a.totalCount || columnsChanged) {
			changed = true;
			tables.push({
				table: name,
				columns: a.columns.length ? a.columns : b.columns,
				inserted: inserted.slice(0, 200),
				deleted: deleted.slice(0, 200),
				insertedTotal: inserted.length,
				deletedTotal: deleted.length,
				beforeCount: b.totalCount,
				afterCount: a.totalCount,
			});
		}
	}

	return { changed, tables };
}

/** The most files looked at in the schema folders. */
const MAX_SQL_FILES = 2000;

/** Whether a file lies in the `database` folder, whose files are there for these runs. */
const isMadeForRuns = (path: string) => basename(dirname(path)).toLowerCase() === "database";

/** Adds the .sql files of a folder and of those below it. Hidden folders, and links that lead out of `root`, are not followed. */
function addSqlFiles(root: string, dir: string, found: Map<string, string>, walked: Set<string>): void {
	const key = fileKey(dir);
	if (walked.has(key) || !isPathInsideRoot(root, dir, true)) return;
	walked.add(key);
	let names: string[];
	try {
		names = readdirSync(dir).sort((a, b) => a.localeCompare(b));
	} catch {
		return;
	}
	for (const name of names) {
		if (found.size >= MAX_SQL_FILES) return;
		if (name.startsWith(".") || name === "node_modules") continue;
		const full = join(dir, name);
		try {
			const st = statSync(full);
			if (st.isDirectory()) addSqlFiles(root, full, found, walked);
			else if (st.isFile() && /\.sql$/i.test(name) && isPathInsideRoot(root, full, true) && !found.has(fileKey(full))) found.set(fileKey(full), full);
		} catch {
			// Gone, or a link to nothing.
		}
	}
}

/**
 * The .sql files that the tables of a local run come from: all of the schema folder, of each open folder. A library's
 * come before the project's own, which may build on them. By name, those that fill tables come last; what a run goes
 * by is what is in them (`seedDatabase`). Every file once, and none from outside its folder.
 *
 * `madeForRuns` gives those of `<schema folder>/database` alone, which is what a DAP adapter is promised.
 */
export function discoverWorkspaceSqlFixtures(
	workspaceRoot: string | readonly string[],
	schemaFolder = "schema",
	primaryRoot?: string,
	{ madeForRuns = false } = {},
): string[] {
	const roots = Array.isArray(workspaceRoot) ? workspaceRoot : [workspaceRoot];
	if (roots.length === 0) return [];
	const primaryKey = fileKey(primaryRoot ?? roots[0]!);
	const libraries = new Map<string, string>();
	const own = new Map<string, string>();
	const walked = new Set<string>();
	const isOwn = (root: string) => fileKey(root) === primaryKey;
	for (const root of [...roots].sort((a, b) => Number(isOwn(a)) - Number(isOwn(b)))) {
		const schemaDirs = isOwn(root) || schemaFolder === "schema" ? [schemaFolder] : [schemaFolder, "schema"];
		for (const dir of schemaDirs) addSqlFiles(root, join(root, dir), isOwn(root) ? own : libraries, walked);
	}
	return [...libraries.values(), ...[...own].filter(([key]) => !libraries.has(key)).map(([, path]) => path)]
		.filter((path) => !madeForRuns || isMadeForRuns(path))
		.sort((a, b) => {
			const fills = (path: string) => Number(/seed|fixture|data/i.test(basename(path)));
			const ownFile = (path: string) => Number(!libraries.has(fileKey(path)));
			return fills(a) - fills(b) || ownFile(a) - ownFile(b) || basename(a).localeCompare(basename(b)) || a.localeCompare(b);
		});
}

function dbChangeSignature(db: Database): { totalChanges: number; schemaVersion: number } {
	const ch = db.query("SELECT total_changes() AS c").get() as { c: number } | null;
	const sv = db.query("PRAGMA schema_version").get() as { schema_version: number } | null;
	return { totalChanges: Number(ch?.c ?? 0), schemaVersion: Number(sv?.schema_version ?? 0) };
}

function assertOnlyMainDatabase(db: Database): void {
	// Allow only SQLite's built-in in-memory `main` and lazy `temp` (`CREATE TEMP TABLE`) with empty file paths.
	const dbs = db.query("PRAGMA database_list").all() as { name?: string; file?: string }[];
	for (const d of dbs) {
		const name = String(d?.name ?? "").toLowerCase();
		const file = String(d?.file ?? "");
		if ((name !== "main" && name !== "temp") || file !== "") {
			throw new Error("Local SQLite sandbox violation: attached or file-backed databases are not permitted.");
		}
	}
}

type SqlFile = { path: string; name: string; statements: string[] };
/** The files a database was made from, and those that were not run, or not in full. */
type Seeded = { files: string[]; notRun: { name: string; why: string; names: (table: string) => boolean }[] };

/** Words that open, close or undo a transaction. A file is run in one of the runner's own. */
const TRANSACTION_WORDS = new Set(["BEGIN", "COMMIT", "END", "ROLLBACK", "SAVEPOINT", "RELEASE"]);
const TAKES_AWAY_RE = /\b(?:DROP|DELETE|RENAME)\b/i;
/** The table that a statement writes rows to, as SQLite names it in "table … already exists". */
const ROWS_OF_RE = /^(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+("[^"]+"|\[[^\]]+\]|`[^`]+`|[\w$#]+)/i;
const plainName = (name: string) => name.replace(/^["'`[]|["'`\]]$/g, "").toLowerCase();

/** Some names and how many more there are: "a.sql, b.sql and 4 more". */
function someOf(names: readonly string[], most: number): string {
	const shown = names.length > most ? [...names.slice(0, most), `${names.length - most} more`] : [...names];
	return shown.length < 2 ? shown.join("") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}

/** What the database holds: its tables and views, with their columns and how many rows there are. */
function contentsOf(db: Database): Map<string, { columns: string[]; rows: number }> {
	const all = db.query("SELECT name, type FROM main.sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'").all() as { name: string; type: string }[];
	return new Map(
		all.map(({ name, type }) => {
			if (type === "view") return [name, { columns: [], rows: 0 }];
			const columns = (db.query(`PRAGMA main.table_xinfo(${quoteSqliteIdent(name)})`).all() as { name: string }[]).map((c) => c.name);
			const { c: rows } = db.query(`SELECT COUNT(*) AS c FROM main.${quoteSqliteIdent(name)}`).get() as { c: number };
			return [name, { columns, rows: Number(rows) }];
		}),
	);
}

/** The first thing that was there before and is not any more. */
function takenAway(before: ReturnType<typeof contentsOf>, after: ReturnType<typeof contentsOf>): string | undefined {
	for (const [name, was] of before) {
		const is = after.get(name);
		if (!is) return name;
		const column = was.columns.find((c) => !is.columns.includes(c));
		if (column) return `${name}.${column}`;
		if (is.rows < was.rows) return `rows of ${name}`;
	}
	return undefined;
}

/**
 * Runs one file, all of it or, when it has to wait for a table another file may still make, none of it. `absent` are
 * the tables no file makes. A statement that fails does not stop the file: it can be written for another database.
 */
function runSqlFile(db: Database, { path, statements }: SqlFile, absent: ReadonlySet<string>): { waitsFor?: string; why?: string } {
	const before = !isMadeForRuns(path) && statements.some((stmt) => TAKES_AWAY_RE.test(stmt)) ? contentsOf(db) : null;
	const there = new Set((db.query("SELECT name FROM main.sqlite_master").all() as { name: string }[]).map((t) => t.name.toLowerCase()));
	const madeElsewhere = new Set<string>();
	let why: string | undefined;
	const undo = () => {
		if (db.inTransaction) db.exec("ROLLBACK TO sql_file; RELEASE sql_file;");
	};
	db.exec("SAVEPOINT sql_file;");
	for (const stmt of statements) {
		const word = leadingSqlKeyword(stmt);
		// A question puts nothing into the database, and a file's own transaction would end the one it is run in.
		if (word === "SELECT" || TRANSACTION_WORDS.has(word)) continue;
		const rowsOf = ROWS_OF_RE.exec(stripLeadingSqlNoise(stmt))?.[1];
		// Its table is another file's, with that file's rows: these would be there a second time.
		if (rowsOf && madeElsewhere.has(plainName(rowsOf))) continue;
		try {
			assertSafeLocalSqlStatement(stmt, true);
			const q = db.query(stmt);
			try {
				q.run();
			} finally {
				q.finalize();
			}
		} catch (e: any) {
			const message = String(e?.message ?? e);
			const missing = /^no such table: (.+)$/.exec(message)?.[1];
			// To drop what is not there is to start afresh.
			if (word === "DROP" && /^no such /.test(message)) continue;
			if (missing && !absent.has(missing.toLowerCase())) {
				undo();
				return { waitsFor: missing.toLowerCase() };
			}
			const twice = /^table (.+) already exists$/.exec(message)?.[1];
			if (twice && there.has(plainName(twice))) madeElsewhere.add(plainName(twice));
			why ??= message;
		}
	}
	const lost = before && takenAway(before, contentsOf(db));
	if (lost) {
		undo();
		return { why: `it takes away ${lost}, which another file made` };
	}
	if (db.inTransaction) db.exec("RELEASE sql_file;");
	return { why };
}

/**
 * Makes the tables of a run from the project's .sql files. What is in them decides their order, not their names:
 * first those that make a table, then the others, and one that needs a table another makes after that one. The files
 * are the project's, not written for this: what SQLite does not take, or what would take away what another file made,
 * is left out, and the run goes on.
 */
function seedDatabase(db: Database, options: LocalSqlRunOptions): Seeded {
	const roots = options.workspaceRoots?.length ? options.workspaceRoots : options.workspaceRoot ? [options.workspaceRoot] : [];
	const notRun: Seeded["notRun"] = [];
	const files: SqlFile[] = [];
	const seen = new Set<string>();
	let total = 0;
	for (const path of options.fixturePaths) {
		// By the file's real name, so that two links to one file are that file once (C3-D6).
		const key = fileKey(path);
		if (seen.has(key)) continue;
		seen.add(key);
		const root = roots.filter((r) => isPathInsideRoot(r, path, true)).sort((a, b) => b.length - a.length)[0];
		if (roots.length && !root) throw new Error(`SQL fixture path is outside the workspace: ${path}`);
		const inRoot = root ? relative(root, path).replaceAll("\\", "/") : basename(path);
		const name = root && roots.length > 1 ? `${basename(root)}/${inRoot}` : inRoot;
		const leftOut = (why: string) => notRun.push({ name, why, names: () => false });
		try {
			const { size } = statSync(path);
			if (size > MAX_SQL_FILE_BYTES) leftOut("it is over 4 MB");
			else if (total + size > MAX_TOTAL_FIXTURE_BYTES) leftOut("with it the files are over 16 MB");
			else {
				files.push({ path, name, statements: splitSqlStatements(decode(readFileSync(path)).text) });
				total += size;
			}
		} catch {
			leftOut("it could not be read");
		}
	}
	// Were the files that make no table to wait their turn, a later change to a table would come before its rows.
	const makesTable = (file: SqlFile) => file.statements.some((stmt) => /^CREATE\s+(?:\w+\s+)*?TABLE\b/i.test(stripLeadingSqlNoise(stmt)));
	const inOrder = [...files.filter(makesTable), ...files.filter((file) => !makesTable(file))];
	let waiting = inOrder;
	const absent = new Set<string>();
	while (waiting.length) {
		const still: SqlFile[] = [];
		let first = "";
		for (const file of waiting) {
			const { waitsFor, why } = runSqlFile(db, file, absent);
			if (waitsFor) {
				still.push(file);
				first ||= waitsFor;
			} else if (why) {
				notRun.push({ name: file.name, why, names: (table) => file.statements.some((stmt) => wordsOf(stmt).has(table.toLowerCase())) });
			}
		}
		// All that is left waits, so no file makes that table: the first goes on without it, and may make what the next waits for.
		if (still.length === waiting.length) absent.add(first);
		waiting = still;
	}
	return { files: inOrder.map((file) => file.name), notRun };
}

const wordsOf = (sql: string) => new Set(sql.toLowerCase().match(/[\p{L}\p{N}_$#]+/gu) ?? []);

/** The one line about the files that were not run, or not in full. */
const noteOf = ({ notRun }: Seeded) => (notRun.length ? `Not run in full: ${someOf(notRun.map(({ name, why }) => `${name} (${why})`), 3)}.` : undefined);

/** What is said when a table is missing in the end: what the run was made of, and what to do. */
function missingTable(table: string, { files, notRun }: Seeded, chosen: boolean): string {
	const none = `There is no table ${table} in this run`;
	const named = notRun.find((each) => each.names(plainName(table.split(".").at(-1)!)));
	if (named) return `${none}. ${named.name} names it, but was not run in full: ${named.why}. The run was made of ${someOf(files, 6)}.`;
	if (!files.length) return chosen ? `${none}: no file is ticked under SQL Fixtures.` : `${none}: the schema folder has no .sql file. Put its CREATE TABLE into one there.`;
	return `${none}, which was made of ${someOf(files, 6)}. Put its CREATE TABLE into a .sql file of the schema folder${chosen ? ", or tick the file that has it under SQL Fixtures" : ""}.`;
}

const SSL_DS_ERROR =
	"This Data Source (.ds) is written in SSL, not SQL. Switch the debugger backend to STARLIMS Dev Bridge or an Offline DAP Adapter to run SSL Data Sources.";

const SSL_BODY_START_RE =
	/^:(?:DECLARE|RETURN|IF|ELSE|ELSEIF|ENDIF|FOR|NEXT|WHILE|ENDWHILE|TRY|CATCH|ENDTRY|PROCEDURE|ENDPROC|BEGINCASE|CASE|OTHERWISE|ENDCASE|DEFAULT|CLASS|INHERIT|INCLUDE|REGION|ENDREGION|EXITFOR|EXITWHILE|LOOP|PARAMETERS)\b/i;

const SQL_CALL_KEYWORD_RE = /^(?:SELECT|VALUES|WITH|INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|REPLACE|PRAGMA|EXPLAIN)\b/i;

function looksLikeSslDataSource(raw: string, bodySql: string): boolean {
	if (
		SSL_BODY_START_RE.test(bodySql) ||
		/^[A-Za-z_][A-Za-z0-9_]*\s*:=/.test(bodySql) ||
		(!SQL_CALL_KEYWORD_RE.test(bodySql) && /^[A-Za-z_][A-Za-z0-9_.]*\s*\(/.test(bodySql))
	) {
		return true;
	}
	if (!bodySql) {
		const openBlock = raw.indexOf("/*");
		if (openBlock >= 0 && raw.indexOf("*/", openBlock + 2) < 0 && raw.indexOf(";", openBlock + 2) >= 0) {
			return true;
		}
	}
	return false;
}

/**
 * Executes a SQL-mode `.ds` file or `.sql` script against an ephemeral in-memory SQLite fixture DB.
 */
export function runLocalSqlDataSource(options: LocalSqlRunOptions): LocalSqlRunOutput {
	const startedAt = performance.now();
	if (Buffer.byteLength(options.sqlText, "utf8") > MAX_SQL_FILE_BYTES) {
		throw new Error("Target SQL file exceeds the 4 MB local runner limit.");
	}
	const maxRows =
		typeof options.maxRows === "number" && Number.isFinite(options.maxRows)
			? Math.min(HARD_MAX_ROWS, Math.max(1, Math.trunc(options.maxRows)))
			: DEFAULT_MAX_ROWS;
	const warnings: string[] = [];
	const sqlEvents: DebugSqlEvent[] = [];
	let nextSqlId = 1;

	const paramMap = new Map<string, unknown>();
	for (const p of options.parameters) {
		const name = p.name.trim();
		if (!name) continue;
		paramMap.set(name.toLowerCase(), coerceDebugParamValue(p));
	}

	if (options.isDataSource && options.sqlStartLine === null) {
		throw new Error(SSL_DS_ERROR);
	}

	const { sql: bodySql, nullAsBlank } = options.isDataSource
		? stripSqlDataSourceDirectives(options.sqlText, options.sqlStartLine)
		: { sql: options.sqlText.trim(), nullAsBlank: false };

	if (options.isDataSource && looksLikeSslDataSource(options.sqlText, bodySql)) {
		throw new Error(SSL_DS_ERROR);
	}

	const statements = splitSqlStatements(bodySql);
	if (!statements.length) {
		throw new Error("No executable SQL statement was found in the target file.");
	}

	// Validate all target statements upfront against the SQLite sandbox rules.
	for (const stmt of statements) {
		assertSafeLocalSqlStatement(stmt, false);
	}

	const managesOwnTransaction = statements.some((s) => {
		const kw = leadingSqlKeyword(s);
		return kw === "BEGIN" || kw === "COMMIT" || kw === "END" || kw === "ROLLBACK";
	});

	const db = new Database(":memory:");
	try {
		// Harden in-memory SQLite against schema triggers, disk temp files, and memory bombs.
		db.exec("PRAGMA trusted_schema = OFF; PRAGMA temp_store = MEMORY; PRAGMA max_page_count = 16384;");

		db.exec("PRAGMA foreign_keys = OFF;");
		const seeded = seedDatabase(db, options);
		const note = noteOf(seeded);
		assertOnlyMainDatabase(db);
		db.exec("PRAGMA foreign_keys = ON;");

		const beforeSig = dbChangeSignature(db);
		const beforeSnap = snapshotDatabase(db);
		let lastResult: DebugDataSourceResult = {
			columns: [],
			rows: [],
			rowCount: 0,
			truncated: false,
			nullAsBlank,
		};

		const wrapInTxn = Boolean(options.rollback) && !managesOwnTransaction;
		if (wrapInTxn) db.exec("BEGIN TRANSACTION;");
		let afterSnap: Map<string, TableSnapshot> | null = null;
		let dbDiff: DebugDbDiff = { changed: false, tables: [] };

		try {
			for (const rawStmt of statements) {
				const bound = bindStarlimsSqlParams(rawStmt, paramMap);
				if (bound.missing.length) {
					warnings.push(`Unbound SQL parameter${bound.missing.length === 1 ? "" : "s"} defaulted to NULL: ${bound.missing.join(", ")}`);
				}
				const t0 = performance.now();
				try {
					const query = db.query(bound.sql);
					try {
						const rawNames = query.columnNames;
						const colCount = rawNames.length;
						if (colCount > 0) {
							const hasDuplicateColumns = new Set(rawNames).size < rawNames.length;
							let columns = rawNames;
							const renderedRows: unknown[][] = [];
							const nullCells: boolean[][] = [];
							let truncated = false;
							if (hasDuplicateColumns) {
								// Try wrapping read queries in a bounded subquery so streaming caps runaway queries at
								// `maxRows + 1` AND SQLite auto-disambiguates duplicate column names (e.g., `ID`, `ID:1`).
								const leadKw = leadingSqlKeyword(rawStmt);
								let wrappedQuery: ReturnType<Database["query"]> | null = null;
								if (leadKw === "SELECT" || leadKw === "WITH" || leadKw === "VALUES") {
									try {
										// Trailing newline guarantees any trailing `-- comment` in `bound.sql` never swallows `)`.
										const cand = db.query(`SELECT * FROM (${bound.sql}\n) LIMIT ${maxRows + 1}`);
										if (cand.columnNames.length === colCount && new Set(cand.columnNames).size === colCount) {
											wrappedQuery = cand;
										} else {
											cand.finalize();
										}
									} catch {
										wrappedQuery = null;
									}
								}
								if (wrappedQuery) {
									try {
										columns = wrappedQuery.columnNames;
										warnings.push("Query returned duplicate column names; duplicate columns were auto-numbered. Add column aliases (AS) to label each column.");
										for (const rowObj of wrappedQuery.iterate(...(bound.values as any[])) as Iterable<Record<string, unknown>>) {
											if (renderedRows.length >= maxRows) {
												truncated = true;
												break;
											}
											const rowNulls: boolean[] = [];
											const mapped = columns.map((col) => {
												const rawCell = rowObj[col];
												const isNull = rawCell === null || rawCell === undefined;
												rowNulls.push(isNull);
												return isNull && nullAsBlank ? "" : normalizeCellValue(rawCell);
											});
											nullCells.push(rowNulls);
											renderedRows.push(mapped);
										}
									} finally {
										wrappedQuery.finalize();
									}
								} else {
									columns = Array.from({ length: colCount }, (_, i) => `col_${i + 1}`);
									warnings.push("Query returned duplicate column names; positional columns (col_1, col_2, …) were used. Add column aliases (AS) to label each column.");
									const allRows = (query.values(...(bound.values as any[])) as unknown[][] | null) ?? [];
									truncated = allRows.length > maxRows;
									const slice = truncated ? allRows.slice(0, maxRows) : allRows;
									for (const row of slice) {
										const rowNulls: boolean[] = [];
										const mapped = row.map((rawCell) => {
											const isNull = rawCell === null || rawCell === undefined;
											rowNulls.push(isNull);
											return isNull && nullAsBlank ? "" : normalizeCellValue(rawCell);
										});
										nullCells.push(rowNulls);
										renderedRows.push(mapped);
									}
								}
							} else {
								for (const rowObj of query.iterate(...(bound.values as any[])) as Iterable<Record<string, unknown>>) {
									if (renderedRows.length >= maxRows) {
										truncated = true;
										break;
									}
									const rowNulls: boolean[] = [];
									const mapped = columns.map((col) => {
										const rawCell = rowObj[col];
										const isNull = rawCell === null || rawCell === undefined;
										rowNulls.push(isNull);
										return isNull && nullAsBlank ? "" : normalizeCellValue(rawCell);
									});
									nullCells.push(rowNulls);
									renderedRows.push(mapped);
								}
							}
							const elapsed = Math.round((performance.now() - t0) * 100) / 100;
							lastResult = {
								columns,
								rows: renderedRows,
								nullCells,
								rowCount: renderedRows.length,
								truncated,
								elapsedMs: elapsed,
								nullAsBlank,
							};
							sqlEvents.push({
								id: nextSqlId++,
								sql: rawStmt,
								params: Object.keys(bound.boundRecord).length ? bound.boundRecord : undefined,
								elapsedMs: elapsed,
								rowCount: renderedRows.length,
								timestamp: Date.now(),
							});
						} else {
							const info = query.run(...(bound.values as any[]));
							const elapsed = Math.round((performance.now() - t0) * 100) / 100;
							sqlEvents.push({
								id: nextSqlId++,
								sql: rawStmt,
								params: Object.keys(bound.boundRecord).length ? bound.boundRecord : undefined,
								elapsedMs: elapsed,
								rowCount: Number(info?.changes ?? 0),
								timestamp: Date.now(),
							});
						}
					} finally {
						query.finalize();
					}
					assertOnlyMainDatabase(db);
				} catch (e: any) {
					const msg = String(e?.message ?? e);
					sqlEvents.push({
						id: nextSqlId++,
						sql: rawStmt,
						params: Object.keys(bound.boundRecord).length ? bound.boundRecord : undefined,
						elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
						error: msg,
						timestamp: Date.now(),
					});
					const missing = /^no such table: (.+)$/.exec(msg)?.[1];
					throw new LocalSqlExecutionError(
						missing ? missingTable(missing, seeded, Boolean(options.fixturesChosen)) : msg,
						sqlEvents,
						Math.round((performance.now() - startedAt) * 100) / 100,
						note,
					);
				}
			}

			const afterSig = dbChangeSignature(db);
			if (afterSig.totalChanges !== beforeSig.totalChanges || afterSig.schemaVersion !== beforeSig.schemaVersion) {
				// Snapshot mutations BEFORE rollback so the DB Diff panel shows what the run would change.
				afterSnap = snapshotDatabase(db);
				dbDiff = diffDatabaseSnapshots(beforeSnap, afterSnap);
			}
			if (wrapInTxn && db.inTransaction) db.exec("ROLLBACK;");
		} catch (err) {
			if (wrapInTxn && db.inTransaction) {
				try {
					db.exec("ROLLBACK;");
				} catch {
					// Already rolled back.
				}
			}
			throw err;
		}

		const elapsedMs = Math.round((performance.now() - startedAt) * 100) / 100;
		lastResult.elapsedMs = lastResult.elapsedMs ?? elapsedMs;
		return {
			result: lastResult,
			sqlEvents,
			dbDiff,
			elapsedMs,
			warnings,
			...(note ? { note } : {}),
		};
	} finally {
		db.close();
	}
}

async function readBoundedStream(
	stream: ReadableStream<Uint8Array>,
	maxBytes: number,
	onOverflow: () => void,
): Promise<string> {
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			total += value.byteLength;
			if (total > maxBytes) {
				onOverflow();
				await reader.cancel().catch(() => {});
				throw new Error(`Local SQL worker output exceeded the ${Math.round(maxBytes / 1024)} KB size limit.`);
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const combined = new Uint8Array(total);
	let offset = 0;
	for (const c of chunks) {
		combined.set(c, offset);
		offset += c.byteLength;
	}
	return new TextDecoder("utf-8").decode(combined);
}

/**
 * Runs `runLocalSqlDataSource` inside an isolated short-lived Bun subprocess when running from
 * source so runaway queries (e.g. infinite recursive CTEs) can be terminated immediately with
 * SIGKILL on timeout or cancellation without blocking the IDE backend event loop. Falls back to
 * in-process execution inside bundled single-file desktop builds.
 */
export async function runLocalSqlDataSourceAsync(
	options: LocalSqlRunOptions,
	timeoutMs = DEFAULT_LOCAL_SQL_TIMEOUT_MS,
	signal?: AbortSignal,
	runOpts?: { forceInProcess?: boolean },
): Promise<LocalSqlRunOutput> {
	if (signal?.aborted) {
		throw new Error("Local SQL execution was cancelled.");
	}
	const safeTimeout = Number.isFinite(timeoutMs) ? Math.min(60_000, Math.max(500, Math.trunc(timeoutMs))) : DEFAULT_LOCAL_SQL_TIMEOUT_MS;
	let spawnArgs: string[] | null = null;
	let spawnCwd: string | undefined;
	const isBunRuntime = basename(process.execPath).toLowerCase().includes("bun");
	if (isBunRuntime && !runOpts?.forceInProcess) {
		try {
			const cand = fileURLToPath(new URL("./localSqlWorker.ts", import.meta.url));
			if (existsSync(cand)) {
				spawnArgs = [process.execPath, "--no-env-file", "--no-install", "--no-addons", "run", cand];
				spawnCwd = dirname(cand);
			} else {
				// Packaged Electrobun builds bundle `src/bun/index.ts` -> `bun/index.js`; re-exec in worker mode before GUI init.
				const selfEntry = fileURLToPath(import.meta.url);
				if (existsSync(selfEntry) && /(?:^|[\\/])index\.[cm]?js$/i.test(selfEntry)) {
					spawnArgs = [process.execPath, "--no-env-file", "--no-install", "--no-addons", "run", selfEntry, "--local-sql-worker"];
					spawnCwd = dirname(selfEntry);
				}
			}
		} catch {
			spawnArgs = null;
		}
	}
	if (!spawnArgs) {
		const out = runLocalSqlDataSource(options);
		out.warnings.unshift(
			"Local SQL runner fell back to in-process execution because the worker subprocess was unavailable; timeout and Stop cannot interrupt runaway queries in this build.",
		);
		return out;
	}

	const proc = Bun.spawn(spawnArgs, {
		cwd: spawnCwd,
		stdin: "pipe",
		stdout: "pipe",
		stderr: "pipe",
	});

	let cancelled: Error | null = null;
	const killProc = (reason: Error) => {
		if (!cancelled) cancelled = reason;
		try {
			proc.kill("SIGKILL");
		} catch {
			// Already exited.
		}
	};
	const onAbort = () => killProc(new Error("Local SQL execution was cancelled."));
	const timer = setTimeout(
		() => killProc(new Error(`Local SQL execution timed out after ${Math.round(safeTimeout / 1000)}s.`)),
		safeTimeout,
	);
	signal?.addEventListener("abort", onAbort, { once: true });

	try {
		let stdoutText = "";
		let stderrText = "";
		try {
			const writePromise = (async () => {
				try {
					await proc.stdin.write(JSON.stringify(options));
					await proc.stdin.end();
				} catch {
					// Ignore EPIPE when worker exits or is killed early.
				}
			})();
			const [out, err] = await Promise.all([
				readBoundedStream(proc.stdout, MAX_WORKER_STDOUT_BYTES, () =>
					killProc(new Error("Local SQL worker output exceeded the 16 MB size limit.")),
				),
				readBoundedStream(proc.stderr, MAX_WORKER_STDERR_BYTES, () =>
					killProc(new Error("Local SQL worker error output exceeded size limit.")),
				),
				writePromise,
			]);
			stdoutText = out;
			stderrText = err;
			await proc.exited;
		} catch (ioErr) {
			if (cancelled) throw cancelled;
			throw ioErr;
		}
		if (cancelled) throw cancelled;
		if (!stdoutText.trim()) {
			throw new Error(stderrText.trim() || "Local SQL worker exited without output.");
		}
		const msg = JSON.parse(stdoutText) as
			| { ok: true; output: LocalSqlRunOutput }
			| { ok: false; message: string; sqlEvents?: DebugSqlEvent[]; elapsedMs?: number; note?: string };
		if (msg.ok) return msg.output;
		if (msg.sqlEvents) {
			throw new LocalSqlExecutionError(msg.message || "Local SQL execution failed.", msg.sqlEvents, msg.elapsedMs ?? 0, msg.note);
		}
		throw new Error(msg.message || "Local SQL execution failed.");
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener("abort", onAbort);
		if (proc.exitCode === null) {
			try {
				proc.kill("SIGKILL");
			} catch {
				// Ignore.
			}
		}
	}
}
