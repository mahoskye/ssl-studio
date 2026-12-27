// Pure Obsidian-style Markdown editing primitives, heading extraction, and callout
// parsing. Zero editor or DOM dependencies so every behavior can be unit-tested directly
// (ADR 0002: every edit is a direct transformation of the plain text).
import { fenced } from "./catalog";
import { scanQuotePrefix } from "./codeTokens";
import { headingAnchor } from "./docTables";
import { bodyOffset, frontMatter, plainMarkdown } from "./frontMatter";
import { reader } from "./markdownBlocks";
import { isFenceClose, matchFenceOpen, stripFencedBlocks, type FenceOpener } from "./markdownFences";
import { wordRuns } from "./markdownWords";
import { tasks } from "./tasks";

export type TextEditResult = {
	/** Replacement text for [changeFrom, changeTo]. */
	changeFrom: number;
	changeTo: number;
	insert: string;
	/** Resulting selection [selFrom, selTo] after applying the edit. */
	selFrom: number;
	selTo: number;
};

/** What stands from `from` to `to` in a text is replaced. */
export type TextChange = { from: number; to: number; insert: string };

/**
 * An edit for each cursor or selection, in the order of the text, and where they are after all of them: both views ask
 * here. Two that come to the same edit make it once, and one that reaches into another's makes none of its own. `also`
 * is what changes with them elsewhere.
 */
export function editEach(
	places: readonly { from: number; to: number }[],
	compute: (from: number, to: number) => TextEditResult,
	also: readonly TextChange[] = [],
): { edits: TextEditResult[]; chosen: { from: number; to: number }[] } {
	const edits: TextEditResult[] = [];
	const all: { from: number; to: number; insert?: string }[] = [...places, ...also].sort((a, b) => a.from - b.from);
	/** What each place asks for, and which of the edits that is; -1 where it has none. */
	const of = all.map(({ from, to, insert }) => {
		const [edit, last] = [insert === undefined ? compute(from, to) : { changeFrom: from, changeTo: to, insert, selFrom: from, selTo: from }, edits.at(-1)];
		if (last && edit.changeFrom === last.changeFrom && edit.changeTo === last.changeTo) return { edit, at: edits.length - 1 };
		if (last && edit.changeFrom < last.changeTo) return { edit, at: -1 };
		return { edit, at: edits.push(edit) - 1 };
	});
	const moved = (upTo: number) => edits.slice(0, upTo).reduce((sum, each) => sum + each.insert.length - (each.changeTo - each.changeFrom), 0);
	const through = (at: number) => {
		const next = edits.findIndex((each) => each.changeTo > at);
		const [before, inside] = [next < 0 ? edits.length : next, next >= 0 && edits[next]!.changeFrom < at ? edits[next]! : null];
		return inside ? inside.changeFrom + moved(before) + inside.insert.length : at + moved(before);
	};
	const chosen = all.flatMap(({ from, to, insert }, i) => {
		const { edit, at } = of[i]!;
		if (insert !== undefined) return [];
		return at < 0 ? { from: through(from), to: through(to) } : { from: edit.selFrom + moved(at), to: edit.selTo + moved(at) };
	});
	return { edits, chosen };
}

const WORD_CHAR = /[\p{L}\p{N}_-]/u;

/** What the parser calls the words with these marks around them. The other two it does not know, or reads as they stand. */
const NODE: Record<string, string> = { "*": "Emphasis", "**": "StrongEmphasis", "~~": "Strikethrough" };
/** What has marks of its own around words, and what the parser calls those. A link has its address behind them too. */
const MARKS: Record<string, string> = { Emphasis: "EmphasisMark", StrongEmphasis: "EmphasisMark", Strikethrough: "StrikethroughMark", InlineCode: "CodeMark", Link: "LinkMark", Image: "LinkMark" };

/** A stretch with marks around it: from the first of them to the last, and what is between them. */
type Marked = { from: number; to: number; begins: number; ends: number };

type Named = { name: string; span: Marked };
let read: { text: string; marks: Named[]; begins: number; asked: number } | null = null;
/**
 * The words with marks around them that a stretch of a text has a part of, as the parser reads all of it. What is escaped
 * or code has none. Asked for one run of words after the other, the text is read once, and gone through once.
 */
function marksIn(text: string, from: number, to: number): Named[] {
	if (read?.text !== text) read = { text, marks: allMarks(text), begins: 0, asked: 0 };
	const { marks } = read;
	// Runs are asked for from the first one on: what ended before this one is not looked at again.
	if (from < read.asked) read.begins = 0;
	read.asked = from;
	while (read.begins < marks.length && marks[read.begins]!.span.to <= from) read.begins++;
	const out: Named[] = [];
	for (let i = read.begins; i < marks.length && marks[i]!.span.from < to; i++) if (marks[i]!.span.to > from) out.push(marks[i]!);
	return out;
}

function allMarks(text: string): Named[] {
	const marks: Named[] = [];
	reader.parse(text).iterate({
		enter: ({ name, from, to, node }) => {
			const own = MARKS[name] ? node.getChildren(MARKS[name]) : [];
			// A link's words end where the second of its marks stands.
			if (own.length > 1) marks.push({ name, span: { from, to, begins: own[0]!.to, ends: own[1]!.from } });
		},
	});
	return marks;
}

