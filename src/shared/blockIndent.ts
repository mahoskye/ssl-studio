// Indentation given the moment a key is pressed (ADR 0068, ADR 0069): Enter after a line that opens a block goes one level
// in, and the ";" that ends ":ENDIF" or ":ELSE" takes the line back out to its block.
//
// Which words do that is the language server's to say, not the app's (ADR 0003). It is asked once, when it has
// started: each keyword it knows is put to its formatter and to its checks. A key then only looks a word up, and waits
// for nothing.
//
// Here are the questions, the reading of the answers, and the search for the words, with no editor and no server.
import { newLineIndent, newLineQuestion } from "./formatterIndent";

/** The keywords in the server's completion list for a typed ":", each as it is written, with its colon. */
export function keywordsOffered(answer: unknown): string[] {
	const list = Array.isArray(answer) ? answer : (answer as { items?: unknown } | null)?.items;
	if (!Array.isArray(list)) return [];
	// 14 is the protocol's number for a keyword.
	const words = list.filter((item) => item?.kind === 14 && typeof item.label === "string" && /^:\w+$/.test(item.label)).map((item) => item.label.toUpperCase());
	return [...new Set<string>(words)];
}

/** What the server says its keywords do to a block. */
export type BlockWords = {
	/** A statement may stand under these, one level in. Under :BEGINCASE only a :CASE and its like may, level with it. */
	hold: ReadonlySet<string>;
	/** These begin a block that has to be ended. :ERROR holds statements too, and nothing ends it. */
	begin: ReadonlySet<string>;
	/** These go on with a block and stand level with its beginning: :ELSE, :CASE, :CATCH. */
	turn: ReadonlySet<string>;
	/** These end one. */
	end: ReadonlySet<string>;
};
export const NO_BLOCK_WORDS: BlockWords = { hold: new Set(), begin: new Set(), turn: new Set(), end: new Set() };

/** What the formatter is asked of a keyword: a statement of it, and a line under that. */
export const underQuestion = (word: string) => newLineQuestion(`${word} x;`);
/** What the formatter is asked of a keyword under `opener`, one that puts the line under it further in. */
export const outQuestion = (word: string, opener: string) => `${opener} x;\nx := 1;\n${word} x;\n`;
/** What the server's checks are asked of a keyword: a statement of it alone, and one under it. */
export const checksQuestion = (word: string) => `${word};\nx := 1;\n`;

/** What was answered of a keyword: `under` and `out` by the formatter, `found` by the checks. */
export type WordAnswer = { word: string; under: string; out: string; found: readonly { code?: string; severity: number; line: number }[] };

export function blockWords(answers: readonly WordAnswer[]): BlockWords {
	const opens = (each: WordAnswer) => Boolean(newLineIndent(each.under));
	const comesOut = (each: WordAnswer) => {
		const last = each.out.trimEnd().split("\n").at(-1)!;
		return last.toUpperCase().startsWith(each.word) && /\n[ \t]+x := 1;/.test(each.out);
	};
	const which = (is: (each: WordAnswer) => boolean) => new Set(answers.filter(is).map((each) => each.word));
	return {
		hold: which((each) => opens(each) && !each.found.some((one) => one.severity === 1 && one.line === 2)),
		begin: which((each) => each.found.some((one) => one.code === "unclosed_block" && one.line === 1)),
		turn: which((each) => comesOut(each) && opens(each)),
		end: which((each) => comesOut(each) && !opens(each)),
	};
}

/**
 * A line as code: what stands in a comment made blanks, and what stands in a string made letters. `ends` and `types`
 * are its tokens in the grammar: where each ends, and the grammar's standard type of it (1 a comment, 2 a string).
 */
export function asCode(text: string, ends: readonly number[], types: readonly number[]): string {
	let code = "";
	ends.forEach((end, i) => {
		const part = text.slice(code.length, end);
		code += types[i] === 1 ? " ".repeat(part.length) : types[i] === 2 ? "s".repeat(part.length) : part;
	});
	return code;
}

/** How far up a statement that runs over several lines is followed. */
const LINES_UP = 200;

/**
 * The statement that ends line `line`: the line it begins on, and its keyword if it has one. Null if the line does not end
 * one. `codeAt` gives a line as code (`asCode`), and null where that is not known.
 */
export function statementEndingAt(line: number, codeAt: (line: number) => string | null): { line: number; word: string | undefined } | null {
	const last = codeAt(line)?.trimEnd();
	if (!last?.endsWith(";")) return null;
	let part = last.slice(0, -1);
	let first: { line: number; text: string } | null = null;
	for (let at = line; ; ) {
		const before = part.lastIndexOf(";");
		const own = part.slice(before + 1);
		if (own.trim()) first = { line: at, text: own.trim() };
		if (before >= 0 || --at < 1) break;
		if (line - at > LINES_UP) return null;
		const above = codeAt(at);
		if (above === null) return null;
		part = above;
	}
	return first && { line: first.line, word: /^:\w+/.exec(first.text)?.[0].toUpperCase() };
}

