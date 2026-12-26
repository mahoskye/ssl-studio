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