/** The words with `marker` around them between two places, told by the letters: for the marks the parser does not know, and those of code. */
function markedBetween(text: string, from: number, to: number, marker: string): Marked[] {
	const its: Marked[] = [];
	const m = marker.length;
	const shown = text.slice(from, to).replace(marker === "`" ? /\\[^]/g : /\\[^]|(`+)(?!`)[^]*?[^`]\1(?!`)/g, (all) => "\uE000".repeat(all.length));
	let open = -1;
	for (const { 0: { length }, index } of shown.matchAll(marker === "`" ? /`+/g : /=+/g)) {
		if (length !== m) continue;
		if (open >= 0 && /\S/.test(shown[index - 1] ?? " ")) {
			its.push({ from: from + open, to: from + index + m, begins: from + open + m, ends: from + index });
			open = -1;
		} else if (open < 0 && /\S/.test(shown[index + m] ?? " ")) open = index;
	}
	return its;
}

/** Takes away marks that stand right around two places, or at the ends of what is between them, where they are letters like any other: an empty pair, and those in code. */
function withoutLetters(text: string, a: number, b: number, marker: string): (TextEditResult & { had: true }) | null {
	const m = marker.length;
	/** Of three stars one is for italic and two are for bold. */
	const counts = (stars: number) => (marker === "*" ? stars % 2 === 1 : marker === "**" ? stars > 1 : stars === m);
	const run = (from: number, step: 1 | -1, until: number) => {
		let n = 0;
		while (from + n * step !== until && text[from + n * step] === marker[0]) n++;
		return n;
	};
	if (counts(run(a - 1, -1, -1)) && counts(run(b, 1, text.length))) return { changeFrom: a - m, changeTo: b + m, insert: text.slice(a, b), selFrom: a - m, selTo: b - m, had: true };
	if (b - a >= m * 2 && counts(run(a, 1, b)) && counts(run(b - 1, -1, a - 1))) return { changeFrom: a, changeTo: b, insert: text.slice(a + m, b - m), selFrom: a, selTo: b - m * 2, had: true };
	return null;
}

/**
 * Puts `marker` around all the words between two places when some of them have it already, or takes it from them when all
 * have it: as a word processor does. Put around them as they were, they had marks within marks, and the next time more.
 * Words right beside them that have it are under one pair with them then. Null where none of all these has it, and nothing
 * else is known of the marks there.
 */
function remarked(text: string, a: number, b: number, marker: string, put?: boolean): (TextEditResult & { had: boolean }) | null {
	const begins = text.lastIndexOf("\n", a - 1) + 1;
	const ends = text.indexOf("\n", b) < 0 ? text.length : text.indexOf("\n", b);
	// In a table's row the cell is all there is: a star in the next one is not the other end of one in this.
	let cell = null as { from: number; to: number } | null;
	if (/^(?:[ \t]*>)*[ \t]*\|/.test(text.slice(begins, ends))) {
		cell = { from: begins, to: ends };
		for (const { index } of text.slice(begins, ends).replace(/\\[^]/g, "  ").matchAll(/\|/g)) {
			if (begins + index < a) cell.from = begins + index + 1;
			else if (begins + index >= b) cell.to = Math.min(cell.to, begins + index);
		}
	}
	const { from, to } = cell ?? { from: begins, to: ends };
	const known = marksIn(text, from, to).filter(({ span }) => !cell || (span.from >= from && span.to <= to));
	if (marker !== "`" && known.some(({ name, span }) => name === "InlineCode" && span.begins <= a && b <= span.ends)) {
		const has = withoutLetters(text, a, b, marker);
		return has && put ? { changeFrom: a, changeTo: b, insert: text.slice(a, b), selFrom: a, selTo: b, had: true } : has;
	}
	const its = NODE[marker] ? known.flatMap(({ name, span }) => (name === NODE[marker] ? span : [])) : markedBetween(text, from, to, marker);
	// Up to the next words on both sides.
	const [near, far] = [a - /[ \t]*$/.exec(text.slice(from, a))![0].length, b + /^[ \t]*/.exec(text.slice(b, to))![0].length];
	const spans = its.filter((span) => span.from <= far && span.to >= near);
	if (!spans.length && !NODE[marker]) return null;
	const [first, last] = [Math.min(a, ...spans.map((span) => span.from)), Math.max(b, ...spans.map((span) => span.to))];
	// One of them may stand within another.
	const there = its.filter((span) => span.from < last && span.to > first);
	const others = marker === "`" ? [] : known.flatMap(({ name, span }) => (name !== NODE[marker] && span.from < last && span.to > first ? span : []));
	const inMarks = (at: number) => (span: Marked) => (at >= span.from && at < span.begins) || (at >= span.ends && at < span.to);
	const letters: { at: number; on: boolean; chosen: boolean; of: Marked | undefined }[] = [];
	for (let at = first; at < last; at++) {
		if (there.some(inMarks(at))) continue;
		letters.push({ at, on: there.some((span) => at >= span.from && at < span.to), chosen: at >= a && at < b, of: others.find(inMarks(at)) });
	}
	const words = (letter: (typeof letters)[number]) => !letter.of && /\S/.test(text[letter.at]!);
	const had = letters.every((letter) => letter.on || !letter.chosen || !words(letter));
	const on = put ?? !had;
	for (const letter of letters) if (letter.chosen) letter.on = on;
	// Other marks go with the words between them: around some of these only, one pair would begin in the other.
	for (const letter of letters) {
		const { of } = letter;
		if (of) letter.on = of.from >= first && of.to <= last && letters.every((each) => each.on || !words(each) || each.at < of.begins || each.at >= of.ends);
	}
	// The blanks between two words that have it now do too, so that one pair is enough.
	for (let i = 0, before = -1; i < letters.length; i++) {
		if (!/\S/.test(text[letters[i]!.at]!)) continue;
		if (on && before >= 0 && letters[before]!.on && letters[i]!.on) for (let blank = before + 1; blank < i; blank++) letters[blank]!.on = true;
		before = i;
	}
	let [insert, selFrom, selTo] = ["", -1, -1];
	for (let i = 0; i < letters.length; ) {
		let end = i;
		while (end < letters.length && letters[end]!.on === letters[i]!.on) end++;
		// The marks stand at words: beside a blank they are none, nor between a word and a colon that is left alone with them.
		const says = letters.slice(i, end).map(({ at }) => text[at]!);
		let [open, close] = [0, says.length];
		const outside = [(insert || text.slice(0, first)).at(-1) ?? " ", (end < letters.length ? text[letters[end]!.at] : text[last]) ?? " "] as const;
		if (NODE[marker]) {
			// Other marks are gone past with all that is between them.
			const past = (nth: number, next: number, to: (of: Marked) => number) => {
				const { of } = letters[i + nth]!;
				if (!of) return next;
				const there = letters.findIndex(({ at }) => at >= to(of));
				return (there < 0 ? letters.length : there) - i;
			};
			while (open < close && !holds(open ? says[open - 1]! : outside[0], says[open]!)) open = Math.max(open + 1, past(open, open + 1, (of) => of.to));
			while (close > open && !holds(close < says.length ? says[close]! : outside[1], says[close - 1]!)) close = Math.min(close - 1, past(close - 1, close - 1, (of) => of.from));
		} else {
			while (open < close && !/\S/.test(says[open]!)) open++;
			while (close > open && !/\S/.test(says[close - 1]!)) close--;
		}
		for (let nth = 0; i < end; i++, nth++) {
			const { at, on, chosen } = letters[i]!;
			if (on && open < close && nth === open) insert += marker;
			if (chosen && selFrom < 0) selFrom = first + insert.length;
			insert += text[at];
			if (chosen) selTo = first + insert.length;
			if (on && open < close && nth === close - 1) insert += marker;
		}
	}
	return selFrom < 0 ? null : { changeFrom: first, changeTo: last, insert, selFrom, selTo, had };
}

/** Whether marks between these two are some for Markdown: the words are on the side of `inside`. */
const holds = (outside: string, inside: string): boolean => /\S/.test(inside) && (!/[\p{P}\p{S}]/u.test(inside) || /[\s\p{P}\p{S}]/u.test(outside));

/**
 * Toggles an inline Markdown marker (`**`, `*`, `~~`, `` ` ``, `==`) around the
 * selection, matching Obsidian's behavior:
 * - If the selection (or the characters immediately flanking it) is already wrapped
 *   in `marker`, removes the markers and keeps the inner text selected.
 * - If some of the words have them already, all of them get one pair, and lose it the next time.
 * - If the selection is empty and the cursor sits inside a word, toggles wrapping
 *   around that word.
 * - If the selection is empty on whitespace/punctuation, inserts `marker + marker`
 *   with the cursor centered between them.
 * - If the selection has several runs of words (`wordRuns`: paragraphs, items, cells), each
 *   gets its own markers, or loses them when all have them. One pair around all of them is
 *   no bold for Markdown, and behind a table's row it is one more cell.
 */
export function toggleInlineWrap(text: string, from: number, to: number, marker: string): TextEditResult {
	const m = marker.length;
	const a = Math.min(from, to);
	const b = Math.max(from, to);
	const runs = b > a ? wordRuns(text, a, b) : [];
	if (runs.length === 1 && !text.slice(a, b).trimEnd().includes("\n")) {
		// Behind the sign of an item, a quote or a heading, and before the end of the line.
		const [start, end] = runs[0]!;
		const has = remarked(text, start, end, marker);
		return has ?? { changeFrom: start, changeTo: end, insert: `${marker}${text.slice(start, end)}${marker}`, selFrom: start + m, selTo: end + m };
	}
	if (runs.length) {
		const some = runs.map(([start, end]) => remarked(text, start, end, marker));
		const off = some.every((has) => has?.had);
		const marked = runs.map(([start, end], i) => some[i] && remarked(text, start, end, marker, !off));
		let [out, at, begin] = ["", -1, a];
		for (const [i, [start, end]] of runs.entries()) {
			const has = marked[i];
			const [first, last] = has ? [has.changeFrom, has.changeTo] : [start, end];
			if (at < 0) begin = Math.min(a, first);
			out += text.slice(at < 0 ? begin : at, first);
			out += has ? has.insert : `${marker}${text.slice(start, end)}${marker}`;
			at = last;
		}
		const done = Math.max(b, at);
		out += text.slice(at, done);
		// All of it stays chosen, with its marks: a table in it is chosen whole or not at all.
		return { changeFrom: begin, changeTo: done, insert: out, selFrom: begin, selTo: begin + out.length };
	}

	// 3. Non-empty selection without words of its own (code): trim leading/trailing spaces outside the markers.
	if (b > a) {
		const has = withoutLetters(text, a, b, marker);
		if (has) return has;
		const selected = text.slice(a, b);
		const lead = /^[ \t]*/.exec(selected)![0];
		const trail = /[ \t]*$/.exec(selected)![0];
		const core = selected.slice(lead.length, selected.length - trail.length);
		if (core) {
			const insert = `${lead}${marker}${core}${marker}${trail}`;
			return {
				changeFrom: a,
				changeTo: b,
				insert,
				selFrom: a + lead.length + m,
				selTo: a + lead.length + m + core.length,
			};
		}
	}

	// 4. Collapsed cursor inside a word: expand to word and toggle wrap on it.
	if (a === b) {
		let ws = a;
		let we = a;
		while (ws > 0 && WORD_CHAR.test(text[ws - 1]!)) ws--;
		while (we < text.length && WORD_CHAR.test(text[we]!)) we++;
		if (we > ws) {
			const has = wordRuns(text, ws, we).length ? remarked(text, ws, we, marker) : withoutLetters(text, ws, we, marker);
			if (has) return { ...has, selFrom: has.selFrom + a - ws, selTo: has.selFrom + a - ws };
			const word = text.slice(ws, we);
			return { changeFrom: ws, changeTo: we, insert: `${marker}${word}${marker}`, selFrom: a + m, selTo: a + m };
		}
		// Empty line / whitespace: insert paired markers and place cursor inside, or take them away again.
		const has = withoutLetters(text, a, b, marker);
		if (has) return has;
		return { changeFrom: a, changeTo: b, insert: `${marker}${marker}`, selFrom: a + m, selTo: a + m };
	}

	// Fallback for whitespace-only selection.
	const insert = `${marker}${text.slice(a, b)}${marker}`;
	return { changeFrom: a, changeTo: b, insert, selFrom: a + m, selTo: b + m };
}

/**
 * Obsidian `Ctrl+L` checkbox cycle on a single line:
 * - Plain line `"Task"` → `"- [ ] Task"` (preserving leading indent / blockquote prefix)
 * - Bullet `"- Task"` / `"* Task"` / `"1. Task"` → `"- [ ] Task"` (keeping marker style)
 * - Unchecked task `"- [ ] Task"` → `"- [x] Task"`
 * - Checked task `"- [x] Task"` → `"- [ ] Task"`
 */
export function toggleCheckboxLine(line: string): string {
	const { prefix: quotePrefix, offset } = scanQuotePrefix(line);
	const afterQuote = line.slice(offset);
	const task = /^([ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)\[([ xX])\]((?=[ \t]|$).*)$/.exec(afterQuote);
	if (task) {
		const [, listPrefix, mark, rest] = task;
		const next = mark === " " ? "x" : " ";
		return `${quotePrefix}${listPrefix}[${next}]${rest}`;
	}
	const bullet = /^([ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)(.*)$/.exec(afterQuote);
	if (bullet) {
		const [, listPrefix, rest] = bullet;
		return `${quotePrefix}${listPrefix}[ ] ${rest}`;
	}
	const indent = /^([ \t]*)(.*)$/.exec(afterQuote)!;
	return `${quotePrefix}${indent[1]}- [ ] ${indent[2]}`;
}

const TASK_LINE = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[([ xX])\](?=[ \t]|$)/;

/**
 * The checkboxes of several lines at once. Where there are tasks among them only the tasks change, and all to the
 * same: ticked as long as one is open, else open again. With none, every line that has words becomes one. A
 * heading, a rule across the page and an empty line never do, nor do those `kept` names by their place in `lines`.
 */
export function toggleCheckboxLines(lines: string[], kept: (at: number) => boolean = () => false): string[] {
	if (lines.length === 1) return kept(0) ? lines : lines.map(toggleCheckboxLine);
	const marks = lines.map((line, i) => (kept(i) ? null : TASK_LINE.exec(line.slice(scanQuotePrefix(line).offset)))?.[1]);
	const anyTask = marks.some((mark) => mark !== undefined);
	const anyOpen = marks.includes(" ");
	return lines.map((line, i) => {
		if (kept(i)) return line;
		const mark = marks[i];
		if (anyTask) return mark !== undefined && (mark === " ") === anyOpen ? toggleCheckboxLine(line) : line;
		const words = line.slice(scanQuotePrefix(line).offset).trim();
		return !words || /^#{1,6}([ \t]|$)/.test(words) || /^(=+|-{2,}|([-*_])([ \t]*\2){2,})$/.test(words) ? line : toggleCheckboxLine(line);
	});
}

/** What of a line, or of a text, is another once it is `after`: the least of it, so that a selection that begins or ends in the line keeps its place. */
export function lineChange(before: string, after: string): { from: number; to: number; insert: string } {
	let from = 0;
	while (from < before.length && from < after.length && before[from] === after[from]) from++;
	let end = 0;
	while (end < before.length - from && end < after.length - from && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
	// Two emoji may differ in one half only, and half of one is no character.
	if (/[\uD800-\uDBFF]/.test(before[from - 1] ?? "")) from--;
	if (end && /[\uDC00-\uDFFF]/.test(before[before.length - end]!)) end--;
	return { from, to: before.length - end, insert: after.slice(from, after.length - end) };
}

/**
 * What one change does, as undo has to know it: letters typed or deleted from `from` to `to`, with the caret at `at`
 * after it. The places are those of the document, or of the box they were typed in: a table's cell, or a callout. A box
 * says how long it waited for the letters, too. With several cursors the places are those of the last one.
 */
export type UndoChange = { kind: "type" | "del" | "other"; box?: object | null; from: number; to: number; at: number; waited?: number; composing?: boolean; cursors?: number };
/** The last step of undo, and when it was written. */
export type UndoStep = UndoChange & { time: number };
/** How long after a letter the next one is still taken back with it. */
const ONE_STEP_WAIT = 450;

/** Whether a change goes on with the last step of undo, as a letter does that is typed right after another. */
function goesOn(last: UndoStep | null, change: UndoChange, now: number): boolean {
	if (!last || change.kind === "other" || change.kind !== last.kind || (change.box ?? null) !== (last.box ?? null) || change.cursors !== last.cursors) return false;
	if (change.to !== last.at || (change.waited ?? now - last.time) >= ONE_STEP_WAIT) return false;
	// A word that is being composed replaces what of it stood there.
	return change.kind === "del" ? change.at === change.from || Boolean(change.cursors) : change.from === change.to || Boolean(change.composing);
}

/** Writes a change into the model that keeps the steps of undo, in the step before it or in one of its own. */
export function writeUndoStep<E>(model: { pushStackElement(): void; pushEditOperations(before: [], edits: E[], after: () => null): unknown }, last: UndoStep | null, change: UndoChange, edits: E[], now: number): UndoStep {
	if (!goesOn(last, change, now)) model.pushStackElement();
	model.pushEditOperations([], edits, () => null);
	if (change.kind === "other") model.pushStackElement();
	return { ...change, time: now };
}

const IS_URL = /^https?:\/\/\S+$/i;

/**
 * Obsidian `Ctrl+K` insert link:
 * - Selected URL → `[](url)` with cursor inside `[]`
 * - Selected text → `[text]()` with cursor inside `()`
 * - Empty cursor → `[]()` with cursor inside `[]`
 */
export function insertLinkEdit(text: string, from: number, to: number): TextEditResult {
	const a = Math.min(from, to);
	const b = Math.max(from, to);
	const selected = text.slice(a, b);
	if (selected && IS_URL.test(selected.trim())) {
		const url = selected.trim();
		const insert = `[](${url})`;
		return { changeFrom: a, changeTo: b, insert, selFrom: a + 1, selTo: a + 1 };
	}
	if (selected) {
		const insert = `[${selected}]()`;
		const pos = a + selected.length + 3;
		return { changeFrom: a, changeTo: b, insert, selFrom: pos, selTo: pos };
	}
	return { changeFrom: a, changeTo: b, insert: "[]()", selFrom: a + 1, selTo: a + 1 };
}

/**
 * Obsidian smart URL paste: pasting an `http://` or `https://` URL over non-empty,
 * non-URL selected prose wraps the selection as `[selected](url)`. Returns null when
 * normal paste should proceed.
 */
export function pasteUrlOverSelection(selected: string, pasted: string): string | null {
	const url = pasted.trim();
	if (!selected || !selected.trim() || selected.includes("\n")) return null;
	if (!IS_URL.test(url)) return null;
	if (IS_URL.test(selected.trim())) return null;
	return `[${selected}](${url})`;
}

/** Auto-wrap character pairs when typing a delimiter over a non-empty selection. */
export const WRAP_PAIRS: Record<string, [string, string]> = {
	"*": ["*", "*"],
	_: ["_", "_"],
	"`": ["`", "`"],
	"~": ["~", "~"],
	"=": ["=", "="],
	"[": ["[", "]"],
	"(": ["(", ")"],
};

const LIST_LINE_REST = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+(?:\[[ xX]\](?:[ \t]+|$))?)/;

/**
 * Smart Tab / Shift+Tab on a Markdown list line from anywhere on the line.
 * Returns null if the line is not a list item (so default Tab applies).
 */
export function smartListIndent(line: string, direction: "indent" | "outdent", indent = "  "): { text: string; delta: number } | null {
	const { prefix: quotePrefix, offset } = scanQuotePrefix(line);
	const rest = line.slice(offset);
	if (!LIST_LINE_REST.test(rest)) return null;
	if (direction === "indent") {
		return { text: `${quotePrefix}${indent}${rest}`, delta: indent.length };
	}
	if (rest.startsWith("\t")) {
		return { text: `${quotePrefix}${rest.slice(1)}`, delta: -1 };
	}
	const spaces = /^ +/.exec(rest)?.[0].length ?? 0;
	if (spaces === 0) return { text: line, delta: 0 };
	const remove = Math.min(spaces, indent.length);
	return { text: `${quotePrefix}${rest.slice(remove)}`, delta: -remove };
}

/**
 * Tab and Shift+Tab in the text of a callout: the items of a list among the lines that are chosen go in or out, or all of
 * these lines where none is one. What is chosen, or the caret, goes with its line. Null when nothing is to be moved.
 */
export function indentLines(text: string, from: number, to: number, direction: "indent" | "outdent"): { text: string; from: number; to: number } | null {
	const fences = fenced(text);
	let at = 0;
	const lines = text.split("\n").map((line) => {
		const start = at;
		at += line.length + 1;
		const chosen = start + line.length >= from && (start < to || start <= from) && !fences.some(([a, b]) => start >= a && start < b);
		return { line, start, chosen, item: chosen ? smartListIndent(line, direction) : null };
	});
	const list = lines.some(({ item }) => item);
	const all = from < to;
	const news = lines.map(({ line, chosen, item }) => {
		if (item) return item.text;
		if (!chosen || list || (all && !line.trim())) return line;
		return direction === "indent" ? `  ${line}` : line.replace(/^(?: {1,2}|\t)/, "");
	});
	const now = news.join("\n");
	if (now === text) return null;
	const place = (place: number) => {
		let before = 0;
		for (const [i, { line, start }] of lines.entries()) {
			if (place <= start + line.length) return Math.max(before, before + place - start + news[i]!.length - line.length);
			before += news[i]!.length + 1;
		}
		return now.length;
	};
	return { text: now, from: place(from), to: place(to) };
}

/**
 * Smart Backspace right at the end of a Markdown block marker (`- `, `- [ ] `, `1. `,
 * `## `, `> `): strips the marker cleanly in one stroke (Obsidian behavior).
 * `col` is 0-based offset within `line`. Returns the replacement prefix length to delete
 * from `from` to `col`, or null when normal Backspace should run.
 */
export function smartListBackspace(line: string, col: number): { from: number; to: number } | null {
	if (col <= 0) return null;
	const before = line.slice(0, col);
	const q = scanQuotePrefix(before);
	const afterQuote = before.slice(q.offset);
	// Task marker `- [ ] ` or `- [x] ` -> strip checkbox down to `- ` (or remove whole bullet if already bare).
	const task = /^([ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)\[[ xX]\][ \t]$/.exec(afterQuote);
	if (task) return { from: q.offset + task[1]!.length, to: col };
	// Bullet / ordered list marker `- `, `1. ` -> strip marker keeping indent/quote.
	const bullet = /^([ \t]*)(?:[-*+]|\d{1,9}[.)])[ \t]+$/.exec(afterQuote);
	if (bullet) return { from: q.offset + bullet[1]!.length, to: col };
	// Heading `### ` -> strip heading hashes + space.
	if (q.depth === 0 && /^#{1,6}[ \t]$/.test(afterQuote)) return { from: 0, to: col };
	// Blockquote `> ` -> strip one quote level.
	if (q.depth > 0 && afterQuote === "") {
		const prev = scanQuotePrefix(before, q.depth - 1);
		return { from: prev.offset, to: col };
	}
	return null;
}

export type DocHeading = {
	level: number;
	text: string;
	anchor: string;
	/** 1-based line number. */
	line: number;
};

/**
 * Extracts all ATX headings (`#`..`######`) in a Markdown document outside YAML
 * frontmatter and fenced code blocks, with GitHub/Obsidian-compatible unique anchors.
 */
export function documentHeadings(text: string): DocHeading[] {
	const lines = text.split(/\r?\n/);
	const fm = frontMatter(text);
	const fences = fenced(text);
	const out: DocHeading[] = [];
	const used = new Map<string, number>();
	let offset = 0;
	for (let i = 0; i < lines.length; i++) {
		const raw = lines[i]!;
		const lineStart = offset;
		const eolLen = text[lineStart + raw.length] === "\r" ? 2 : 1;
		offset += raw.length + eolLen;
		if (i < fm.lines) continue;
		if (fences.some(([from, to]) => lineStart >= from && lineStart < to)) continue;
		const m = /^[ \t]{0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(raw);
		if (!m) continue;
		const level = m[1]!.length;
		const title = m[2]!.trim();
		const base = headingAnchor(plainMarkdown(title));
		if (!base) continue;
		const count = used.get(base) ?? 0;
		used.set(base, count + 1);
		out.push({ level, text: title, anchor: count ? `${base}-${count}` : base, line: i + 1 });
	}
	return out;
}

/** Finds the 1-based line number of a heading by its text or anchor slug, or null if not found. */
export function findHeadingLine(text: string, target: string): number | null {
	const wanted = target.trim();
	if (!wanted) return null;
	const slug = headingAnchor(plainMarkdown(wanted));
	const list = documentHeadings(text);
	const exact = list.find(
		(h) =>
			h.anchor === wanted.toLowerCase() ||
			h.text.toLowerCase() === wanted.toLowerCase() ||
			plainMarkdown(h.text).toLowerCase() === wanted.toLowerCase(),
	);
	if (exact) return exact.line;
	const bySlug = list.find((h) => h.anchor === slug);
	return bySlug?.line ?? null;
}

export type CalloutTone = "info" | "ok" | "accent" | "warning" | "error" | "muted";

export type CalloutSpec = {
	type: string;
	label: string;
	tone: CalloutTone;
	icon: string;
};

export const CALLOUT_SPECS: Record<string, CalloutSpec> = {
	note: { type: "note", label: "Note", tone: "info", icon: "\ueb26" },
	info: { type: "info", label: "Info", tone: "info", icon: "\uea74" },
	todo: { type: "todo", label: "Todo", tone: "info", icon: "\ueab3" },
	tip: { type: "tip", label: "Tip", tone: "ok", icon: "\uea61" },
	hint: { type: "hint", label: "Hint", tone: "ok", icon: "\uea61" },
	success: { type: "success", label: "Success", tone: "ok", icon: "\ueba4" },
	check: { type: "check", label: "Check", tone: "ok", icon: "\ueab2" },
	done: { type: "done", label: "Done", tone: "ok", icon: "\ueba4" },
	important: { type: "important", label: "Important", tone: "accent", icon: "\ueb1e" },
	action: { type: "action", label: "Action", tone: "accent", icon: "\ueb1e" },
	cta: { type: "cta", label: "Call to action", tone: "accent", icon: "\ueb1e" },
	abstract: { type: "abstract", label: "Abstract", tone: "accent", icon: "\ueb26" },
	summary: { type: "summary", label: "Summary", tone: "accent", icon: "\ueb26" },
	tldr: { type: "tldr", label: "TL;DR", tone: "accent", icon: "\ueb26" },
	example: { type: "example", label: "Example", tone: "accent", icon: "\uea79" },
	question: { type: "question", label: "Question", tone: "warning", icon: "\ueb32" },
	help: { type: "help", label: "Help", tone: "warning", icon: "\ueb32" },
	faq: { type: "faq", label: "FAQ", tone: "warning", icon: "\ueb32" },
	warning: { type: "warning", label: "Warning", tone: "warning", icon: "\uea6c" },
	attention: { type: "attention", label: "Attention", tone: "warning", icon: "\uea6c" },
	caution: { type: "caution", label: "Caution", tone: "error", icon: "\ueb42" },
	danger: { type: "danger", label: "Danger", tone: "error", icon: "\ueaf2" },
	error: { type: "error", label: "Error", tone: "error", icon: "\uea87" },
	failure: { type: "failure", label: "Failure", tone: "error", icon: "\uea87" },
	fail: { type: "fail", label: "Fail", tone: "error", icon: "\uea87" },
	bug: { type: "bug", label: "Bug", tone: "error", icon: "\ueaaf" },
	quote: { type: "quote", label: "Quote", tone: "muted", icon: "\ueb33" },
	cite: { type: "cite", label: "Cite", tone: "muted", icon: "\ueb33" },
};

/** Curated presets offered in Insert Callout menus and Palette. */
export const CALLOUT_PRESETS: readonly { type: string; label: string; about: string }[] = [
	{ type: "important", label: "Important", about: "Highlight critical decisions, requirements, or calls to action" },
	{ type: "note", label: "Note", about: "Add helpful background context or clarification" },
	{ type: "tip", label: "Tip", about: "Share a shortcut, best practice, or recommendation" },
	{ type: "warning", label: "Warning", about: "Flag a gotcha, edge case, or pre-flight check" },
	{ type: "caution", label: "Caution", about: "Warn about destructive changes, risks, or rollback needs" },
	{ type: "question", label: "Question", about: "Track an open question or stakeholder decision needed" },
	{ type: "todo", label: "Todo", about: "Call out a checklist of follow-up actions" },
	{ type: "summary", label: "Summary", about: "Summarize a long section or spec at a glance" },
	{ type: "bug", label: "Bug", about: "Document a defect symptom or reproduction note" },
	{ type: "example", label: "Example", about: "Show a concrete worked example" },
	{ type: "quote", label: "Quote", about: "Quote a requirement, email, or specification" },
];

export type ParsedCallout = {
	spec: CalloutSpec;
	title: string;
	fold: "+" | "-" | null;
};

/** Parses the first line of an Obsidian / GitHub callout (`> [!NOTE] Custom title`, `>[!important]`, or `> [!TIP]- Folded`). */
export function parseCalloutHeader(line: string): ParsedCallout | null {
	const m = /^[ \t]{0,3}>[ \t]*\[!([A-Za-z0-9_-]+)\]([+-])?(?:[ \t]+(.*))?$/.exec(line);
	if (!m) return null;
	const key = m[1]!.toLowerCase();
	const spec = CALLOUT_SPECS[key] ?? { type: key, label: key.slice(0, 1).toUpperCase() + key.slice(1), tone: "info", icon: "\uea74" };
	const fold = (m[2] as "+" | "-" | undefined) ?? null;
	const title = m[3]?.trim() || spec.label;
	return { spec, title, fold };
}

/**
 * Where the words of a callout stand in its lines, which are those of the document: `at` places them in its box of text
 * (`body`, the lines under the first joined without what quotes them) or in that of its title, and `from` the other way.
 */
export function calloutPlaces(lines: readonly string[], leadPrefix = "") {
	const lead = (text: string) => {
		const nested = leadPrefix && text.startsWith(leadPrefix) ? leadPrefix.length : 0;
		return nested + (/^[ \t]{0,3}>[ \t]?/.exec(text.slice(nested))?.[0].length ?? 0);
	};
	const head = lines[0] ?? "";
	// The title is the end of its line, after the kind of callout and its fold sign.
	const title = head.length - (/\[![\w-]+\][+-]?[ \t]*(.*)$/.exec(head)?.[1] ?? "").length;
	const starts = [0];
	for (let i = 0; i < lines.length; i++) starts.push(starts[i]! + lines[i]!.length + 1);
	return {
		at(pos: number): { body: boolean; at: number } {
			const line = Math.max(0, starts.findLastIndex((start, i) => i < lines.length && start <= pos));
			if (line === 0) return { body: false, at: Math.max(0, pos - title) };
			let before = 0;
			for (let i = 1; i < line; i++) before += lines[i]!.length - lead(lines[i]!) + 1;
			return { body: true, at: before + Math.max(0, pos - starts[line]! - lead(lines[line]!)) };
		},
		from(body: boolean, at: number): number {
			if (!body) return Math.min(head.length, title + at);
			for (let i = 1; i < lines.length; i++) {
				const own = lines[i]!.length - lead(lines[i]!);
				if (at <= own || i === lines.length - 1) return starts[i]! + lines[i]!.length - own + Math.min(at, own);
				at -= own + 1;
			}
			return head.length;
		},
	};
}

/**
 * Serializes a callout's type, title, fold flag, and unprefixed body back into standard
 * Obsidian/GitHub `> [!type]` Markdown lines (keeping blank lines prefixed with `>` so
 * multi-paragraph callouts stay one contiguous blockquote).
 */
export function serializeCalloutBlock(
	type: string,
	title: string,
	fold: "+" | "-" | null,
	bodyText: string,
	keepEmptyBodyLine = false,
): string {
	const cleanType = type.trim().toLowerCase() || "note";
	const spec = CALLOUT_SPECS[cleanType];
	const trimmedTitle = title.trim();
	const defaultLabel = spec?.label ?? cleanType.slice(0, 1).toUpperCase() + cleanType.slice(1);
	const titlePart = trimmedTitle && trimmedTitle.toLowerCase() !== defaultLabel.toLowerCase() ? ` ${trimmedTitle}` : "";
	const head = `> [!${cleanType}]${fold ?? ""}${titlePart}`;
	let normalizedBody = bodyText.replace(/\r\n/g, "\n");
	if (!keepEmptyBodyLine) normalizedBody = normalizedBody.replace(/(?:\n[ \t]*)+$/, "");
	if (!normalizedBody) return keepEmptyBodyLine ? `${head}\n> ` : head;
	const bodyLines = normalizedBody.split("\n").map((line) => (line.length ? `> ${line}` : ">"));
	return `${head}\n${bodyLines.join("\n")}`;
}

/**
 * Wraps `selectedText` (or inserts a fresh callout block) with `> [!type] title`.
 * Returns the inserted text and relative cursor offset ready for typing the body.
 */
export function buildCalloutBlock(type: string, title?: string, selectedText = ""): { insert: string; cursorOffset: number } {
	const spec = CALLOUT_SPECS[type.toLowerCase()];
	const head = title?.trim() ? `> [!${type.toLowerCase()}] ${title.trim()}` : `> [!${type.toLowerCase()}]${spec ? "" : ""}`;
	const clean = selectedText.replace(/\r\n/g, "\n").trimEnd();
	if (clean) {
		const body = clean
			.split("\n")
			.map((l) => (l ? `> ${l}` : ">"))
			.join("\n");
		const insert = `${head}\n${body}`;
		return { insert, cursorOffset: insert.length };
	}
	const insert = `${head}\n> `;
	return { insert, cursorOffset: insert.length };
}

/**
 * Smart Enter inside a callout or blockquote (`> [!important] Title` or `> text`):
 * - After non-empty blockquote / callout line → continues `> ` on next line.
 * - On an empty `> ` line → removes the `> ` prefix to exit the callout cleanly.
 */
export function blockquoteEnter(line: string, cursor: number): { start: string } | { keep: number } | null {
	const m = /^([ \t]{0,3}>[ \t]?)(.*)$/.exec(line);
	if (!m) return null;
	const prefix = m[1]!;
	const rest = m[2]!;
	if (cursor < prefix.length) return null;
	if (!rest.trim()) return { keep: 0 };
	const normalized = prefix.endsWith(" ") || prefix.endsWith("\t") ? prefix : `${prefix} `;
	return { start: normalized };
}

export type ParsedImageSpec = {
	src: string;
	alt: string;
	width?: number;
	height?: number;
	title?: string;
	kind: "md" | "wiki";
};

const DIM_RE = /^(\d{2,4})(?:x(\d{2,4}))?$/i;

/**
 * Parses Obsidian / Markdown image alt+size notation:
 * - `"Caption|400"` → `{ alt: "Caption", width: 400 }`
 * - `"400x250"` → `{ alt: "", width: 400, height: 250 }`
 * - `"Caption|320x200"` → `{ alt: "Caption", width: 320, height: 200 }`
 */
export function parseImageAltSize(rawAlt: string): { alt: string; width?: number; height?: number } {
	const parts = rawAlt.split("|").map((p) => p.trim());
	if (parts.length >= 2) {
		const last = parts[parts.length - 1]!;
		const dim = DIM_RE.exec(last);
		if (dim) {
			return {
				alt: parts.slice(0, -1).join(" | ").trim(),
				width: Number(dim[1]),
				...(dim[2] ? { height: Number(dim[2]) } : {}),
			};
		}
	}
	const sole = DIM_RE.exec(rawAlt.trim());
	if (sole) {
		return { alt: "", width: Number(sole[1]), ...(sole[2] ? { height: Number(sole[2]) } : {}) };
	}
	return { alt: rawAlt.trim() };
}

/** Parses the destination + optional title inside `![alt]( ... )` with balanced parens and `<...>` support. */
function parseMdImageDest(rawInner: string): { src: string; angle: boolean; rawTitle: string; title?: string } | null {
	const inner = rawInner.trim();
	if (!inner) return null;

	const parseOptionalTitle = (rest: string): { rawTitle: string; title?: string } | null => {
		const t = rest.trim();
		if (!t) return { rawTitle: "" };
		const first = t[0]!;
		const close = first === '"' ? '"' : first === "'" ? "'" : first === "(" ? ")" : "";
		if (!close) return null;
		let p = 1;
		while (p < t.length) {
			if (t[p] === "\\" && p + 1 < t.length) {
				p += 2;
				continue;
			}
			if (first === "(" && t[p] === "(") return null;
			if (t[p] === close) {
				if (p !== t.length - 1) return null;
				const unescaped = t.slice(1, p).replace(/\\(.)/g, "$1");
				return { rawTitle: t, title: unescaped };
			}
			p++;
		}
		return null;
	};

	if (inner.startsWith("<")) {
		let gt = 1;
		while (gt < inner.length) {
			if (inner[gt] === "\\" && gt + 1 < inner.length) {
				gt += 2;
				continue;
			}
			if (inner[gt] === "<") return null;
			if (inner[gt] === ">") break;
			gt++;
		}
		if (gt >= inner.length || inner[gt] !== ">") return null;
		const src = inner.slice(1, gt);
		if (!src) return null;
		const after = inner.slice(gt + 1);
		if (after.length > 0 && !/^[ \t]/.test(after)) return null;
		const titleRes = parseOptionalTitle(after);
		if (!titleRes) return null;
		return { src, angle: true, ...titleRes };
	}

	let pos = 0;
	let parenDepth = 0;
	while (pos < inner.length) {
		const ch = inner[pos]!;
		if (ch === "\\" && pos + 1 < inner.length) {
			pos += 2;
			continue;
		}
		if (ch === "(") {
			parenDepth++;
		} else if (ch === ")") {
			if (parenDepth === 0) return null;
			parenDepth--;
		} else if (ch === " " || ch === "\t") {
			if (parenDepth !== 0) return null;
			break;
		}
		pos++;
	}
	if (parenDepth !== 0) return null;
	const src = inner.slice(0, pos);
	if (!src) return null;
	const titleRes = parseOptionalTitle(inner.slice(pos));
	if (!titleRes) return null;
	return { src, angle: false, ...titleRes };
}

/** Parses a standalone Markdown `![alt|300](src)` or Obsidian `![[img.png|Caption|300]]` image expression. */
export function parseImageExpression(raw: string): ParsedImageSpec | null {
	const trimmed = raw.trim();
	const md = /^!\[([^\]]*)\]\(([^\n]+)\)$/.exec(trimmed);
	if (md) {
		const dest = parseMdImageDest(md[2]!);
		if (!dest) return null;
		const { alt, width, height } = parseImageAltSize(md[1]!);
		return { src: dest.src, alt, width, height, ...(dest.title !== undefined ? { title: dest.title } : {}), kind: "md" };
	}
	const wiki = /^!\[\[([^[\]\n]+)\]\]$/.exec(trimmed);
	if (wiki) {
		const parts = wiki[1]!.split("|").map((p) => p.trim());
		const target = parts[0]!;
		if (!target) return null;
		const rest = parts.slice(1).join("|");
		const { alt, width, height } = rest ? parseImageAltSize(rest) : { alt: "" };
		return { src: target, alt, width, height, kind: "wiki" };
	}
	return null;
}

/** Updates (or removes when `width` is null) the explicit width specifier on an image Markdown/wikilink expression. */
export function withImageWidth(raw: string, width: number | null): string {
	const parsed = parseImageExpression(raw);
	if (!parsed) return raw;
	const lead = /^[ \t]*/.exec(raw)![0];
	const trail = /[ \t]*$/.exec(raw)![0];
	if (parsed.kind === "wiki") {
		const segments = [parsed.src];
		if (parsed.alt) segments.push(parsed.alt);
		if (width !== null) segments.push(String(width));
		return `${lead}![[${segments.join("|")}]]${trail}`;
	}
	const trimmed = raw.trim();
	const md = /^!\[([^\]]*)\]\(([^\n]+)\)$/.exec(trimmed);
	const dest = md ? parseMdImageDest(md[2]!) : null;
	const altPart = [parsed.alt, width !== null ? String(width) : ""].filter(Boolean).join("|");
	const srcFormatted = dest && (dest.angle || /\s/.test(dest.src)) ? `<${dest.src}>` : parsed.src;
	const titleSuffix = dest?.rawTitle ? ` ${dest.rawTitle}` : "";
	return `${lead}![${altPart}](${srcFormatted}${titleSuffix})${trail}`;
}

/** Generates a nested GFM Table of Contents list from document headings (`minLevel..maxLevel`). */
export function generateToc(markdown: string, minLevel = 2, maxLevel = 4): string {
	const headings = documentHeadings(markdown).filter((h) => h.level >= minLevel && h.level <= maxLevel);
	if (!headings.length) return "";
	const baseLevel = Math.min(...headings.map((h) => h.level));
	return headings
		.map((h) => {
			const indent = "  ".repeat(Math.max(0, h.level - baseLevel));
			return `${indent}- [${h.text}](#${h.anchor})`;
		})
		.join("\n");
}

const TOC_START = "<!-- toc -->";
const TOC_END = "<!-- /toc -->";

/** Finds a standalone `<!-- toc -->` / `<!-- /toc -->` marker line outside fenced code blocks. */
function tocMarkerAt(text: string, marker: string, from: number, fences: readonly [number, number][]): number {
	const escaped = marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const pattern = new RegExp(`^[ \\t]*${escaped}[ \\t]*\\r?$`, "gm");
	pattern.lastIndex = from;
	for (let found = pattern.exec(text); found; found = pattern.exec(text)) {
		const at = found.index + found[0].indexOf(marker);
		if (!fences.some(([start, end]) => at >= start && at < end)) return at;
	}
	return -1;
}

/**
 * Updates an existing `<!-- toc --> ... <!-- /toc -->` block in place, or inserts one
 * right after the first H1 heading (or YAML frontmatter) when none exists yet.
 */
export function upsertTocBlock(markdown: string): { text: string; updated: boolean } {
	const toc = generateToc(markdown);
	if (!toc) return { text: markdown, updated: false };
	const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
	// Blank lines around the list match Prettier's Markdown HTML-comment formatting so Format doesn't churn on save.
	const block = `${TOC_START}${eol}${eol}${toc.replace(/\n/g, eol)}${eol}${eol}${TOC_END}`;

	const fmStart = bodyOffset(markdown);
	const fences = fenced(markdown);
	const start = tocMarkerAt(markdown, TOC_START, fmStart, fences);
	const end = start >= 0 ? tocMarkerAt(markdown, TOC_END, start + TOC_START.length, fences) : -1;
	if (start >= 0 && end >= 0) {
		const next = markdown.slice(0, start) + block + markdown.slice(end + TOC_END.length);
		return { text: next, updated: next !== markdown };
	}

	const fm = frontMatter(markdown);
	const lines = markdown.split(/\r?\n/);
	let insertAfter = fm.lines;
	for (let i = fm.lines; i < lines.length; i++) {
		if (/^#\s+\S/.test(lines[i]!)) {
			insertAfter = i + 1;
			break;
		}
		if (lines[i]!.trim()) break;
	}
	const head = lines.slice(0, insertAfter).join(eol);
	const tail = lines.slice(insertAfter).join(eol).replace(/^(?:\r?\n)+/, "");
	const next = head ? `${head}${eol}${eol}${block}${tail ? `${eol}${eol}${tail}` : eol}` : `${block}${tail ? `${eol}${eol}${tail}` : eol}`;
	return { text: next, updated: true };
}

/** Counts prose words (excluding YAML frontmatter & fenced code blocks, Unicode-aware) and Markdown task checklist progress (aligned with `tasks()`). */
export function markdownStats(markdown: string): { words: number; tasksDone: number; tasksTotal: number } {
	const body = frontMatter(markdown).body;
	const lines = body.split(/\r?\n/);
	let inFence: FenceOpener | null = null;
	let words = 0;
	for (const line of lines) {
		if (!inFence) {
			const opened = matchFenceOpen(line);
			if (opened) {
				inFence = opened;
				continue;
			}
		} else {
			if (isFenceClose(line, inFence)) inFence = null;
			continue;
		}
		const clean = line
			.replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
			.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
			.replace(/[#*_`~>|]/g, " ");
		const tokens = clean.trim().split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
		words += tokens.length;
	}
	const list = tasks(markdown);
	const tasksTotal = list.length;
	let tasksDone = 0;
	for (const item of list) {
		if (item.done) tasksDone++;
	}
	return { words, tasksDone, tasksTotal };
}

/** Returns the next unused positive numeric footnote index (`[^N]`), skipping YAML frontmatter and fenced code blocks. */
export function nextFootnoteNumber(markdown: string): number {
	const prose = stripFencedBlocks(frontMatter(markdown).body);
	let max = 0;
	for (const m of prose.matchAll(/\[\^(\d+)\]/g)) {
		const n = Number(m[1]);
		if (Number.isFinite(n) && n > max) max = n;
	}
	return max + 1;
}

/**
 * The parts of `from`..`to` that each lie on one line, given where the line a position is on ends. The live
 * editor hides markup by replacing it, and an editor plugin may not replace a line break: a link whose
 * `(address "title")` wraps onto the next line is hidden as these parts, with the break between them left alone.
 */
export function lineSegments(from: number, to: number, lineEndAt: (pos: number) => number): [number, number][] {
	const parts: [number, number][] = [];
	for (let pos = from; pos < to; ) {
		const lineEnd = lineEndAt(pos);
		const end = Math.min(to, lineEnd);
		if (pos < end) parts.push([pos, end]);
		// Past the break; a line end that does not move on (it should not happen) ends the walk, not the editor.
		pos = Math.max(lineEnd + 1, pos + 1);
	}
	return parts;
}