/** The line on which the statement that ends line `line` begins, if that statement opens a block; null if it does not. */
export function openedAt(line: number, codeAt: (line: number) => string | null, openers: ReadonlySet<string>): number | null {
	const ended = statementEndingAt(line, codeAt);
	return ended?.word && openers.has(ended.word) ? ended.line : null;
}

/** How far up the beginning of a block is looked for. */
const BLOCK_LINES = 5000;

/**
 * The line that the statement on line `line` is to stand level with: where the block it ends, or goes on with, begins or
 * last went on. Null if it does neither, if it is not alone on its line, or if no such line is found.
 */
export function levelWith(line: number, codeAt: (line: number) => string | null, words: BlockWords): number | null {
	const word = /^\s*(:\w+)[^;]*;\s*$/.exec(codeAt(line) ?? "")?.[1]!.toUpperCase();
	if (!word || !(words.end.has(word) || words.turn.has(word))) return null;
	// Blocks that ended further up are stepped over whole.
	let within = 1;
	for (let at = line - 1; at >= 1 && line - at <= BLOCK_LINES; at--) {
		const code = codeAt(at);
		if (code === null) return null;
		for (const statement of code.split(";").reverse()) {
			const above = /^\s*(:\w+)/.exec(statement)?.[1]!.toUpperCase();
			if (!above) continue;
			if (words.end.has(above)) within++;
			else if (words.begin.has(above) && --within === 0) return at;
			else if (within === 1 && words.turn.has(above)) return at;
		}
	}
	return null;
}

/** The spaces and tabs a line begins with. */
export const indentOf = (text: string) => /^[ \t]*/.exec(text)![0];

/**
 * Where Enter puts the code it takes down with it to line `line`, and the line above, from which it took it: the
 * indentation of each, and null for one that stays (ADR 0090). The code is level with the statement above it, a `level`
 * further in if that opens a block, and at its block if it ends one or goes on with one. The line above is taken out if it
 * ends a block: its ";" was typed in front of that code, when it was not known yet to be alone on its line. `comment`
 * says whether a line is a comment and nothing else; code under one is level with it too.
 */
export function levelsAfterEnter(
	line: number,
	textAt: (line: number) => string,
	codeAt: (line: number) => string | null,
	words: BlockWords,
	level: string,
	comment: (line: number) => boolean = () => false,
): { above: string | null; code: string | null } {
	/** The indentation of the block that line `at` is to stand level with, if that is further out than it is. */
	const outTo = (at: number, indents: (line: number) => string) => {
		const block = levelWith(at, codeAt, words);
		const now = block === null ? null : indents(block);
		const was = indentOf(textAt(at));
		return now !== null && now.length < was.length && was.startsWith(now) ? now : null;
	};
	const above = outTo(line - 1, (at) => indentOf(textAt(at)));
	const indents = (at: number) => (at === line - 1 && above !== null ? above : indentOf(textAt(at)));
	const was = indentOf(textAt(line));
	const word = /^\s*(:\w+)/.exec(codeAt(line) ?? "")?.[1]!.toUpperCase();
	if (word && (words.end.has(word) || words.turn.has(word))) return { above, code: outTo(line, indents) };
	const ended = comment(line - 1) ? { line: line - 1, word: undefined } : statementEndingAt(line - 1, codeAt);
	if (!ended) return { above, code: null };
	const at = indents(ended.line);
	if (ended.word && words.hold.has(ended.word)) return { above, code: at + level === was ? null : at + level };
	// Out and never in: the code had an indentation of its own, and the new line got that of the line above as well.
	return { above, code: at.length < was.length && was.startsWith(at) ? at : null };
}

/** Whether a change is a ";" typed at each of `cursors` cursors, and nothing else. */
export const isEnd = (changes: readonly { text: string; rangeLength: number }[], cursors: number) =>
	changes.length > 0 && changes.length === cursors && changes.every((change) => change.text === ";" && change.rangeLength === 0);

/** Whether a change is Enter and nothing else, at each of `cursors` cursors. */
export function isEnter(changes: readonly { text: string }[], cursors: number): boolean {
	const breaks = changes.filter((change) => /^\r?\n[ \t]*$/.test(change.text)).length;
	return breaks > 0 && breaks === cursors && changes.every((change) => change.text === "" || /^\r?\n[ \t]*$/.test(change.text));
}

/**
 * The indentation that code on line `line` has to stand level with what is above it: a `level` further in under a statement
 * that opens a block, or under a bracket that is left open. Not for the end of a block, which has `levelWith`. Empty lines are passed over. Null where the line above does not
 * end a statement: how far in the rest of one stands is its writer's.
 */
