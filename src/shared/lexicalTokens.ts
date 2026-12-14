// What starlims-lsp says of a script's text, and what the IDE does with it. The IDE reads no SSL of its own
// (ADR 0003): where a comment or a string is and which word is a keyword come from the server's
// `ssl/lexicalTokens` (shape version 1, since 0.32.0), and what kind of name a word is from its semantic tokens.
// Nothing here reads SSL: it only places the server's ranges in the text they were read from.

import { extractCommentSpans } from "./editorDocHelpers";

export type LexPosition = { line: number; character: number };
export type LexRange = { start: LexPosition; end: LexPosition };
/** One token of `ssl/lexicalTokens`: `comment`, `string`, `keyword`, `text` (a region's body) or `codeBlock`. A kind not known here is left alone. */
export type LexToken = { kind: string; range: LexRange };
/** One semantic token, with the names its legend gives its type and modifiers. */
export type NameToken = { line: number; character: number; length: number; type: string; modifiers: string[] };
/** What the server said of one text. A part is null where it could not say: no server, an older one, or a text that changed while it was asked. */
export type SslFacts = { lexical: LexToken[] | null; names: NameToken[] | null };

export const NO_FACTS: SslFacts = { lexical: null, names: null };

/** Where each line of a text starts. A line ends at `\r\n`, `\n` or a lone `\r`, as the protocol counts them. */
export function lineStarts(text: string): number[] {
	const starts = [0];
	for (let i = 0; i < text.length; i++) {
		const ch = text.charCodeAt(i);
		if (ch === 13) {
			if (text.charCodeAt(i + 1) === 10) i++;
			starts.push(i + 1);
		} else if (ch === 10) starts.push(i + 1);
	}
	return starts;
}

/** The place in the text of a position of the server's, kept inside the text: a position past a line's end is the line's end. */
export function offsetAt(text: string, starts: readonly number[], position: LexPosition): number {
	if (!position || typeof position !== "object") return 0;
	if (position.line === Number.POSITIVE_INFINITY) return text.length;
	if (!Number.isFinite(position.line)) return 0;
	const line = Math.trunc(position.line);
	if (line < 0) return 0;
	if (line >= starts.length) return text.length;
	const start = starts[line]!;
	const next = line + 1 < starts.length ? starts[line + 1]! : text.length;
	if (position.character === Number.POSITIVE_INFINITY) return next;
	const char = Number.isFinite(position.character) ? Math.max(0, Math.trunc(position.character)) : 0;
	return Math.min(start + char, next);
}

function isValidLexToken(token: unknown): token is LexToken {
	if (!token || typeof token !== "object") return false;
	const t = token as LexToken;
	if (typeof t.kind !== "string" || !t.range || typeof t.range !== "object") return false;
	const { start, end } = t.range;
	if (!start || typeof start !== "object" || !end || typeof end !== "object") return false;
	return (
		Number.isFinite(start.line) &&
		Number.isFinite(start.character) &&
		Number.isFinite(end.line) &&
		Number.isFinite(end.character)
	);
}

function compareLexTokens(a: LexToken, b: LexToken): number {
	return (
		Math.trunc(a.range.start.line) - Math.trunc(b.range.start.line) ||
		Math.trunc(a.range.start.character) - Math.trunc(b.range.start.character) ||
		Math.trunc(b.range.end.line) - Math.trunc(a.range.end.line) ||
		Math.trunc(b.range.end.character) - Math.trunc(a.range.end.character)
	);
}

const before = (a: LexPosition, b: LexPosition) => a.line < b.line || (a.line === b.line && a.character < b.character);

type TokenIndex = { sorted: readonly LexToken[]; prefixMaxEnd: readonly LexPosition[] };
const frozenTokenIndex = new WeakMap<readonly LexToken[], TokenIndex>();

