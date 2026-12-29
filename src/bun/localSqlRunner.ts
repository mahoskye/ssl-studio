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

/** Blank and comments, as they may stand between two words. */
const GAP = String.raw`(?:\s|--[^\n]*(?:\n|$)|/\*[^*]*(?:\*(?!/)[^*]*)*\*/)+`;
const ONE_NAME = String.raw`(?:"[^"]+"|\[[^\]]+\]|` + "`[^`]+`" + String.raw`|[\p{L}_@#][\p{L}\p{N}_$#@]*)`;
/** What a statement starts with. Each blank of the pattern stands for any blank and comments, <name> for a name, also with its owner's before it. */
const startsWith = (pattern: string) =>
	new RegExp(`^(?:${pattern.replaceAll(" ", GAP).replaceAll("<name>", () => `(${ONE_NAME}(?:\\s*\\.\\s*${ONE_NAME})*)`)})`, "iu");

/** Opens, closes or undoes a transaction. It is a statement of its own also without a `;` after it. */
const TRANSACTION = new RegExp(
	startsWith(
		"(?:BEGIN(?: DISTRIBUTED)?(?: (?:TRAN|TRANSACTION|DEFERRED|IMMEDIATE|EXCLUSIVE)\\b)+|(?:COMMIT|ROLLBACK|END)\\b(?: (?:TRAN|TRANSACTION|WORK)\\b)?(?: TO\\b(?: SAVEPOINT\\b)? <name>)?|SAVE (?:TRAN|TRANSACTION)\\b|SAVEPOINT <name>|RELEASE(?: SAVEPOINT\\b)? <name>)",
	).source + String.raw`(?:[ \t]+[\w@]+(?=[ \t]*(?:;|--|\r?\n|$)))?`,
	"iu",
);
/** Has a body with statements of its own. */
const ROUTINE = startsWith("(?:(?:CREATE|ALTER)(?: OR (?:REPLACE|ALTER))?(?: (?:TEMP|TEMPORARY|EDITIONABLE|NONEDITIONABLE))? )?(?:PROC|PROCEDURE|FUNCTION|PACKAGE|TRIGGER|TYPE BODY)\\b");
/** The body of these is made of routines: it ends at an END that belongs to none of them. */
const OF_ROUTINES = startsWith("\\w+(?: OR (?:REPLACE|ALTER))?(?: (?:EDITIONABLE|NONEDITIONABLE))? (?:PACKAGE|TYPE)\\b");
/** A trigger as SQLite and Oracle have it, with what sets it off before the table: its body is one block. */
const EVENT_TRIGGER = startsWith("(?:CREATE|ALTER)(?: OR REPLACE)?(?: (?:TEMP|TEMPORARY|EDITIONABLE|NONEDITIONABLE))? TRIGGER(?: IF NOT EXISTS)? <name> (?:BEFORE|AFTER|INSTEAD|FOR|INSERT|UPDATE|DELETE)\\b");
const DECLARES = startsWith("DECLARE (?![\\s@/-])");
/** BEGIN with a statement after it: no column of that name. */
const OPENS_BLOCK = startsWith(
	"BEGIN (?:TRY|CATCH|ALTER|CREATE|DECLARE|DELETE|DROP|EXEC|EXECUTE|FETCH|IF|INSERT|MERGE|PRINT|RAISERROR|RETURN|SELECT|SET|TRUNCATE|UPDATE|WAITFOR|WHILE)\\b",
);
const AFTER_END = startsWith("END(?: (?:TRY|CATCH)\\b)?(?: <name>(?=\\s*;))?");
const ELSE_NEXT = startsWith("END(?: (?:TRY|CATCH))? ELSE\\b");