export function indentBelow(
	line: number,
	textAt: (line: number) => string,
	codeAt: (line: number) => string | null,
	words: BlockWords,
	level: string,
	comment: (line: number) => boolean = () => false,
): string | null {
	let above = line - 1;
	while (above >= 1 && !textAt(above).trim()) above--;
	if (above < 1) return "";
	// A comment of several lines is lined up within itself: where it begins is its place.
	while (above > 1 && comment(above) && comment(above - 1)) above--;
	const own = indentOf(textAt(above));
	if (comment(above)) return own;
	if (/[([{]\s*$/.test(codeAt(above) ?? textAt(above))) return own + level;
	// A language whose statements the server says nothing of goes by its lines.
	if (!words.hold.size) return own;
	const ended = statementEndingAt(above, codeAt);
	if (!ended) return null;
	const at = indentOf(textAt(ended.line));
	return ended.word && words.hold.has(ended.word) ? at + level : at;
}

/**
 * The indentation of a line within a statement that is not at its end: level with the rest above it, and a `level` in
 * from the line it begins on. For a paste, which has to put it somewhere; typing leaves it to the writer.
 */
export function indentWithin(line: number, textAt: (line: number) => string, codeAt: (line: number) => string | null, level: string): string {
	/** The next line above that has code. */
	const over = (at: number) => {
		do at--;
		while (at >= 1 && !(codeAt(at) ?? textAt(at)).trim());
		return at;
	};
	const above = over(line);
	if (above < 1) return "";
	const before = over(above);
	return indentOf(textAt(above)) + (before >= 1 && !statementEndingAt(before, codeAt) ? "" : level);
}

/** How a text's lines are set in. */
export type Tabs = { insertSpaces: boolean; tabSize: number };
const widthOf = (indent: string, tabSize: number) => [...indent].reduce((width, each) => (each === "\t" ? width + tabSize - (width % tabSize) : width + 1), 0);
const indentAs = (width: number, { insertSpaces, tabSize }: Tabs) => (insertSpaces ? " ".repeat(width) : "\t".repeat(Math.floor(width / tabSize)) + " ".repeat(width % tabSize));

/**
 * What a line has to do with the level of its neighbours: it ends a block or goes on with one, and stands `out` of it;
 * it holds those under it, `in` it; it `begins` one, as `:BEGINCASE` does, which holds nothing but the `:CASE` level
 * with it; its statement goes on below; or it is no code. `:ELSE` is both out and in.
 */
export type LineRole = { out: boolean; in: boolean; begins: boolean; goesOn: boolean; code: boolean };
const NO_CODE: LineRole = { out: false, in: false, begins: false, goesOn: false, code: false };

/** That of line `line`, by what the server says of its keyword. */
export function roleOf(line: number, codeAt: (line: number) => string | null, words: BlockWords): LineRole {
	const code = codeAt(line);
	// Empty, or a comment and nothing else.
	if (!code?.trim()) return NO_CODE;
	const word = /^\s*(:\w+)/.exec(code)?.[1]!.toUpperCase();
	const ended = statementEndingAt(line, codeAt);
	return { out: Boolean(word && (words.end.has(word) || words.turn.has(word))), in: Boolean(ended?.word && words.hold.has(ended.word)), begins: Boolean(ended?.word && words.begin.has(ended.word)), goesOn: !ended, code: true };
}

/** An indentation moved in or out by some columns. What lines something up behind the tabs stays as it is. */
function movedBy(by: number, indent: string, tabs: Tabs): string {
	const width = widthOf(indent, tabs.tabSize);
	const own = tabs.insertSpaces || !indent.startsWith("\t") ? indentAs(width, tabs) : indent;
	if (by >= 0) return indentAs(by, tabs) + own;
	let at = 0;
	while (at < own.length && widthOf(own.slice(0, at), tabs.tabSize) < -by) at++;
	return own.slice(at);
}

/**
 * How far in the first of some lines stood that has lost its indentation, by the lines under it. `filled` are those with
 * something on them. The next statement tells, and where there is none, the least that a line under it is set in.
 */
function lostWidth(lines: readonly string[], filled: readonly number[], tabSize: number, roles?: (line: number) => LineRole): number {
	const [first, ...under] = filled as [number, ...number[]];
	if (!under.length) return 0;
	const width = (line: number) => widthOf(indentOf(lines[line]!), tabSize);
	const least = under.reduce((a, b) => (width(b) < width(a) ? b : a));
	const steps = width(least) - (width(least) % tabSize);
	// Where the statement of the first line ends, if it does.
	const end = roles ? (filled.find((line) => !roles(line).goesOn) ?? -1) : under.at(-1)!;
	// A bracket or a string left open at the end of the first line is closed level with it.
	if (end > first && /[([{"']\s*$/.test(lines[first]!) && /^\s*(?:["']?[)\]}]|["'][,;])/.test(lines[end]!)) return width(end);
	if (!roles) return steps;
	const next = end < 0 ? undefined : filled.find((line) => line > end && roles(line).code);
	// The rest of a statement stands further in than its beginning.
	if (next === undefined) {
		// Spaces behind tabs line it up with something in the line above, and the tabs are that line's.
		const linedUp = /^\t+(?= )/.exec(lines[least]!)?.[0].length;
		if (roles(first).goesOn && linedUp) return linedUp * tabSize;
		return roles(first).goesOn || roles(first).in ? Math.max(0, steps - tabSize) : steps;
	}
	const { out } = roles(next);
	return Math.max(0, width(next) - (roles(end).in || (out && roles(end).begins) ? tabSize : 0) + (out ? tabSize : 0));
}

/** What a string with SQL in it begins with. Most of these words begin a sentence too, "Select a well" or "And then", so something has to be there as well that no sentence has. */
const SQL_FIRST = /^\s*\(*\s*(?:select|insert into|update|delete from|merge|with|exec(?:ute)?|create|alter|truncate|from|where|(?:(?:inner|left|right|full|cross) )?(?:outer )?join|(?:order|group) by|having|union|and|or|on|set|values)(?=[\s(]|$)/i;
/** A line that begins with a word of SQL in capitals; a sign that compares, or stands for a value; a table's or a column's name in capitals behind its word. */
const SQL_SIGN = /^\s*\(*(?:SELECT|INSERT|UPDATE|DELETE|MERGE|FROM|WHERE|(?:(?:INNER|LEFT|RIGHT|FULL|CROSS) )?(?:OUTER )?JOIN|(?:ORDER|GROUP) BY|HAVING|UNION|VALUES|SET)(?=[\s(]|$)|[=<>]|[\s(,]\?(?=[\s,)"']|$)|\b(?:[Ff]rom|[Ii]nto|[Uu]pdate|[Jj]oin|[Tt]able|[Bb]y) [A-Z][A-Z\d_]+\b/m;

/** True where a string that begins on the first of these lines holds SQL. Any quote there may be the one that opens it. */
const holdsSql = (lines: readonly string[]): boolean =>
	[...lines[0]!.matchAll(/["'[]/g)].some(({ index }) => {
		const said = [lines[0]!.slice(index + 1), ...lines.slice(1)].join("\n");
		return SQL_FIRST.test(said) && SQL_SIGN.test(said);
	});

/**
 * The lines of a string that runs over several which a move leaves alone: their blanks are part of what it says. Only
 * SQL that is set in from the line it begins on was laid out with the code, and moves with it. `from` is how far in
 * line `first` stood; `within` says of a line that it begins inside a string.
 */
function saidAsItIs(lines: readonly string[], within: (line: number) => boolean, first: number, from: number, tabSize: number): boolean[] {
	const stays = lines.map((line, i) => !line.trim() && within(i));
	for (let i = 1; i < lines.length; i++) {
		if (!within(i) || within(i - 1)) continue;
		let end = i;
		while (end + 1 < lines.length && within(end + 1)) end++;
		const begins = i - 1 === first ? from : widthOf(indentOf(lines[i - 1]!), tabSize);
		// The quote that ends it may stand level with that line.
		const laidOut = holdsSql(lines.slice(i - 1, end + 1)) && lines.slice(i, end + 1).every((line, n, all) => !line.trim() || (n === all.length - 1 && /^\s*["'\]]/.test(line)) || widthOf(indentOf(line), tabSize) > begins);
		if (!laidOut) stays.fill(true, i, end + 1);
	}
	return stays;
}

/**
 * A copied block, moved as a whole so that its first line stands at `indent`. That line has mostly lost its own
 * indentation, since it is copied from where its text begins (`lostWidth`). Null where there is nothing but blanks.
 * `within` says of a line that it begins inside a string (`saidAsItIs`).
 */
export function blockAt(copied: string, indent: string, tabs: Tabs, roles?: (line: number) => LineRole, within: (line: number) => boolean = () => false): string | null {
	const lines = copied.split(/\r\n?|\n/);
	const filled = lines.flatMap((line, i) => (line.trim() ? [i] : []));
	const [first] = filled;
	if (first === undefined) return null;
	const from = widthOf(indentOf(lines[first]!), tabs.tabSize) || lostWidth(lines, filled, tabs.tabSize, roles);
	const by = widthOf(indent, tabs.tabSize) - from;
	const stays = saidAsItIs(lines, within, first, from, tabs.tabSize);
	return lines.map((line, i) => (stays[i] ? line : !line.trim() ? "" : (i === first ? indent : movedBy(by, indentOf(line), tabs)) + line.slice(indentOf(line).length))).join("\n");
}