function buildTokenIndex(sorted: readonly LexToken[]): TokenIndex {
	const prefixMaxEnd: LexPosition[] = new Array(sorted.length);
	let curMax: LexPosition = { line: Number.NEGATIVE_INFINITY, character: Number.NEGATIVE_INFINITY };
	for (let i = 0; i < sorted.length; i++) {
		const end = sorted[i]!.range.end;
		if (before(curMax, end)) curMax = end;
		prefixMaxEnd[i] = curMax;
	}
	return { sorted, prefixMaxEnd };
}

/** Validates, truncates, clones, freezes, and sorts a raw LSP `ssl/lexicalTokens` array; returns `null` when non-array. */
export function sanitizeLexTokens(raw: unknown): LexToken[] | null {
	if (!Array.isArray(raw)) return null;
	const valid: LexToken[] = [];
	let sorted = true;
	let prevLine = Number.NEGATIVE_INFINITY;
	let prevChar = Number.NEGATIVE_INFINITY;
	let prevEndLine = Number.POSITIVE_INFINITY;
	let prevEndChar = Number.POSITIVE_INFINITY;
	for (const item of raw) {
		if (!isValidLexToken(item)) continue;
		const sl = Math.trunc(item.range.start.line);
		const sc = Math.trunc(item.range.start.character);
		const el = Math.trunc(item.range.end.line);
		const ec = Math.trunc(item.range.end.character);
		if (
			sl < prevLine ||
			(sl === prevLine &&
				(sc < prevChar || (sc === prevChar && (el > prevEndLine || (el === prevEndLine && ec > prevEndChar)))))
		) {
			sorted = false;
		}
		prevLine = sl;
		prevChar = sc;
		prevEndLine = el;
		prevEndChar = ec;
		valid.push(
			Object.freeze({
				kind: item.kind,
				range: Object.freeze({
					start: Object.freeze({ line: sl, character: sc }),
					end: Object.freeze({ line: el, character: ec }),
				}),
			}),
		);
	}
	if (!sorted) valid.sort(compareLexTokens);
	Object.freeze(valid);
	frozenTokenIndex.set(valid, buildTokenIndex(valid));
	return valid;
}

/**
 * The text with every token of the kinds named written over with spaces: comments, unless told otherwise. It is
 * as long as it was and its lines end where they did, so a place in it is the same place in the text.
 */
export function withoutTokens(text: string, tokens: readonly LexToken[], kinds: readonly string[] = ["comment"]): string {
	if (!Array.isArray(tokens)) return text;
	const matched: LexToken[] = [];
	let sorted = true;
	let prevLine = Number.NEGATIVE_INFINITY;
	let prevChar = Number.NEGATIVE_INFINITY;
	for (const token of tokens) {
		if (!isValidLexToken(token) || !kinds.includes(token.kind)) continue;
		const line = Math.trunc(token.range.start.line);
		const char = Math.trunc(token.range.start.character);
		if (line < prevLine || (line === prevLine && char < prevChar)) sorted = false;
		prevLine = line;
		prevChar = char;
		matched.push(token);
	}
	if (!matched.length) return text;
	if (!sorted) matched.sort(compareLexTokens);
	const starts = lineStarts(text);
	let out = "";
	let at = 0;
	for (const token of matched) {
		const from = Math.max(at, offsetAt(text, starts, token.range.start));
		const to = Math.max(from, offsetAt(text, starts, token.range.end));
		out += text.slice(at, from) + text.slice(from, to).replace(/[^\r\n]/g, " ");
		at = to;
	}
	return out + text.slice(at);
}

/** The text with these spans of each of its lines written over with spaces: what a reader of another language's comments found. */
export function withoutSpans(text: string, spansOf: (lines: readonly string[]) => readonly { from: number; to: number }[][] | null): string {
	const parts = text.split(LINE_END);
	const lines = parts.filter((_, i) => i % 2 === 0);
	const spans = spansOf(lines);
	if (!Array.isArray(spans)) return text;
	let out = "";
	for (let i = 0; i < parts.length; i++) {
		if (i % 2) {
			out += parts[i];
			continue;
		}
		let line = parts[i]!;
		const lineSpans = spans[i / 2];
		if (Array.isArray(lineSpans)) {
			for (const span of lineSpans) {
				if (!span || typeof span !== "object" || !Number.isFinite(span.from) || !Number.isFinite(span.to)) continue;
				const from = Math.max(0, Math.min(Math.trunc(span.from), line.length));
				const to = Math.max(from, Math.min(Math.trunc(span.to), line.length));
				line = line.slice(0, from) + " ".repeat(to - from) + line.slice(to);
			}
		}
		out += line;
	}
	return out;
}