/** What the end of a statement can hang on: quotes, comments, `;`, the words of a block, and a line with only GO or `/`. */
const MARKS =
	/--|\/\*|['"[`;]|(?<![\w@#$.:])(?:BEGIN\s+(?:DISTRIBUTED\s+)?TRAN(?:SACTION)?|END\s+(?:IF|LOOP|CASE)(?=\s*\w*\s*;)|BEGIN|CASE|END|AS|IS)(?![\w@#$])|^[ \t]*(?:GO(?:[ \t]+\d+)?|\/)[ \t]*;?[ \t]*\r?$/gim;
type Mark = { what: string; at: number; end: number };

function marksOf(sql: string): Mark[] {
	const marks: Mark[] = [];
	MARKS.lastIndex = 0;
	for (let m = MARKS.exec(sql); m; m = MARKS.exec(sql)) {
		const word = m[0].trim().toUpperCase();
		const goOnAt = (at: number, after: number) => void (MARKS.lastIndex = at < 0 ? sql.length : at + after);
		if (word === "--") goOnAt(sql.indexOf("\n", m.index), 0);
		else if (word === "/*") goOnAt(sql.indexOf("*/", m.index + 2), 2);
		else if (/^['"[`]/.test(word)) MARKS.lastIndex = skipQuotedSqlToken(sql, m.index);
		// END IF and END LOOP close no BEGIN, and BEGIN TRANSACTION opens none.
		else if (!/^(?:END\s+(?:IF|LOOP)|BEGIN\s)/.test(word)) {
			const what = word.startsWith("GO") ? "GO" : /^[A-Z]+|./.exec(word)![0];
			marks.push({ what, at: m.index + m[0].search(/\S/), end: m.index + m[0].length });
		}
	}
	return marks;
}

/** For each BEGIN and CASE the END that closes it, by their places in `marks`. None goes on after GO. */
function closingEnds(marks: readonly Mark[]): Map<number, number> {
	const closes = new Map<number, number>();
	let open: number[] = [];
	for (const [i, { what }] of marks.entries()) {
		if (what === "BEGIN" || what === "CASE") open.push(i);
		else if (what === "END" && open.length) closes.set(open.pop()!, i);
		else if (what === "GO") open = [];
	}
	return closes;
}

/**
 * One statement of a script. `text` is all of it, `code` the same without the comments before it. A `block` has
 * statements of its own that are not SQLite's: a procedure, or what stands between BEGIN and END.
 */
type SqlStatement = { text: string; code: string; kind?: "transaction" | "block" };

/**
 * The statements of a script. One ends at its `;` or at a line with only GO. The body of a procedure, function,
 * package or trigger belongs to the statement it is in, and so does a block: it ends at GO, at a line with only `/`,
 * at its own END, or with the script.
 */
function readSqlStatements(sql: string): SqlStatement[] {
	const marks = marksOf(sql);
	const closes = closingEnds(marks);
	const out: SqlStatement[] = [];
	/** The next mark of a kind from `from` on. Asked in the order of the script, so that it is gone through once. */
	const nextOf = (what: string) => {
		let i = 0;
		return (from: number) => {
			while (i < marks.length && (i < from || marks[i]!.what !== what)) i++;
			return i;
		};
	};
	const nextGo = nextOf("GO");
	const nextSlash = nextOf("/");
	const nextSemicolon = nextOf(";");
	const nextBegin = nextOf("BEGIN");
	const nextAs = nextOf("AS");
	const nextIs = nextOf("IS");
	let at = 0;
	let m = 0;

	const endOf = (first: number): { end: number; kind?: SqlStatement["kind"] } => {
		const code = sql.slice(first);
		const transaction = TRANSACTION.exec(code);
		if (transaction) return { end: first + transaction[0].length, kind: "transaction" };
		const [go, semicolon, begin] = [nextGo(m), nextSemicolon(m), nextBegin(m)];
		const as = Math.min(nextAs(m), nextIs(m));
		const plainEnd = Math.min(go, semicolon);
		const atMark = (i: number) => marks[i]?.at ?? sql.length;
		const afterEnd = (i: number) => atMark(i) + AFTER_END.exec(sql.slice(atMark(i)))![0].length;
		/** Nothing but blank and comments between two marks. */
		const next = (i: number, j: number) => marks[i] !== undefined && !stripLeadingSqlNoise(sql.slice(marks[i]!.end, atMark(j)));

		const event = EVENT_TRIGGER.test(code);
		const compound = event && /\bCOMPOUND\s+TRIGGER\b/i.test(sql.slice(first, atMark(begin)));
		if (event && !compound) {
			const close = begin < plainEnd || /\bDECLARE\b/i.test(sql.slice(first, atMark(plainEnd))) ? closes.get(begin) : undefined;
			if (close !== undefined) return { end: afterEnd(close) };
		}
		// ALTER TRIGGER … DISABLE has no body.
		if (compound || (ROUTINE.test(code) && Math.min(as, begin) < plainEnd)) {
			const slash = nextSlash(m);
			const last = go < marks.length ? go : slash;
			if (last < marks.length) return { end: atMark(last), kind: "block" };
			let close: number | undefined;
			if (compound || OF_ROUTINES.test(code)) {
				close = m;
				while (close < marks.length && marks[close]!.what !== "END") close = /^(?:BEGIN|CASE)$/.test(marks[close]!.what) ? (closes.get(close) ?? marks.length) + 1 : close + 1;
			} else {
				// Its own BEGIN stands right after AS, or after what it declares. One after IF or WHILE is a part of the body.
				const own = as > begin || (/^(?:AS|IS|;)$/.test(marks[begin - 1]!.what) && next(begin - 1, begin));
				if (own && !/^BEGIN\s+(?:TRY|CATCH)\b/i.test(sql.slice(atMark(begin)))) close = closes.get(begin);
			}
			return { end: marks[close ?? -1] ? afterEnd(close!) : sql.length, kind: "block" };
		}
		if (DECLARES.test(code)) {
			const close = closes.get(begin);
			if (close !== undefined) return { end: afterEnd(close), kind: "block" };
		}
		if (atMark(begin) === first) {
			const close = marks[begin + 1]?.what === ";" && next(begin, begin + 1) ? undefined : closes.get(begin);
			return close === undefined ? { end: marks[begin]!.end, kind: "transaction" } : { end: afterEnd(close), kind: "block" };
		}
		let kind: SqlStatement["kind"];
		for (let i = m; i < marks.length; i++) {
			const { what } = marks[i]!;
			if (what === ";" || what === "GO") return { end: atMark(i), kind };
			// IF … BEGIN … END, and what else a server's own language puts a block into.
			const close = what === "BEGIN" && OPENS_BLOCK.test(sql.slice(atMark(i))) ? closes.get(i) : undefined;
			if (close === undefined) continue;
			kind = "block";
			if (!ELSE_NEXT.test(sql.slice(atMark(close)))) return { end: afterEnd(close), kind };
			i = close;
		}
		return { end: sql.length, kind };
	};

	for (;;) {
		const first = skipSqlNoise(sql, at);
		if (first >= sql.length) return out;
		while (m < marks.length && marks[m]!.at < first) m++;
		const mark = marks[m];
		// A `;`, or a line with only GO or `/`, with nothing before it.
		if (mark?.at === first && /^(?:;|GO|\/)$/.test(mark.what)) {
			at = mark.end;
			continue;
		}
		const { end, kind } = endOf(first);
		out.push({ text: sql.slice(at, end).trim(), code: sql.slice(first, end).trimEnd(), kind });
		at = end;
	}
}

/** Splits a SQL script into its statements, each with the comments before it (see `readSqlStatements`). */
export const splitSqlStatements = (sql: string): string[] => readSqlStatements(sql).map((statement) => statement.text);

/** The first place from `i` on that is neither blank nor in a comment. */
function skipSqlNoise(sql: string, i: number): number {
	const len = sql.length;
	while (i < len) {
		while (i < len && /\s/.test(sql[i]!)) i++;
		if (sql[i] === "-" && sql[i + 1] === "-") {
			const nl = sql.indexOf("\n", i + 2);
			i = nl < 0 ? len : nl + 1;
		} else if (sql[i] === "/" && sql[i + 1] === "*") {
			const end = sql.indexOf("*/", i + 2);
			i = end < 0 ? len : end + 2;
		} else break;
	}
	return i;
}

const stripLeadingSqlNoise = (sql: string): string => sql.slice(skipSqlNoise(sql, 0));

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

	const partly = [...allNames].filter((name) => [before, after].some((all) => (all.get(name)?.totalCount ?? 0) > SNAPSHOT_MAX_ROWS_PER_TABLE)).sort();
	return { changed, tables, ...(partly.length ? { partly: { tables: partly, rows: SNAPSHOT_MAX_ROWS_PER_TABLE } } : {}) };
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

/** What a statement does to a table or a view, so far as the choice and the order of the files hang on it. */
type Deed = {
	does: "make" | "view" | "fill" | "delete" | "drop" | "rename" | "change";
	table: string;
	/** The name as it is written. */
	name: string;
	/** CREATE TABLE IF NOT EXISTS: it makes the table only where nobody else has. */
	gives?: boolean;
	/** The column that goes away, or the name that the table is given. */
	column?: string;
	to?: string;
};

const DEEDS: [Deed["does"], RegExp][] = [
	["fill", startsWith("(?:INSERT|REPLACE)(?: OR \\w+)?(?: INTO)? <name>")],
	["change", startsWith("UPDATE(?: OR \\w+)? <name>")],
	["delete", startsWith("DELETE(?: FROM)? <name>")],
	["drop", startsWith("DROP (?:TABLE|VIEW)(?: IF EXISTS)? <name>")],
	["view", startsWith("CREATE VIEW(?: IF NOT EXISTS)? <name>")],
	["change", startsWith("CREATE(?: (?:UNIQUE|TEMP|TEMPORARY))? (?:INDEX|TRIGGER) [\\s\\S]*? ON <name>")],
];
const MAKES = startsWith("CREATE(?: VIRTUAL)? TABLE( IF NOT EXISTS)? <name>");
const ALTERS = startsWith("ALTER TABLE <name>(?: (?:DROP|RENAME)\\b(?! CONSTRAINT\\b)(?: COLUMN\\b)?( TO\\b)? <name>)?");

/** A name as it is written, without its owner's before it and without quotes. */
const lastName = (name: string) => new RegExp(`${ONE_NAME}$`, "u").exec(name)![0].replace(/^["`[]|["`\]]$/g, "");

function deedOf(code: string): Deed | undefined {
	const deed = (does: Deed["does"], name: string, more: Partial<Deed> = {}): Deed => ({ does, name: lastName(name), table: lastName(name).toLowerCase(), ...more });
	const made = MAKES.exec(code);
	if (made) return deed("make", made[2]!, { gives: Boolean(made[1]) });
	const altered = ALTERS.exec(code);
	if (altered) {
		const [, table, to, name] = altered;
		return deed(to ? "rename" : "change", table!, name ? (to ? { to: lastName(name) } : { column: lastName(name) }) : {});
	}
	for (const [does, starts] of DEEDS) {
		const name = starts.exec(code)?.[1];
		if (name) return deed(does, name);
	}
	// WITH … INSERT INTO: what it does comes after what it names.
	if (/^WITH\b/i.test(code)) for (const { index } of code.matchAll(/\b(?:INSERT|REPLACE|UPDATE|DELETE)\s/gi)) return deedOf(code.slice(index));
	return undefined;
}

type SqlFile = {
	path: string;
	name: string;
	statements: (SqlStatement & { deed?: Deed })[];
	/** It lies in the `database` folder. */
	forRuns: boolean;
	/** The tables it makes. `own`: whether another file has made one or not. */
	makes: Map<string, { code: string; name: string; own: boolean }>;
	fills: Set<string>;
	touches: Set<string>;
	/** The tables and views that are there once it has run, so far as it can be read. */
	brings: Set<string>;
	/** The tables it has to leave alone, and why. `reads`: also those of its statements that only name the table. */
	leaves: Map<string, { why: string; reads?: boolean }>;
	/** The tables it has made itself so far. */
	made: Set<string>;
	/** The tables it goes on without. */
	without: Set<string>;
	/** The statement to go on with. */
	at: number;
	why?: string;
	done?: boolean;
};

function readSqlFile(path: string, name: string, sql: string): SqlFile {
	const statements = readSqlStatements(sql).map((statement) => ({ ...statement, deed: statement.kind ? undefined : deedOf(statement.code) }));
	const file: SqlFile = {
		...{ path, name, statements, forRuns: isMadeForRuns(path), at: 0 },
		...{ makes: new Map(), leaves: new Map(), fills: new Set(), touches: new Set(), brings: new Set(), made: new Set(), without: new Set() },
	};
	const dropped = new Set<string>();
	for (const { code, deed } of statements) {
		if (!deed) continue;
		const { does, table } = deed;
		if (does === "make") {
			// One that is changed or filled first is another file's.
			const first = !file.touches.has(table) || dropped.has(table);
			if (!file.makes.has(table)) file.makes.set(table, { code, name: deed.name, own: first && (!deed.gives || dropped.has(table)) });
		} else if (does === "drop") {
			// Made and dropped again: a table to work with, not one of the project's.
			file.makes.delete(table);
			if (!file.touches.has(table)) dropped.add(table);
		} else if (does === "fill") file.fills.add(table);
		file.touches.add(table);
		if (does === "make" || does === "view") file.brings.add(table);
		if (deed.to) file.brings.add(deed.to.toLowerCase());
	}
	return file;
}

/** The files a database was made from, and those that were not run, or not in full. */
type Seeded = { files: string[]; notRun: { name: string; why: string; unread?: boolean; names: (table: string) => boolean }[] };

function addTo(map: Map<string, SqlFile[]>, table: string, file: SqlFile) {
	const files = map.get(table);
	if (files) files.push(file);
	else map.set(table, [file]);
}

const isOnlyOne = (files: readonly SqlFile[] | undefined, file: SqlFile) => files?.length === 1 && files[0] === file;

/** Some names and how many more there are: "a.sql, b.sql and 4 more". */
function someOf(names: readonly string[], most: number): string {
	const shown = names.length > most ? [...names.slice(0, most), `${names.length - most} more`] : [...names];
	return shown.length < 2 ? shown.join("") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}

/**
 * Where several files have the same table, chooses the one it comes from. What the others have for it is left alone.
 * What the files in `database` make and fill comes from there alone. Else one file makes the table: rather one that
 * leaves it not empty, then one in `database`, then the first. CREATE TABLE IF NOT EXISTS gives way, and its rows
 * are added. Gives the file that makes each such table.
 */
function chooseMakers(files: readonly SqlFile[], canBeMade: (code: string) => boolean): Map<string, SqlFile> {
	const tables = new Map<string, SqlFile[]>();
	for (const file of files) for (const table of file.touches) addTo(tables, table, file);
	const chosen = new Map<string, SqlFile>();
	for (const [table, touching] of tables) {
		const makers = touching.filter((file) => file.makes.has(table));
		if (touching.length < 2 || !makers.length) continue;
		const able = new Set(makers.filter((file) => canBeMade(file.makes.get(table)!.code)));
		const leave = (file: SqlFile, to: SqlFile) => file.leaves.set(table, { why: `${to.makes.get(table)!.name} comes from ${to.name}` });
		const fillers = touching.filter((file) => file.fills.has(table));
		const forRuns = makers.filter((file) => file.forRuns && able.has(file));
		const own = makers.filter((file) => file.makes.get(table)!.own);
		if (forRuns.length && fillers.some((file) => file.forRuns)) {
			const first = forRuns.find((file) => own.includes(file)) ?? forRuns[0]!;
			chosen.set(table, first);
			for (const file of touching) if (!file.forRuns) leave(file, first);
			continue;
		}
		const isOwn = new Set(own);
		const filledByOthers = fillers.some((file) => !isOwn.has(file));
		const rank = (file: SqlFile) => 2 * Number(filledByOthers || file.fills.has(table)) + Number(file.forRuns);
		const first = own.filter((file) => able.has(file)).reduce<SqlFile | undefined>((best, file) => (best && rank(best) >= rank(file) ? best : file), undefined);
		if (!first) continue;
		chosen.set(table, first);
		for (const file of own) {
			// Those in `database` may take from each other. And the only rows there are are taken, whoever makes the table.
			if (file !== first && !(file.forRuns && first.forRuns) && !isOnlyOne(fillers, file)) leave(file, first);
		}
	}
	return chosen;
}

/** The words of a statement without comments, and written one way: the same in two files is the same thing twice. */
const sameWords = (code: string) =>
	(code.match(/--[^\n]*|\/\*[^*]*(?:\*(?!\/)[^*]*)*\*\/|'[^']*(?:''[^']*)*'|"[^"]*"|[\p{L}\p{N}_$#@.]+|\S/gu) ?? [])
		.filter((word) => !/^(?:--|\/\*)/.test(word))
		.map((word) => (/^['"]/.test(word) ? word : word.toLowerCase()))
		.join(" ");

/** The names in a statement, not what stands in its texts and comments. */
const namesIn = (code: string) => new Set((code.match(/--[^\n]*|\/\*[^*]*(?:\*(?!\/)[^*]*)*\*\/|'[^']*(?:''[^']*)*'|[\p{L}\p{N}_$#]+/gu) ?? []).map((word) => word.toLowerCase()));

/** What a run's database is made with: the tables that are there, with the file that made each, and the rows already put in. */
type Seeding = {
	db: Database;
	there: Map<string, { name: string; by: SqlFile }>;
	chosen: Map<string, SqlFile>;
	/** The files still to be run that may bring a table. */
	toCome: Map<string, number>;
	/** The files that fill a table, without those that leave it alone. */
	fillers: Map<string, SqlFile[]>;
	/** The words of each INSERT, and the file it was run from. Only for tables that several files fill. */
	filled: Map<string, Map<string, SqlFile>>;
};

type TableContents = { columns: string[]; rows: number };
const columnsOf = (db: Database, name: string) => (db.query(`PRAGMA main.table_xinfo(${quoteSqliteIdent(name)})`).all() as { name: string }[]).map((c) => c.name);

function contentsOf({ db, there }: Seeding, table: string): TableContents | undefined {
	const name = there.get(table)?.name;
	if (name === undefined) return undefined;
	const { c: rows } = db.query(`SELECT COUNT(*) AS c FROM main.${quoteSqliteIdent(name)}`).get() as { c: number };
	return { columns: columnsOf(db, name), rows: Number(rows) };
}

/** What was there before and is not any more. */
function takenAway(name: string, was: TableContents, is: TableContents | undefined): string | undefined {
	if (!is) return name;
	const column = was.columns.find((c) => !is.columns.includes(c));
	if (column) return `${name}.${column}`;
	return is.rows < was.rows ? `rows of ${name}` : undefined;
}

const takes = (what: string) => ({ why: `it takes away ${what}, which another file made`, reads: true });

/**
 * The tables of other files that a file may take something away from. One that it is sure to take away from it leaves
 * alone from the start. The rest is seen when it has run: it may put back what it deletes.
 */
function tablesAtRisk({ db, there }: Seeding, file: SqlFile): string[] {
	if (file.forRuns) return [];
	const atRisk = new Set<string>();
	for (const { deed } of file.statements.slice(file.at)) {
		if (!deed || file.made.has(deed.table) || file.leaves.has(deed.table)) continue;
		const { does, table, column } = deed;
		const is = there.get(table);
		if (!is || !(does === "drop" || does === "rename" || does === "delete" || column)) continue;
		if (does === "delete" || (!column && file.brings.has(table))) atRisk.add(table);
		else if (!column) file.leaves.set(table, takes(is.name));
		else {
			const name = columnsOf(db, is.name).find((c) => c.toLowerCase() === column.toLowerCase());
			if (name) file.leaves.set(table, takes(`${is.name}.${name}`));
		}
	}
	return [...atRisk].filter((table) => !file.leaves.has(table));
}

/**
 * Runs a file from where it stopped, up to its end or to a statement that needs a table another file may still bring.
 * Gives that table. A statement that fails does not stop the file: it can be written for another database.
 */
function runSqlFile(seeding: Seeding, file: SqlFile): string | undefined {
	const { db, there, chosen, toCome, fillers, filled } = seeding;
	for (;;) {
		const { at, why } = file;
		const before = tablesAtRisk(seeding, file).map((table) => ({ table, name: there.get(table)!.name, was: contentsOf(seeding, table)! }));
		const back: (() => void)[] = [];
		const keep = <T,>(map: Map<string, T>, key: string, value: T | undefined) => {
			const was = map.get(key);
			back.push(() => (was === undefined ? map.delete(key) : map.set(key, was)));
			if (value === undefined) map.delete(key);
			else map.set(key, value);
		};
		let waitsFor: string | undefined;
		db.exec("SAVEPOINT sql_file;");
		for (; file.at < file.statements.length; file.at++) {
			const { code, kind, deed } = file.statements[file.at]!;
			const word = leadingSqlKeyword(code);
			// A question puts nothing into the database, and a file's own transaction would end the one it is run in.
			if (word === "SELECT" || kind === "transaction") continue;
			const left = (deed && file.leaves.get(deed.table)) ?? leftUnread(file, code);
			if (left) {
				if (!deed?.gives) file.why ??= left.why;
				continue;
			}
			const table = deed?.table ?? "";
			const maker = chosen.get(table);
			if (deed?.gives && maker && maker !== file && !maker.done && !there.has(table) && !file.without.has(table)) {
				waitsFor = table;
				break;
			}
			const words = deed?.does === "fill" && filled.has(table) ? sameWords(code) : "";
			const twin = words ? filled.get(table)!.get(words) : undefined;
			if (twin && twin !== file) {
				file.why ??= `its rows for ${deed!.name} are in ${twin.name} too`;
				continue;
			}
			let changes = 0;
			try {
				assertSafeLocalSqlStatement(code, true);
				const statement = db.prepare(code);
				try {
					// SQLite reads no further than to the first `;` of a block, and would run what is there.
					if (kind === "block") throw new Error("SQLite does not run a block of statements");
					changes = statement.run().changes;
				} finally {
					statement.finalize();
				}
			} catch (e: any) {
				const message = String(e?.message ?? e);
				// To drop what is not there is to start afresh.
				if (word === "DROP" && /^no such /.test(message)) continue;
				const missing = /^no such table: (?:.*\.)?(.+)$/.exec(message)?.[1]?.toLowerCase();
				if (missing && !file.without.has(missing) && (toCome.get(missing) ?? 0) > Number(file.brings.has(missing))) {
					waitsFor = missing;
					break;
				}
				const by = deed?.does === "make" && / already exists$/.test(message) ? there.get(table)?.by : undefined;
				const comes = by && by !== file ? { why: `${deed!.name} comes from ${by.name}` } : undefined;
				if (comes && !isOnlyOne(fillers.get(table), file)) file.leaves.set(table, comes);
				file.why ??= comes?.why ?? message;
				continue;
			}
			if (!deed) continue;
			if ((deed.does === "make" || deed.does === "view") && !there.has(table)) {
				keep(there, table, { name: deed.name, by: file });
				file.made.add(table);
			} else if (deed.does === "drop" || deed.does === "rename") {
				keep(there, table, undefined);
				if (deed.to) keep(there, deed.to.toLowerCase(), { name: deed.to, by: file });
				if (deed.to && file.made.has(table)) file.made.add(deed.to.toLowerCase());
			}
			// What was taken out may be put in again.
			if (filled.has(table) && (deed.does === "drop" || deed.does === "rename" || (deed.does === "delete" && changes > 0))) keep(filled, table, new Map());
			if (words && !twin) keep(filled.get(table)!, words, file);
		}
		const lost = waitsFor === undefined ? before.flatMap(({ table, name, was }) => ({ table, what: takenAway(name, was, contentsOf(seeding, table)) })).find(({ what }) => what) : undefined;
		if (!lost && !(waitsFor !== undefined && before.length)) {
			if (db.inTransaction) db.exec("RELEASE sql_file;");
			return waitsFor;
		}
		if (db.inTransaction) db.exec("ROLLBACK TO sql_file; RELEASE sql_file;");
		for (const undo of back.reverse()) undo();
		Object.assign(file, { at, why });
		if (!lost) return waitsFor;
		// Once more, without what it has for that table.
		file.leaves.set(lost.table, takes(lost.what!));
	}
}

/** Whether a statement names a table that its file is to leave alone altogether. */
function leftUnread({ leaves }: SqlFile, code: string) {
	const unread = [...leaves].filter(([, { reads }]) => reads);
	if (!unread.length) return undefined;
	const names = namesIn(code);
	return unread.find(([table]) => names.has(table))?.[1];
}

/**
 * Makes the tables of a run from the project's .sql files. What is in them decides their order, not their names:
 * first those that make a table, then the others, and one that needs a table another brings goes on after that one.
 * The files are the project's, not written for this: what SQLite does not take is left out, and so is what is there
 * twice (`chooseMakers`) or would take away what another file made. The run goes on.
 */
function seedDatabase(db: Database, options: LocalSqlRunOptions): Seeded {
	const roots = options.workspaceRoots?.length ? options.workspaceRoots : options.workspaceRoot ? [options.workspaceRoot] : [];
	const unread: Seeded["notRun"] = [];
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
		const leftOut = (why: string) => unread.push({ name, why, unread: true, names: () => false });
		try {
			const { size } = statSync(path);
			if (size > MAX_SQL_FILE_BYTES) leftOut("it is over 4 MB");
			else if (total + size > MAX_TOTAL_FIXTURE_BYTES) leftOut("with it the files are over 16 MB");
			else {
				files.push(readSqlFile(path, name, decode(readFileSync(path)).text));
				total += size;
			}
		} catch {
			leftOut("it could not be read");
		}
	}
	const chosen = chooseMakers(files, (code) => {
		try {
			db.prepare(code).finalize();
			return true;
		} catch (e: any) {
			// Made from another table, which is not there yet.
			return /^no such table/.test(String(e?.message));
		}
	});
	const toCome = new Map<string, number>();
	const fillers = new Map<string, SqlFile[]>();
	for (const file of files) {
		for (const table of file.leaves.keys()) file.brings.delete(table);
		for (const table of file.brings) toCome.set(table, (toCome.get(table) ?? 0) + 1);
		for (const table of file.fills) if (!file.leaves.has(table)) addTo(fillers, table, file);
	}
	const filled = new Map([...fillers].filter(([, those]) => those.length > 1).map(([table]) => [table, new Map<string, SqlFile>()]));
	const seeding: Seeding = { db, chosen, toCome, fillers, filled, there: new Map() };

	// Were the files that make no table to wait their turn, a later change to a table would come before its rows.
	const makesTable = (file: SqlFile) => file.statements.some(({ deed }) => deed?.does === "make");
	const inOrder = [...files.filter(makesTable), ...files.filter((file) => !makesTable(file))];
	const todo = [...inOrder];
	const waiting = new Map<SqlFile, string>();
	const waitingFor = new Map<string, SqlFile[]>();
	for (;;) {
		let file = todo.shift();
		if (!file) {
			// All that is left waits for one another: one goes on whose table is there by now, or the first goes on without it.
			const next = [...waiting].find(([, table]) => seeding.there.has(table)) ?? [...waiting][0];
			if (!next) break;
			file = next[0];
			file.without.add(next[1]);
			waiting.delete(file);
		}
		const table = runSqlFile(seeding, file);
		if (table !== undefined) {
			waiting.set(file, table);
			addTo(waitingFor, table, file);
			continue;
		}
		file.done = true;
		const woken: SqlFile[] = [];
		for (const brought of file.brings) {
			toCome.set(brought, toCome.get(brought)! - 1);
			for (const other of waitingFor.get(brought) ?? []) if (waiting.get(other) === brought && waiting.delete(other)) woken.push(other);
			waitingFor.delete(brought);
		}
		todo.unshift(...woken);
	}
	const notRun = inOrder.flatMap(({ name, why, statements }) =>
		why === undefined ? [] : [{ name, why, names: (table: string) => statements.some(({ code }) => namesIn(code).has(table)) }],
	);
	return { files: inOrder.map((file) => file.name), notRun: [...unread, ...notRun] };
}

/** The one line about the files that were not run, or not in full. */
const noteOf = ({ notRun }: Seeded) => (notRun.length ? `Not run in full: ${someOf(notRun.map(({ name, why }) => `${name} (${why})`), 3)}.` : undefined);

/** What is said when a table is missing in the end: what the run was made of, and what to do. */
function missingTable(said: string, { files, notRun }: Seeded, chosen: boolean): string {
	const table = said.replace(/^main\./i, "");
	const none = `There is no table ${table} in this run`;
	const named = notRun.find((each) => each.names(table.split(".").at(-1)!.toLowerCase()));
	if (named) return `${none}. ${named.name} names it, but was not run in full: ${named.why}. The run was made of ${someOf(files, 6)}.`;
	const unread = notRun.filter((each) => each.unread).map(({ name, why }) => `${name} (${why})`);
	const notRead = unread.length ? ` Not read: ${someOf(unread, 3)}.` : "";
	if (!files.length && notRead) return `${none}.${notRead} Put its CREATE TABLE into a smaller .sql file.`;
	if (!files.length) return chosen ? `${none}: no file is ticked under SQL Fixtures.` : `${none}: the schema folder has no .sql file. Put its CREATE TABLE into one there.`;
	return `${none}, which was made of ${someOf(files, 6)}.${notRead} Put its CREATE TABLE into a .sql file of the schema folder${chosen ? ", or tick the file that has it under SQL Fixtures" : ""}.`;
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
