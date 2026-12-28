// The columns that a statement asks a table for and that the table does not have, as the project describes it.
//
// This is the IDE's own and an extra: a project that describes no table has no use of it and is put to no work
// for it (ADR 0026). The language server is not asked about SQL. It only says where a script's strings are.
//
// A note that is wrong costs more than one that is missing. So a statement is read only as far as it is plain. In one
// that is put together from parts, holds a sign that is not SQL's, or is built in a way not known here, nothing is
// noted at all. Of a name without a table before it something is said only where every table it may belong to is known.
import type { DocFile } from "./protocol";
import { lineStarts, offsetAt, withoutTokens, type LexToken } from "./lexicalTokens";
import { extractSchemaColumns } from "./schemaIndex";
import { remarkEnd } from "./sqlSchema";

type Token = {
	kind: "word" | "quoted" | "string" | "value" | "temp" | "op" | "odd";
	/** As it is written; a name in quotes without them. */
	text: string;
	/** A word in capitals, and an operator as it is. Empty for all else. */
	up: string;
	from: number;
	to: number;
};

const WORD = /[\p{L}_][\p{L}\p{M}\p{Nd}_$#]*/uy;
const NUMBER = /\.?\d[\w.]*/y;
const VALUE = /\?[A-Za-z_][\w:.[\]]*\?|@@?[\p{L}\p{Nd}_$#]+|:[A-Za-z_]\w*|:\d+/uy;
const TEMP = /##?[\p{L}\p{Nd}_$]+/uy;
/** Oracle's sign for an outer join, and the operators. */
const OUTER = /\(\s*\+\s*\)/y;
const OPERATOR = /<>|!=|<=|>=|\|\||\^=|=>|[(),.;=<>+\-*/%|&^~]/y;

/** Said by a comment in a list of columns: there are more than stand here. */
const LIST_GOES_ON = /^(?:--|\/\*)[\s*(-]*(?:…|\.{3}|etc\b|and (?:so on|(?:many |some )?(?:others|more))\b|(?:more|other|further|remaining) (?:columns|fields)\b)/i;

/**
 * Where the value ends that begins with this question mark. STARLIMS works out the SSL between two of them, and nothing
 * there is a column ("?Val(sId)?"). One that stands alone is a value by itself. The two are told apart by what stands up to
 * the next mark: an expression begins with a value and ends with one, and between two marks that stand alone the SQL goes on
 * after a value and stops before one ("? AND B = ?"). Null where it is neither.
 */
function markEnd(sql: string, at: number): number | null {
	let between = "";
	let to = at + 1;
	while (to < sql.length && sql[to] !== "?") {
		const two = sql.slice(to, to + 2);
		const close = sql[to] === "'" ? "'" : two === "--" ? "\n" : two === "/*" ? "*/" : "";
		const end = close ? sql.indexOf(close, to + close.length) : to;
		if (end < 0) return at + 1;
		between += close === "'" ? "''" : close ? " " : sql[to];
		to = end + (close.length || 1);
	}
	if (to >= sql.length) return at + 1;
	const [, first = "", called] = /^\s*([\p{L}_][\w$]*)\s*(\()?/u.exec(between) ?? [];
	const last = /(?<![\w$.:])([\p{L}_][\w$]*)\s*$/u.exec(between)?.[1]?.toUpperCase() ?? "";
	const ofSql = (word: string) => JOINING.has(word) || CLAUSES.has(word);
	const begins = first ? !ofSql(first.toUpperCase()) && (Boolean(called) || !OWN_WORDS.has(first.toUpperCase())) : /^\s*(?:[\p{Nd}"'([{.@-]|!(?!=))/u.test(between);
	const ends = last ? !ofSql(last) && !OWN_WORDS.has(last) : /(?:[\p{L}\p{Nd}_"')\]}.]|\+\+)\s*$/u.test(between);
	if (begins && ends) return to + 1;
	return !ends && (!begins || !last || JOINING.has(last)) ? at + 1 : null;
}

/**
 * SQL in its tokens, without its comments. What is no sign of SQL's is `odd`, as is a string that does not end. `goesOn` is
 * given the places of the comments that say of a list that it goes on.
 */
function tokensOf(sql: string, goesOn?: number[]): Token[] {
	const out: Token[] = [];
	let at = 0;
	const add = (kind: Token["kind"], to: number, text = sql.slice(at, to), up = "") => {
		out.push({ kind, text, up, from: at, to });
		at = to;
	};
	const take = (pattern: RegExp) => {
		pattern.lastIndex = at;
		return pattern.exec(sql)?.[0];
	};
	const quote = (close: string): number => {
		for (let i = at + 1; ; i += 2) {
			i = sql.indexOf(close, i);
			if (i < 0 || sql[i + 1] !== close) return i;
		}
	};
	const aloneOnLine = (to: number) => /^\s*$/.test(sql.slice(sql.lastIndexOf("\n", at - 1) + 1, at)) && /^[ \t]*(?:\r?\n|$)/.test(sql.slice(to, to + 40));
	while (at < sql.length) {
		const ch = sql[at]!;
		const next = sql[at + 1];
		if (/\s/.test(ch)) at++;
		else if (ch === "-" && next === "-") {
			const end = sql.indexOf("\n", at);
			const to = end < 0 ? sql.length : end;
			if (goesOn && LIST_GOES_ON.test(sql.slice(at, to))) goesOn.push(at);
			at = to;
		} else if (ch === "/" && next === "*") {
			// SQL Server's comments nest and Oracle's do not: with one inside another it is not known where it ends.
			const end = sql.indexOf("*/", at + 2);
			if (end < 0 || sql.slice(at + 2, end).includes("/*")) add("odd", end < 0 ? sql.length : end + 2);
			else {
				if (goesOn && LIST_GOES_ON.test(sql.slice(at, end))) goesOn.push(at);
				at = end + 2;
			}
		} else if (ch === "'") {
			const end = quote("'");
			// A backslash before the quote is one of its signs in most databases, and takes the quote along in some.
			const sound = end >= 0 && (sql[end - 1] !== "\\" || end - at === 2);
			add(sound ? "string" : "odd", end < 0 ? sql.length : end + 1);
		} else if (ch === '"' || ch === "[" || ch === "`") {
			const end = quote(ch === "[" ? "]" : ch);
			if (end < 0) add("odd", sql.length);
			else add("quoted", end + 1, sql.slice(at + 1, end), ch);
		} else if (/\d/.test(ch) || (ch === "." && /\d/.test(next ?? "") && !["word", "quoted"].includes(out.at(-1)?.kind ?? ""))) add("value", at + take(NUMBER)!.length);
		else if (ch === "?") {
			const end = at + (take(VALUE)?.length ?? 0);
			const to = end > at ? end : markEnd(sql, at);
			add(to === null ? "odd" : "value", to ?? at + 1);
		} else if ("@:#".includes(ch)) {
			const found = ch === "#" ? take(TEMP) : take(VALUE);
			// "EMP@LINK" is a table of another database, and "a::text" a type.
			const joined = out.at(-1)?.to === at && out.at(-1)!.kind !== "op";
			add(found && !joined ? (ch === "#" ? "temp" : "value") : "odd", at + (found?.length ?? 1));
		} else {
			const word = take(WORD);
			const remark = word && /^[pr]/i.test(word) ? remarkEnd(sql, at, () => !out.length || out.at(-1)!.up === ";") : null;
			if (remark !== null) {
				at = remark;
				continue;
			}
			const sign = word || take(OUTER) ? undefined : take(OPERATOR);
			if (word && sql[at + word.length] === "'") {
				// N'…' is a string; what stands in E'…' or q'[…]' has rules of its own.
				const here = at;
				at += word.length;
				const end = quote("'");
				at = here;
				add(/^n$/i.test(word) && end >= 0 ? "string" : /^(?:date|time|timestamp|like|then|else|when|and|or|in|by|select|interval|escape|between)$/i.test(word) ? "word" : "odd", /^n$/i.test(word) && end >= 0 ? end + 1 : here + word.length, undefined, word.toUpperCase());
			} else if (word) {
				if (/^go$/i.test(word) && aloneOnLine(at + word.length)) add("op", at + word.length, ";", ";");
				else add("word", at + word.length, word, word.toUpperCase());
			} else if (sign) {
				if (sign === "/" && aloneOnLine(at + 1)) add("op", at + 1, ";", ";");
				else add("op", at + sign.length, sign, sign);
			} else if (ch === "(") at += take(OUTER)!.length;
			else add("odd", at + 1);
		}
	}
	return out;
}

const isName = (t: Token | undefined): t is Token => t?.kind === "word" || t?.kind === "quoted";
const setOf = (words: string) => new Set(words.trim().split(/\s+/));

/** Words that an expression goes on after: what follows one is no alias. */
const JOINING = setOf(`
	ALL AND ANY AS BETWEEN BY CASE CONNECT_BY_ROOT DISTINCT DIV ELSE ESCAPE EXCEPT EXISTS FROM GROUP HAVING ILIKE IN INTERSECT IS LIKE
	MINUS MOD NOCYCLE NOT OF ON OR ORDER PARTITION PRIOR REGEXP RLIKE SELECT SIBLINGS SOME THEN UNION USING VALUES WHEN WHERE WITH XOR
`);
/**
 * Words that stand alone and are no column, or may be none: what SQL Server and Oracle keep for themselves, the parts of
 * a date, types, functions without brackets, and the columns that every row has. A column may be called as one of these
 * is, and is then not looked at.
 */
const OWN_WORDS = setOf(`
	ACCESS ADD ALTER ASC AT AUTHORIZATION BEGIN BOTH BREAK BROWSE BULK CASCADE CHECK CLUSTERED COLLATE COLUMN COMMENT COMMIT COMPUTE CONNECT
	CONSTRAINT CREATE CROSS CUBE CURRENT CURSOR DATABASE DECLARE DEFAULT DELETE DESC DROP END ESCAPE EXCLUDE EXEC EXECUTE EXIT EXTERNAL FALSE
	FETCH FILE FIRST FOLLOWING FOR FOREIGN FULL FUNCTION GRANT GROUPS IDENTITY IF IGNORE INCREMENT INDEX INITIAL INNER INSERT INTO JOIN
	KEEP KEY LAST LATERAL LEADING LEFT LIMIT LOCAL LOCK MATCHED MATERIALIZED MAXVALUE MERGE MINVALUE MODE MODIFY NATIONAL NATURAL NEXT NO NOWAIT
	NULL NULLS OFF OFFSET ONLY OPEN OPTION OTHERS OUTER OVER OVERFLOW OVERLAPS GROUPING DENSE_RANK SYMMETRIC ASYMMETRIC PERCENT PIVOT PLAN PRECEDING PRIMARY PRIVATE PROC PROCEDURE
	PUBLIC RANGE READ RECURSIVE REFERENCES RENAME RESPECT RETURN RETURNING REVOKE RIGHT ROLLBACK ROLLUP ROW ROWS RULE SCHEMA SEPARATOR SESSION SET SETS
	SHARE SIZE START STATISTICS SYNONYM TABLE TABLESAMPLE TIES TO TOP TRAILING TRAN TRANSACTION TRIGGER TRUE TRUNCATE UNBOUNDED UNIQUE UNKNOWN
	UNPIVOT UPDATE USE USER VALIDATE VALUE VIEW WAITFOR WHILE WINDOW WITHIN WITHOUT ZONE
	YEAR QUARTER MONTH WEEK DAY DAYOFYEAR WEEKDAY HOUR MINUTE SECOND MILLISECOND MICROSECOND NANOSECOND ISO_WEEK EPOCH TIMEZONE_HOUR
	TIMEZONE_MINUTE TIMEZONE_REGION YEAR_MONTH DAY_HOUR DAY_MINUTE DAY_SECOND
	BIGINT BINARY BINARY_DOUBLE BINARY_FLOAT BIT BLOB BOOLEAN BYTE CHAR CHARACTER CLOB DATE DATETIME DATETIME2 DATETIMEOFFSET DECIMAL DOUBLE FLOAT
	IMAGE INT INTEGER INTERVAL LONG MONEY NCHAR NCLOB NTEXT NUMBER NUMERIC NVARCHAR NVARCHAR2 PRECISION RAW REAL ROWVERSION SIGNED SMALLDATETIME
	SMALLINT SMALLMONEY SQL_VARIANT TEXT TIME TIMESTAMP TINYINT UNIQUEIDENTIFIER UNSIGNED VARBINARY VARCHAR VARCHAR2 VARYING XML XMLTYPE
	CURRENT_CATALOG CURRENT_DATE CURRENT_ROLE CURRENT_SCHEMA CURRENT_TIME CURRENT_TIMESTAMP CURRENT_USER DBTIMEZONE LOCALTIME LOCALTIMESTAMP
	SESSIONTIMEZONE SESSION_USER SYSDATE SYSTEM_USER SYSTIMESTAMP UID
`);
/** Columns that nobody describes: the database has them in every table, or a sequence has them, or STARLIMS puts them there. */
const EVERYWHERE = setOf(`
	COLUMN_VALUE CONNECT_BY_ISCYCLE CONNECT_BY_ISLEAF CURRVAL IDENTITYCOL LEVEL NESTED_TABLE_ID NEXTVAL OBJECT_ID OBJECT_VALUE OID ORA_ROWSCN
	ORIGREC ORIGSTS ROWGUIDCOL ROWID ROWNUM TABLEOID VERSIONS_ENDSCN VERSIONS_ENDTIME VERSIONS_OPERATION VERSIONS_STARTSCN VERSIONS_STARTTIME
	VERSIONS_XID _ROWID_ CTID XMIN XMAX CMIN CMAX
`);
/** A clause of a query begins with one of these where nothing opened a bracket since its SELECT. */
const CLAUSES = setOf("SELECT FROM WHERE GROUP HAVING ORDER UNION EXCEPT INTERSECT MINUS INTO FOR OPTION LIMIT OFFSET FETCH START CONNECT WINDOW QUALIFY");
/** Of a statement that is another one: in the middle of a query it has no place, so there the end of the one before was not seen. */
const OTHER_STATEMENT = setOf("INSERT UPDATE DELETE MERGE CREATE ALTER DROP TRUNCATE EXEC EXECUTE DECLARE GRANT REVOKE PIVOT UNPIVOT MODEL MATCH_RECOGNIZE BEGIN COMMIT ROLLBACK IF WHILE PRINT USE GO");
/** Some databases let a column be called so. */
const MAY_BE_COLUMN = /^(?:LIMIT|OFFSET|FETCH|WINDOW|QUALIFY|OPTION)$/;
const JOINS = setOf("INNER LEFT RIGHT FULL OUTER CROSS NATURAL JOIN APPLY");
const HINTS = setOf("NOLOCK ROWLOCK UPDLOCK HOLDLOCK READPAST TABLOCK TABLOCKX PAGLOCK XLOCK READUNCOMMITTED READCOMMITTED REPEATABLEREAD SERIALIZABLE NOWAIT NOEXPAND");
/** Their first argument is a part of a date, or a type. */
const FIRST_IS_NO_COLUMN = /^(?:DATE(?:ADD|DIFF|DIFF_BIG|PART|NAME|TRUNC|_BUCKET)|TIMESTAMP(?:ADD|DIFF)|(?:TRY_)?CONVERT)$/;
/** Words of their own stand between their brackets. */
const OWN_RULES = /^(?:XML\w*|JSON\w*|OPEN\w+|FREETEXT\w*|CONTAINS\w*|TABLE|CURSOR|MULTISET)$/;

/** What one place says of a table. `whole`: here are all its columns. `more`: there are these as well. `unsure`: nothing is to be said of it. */
export type TableSaid = { schema: string; name: string; words: ReadonlySet<string>; says: "whole" | "more" | "unsure" };

/** The names of a chain "a.b.c" from `at`, and where it ends. */
function chainAt(tokens: readonly Token[], at: number): { parts: Token[]; end: number } {
	const parts: Token[] = [];
	let end = at;
	while (isName(tokens[end])) {
		parts.push(tokens[end++]!);
		if (tokens[end]?.up !== "." || !isName(tokens[end + 1])) break;
		end++;
	}
	return { parts, end };
}

/** Where the bracket that opens at `at` closes, or the end. */
function closing(tokens: readonly Token[], at: number): number {
	let depth = 0;
	for (let i = at; i < tokens.length; i++) {
		if (tokens[i]!.up === "(" && tokens[i]!.kind === "op") depth++;
		else if (tokens[i]!.up === ")" && !--depth) return i;
	}
	return tokens.length;
}

const NO_WORDS: ReadonlySet<string> = new Set();
const wordsOf = (tokens: readonly Token[]) => new Set(tokens.filter(isName).map((t) => t.text.toLowerCase()));

const CHANGES_TABLE = /\b(?:(?:create|alter)\s+table|sp_rename)\b/i;
const unsureOf = (name: string): TableSaid => ({ schema: "", name, words: NO_WORDS, says: "unsure" });
/** The words that open the making or changing of a table, or of what may stand for one, up to its name. */
const OPENING = "\\b(?:alter|create)\\b(?:\\s+\\w+){0,6}?\\s+(?:table|view|synonym)";
const ONLY_IF = "(?:\\s+(?:only|if(?:\\s+not)?\\s+exists))?";
/** In front of a name: its owner. A sign of a name must not stand there. */
const OWNER = '(?:[\\w$#"`[\\]]+\\s*\\.\\s*)*["`[]?';
/** The tables that a text changes or makes, by its words alone. */
const NAMED = new RegExp(`${OPENING}${ONLY_IF}\\s+${OWNER}([\\p{L}_][\\p{L}\\p{M}\\p{Nd}_$#]*)`, "giu");

/** `goesOn` has the places of the comments that say of a list that it goes on. */
function saidIn(tokens: readonly Token[], goesOn: readonly number[] = []): TableSaid[] {
	const out: TableSaid[] = [];
	const say = (parts: readonly Token[], says: TableSaid["says"], words = NO_WORDS) => {
		const name = parts.at(-1)?.text;
		if (name) out.push({ schema: parts.at(-2)?.text.toLowerCase() ?? "", name, words, says });
	};
	for (let i = 0; i < tokens.length; i++) {
		const { kind, up, text } = tokens[i]!;
		if (kind !== "word" && CHANGES_TABLE.test(text)) {
			// A statement that a script runs as a text. What it makes is not said to be all there is. Of one with more joined
			// to it, and of one that is not read to its end, only the table is known.
			const joined = /^(?:\|\||\+)$/.test(tokens[i - 1]?.up ?? "") || /^(?:\|\||\+)$/.test(tokens[i + 1]?.up ?? "");
			const inside = kind === "odd" || joined ? [] : saidIn(tokensOf(kind === "quoted" ? text : text.slice(text.indexOf("'") + 1, -1).replaceAll("''", "'")));
			for (const each of inside) out.push(each.says === "whole" ? { ...each, says: "more" } : each);
			for (const [, name] of text.matchAll(NAMED)) if (!inside.some((each) => each.name.toLowerCase() === name!.toLowerCase())) out.push(unsureOf(name!));
		} else if (kind !== "word") continue;
		else if (up === "SP_RENAME") {
			for (const old of (tokens.slice(i, i + 6).find((t) => t.kind === "string")?.text ?? "").split(/[^\p{L}\p{M}\p{Nd}_$#]+/u)) if (old) out.push(unsureOf(old));
		} else if (up === "INTO" && tokens[i - 1]?.up !== "INSERT") say(chainAt(tokens, i + 1).parts, "unsure");
		else if (up === "CREATE" || up === "ALTER") {
			const what = tokens.slice(i + 1, i + 7).findIndex((t) => /^(?:TABLE|VIEW|SYNONYM)$/.test(t.up));
			if (what < 0 || tokens.slice(i + 1, i + 1 + what).some((t) => t.kind !== "word" || t.up === "ON")) continue;
			let at = i + 2 + what;
			while (/^(?:IF|NOT|EXISTS|ONLY)$/.test(tokens[at]?.up ?? "")) at++;
			const { parts, end } = chainAt(tokens, at);
			const ends = (t: Token, n: number) => t.up === ";" || (n > end && (t.up === "CREATE" || (t.up === "ALTER" && tokens[n + 1]?.up === "TABLE")));
			let stop = end;
			while (stop < tokens.length && !ends(tokens[stop]!, stop)) stop++;
			const rest = tokens.slice(end, stop);
			if (tokens[i + 1 + what]!.up !== "TABLE") say(parts, "unsure");
			else if (up === "ALTER") {
				// Every word of it counts as a column's name: that can only keep a note away.
				const renamed = rest.findIndex((t, n) => t.up === "RENAME" && (rest[n + 1]?.up === "TO" || rest[n + 1]?.up === "AS"));
				say(parts, renamed < 0 ? "more" : "unsure", wordsOf(rest));
				if (renamed >= 0) say(chainAt(rest, renamed + 2).parts, "unsure");
			} else {
				const body = rest[0]?.up === "(" ? rest.slice(1, closing(rest, 0)) : [];
				let depth = 0;
				const begins = body.filter((t, n) => {
					if (t.kind === "op") depth += t.up === "(" ? 1 : t.up === ")" ? -1 : 0;
					return n === 0 || (!depth && body[n - 1]!.up === "," && body[n - 1]!.kind === "op");
				});
				const sound = begins.length > 0 && begins.every((t) => isName(t) && t.up !== "LIKE") && !body.some((t) => t.kind === "odd") && body.length < rest.length - 1 && !rest.slice(body.length).some((t) => t.up === "INHERITS" || t.up === "OF");
				// Its own comment may say that there are more, as a row of a document does.
				const over = tokens[tokens[stop]?.up === ";" ? stop + 1 : stop]?.from ?? Infinity;
				const more = goesOn.some((at) => at > tokens[i]!.from && at < over);
				// What an item begins with is a column's name, or the word of a constraint, which does no harm among them.
				say(parts, sound && !more ? "whole" : "unsure", wordsOf(begins));
			}
			i = Math.max(i, end - 1);
		}
	}
	return out;
}

/** What a file of SQL says of the tables it makes and changes. */
export function tablesSaidIn(sql: string): TableSaid[] {
	if (!/\b(?:create|alter|into|sp_rename)\b/i.test(sql)) return [];
	const goesOn: number[] = [];
	return saidIn(tokensOf(sql, goesOn), goesOn);
}

/** Where one of these tables is changed or made anew. A name after REFERENCES is only what another table's key goes by. */
const changing = (names: readonly string[]) => {
	const any = `(?:${names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\w$#])`;
	return `(?:\\balter\\s+table\\b|\\bsp_rename\\b)(?:(?!\\breferences\\b).)*(?<![\\w$#])${any}|${OPENING}${ONLY_IF}\\s+${OWNER}(?<![\\w$#])${any}`;
};

/** What to look for in a project, line by line, to find where one of these tables is changed or made anew: its name may stand on the next line. */
export const changesSought = (names: readonly string[]) => `${changing(names)}|\\balter\\s*$|${OPENING}${ONLY_IF}\\s*$`;

/**
 * What a file that was found by `changesSought` changes of these tables. `said` is what was read in it, and nothing in a
 * script. None is taken for the whole table here. Where the file changes one and that was not understood, nothing is to
 * be said of that one.
 */
export function changesIn(names: readonly string[], text: string, said: readonly TableSaid[]): TableSaid[] {
	return names.flatMap((name) => {
		const here = said.filter((each) => each.name.toLowerCase() === name.toLowerCase());
		if (here.length) return here.map((each) => (each.says === "whole" ? { ...each, says: "more" as const } : each));
		return new RegExp(changing([name]), "i").test(text) ? [unsureOf(name)] : [];
	});
}

/**
 * What a document of the schema folder says of its tables. Only `CREATE TABLE` names all the columns of one. A table
 * described in Markdown may have more than whoever wrote it had a use for, and no one can tell, so what stands there
 * can only keep a note away. Where a row of it says "…", the SQL made from it is not taken for the whole either.
 */
export function tablesDescribedIn(doc: DocFile, text: string): TableSaid[] {
	if (!/\.(md|markdown)$/i.test(doc.name)) return tablesSaidIn(text);
	const byTable = new Map<string, Set<string>>();
	for (const { table, name } of extractSchemaColumns(doc, text)) (byTable.get(table) ?? byTable.set(table, new Set()).get(table)!).add(name.toLowerCase());
	const open = /^\s*\|[\s`*_]*(?:…|\.{3}|\(|etc\b)/im.test(text);
	return [...byTable].map(([table, words]) => ({ schema: table.split(".").at(-2)?.toLowerCase() ?? "", name: table.split(".").at(-1)!, words, says: open ? "unsure" : "more" }));
}

type Found = { name: string; has: (column: string) => boolean };

/** The tables of a project whose columns are all known. */
export class KnownTables {
	private readonly byName = new Map<string, TableSaid[]>();
	constructor(said: Iterable<TableSaid>) {
		for (const each of said) {
			const key = each.name.toLowerCase();
			const had = this.byName.get(key);
			if (had) had.push(each);
			else this.byName.set(key, [each]);
		}
	}
	get size() {
		return this.byName.size;
	}
	/** The same with what a text says of the tables itself: a file that adds a column uses it further down. */
	with(said: readonly TableSaid[]): KnownTables {
		return said.length ? new KnownTables([...[...this.byName.values()].flat(), ...said]) : this;
	}
	/** A table by its name, and by its schema where the statement gives one. A description that names none is of "dbo". */
	find(schema: string, name: string): Found | null {
		const all = this.byName.get(name.toLowerCase());
		const whole = all?.find((t) => t.says === "whole" && (!schema || t.schema === schema || (!t.schema && schema === "dbo")));
		if (!all || !whole || all.some((t) => t.says === "unsure")) return null;
		return { name: whole.name, has: (column) => all.some((t) => t.words.has(column.toLowerCase())) };
	}
}

/** A table or a query that a query takes its rows from. `names` is the table's own name; empty for all that is not one. */
type Source = { prefix: string; names: readonly Token[]; aliased: boolean };
type Scope = { parent: Scope | null; sources: Source[]; aliases: Set<string> };
type Asked = { scope: Scope; prefix: string; column: Token };

/** `from` and `to` are places in the text, and `tables` those that the message names. */
export type ColumnNote = { from: number; to: number; message: string; tables: string[] };

/** Thrown where a statement is not plain: nothing is noted in it. */
const NOT_PLAIN = new Error("not plain");

/** The columns one statement asks for, each with the tables it can be of. */
class Statement {
	readonly asked: Asked[] = [];
	/** The queries that the statement gives names to (WITH). */
	readonly made = new Set<string>();
	private readonly pair: number[] = [];

	constructor(private readonly tokens: readonly Token[]) {
		const open: number[] = [];
		tokens.forEach((t, i) => {
			if (t.kind === "odd") throw NOT_PLAIN;
			if (t.kind !== "op") return;
			if (t.up === "(") open.push(i);
			else if (t.up === ")") {
				const from = open.pop();
				if (from === undefined) throw NOT_PLAIN;
				this.pair[from] = i;
			}
		});
		if (open.length) throw NOT_PLAIN;
	}

	private up(i: number, end = this.tokens.length) {
		return i < end ? (this.tokens[i]?.up ?? "") : "";
	}
	/** Whether the brackets at `i` hold a query, itself in brackets or not. In "((SELECT …), 0)" they hold values, and one of them is a query. */
	private query(i: number): boolean {
		let at = i + 1;
		for (; this.up(at) === "("; at++) {
			const after = this.pair[at]! + 1;
			if (after !== this.pair[at - 1] && !/^(?:UNION|EXCEPT|INTERSECT|MINUS|ORDER|LIMIT|OFFSET|FETCH)$/.test(this.up(after))) return false;
		}
		return this.up(at) === "SELECT" || this.up(at) === "WITH";
	}
	private scope = (parent: Scope | null): Scope => ({ parent, sources: [], aliases: new Set() });
	/** The next place from `i` where, outside brackets, `found` says so. */
	private seek(i: number, end: number, found: (up: string, at: number) => boolean): number {
		for (let at = i; at < end; at++) {
			const { kind, up } = this.tokens[at]!;
			if (kind === "op" && up === "(") at = this.pair[at]!;
			else if (kind !== "quoted" && found(up, at)) return at;
		}
		return end;
	}
	/** Whether a word that may begin a clause is a column here: a clause begins after a value, and goes on with one. */
	private isColumn(at: number): boolean {
		const [before, next] = [this.tokens[at - 1], this.tokens[at + 1]];
		if (!MAY_BE_COLUMN.test(this.up(at))) return false;
		return !before || !next || (before.kind === "op" && before.up !== ")") || JOINING.has(before.up) || (next.kind === "op" && !"(+-".includes(next.up)) || next.up === "FROM" || next.up === "AS";
	}
	private readonly clause = (up: string, at: number): boolean => {
		if (OTHER_STATEMENT.has(up) && this.up(at + 1) !== "(" && this.up(at - 1) !== "FOR" && this.up(at - 1) !== ".") throw NOT_PLAIN;
		if (!CLAUSES.has(up) || this.up(at - 1) === "." || this.up(at + 1) === "." || this.isColumn(at)) return false;
		const next = this.up(at + 1);
		return up === "START" ? next === "WITH" : up === "CONNECT" || up === "GROUP" ? next === "BY" : up === "ORDER" ? next === "BY" || next === "SIBLINGS" : true;
	};

	read() {
		const end = this.tokens.length;
		let at = 0;
		if (this.up(0) === "CREATE") {
			at = this.seek(0, Math.min(end, 40), (up) => up === "AS") + 1;
			if (!this.tokens.slice(0, 6).some((t) => t.up === "VIEW") || !/^(?:SELECT|WITH|\()$/.test(this.up(at))) return;
		}
		if (/^(?:SELECT|WITH)$/.test(this.up(at)) || (this.up(at) === "(" && this.query(at))) return this.queries(at, end, null);
		if (this.up(at) === "INSERT") return this.insert(at + 1, end);
		if (this.up(at) === "UPDATE" || this.up(at) === "DELETE") return this.change(at, end);
	}

	/** Of an INSERT only the query is looked at that its rows come from. */
	private insert(at: number, end: number) {
		if (this.up(at) === "INTO") at++;
		const { parts, end: after } = chainAt(this.tokens, at);
		if (!parts.length || JOINING.has(parts[0]!.up)) throw NOT_PLAIN;
		at = this.up(after) === "(" && !this.query(after) ? this.pair[after]! + 1 : after;
		// What comes after the query is of the table that is filled, and not of those it reads.
		const over = this.seek(at, end, (up, i) => up === "RETURNING" || `${up} ${this.up(i + 1)}` === "ON CONFLICT" || `${up} ${this.up(i + 1)}` === "LOG ERRORS");
		if (/^(?:SELECT|WITH)$/.test(this.up(at)) || (this.up(at) === "(" && this.query(at))) this.queries(at, over, null);
	}

	/** UPDATE and DELETE: the rows that are meant are looked at (WHERE, and the tables joined for it). What is SET is not. */
	private change(start: number, end: number) {
		const scope = this.scope(null);
		const from = (i: number) => this.seek(i, end, (up) => up === "FROM");
		let at = start + 1;
		if (this.up(at) === "TOP") at += 2;
		if (this.up(at) === "(") at = this.pair[at]! + 1;
		if (this.up(start) === "DELETE" && this.up(at) === "FROM") at++;
		const next = this.seek(at, end, (up) => /^(?:SET|FROM|WHERE|OUTPUT|RETURNING)$/.test(up));
		const target = this.scope(null);
		this.sources(at, next, target);
		if (target.sources.length !== 1) throw NOT_PLAIN;
		const where = this.seek(next, end, (up) => up === "WHERE");
		const joined = from(next);
		if (this.up(start) === "UPDATE" && this.up(next) !== "SET") throw NOT_PLAIN;
		if (joined < where) this.sources(joined + 1, where, scope);
		// "UPDATE C SET … FROM GN_CURVES C" names the table once, by its alias.
		const { prefix } = target.sources[0]!;
		if (!scope.sources.some((s) => s.prefix === prefix || s.names.at(-1)?.text.toLowerCase() === prefix)) scope.sources.push(target.sources[0]!);
		if (where >= end) return;
		const until = this.seek(where + 1, end, (up, i) => /^(?:RETURNING|OPTION|ORDER|LIMIT)$/.test(up) && !this.isColumn(i));
		this.seek(where + 1, until, (up, i) => (this.clause(up, i) ? fail() : false));
		this.expression(where + 1, until, scope);
	}

	/** One query, or more with UNION and the like between them. */
	private queries(at: number, end: number, parent: Scope | null) {
		if (this.up(at) === "WITH") {
			const bodies: [number, number][] = [];
			at++;
			if (this.up(at) === "RECURSIVE") at++;
			for (;;) {
				const name = this.tokens[at++];
				if (!isName(name)) throw NOT_PLAIN;
				this.made.add(name.text.toLowerCase());
				if (this.up(at) === "(") at = this.pair[at]! + 1;
				if (this.up(at++) !== "AS") throw NOT_PLAIN;
				while (this.up(at) === "NOT" || this.up(at) === "MATERIALIZED") at++;
				if (this.up(at) !== "(") throw NOT_PLAIN;
				bodies.push([at + 1, this.pair[at]!]);
				at = this.pair[at]! + 1;
				if (this.up(at) !== ",") break;
				at++;
			}
			for (const [from, to] of bodies) this.queries(from, to, null);
			if (at < end && !/^(?:SELECT|\()$/.test(this.up(at))) throw NOT_PLAIN;
		}
		let scope: Scope | null = null;
		let several = false;
		while (at < end) {
			const up = this.up(at);
			if (up === "(" && !scope) {
				if (!this.query(at)) throw NOT_PLAIN;
				this.queries(at + 1, this.pair[at]!, parent);
				at = this.pair[at]! + 1;
				several = true;
				continue;
			}
			if (up === "SELECT") {
				if (scope) throw NOT_PLAIN;
				scope = this.scope(parent);
			} else if (/^(?:UNION|EXCEPT|INTERSECT|MINUS)$/.test(up)) {
				scope = null;
				several = true;
				at++;
				while (this.up(at) === "ALL" || this.up(at) === "DISTINCT") at++;
				continue;
			}
			const from = at + 1;
			at = this.seek(from, end, this.clause);
			if (up === "SELECT") this.expression(this.afterTop(from), at, scope!, "", true);
			else if (up === "FROM" && scope) {
				if (scope.sources.length) throw NOT_PLAIN;
				this.sources(from, at, scope);
			} else if (up === "WHERE" || up === "GROUP" || up === "HAVING" || up === "START" || up === "CONNECT") this.expression(from, at, scope ?? fail());
			// After a UNION the order goes by the names of the first query's columns.
			else if (up === "ORDER" && !several) this.expression(from, at, scope ?? fail());
			else if (up === "WINDOW" || up === "QUALIFY" || !CLAUSES.has(up)) throw NOT_PLAIN;
		}
	}

	private afterTop(at: number): number {
		while (this.up(at) === "DISTINCT" || this.up(at) === "ALL" || this.up(at) === "UNIQUE") at++;
		if (this.up(at) !== "TOP") return at;
		at = this.up(at + 1) === "(" ? this.pair[at + 1]! + 1 : at + 2;
		if (this.up(at) === "PERCENT") at++;
		return this.up(at) === "WITH" ? at + 2 : at;
	}

	/** What stands between FROM and the next clause. */
	private sources(at: number, end: number, scope: Scope) {
		let wanted = true;
		let beside = false;
		const add = (names: readonly Token[], own: string) => {
			let alias: Token | undefined;
			if (this.up(at, end) === "AS") alias = isName(this.tokens[at + 1]) ? this.tokens[at + 1] : fail();
			else if (at < end && isName(this.tokens[at]) && !(this.tokens[at]!.kind === "word" && (JOINS.has(this.up(at)) || JOINING.has(this.up(at)) || OWN_WORDS.has(this.up(at))))) alias = this.tokens[at];
			if (alias) at += this.up(at) === "AS" ? 2 : 1;
			if (this.up(at, end) === "WITH" && this.up(at + 1) === "(") at = this.pair[at + 1]! + 1;
			else if (this.up(at, end) === "(") {
				if (names.length && !this.hint(at)) throw NOT_PLAIN;
				at = this.pair[at]! + 1;
			}
			scope.sources.push({ prefix: (alias?.text ?? own).toLowerCase(), names, aliased: Boolean(alias) });
			wanted = false;
		};
		while (at < end) {
			const t = this.tokens[at]!;
			const up = t.up;
			if (up === "," && t.kind === "op") wanted = true, beside = false, at++;
			else if (t.kind === "word" && JOINS.has(up)) {
				if (up === "JOIN" || up === "APPLY") wanted = true, beside = up === "APPLY";
				at++;
			} else if (up === "LATERAL") beside = true, at++;
			else if (up === "ONLY") at++;
			else if (up === "ON" && !wanted) {
				// LEFT(…) and RIGHT(…) are functions, and "JOIN (" is not one.
				const until = this.seek(at + 1, end, (word, i) => word === "," || (JOINS.has(word) && !(/^(?:LEFT|RIGHT)$/.test(word) && this.up(i + 1) === "(")));
				this.expression(at + 1, until, scope);
				at = until;
			} else if (up === "USING" && !wanted && this.up(at + 1) === "(") at = this.pair[at + 1]! + 1;
			else if (!wanted) throw NOT_PLAIN;
			else if (up === "(" && t.kind === "op") {
				const close = this.pair[at]!;
				if (this.query(at)) {
					this.queries(at + 1, close, beside ? scope : scope.parent);
					at = close + 1;
					add([], "");
				} else if (this.up(at + 1) === "VALUES") {
					at = close + 1;
					add([], "");
				} else {
					this.sources(at + 1, close, scope);
					at = close + 1;
					wanted = false;
				}
			} else if (t.kind === "temp" || (t.kind === "value" && /^@/.test(t.text))) {
				at++;
				add([], t.text);
			} else if (isName(t) && !JOINING.has(up)) {
				const { parts, end: after } = chainAt(this.tokens, at);
				at = after;
				// A function gives rows whose columns are not known. With a hint after it, it is a table.
				const called = this.up(at, end) === "(" && !this.hint(at);
				if (called || (this.up(at, end) === "(" && this.hint(at))) at = this.pair[at]! + 1;
				add(called ? [] : parts, parts.at(-1)!.text);
			} else throw NOT_PLAIN;
		}
		if (wanted) throw NOT_PLAIN;
	}
	private hint(at: number) {
		return HINTS.has(this.up(at + 1)) || (this.up(at + 1) === "INDEX" && this.up(at + 2) !== ")");
	}

	/** What a value may be said to be is no column: JSON, NAN, EMPTY, OF a type. NULL, a truth and DISTINCT FROM are read on as they are. */
	private afterIs(at: number, end: number, scope: Scope): number {
		if (this.up(at, end) === "OF") {
			at += this.up(at + 1) === "TYPE" ? 2 : 1;
			return this.up(at, end) === "(" ? this.pair[at]! + 1 : at;
		}
		const isWord = () => at < end && this.tokens[at]!.kind === "word" && (this.up(at) === "WITH" || !JOINING.has(this.up(at))) && this.up(at) !== "END";
		if (/^(?:NULL|TRUE|FALSE|UNKNOWN)$/.test(this.up(at, end))) return at;
		while (isWord()) {
			// It may be the name that the whole is given: "NOTE IS JSON OK".
			scope.aliases.add(this.tokens[at++]!.text.toLowerCase());
			if (this.up(at, end) === "(") at = this.pair[at]! + 1;
		}
		return at;
	}

	/** An expression, or some with commas between them. With `list` it is what a query gives, where names are given too. */
	private expression(at: number, end: number, scope: Scope, inside = "", list = false) {
		let had = false;
		let named = false;
		let first = true;
		if (FIRST_IS_NO_COLUMN.test(inside)) at = Math.min(end, this.seek(at, end, (up) => up === ","));
		while (at < end) {
			const t = this.tokens[at]!;
			const begins = first;
			first = false;
			if (t.kind === "op") {
				if (t.up === "(") {
					const close = this.pair[at]!;
					if (this.query(at)) this.queries(at + 1, close, scope);
					else this.expression(at + 1, close, scope);
					at = close + 1;
					had = true;
					continue;
				}
				if (t.up === "." && this.up(at - 1) === ")") {
					// What is asked of a value in brackets has a name of its own: "(SELECT … FOR XML PATH(''), TYPE).value('.', 'INT')".
					at = chainAt(this.tokens, at + 1).end;
					if (this.up(at, end) === "(") at = this.pair[at]! + 1;
					continue;
				}
				if (t.up === ".") throw NOT_PLAIN;
				if (t.up === "*" && !had) had = true;
				else {
					if (t.up !== "," && !"+-~".includes(t.up) && !had) throw NOT_PLAIN;
					had = false;
				}
				if (t.up === ",") first = true;
				named = false;
				at++;
				continue;
			}
			if (t.kind === "temp" || t.kind === "value") {
				if (t.kind === "temp" && this.up(at + 1) !== ".") throw NOT_PLAIN;
				at++;
				while (this.up(at, end) === ".") at += 2;
				had = true;
				continue;
			}
			if (t.kind === "string") {
				had = true;
				at++;
				continue;
			}
			const { parts, end: after } = chainAt(this.tokens, at);
			const single = parts.length === 1;
			const word = single && t.kind === "word";
			const next = this.up(after, end);
			if (next === ".") {
				// "C.*", and nothing else.
				if (this.up(after + 1, end) !== "*") throw NOT_PLAIN;
				at = after + 2;
				had = true;
				continue;
			}
			if (word && t.up === "AS") {
				if (/^(?:TRY_)?CAST$|^TREAT$/.test(inside)) return;
				const alias = this.tokens[after];
				if (after >= end || !alias || !/^(?:word|quoted|string)$/.test(alias.kind)) throw NOT_PLAIN;
				scope.aliases.add(alias.text.toLowerCase());
				at = after + 1;
				had = named = true;
				continue;
			}
			if (word && (t.up === "COLLATE" || t.up === "USING")) {
				at = after + 1;
				had = true;
				continue;
			}
			if (word && t.up === "CURRENT" && next === "OF") throw NOT_PLAIN;
			// How the rows are put together or read, and no column any more: WITH ROLLUP, WITH UR, and in LISTAGG what is done with too long a list.
			if (word && (t.up === "WITH" || (t.up === "ON" && next === "OVERFLOW"))) return;
			if (word && t.up === "IS") {
				at = this.afterIs(next === "NOT" ? after + 1 : after, end, scope);
				had = at > after + (next === "NOT" ? 1 : 0);
				named = false;
				continue;
			}
			if (word && JOINING.has(t.up)) {
				at = after;
				had = named = false;
				continue;
			}
			if (next === "(") {
				const close = this.pair[after]!;
				if (word && OWN_RULES.test(t.up)) {
					if (this.tokens.slice(after, close).some((each) => each.up === "SELECT")) throw NOT_PLAIN;
				} else if (this.query(after)) this.queries(after + 1, close, scope);
				else this.expression(after + 1, close, scope, word ? t.up : "");
				at = close + 1;
				had = true;
				continue;
			}
			at = after;
			if (word && OWN_WORDS.has(t.up)) {
				had = true;
				continue;
			}
			if (had) {
				// A second name in a row is an alias without AS. A third one is no SQL: these are words of a sentence.
				if (!single || named) throw NOT_PLAIN;
				scope.aliases.add(t.text.toLowerCase());
				named = true;
				continue;
			}
			had = true;
			if (next === "=>") continue;
			if (single && list && begins && next === "=") {
				// "SELECT Curve = CURVE_ID": SQL Server's other way to give a name.
				scope.aliases.add(t.text.toLowerCase());
				continue;
			}
			if (single && /^(?:a|an|the|this|your|one|another)$/i.test(t.text) && isName(this.tokens[after]) && after < end) throw NOT_PLAIN;
			const column = parts.at(-1)!;
			if (column.kind === "word" && parts.length <= 3) this.asked.push({ scope, prefix: parts.at(-2)?.text.toLowerCase() ?? "", column });
		}
	}
}

function fail(): never {
	throw NOT_PLAIN;
}

/** "GN_CURVES has no column CV_ID." Of a name that may be of several tables all are named. */
const noteSaid = (tables: readonly string[], column: string) =>
	tables.length === 1 ? `${tables[0]} has no column ${column}.` : tables.length === 2 ? `Neither ${tables[0]} nor ${tables[1]} has a column ${column}.` : `None of the tables ${tables.slice(0, -1).join(", ")} and ${tables.at(-1)} has a column ${column}.`;

/** Where names of the language stand for values as columns do (PL/SQL, a procedure's parameters), a name may be one of those. */
function hasNamesOfItsOwn(tokens: readonly Token[]): boolean {
	return tokens.some(({ kind, up }, i) => {
		if (kind !== "word") return false;
		const next = tokens[i + 1];
		if (up === "DECLARE") return !next?.text.startsWith("@");
		if (up === "BEGIN") return !/^TRAN(?:SACTION)?$/.test(next?.up ?? "");
		return up === "LOOP" || (/^(?:PROC|PROCEDURE|FUNCTION|TRIGGER|PACKAGE)$/.test(up) && /^(?:CREATE|ALTER|REPLACE|EDITIONABLE|NONEDITIONABLE)$/.test(tokens[i - 1]?.up ?? ""));
	});
}

/** A piece of SQL in a text: where it begins, and it. */
export type SqlPiece = { from: number; sql: string };

/** What some SQL asks for: the tables it names, in small letters, and what is wrong once something is known of them. */
export type SqlRead = { tables: ReadonlySet<string>; notes: (known: KnownTables) => ColumnNote[] };

/**
 * Reads the SQL of a text, once. What it asks for is then held against the tables as often as they change. `said` is
 * what the text says of tables beside this SQL.
 */
export function readSql(pieces: readonly SqlPiece[], said: readonly TableSaid[] = []): SqlRead {
	const asked: (Asked & { made: ReadonlySet<string>; from: number; said: readonly TableSaid[] })[] = [];
	const tables = new Set<string>();
	for (const { from, sql } of pieces) {
		if (!/\b(?:select|update|delete)\b/i.test(sql)) continue;
		const goesOn: number[] = [];
		const tokens = tokensOf(sql, goesOn);
		if (hasNamesOfItsOwn(tokens)) continue;
		const here = saidIn(tokens, goesOn);
		for (let at = 0; at < tokens.length; ) {
			let end = at;
			while (end < tokens.length && !(tokens[end]!.kind === "op" && tokens[end]!.up === ";")) end++;
			try {
				const statement = new Statement(tokens.slice(at, end));
				statement.read();
				for (const each of statement.asked) if (!EVERYWHERE.has(each.column.up)) asked.push({ ...each, made: statement.made, from, said: here });
			} catch (e) {
				if (e !== NOT_PLAIN) throw e;
			}
			at = end + 1;
		}
	}
	for (const { scope } of asked) for (let at: Scope | null = scope; at; at = at.parent) for (const { names } of at.sources) if (names.length) tables.add(names.at(-1)!.text.toLowerCase());
	return {
		tables,
		notes: (known) => {
			const all = known.with(said);
			const each = new Map<readonly TableSaid[], KnownTables>();
			return asked.flatMap(({ scope, prefix, column, made, from, said: here }) => {
				const tables = each.get(here) ?? each.set(here, all.with(here)).get(here)!;
				const among = tablesOf(made, scope, prefix, column.text, tables);
				return among ? [{ from: from + column.from, to: from + column.to, message: noteSaid(among, column.text), tables: among }] : [];
			});
		},
	};
}

/** The tables that a column would have to be of and that do not have it. Null where one has it, or where it is not known of one. */
function tablesOf(made: ReadonlySet<string>, scope: Scope, prefix: string, column: string, known: KnownTables): string[] | null {
	const table = ({ names }: Source) => {
		if (!names.length || names.length > 2 || names.some((n) => n.up === '"' || n.up === "`") || (names.length === 1 && made.has(names[0]!.text.toLowerCase()))) return null;
		return known.find(names.length === 2 ? names[0]!.text.toLowerCase() : "", names.at(-1)!.text);
	};
	const among = new Set<string>();
	const low = column.toLowerCase();
	for (let at: Scope | null = scope; at; at = at.parent) {
		if (prefix) {
			const meant = at.sources.filter((s) => s.prefix === prefix);
			if (!meant.length) continue;
			const found = meant.length === 1 ? table(meant[0]!) : null;
			return found && !found.has(column) ? [found.name] : null;
		}
		if (at.aliases.has(low)) return null;
		for (const source of at.sources) {
			const found = source.prefix === low ? null : table(source);
			if (!found || found.has(column)) return null;
			among.add(found.name);
		}
	}
	return among.size ? [...among] : null;
}

const OPENS_STATEMENT = /^[\s(]*(?:SELECT|WITH|INSERT|UPDATE|DELETE)\b/i;
/** "Select the gauge from the list": a sentence has its first word with a capital, and the others without. */
const SENTENCE = /^\s*(?:Select|With|Insert|Update|Delete)\b[\s\S]*\b(?:from|into|set)\b/;
/** What comes out of these is another text than went in. */
const CHANGES_TEXT = "(?:StrTran|Stuff|SubStr|Replace|Left|Right|BuildString\\w*)";
/** These give a text back as it went in. IIf gives one of two. */
const KEEPS_TEXT = "(?:AllTrim|LTrim|RTrim|Trim|Upper|Lower)";
/** Another procedure gets what stands in the brackets: what it makes of a statement is not known here. */
const HANDS_ON = "(?:\\b(?:DoProc|ExecFunction|CreateUdObject)|[\\w\\])]\\s*:\\s*[A-Za-z_]\\w*)";
/** In front of a value: it goes into a property, which any procedure may add to, or it is given back. */
const LEAVES = "(?:[\\w\\])]\\s*:\\s*[A-Za-z_]\\w*\\s*:=|:RETURN\\b)";
const LEAVES_HERE = new RegExp(`${LEAVES}$`, "i");
/** In front of brackets that a text comes out of as it is, those of a call and plain ones. */
const KEPT_BY = new RegExp(`(?:(?<![\\w:])(?:IIf|${KEEPS_TEXT})?|(?<=:RETURN))$`, "i");
const NOT_KEPT_BY = new RegExp(`(?:\\b${CHANGES_TEXT}|${HANDS_ON})$`, "i");
/** Goes on with a statement that stands in the text before it, in a list that is put together later. */
const GOES_ON = /^\s*(?:,|(?:AND|OR|WHERE|SET|VALUES|FROM|JOIN|INNER|LEFT|RIGHT|FULL|CROSS|ON|ORDER|GROUP|HAVING|UNION)\b)/i;

/** Brackets in a script and the ones around them. */
type Bracket = { from: number; to: number; sign: string; around: Bracket | null };

/** The innermost brackets around each of these places, which stand in order. `code` has no strings and no comments in it. */
function bracketsAt(code: string, places: readonly number[]): (Bracket | null)[] {
	const out: (Bracket | null)[] = [];
	let open: Bracket | null = null;
	for (const { 0: sign, index } of code.matchAll(/[(){};]/g)) {
		while (out.length < places.length && places[out.length]! < index) out.push(open);
		if (sign === ";") open = null;
		else if (sign === "(" || sign === "{") open = { from: index, to: code.length, sign, around: open };
		else if (open) {
			open.to = index + 1;
			open = open.around;
		}
	}
	while (out.length < places.length) out.push(open);
	return out;
}

/**
 * The statements that stand whole in one string of a script. Where the strings are the language server says. What the
 * statement is in the end only the run knows where it is joined to something with a `+`, where it is in a variable or a
 * list that is added to or changed in the same procedure, and where another procedure gets it. Those are left out.
 */
export function sqlInStrings(text: string, tokens: readonly LexToken[]): SqlPiece[] {
	const starts = lineStarts(text);
	const strings = tokens.filter((t) => t.kind === "string").map((t, at) => ({ at, from: offsetAt(text, starts, t.range.start), to: offsetAt(text, starts, t.range.end) }));
	const found = strings.filter(({ from, to }) => to - from > 12 && OPENS_STATEMENT.test(text.slice(from + 1, Math.min(to, from + 60))));
	if (!found.length) return [];
	const code = withoutTokens(text, tokens, ["comment", "string", "text"]);
	const procedures = [0, ...tokens.filter((t) => t.kind === "keyword").map((t) => offsetAt(text, starts, t.range.start)).filter((at) => /^:?PROCEDURE\b/i.test(text.slice(at, at + 11))), text.length];
	const grown = new Map<string, number>();
	/** Whether more is put to what a name holds, or something else made of it. `own`: how often this statement itself is added to it. */
	const isGrown = (name: string, at: number, own = 0) => {
		const next = procedures.findIndex((p) => p > at);
		const everywhere = new RegExp(`:PUBLIC\\b[^;]*\\b${name}\\b`, "i").test(code);
		const [from, to] = everywhere || next < 1 ? [0, text.length] : [procedures[next - 1]!, procedures[next]!];
		const key = `${name.toLowerCase()} ${from}`;
		let times = grown.get(key);
		if (times === undefined) {
			const here = code.slice(from, to);
			const changed = `\\b${name}\\s*\\+|\\+\\s*${name}\\b|(?<!\\w)${KEEPS_TEXT}?\\(\\s*${name}\\s*\\)\\s*\\+|\\+\\s*${KEEPS_TEXT}?\\(\\s*${name}\\s*\\)|@\\s*${name}\\b|\\b${name}\\s*:=[^;]*\\b${name}\\b|\\b${CHANGES_TEXT}\\s*\\(\\s*${name}\\b|\\b${name}\\s*\\[[^;\\]]*\\]\\s*:=`;
			const elsewhere = `${HANDS_ON}\\s*\\([^;]*\\b${name}\\b|${LEAVES}\\s*\\(?\\s*${name}\\b|\\bAAdd\\s*\\([^;]*,\\s*${name}\\b|\\{[^;{}]*\\b${name}\\b`;
			times = new RegExp(`${changed}|${elsewhere}`, "i").test(here) ? Infinity : [...here.matchAll(new RegExp(`\\bAAdd\\s*\\(\\s*${name}\\b`, "gi"))].length;
			grown.set(key, times);
		}
		return times > own;
	};
	const around = bracketsAt(code, found.map(({ from }) => from));
	const nextSign = /\s*(\S?)/y;
	/** Whether the text that stands here goes as it is to what runs it. */
	const goesAsItIs = (from: number, to: number, within: Bracket | null): boolean => {
		const before = code.slice(Math.max(0, from - 200), from).trimEnd();
		nextSign.lastIndex = to;
		if (/[+\]]$|\+=$|\]\s*:=$/.test(before) || nextSign.exec(code)?.[1] === "+") return false;
		if (within && /[({,]$/.test(before)) {
			if (within.sign === "{") return goesAsItIs(within.from, within.to, within.around);
			const start = Math.max(0, within.from - 80);
			const front = code.slice(start, within.from).trimEnd();
			const kept = KEPT_BY.exec(front);
			if (kept) return goesAsItIs(start + kept.index, within.to, within.around);
			if (!/\bAAdd$/i.test(front)) return !NOT_KEPT_BY.test(front);
			const list = /^\s*([A-Za-z_]\w*)\s*,/.exec(code.slice(within.from + 1, from))?.[1];
			return list !== undefined && !isGrown(list, from, 1);
		}
		if (LEAVES_HERE.test(before)) return false;
		const name = /(?:([A-Za-z_]\w*)\s*:=|:DEFAULT\s+([A-Za-z_]\w*)\s*,)$/i.exec(before);
		return !name || !isGrown(name[1] ?? name[2]!, from);
	};
	return found.flatMap(({ at, from, to }, n) => {
		const sql = text.slice(from + 1, to - 1);
		if (SENTENCE.test(sql) || !goesAsItIs(from, to, around[n]!)) return [];
		const following = strings[at + 1];
		if (following && /^\s*,\s*$/.test(code.slice(to, following.from)) && GOES_ON.test(text.slice(following.from + 1, following.to - 1))) return [];
		return [{ from: from + 1, sql }];
	});
}

/** The tables that a script makes or changes itself, in its strings. What they are like then is not to be said. */
export function tablesChangedIn(text: string, tokens: readonly LexToken[]): TableSaid[] {
	if (!CHANGES_TABLE.test(text)) return [];
	const starts = lineStarts(text);
	return tokens.flatMap((t) => {
		if (t.kind !== "string" && t.kind !== "text") return [];
		const inside = text.slice(offsetAt(text, starts, t.range.start) + 1, offsetAt(text, starts, t.range.end) - 1);
		return CHANGES_TABLE.test(inside) ? saidIn(tokensOf(inside)).map((each) => ({ ...each, says: "unsure" as const })) : [];
	});
}