const SQL_LANGUAGES = new Set(["sql", "pgsql", "mysql"]);
const LINE_END = /(\r\n|\n|\r)/;
const linesOf = (text: string) => text.split(LINE_END).filter((_, i) => i % 2 === 0);

/** Whether a file is a data source by its name: `.ds` or `.ds.txt`. Its body may be SQL and not SSL at all. */
export const isDataSourceName = (path: string) => /\.ds(?:\.txt)?$/i.test(path);

/**
 * A text with its comments written over with spaces, for looking up the names in it. SSL's comments are the
 * server's (`lexical`); where it could not say, the ones `sslComments` gives, which is the grammar highlighting
 * reads, and where that gives none either the text as it is. SQL's are found by a walk over its own two kinds of
 * comment. Any other text has none.
 *
 * One reader used to do this for every language at once, and guessed for each `/*` whether SQL or SSL had opened
 * it. It ended an SSL comment at a `*\/` where one came later, and honoured a backslash in a string, neither of
 * which SSL does.
 */
export function withoutComments(
	text: string,
	language: string,
	lexical: readonly LexToken[] | null | undefined,
	sslComments: (lines: readonly string[]) => readonly { from: number; to: number }[][] | null = () => null,
	dataSource = false,
): string {
	if (language === "ssl") {
		const plain = lexical ? withoutTokens(text, lexical) : withoutSpans(text, sslComments);
		return dataSource ? withoutSqlCommentsOutside(plain, lexical ? withoutTokens(text, lexical, SSL_KINDS) : plain) : plain;
	}
	if (SQL_LANGUAGES.has(language)) return withoutSpans(text, extractCommentSpans);
	return text;
}

/** Every kind of token the server reports: what it read as SSL, and so not what SQL's comments are looked for in. */
const SSL_KINDS = ["comment", "string", "keyword", "text", "codeBlock"];

/**
 * A data source's SQL comments, taken out as well. The body of a data source may be SQL, and the server reads such
 * a body as no SSL and reports nothing in it: its comments are SQL's, `-- ...` and `/* ... *\/`. Finding them is the
 * IDE's own to do and not the server's: it serves the search for a table's name, which is a feature of the IDE.
 *
 * They are looked for in `unread`, the text with all the server did read written over, so that a mark inside an SSL
 * string or comment is never taken for one of SQL's, and are then written over in `text`. Both have the same lines.
 */
function withoutSqlCommentsOutside(text: string, unread: string): string {
	return withoutSpans(text, () => extractCommentSpans(linesOf(unread)));
}

function indexForLookup(tokens: readonly LexToken[]): TokenIndex {
	const cached = frozenTokenIndex.get(tokens);
	if (cached) return cached;
	const sorted = sanitizeLexTokens(tokens) ?? [];
	return frozenTokenIndex.get(sorted) ?? buildTokenIndex(sorted);
}

/** The token a place lies in: from its first character up to, not at, its end. Handles malformed, unsorted, mutated, and nested arrays cleanly. */
export function tokenAt(tokens: readonly LexToken[], line: number, character: number): LexToken | undefined {
	if (!Array.isArray(tokens) || !tokens.length || !Number.isFinite(line) || !Number.isFinite(character)) return undefined;
	const { sorted, prefixMaxEnd } = indexForLookup(tokens);
	if (!sorted.length) return undefined;
	const place = { line: Math.trunc(line), character: Math.trunc(character) };
	let low = 0;
	let high = sorted.length - 1;
	let right = -1;
	while (low <= high) {
		const mid = (low + high) >> 1;
		if (before(place, sorted[mid]!.range.start)) {
			high = mid - 1;
		} else {
			right = mid;
			low = mid + 1;
		}
	}
	for (let i = right; i >= 0; i--) {
		if (!before(place, prefixMaxEnd[i]!)) break;
		const token = sorted[i]!;
		if (before(place, token.range.end)) return token;
	}
	return undefined;
}

/** The server's semantic tokens with their names, from the five numbers a token is sent as. */
export function decodeNameTokens(data: readonly number[], legend: { tokenTypes: readonly string[]; tokenModifiers: readonly string[] }): NameToken[] {
	if (!Array.isArray(data) || !legend || !Array.isArray(legend.tokenTypes) || !Array.isArray(legend.tokenModifiers)) return [];
	const out: NameToken[] = [];
	let line = 0;
	let character = 0;
	for (let i = 0; i + 4 < data.length; i += 5) {
		const dLine = data[i];
		const dChar = data[i + 1];
		const length = data[i + 2];
		const typeIdx = data[i + 3];
		const bits = data[i + 4];
		if (!Number.isFinite(dLine) || !Number.isFinite(dChar) || !Number.isFinite(length) || !Number.isFinite(typeIdx) || !Number.isFinite(bits)) {
			continue;
		}
		const dl = Math.trunc(dLine!);
		const dc = Math.trunc(dChar!);
		line += dl;
		character = dl ? dc : character + dc;
		const modBits = Math.trunc(bits!);
		out.push({
			line,
			character,
			length: Math.max(0, Math.trunc(length!)),
			type: legend.tokenTypes[Math.trunc(typeIdx!)] ?? "",
			modifiers: legend.tokenModifiers.filter((_, bit) => bit < 32 && (modBits & (1 << bit)) !== 0),
		});
	}
	return out;
}

/** The names of one line, for a text that is asked about line by line. */
export function namesByLine(names: readonly NameToken[]): Map<number, NameToken[]> {
	const out = new Map<number, NameToken[]>();
	if (!Array.isArray(names)) return out;
	for (const name of names) {
		if (!name || typeof name !== "object" || !Number.isFinite(name.line)) continue;
		const ln = Math.trunc(name.line);
		const list = out.get(ln);
		if (list) list.push(name);
		else out.set(ln, [name]);
	}
	return out;
}

/**
 * Whether a word is the language's own where it stands, and so not the name of a table: a keyword (`:IF`), a member
 * after a `:` (`oRule:Status`), or a name its statement declares (`:DECLARE`, `:PARAMETERS`, `:PUBLIC`,
 * `:PROCEDURE`, `:CLASS`, `:LABEL`). `line` and `character` are the word's first character, both from 0.
 *
 * This was read off the line by hand: a `:` before the word, or a line that began with a declaring keyword. That
 * took `:DECLARE` inside a comment or a string for a declaration, and knew nothing of a declaration that runs over
 * lines. Where the server said nothing (`NO_FACTS`), nothing is known and the answer is no.
 */
export function isSslOwnWord(facts: SslFacts, line: number, character: number, lineNames?: readonly NameToken[]): boolean {
	if (!facts || !Number.isFinite(line) || !Number.isFinite(character)) return false;
	const ln = Math.trunc(line);
	const ch = Math.trunc(character);
	if (facts.lexical && tokenAt(facts.lexical, ln, ch)?.kind === "keyword") return true;
	const list = lineNames ?? facts.names;
	if (!Array.isArray(list)) return false;
	for (const name of list) {
		if (!name || typeof name !== "object") continue;
		if (!Number.isFinite(name.line) || !Number.isFinite(name.character) || !Number.isFinite(name.length)) continue;
		if (Math.trunc(name.line) !== ln || ch < Math.trunc(name.character) || ch >= Math.trunc(name.character) + Math.trunc(name.length)) {
			continue;
		}
		return (Array.isArray(name.modifiers) && name.modifiers.includes("declaration")) || name.type === "property" || name.type === "method";
	}
	return false;
}
