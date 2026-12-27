// What is another in a text that somebody else wrote, and where the cursors in it are then: one rule for the document
// editor, the boxes in it and the Source view.
import { alignLines, LINE_CAME, LINE_GONE, LINE_SAME } from "./lineDiff";
import { behindMarks, placeInWord } from "./markdownText";

/** The first of the two UTF-16 units of a character outside the basic plane (an emoji, say). */
const opensPair = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;

/** A stretch of a text from `start` to `endPrev`, and what stands there afterwards. */
export type TextChange = { start: number; endPrev: number; insert: string };

/**
 * Where a cursor is after changes made elsewhere: in the word it was in, also where the text on both sides of it was
 * written again. Where that word is gone it keeps its number, but not in the middle of a word there: it is behind that.
 * `text` is what was there before.
 */
export function cursorAfter(at: number, changes: readonly TextChange[], text: string): number {
	if (!changes.length) return at;
	const withLine = withItsLine(at, changes, text);
	if (withLine !== null) return withLine;
	// At the beginning of a line it stays with that line where whole lines come in above it.
	const above = at === 0 || text[at - 1] === "\n" ? changes.find(({ start, endPrev, insert }) => start === at && endPrev === at && insert.endsWith("\n")) : undefined;
	if (above) return placeAfter(at, changes) + above.insert.length;
	const over = changes.find(({ start, endPrev }) => start < at && at <= endPrev);
	// A change is told by the letters that differ, and may end within the cursor's word: it is looked for whole.
	const begin = (at: number) => at - /[\p{L}\p{N}_]*$/u.exec(text.slice(0, at))![0].length;
	const end = (at: number) => at + /^[\p{L}\p{N}_]*/u.exec(text.slice(at))![0].length;
	const [begins, ends] = [begin(at), end(at)];
	const nth = over ? changes.indexOf(over) : changes.findIndex(({ start, endPrev }) => (start < ends && endPrev > begins) || (start < at && endPrev >= begins));
	if (nth >= 0) {
		const { start, endPrev, insert } = changes[nth]!;
		const from = Math.max(changes[nth - 1]?.endPrev ?? 0, begin(Math.min(start, begins)));
		const to = Math.min(changes[nth + 1]?.start ?? text.length, end(Math.max(endPrev, ends)));
		const inWord = placeInWord(text.slice(from, to), text.slice(from, start) + insert + text.slice(endPrev, to), at - from);
		if (inWord !== null) return placeAfter(from, changes) + inWord;
	}
	const place = placeAfter(at, changes);
	if (!over) return place;
	// Its line is gone, and the next one begins there: it goes to that line's words. Before a box to tick the next letter made the task none.
	const now = changed(changes, text);
	if ((!place || now[place - 1] === "\n") && text[at - 1] !== "\n") return place + behindMarks(now.slice(place).split("\n", 1)[0]!);
	if (at === over.endPrev) return place;
	const [came, rest] = [over.insert.slice(0, at - over.start), over.insert.slice(at - over.start) + text.slice(over.endPrev)];
	return /[\p{L}\p{N}_]$/u.test(came) ? place + /^[\p{L}\p{N}_]*/u.exec(rest)![0].length : place;
}

/** The text after changes to it. */
function changed(changes: readonly TextChange[], text: string): string {
	let [now, done] = ["", 0];
	for (const { start, endPrev, insert } of changes) (now += text.slice(done, start) + insert), (done = endPrev);
	return now + text.slice(done);
}

/** Where a place is when its line is in the text once, before and after, wherever that is now: moved, as in a list that was sorted, or not. Null otherwise. */
function withItsLine(at: number, changes: readonly TextChange[], text: string): number | null {
	const begins = at ? text.lastIndexOf("\n", at - 1) + 1 : 0;
	const line = text.slice(begins).split("\n", 1)[0]!;
	const like = itself(line);
	/** The one line that says the same, whatever number it has as an item, done or not. */
	const only = (lines: string[]): { from: number; line: string } | null => {
		let [from, found] = [0, null as { from: number; line: string } | null];
		for (const each of lines) {
			if (itself(each) === like) {
				if (found) return null;
				found = { from, line: each };
			}
			from += each.length + 1;
		}
		return found;
	};
	if (!line.trim() || !only(text.split("\n"))) return null;
	const there = only(changed(changes, text).split("\n"));
	if (!there) return null;
	const nth = at - begins;
	// Behind its number it stays behind that, whatever this is now.
	const number = ITS_NUMBER.exec(line);
	return there.from + (number && nth > number[1]!.length ? Math.max(number[1]!.length, nth + there.line.length - line.length) : nth);
}

/**
 * All the cursors of an editor, and what each has chosen, after somebody else's changes to its text. What comes in right
 * before what is chosen is not chosen, nor what comes in below the last line of it. Where the two ends have changed places,
 * as in a list that was sorted, nothing is: the next letter would replace lines that nobody chose.
 */
export function cursorsAfter(ranges: readonly { anchor: number; head: number }[], changes: readonly TextChange[], text: string): { anchor: number; head: number }[] {
	return ranges.map((range) => {
		if (range.anchor === range.head) {
			const at = cursorAfter(range.head, changes, text);
			return { anchor: at, head: at };
		}
		const [front, back] = [Math.min(range.anchor, range.head), Math.max(range.anchor, range.head)];
		const before = changes.find(({ start, endPrev }) => start === front && endPrev === front)?.insert.length ?? 0;
		const first = Math.max(cursorAfter(front, changes, text), before && placeAfter(front, changes) + before);
		const last = text[back - 1] === "\n" ? behindLine(back - 1, changes, text) : cursorAfter(back, changes, text);
		const [from, to] = first < last ? [first, last] : range.anchor < range.head ? [last, last] : [first, first];
		return range.anchor < range.head ? { anchor: from, head: to } : { anchor: to, head: from };
	});
}

/** Where the line is over whose end is at `at`: behind its end, wherever that is now. */
function behindLine(at: number, changes: readonly TextChange[], text: string): number {
	const gone = changes.some(({ start, endPrev }) => start <= at && at < endPrev);
	// An end that is there still has what was written before it in front of it.
	const there = () => changes.reduce((place, { start, insert, endPrev }) => (start <= at ? place + insert.length - (endPrev - start) : place), at);
	const end = withItsLine(at, changes, text) ?? (gone ? placeAfter(at, changes) : there());
	return changed(changes, text)[end] === "\n" ? end + 1 : end;
}

/**
 * Where undo goes when it takes back what was not written at the cursor: behind the last change in `text`, and to the words of
 * that line, not among the marks before them. In a box to tick, the next letter made the task a line like any other.
 */
export function whereChanged(changes: readonly TextChange[], text: string): number {
	const last = changes.at(-1)!;
	const at = placeAfter(last.start, changes) + last.insert.length;
	const begins = at ? text.lastIndexOf("\n", at - 1) + 1 : 0;
	return Math.max(at, begins + behindMarks(text.slice(begins).split("\n", 1)[0]!));
}

/** Where a place in the text is after changes to it: with the text it stands in. In what was replaced it keeps its number as far as the new text goes. */
export function placeAfter(at: number, changes: readonly TextChange[]): number {
	let moved = 0;
	for (const { start, endPrev, insert } of changes) {
		if (at <= start) break;
		if (at < endPrev) return Math.min(at, start + insert.length) + moved;
		moved += insert.length - (endPrev - start);
	}
	return at + moved;
}

/**
 * Computes a minimal single-slice text diff for undo-preserving Monaco model updates (ADR 0002).
 *
 * The slice never starts or ends between the two units of one character. `status: 🔴 blocked` set to `🟢 done`
 * differs first at the second unit of the emoji (the two share their first), and Monaco, which will not cut a
 * pair, widened the range to take the first unit in while the inserted text held only the second: the document
 * was left with half a character. So the unchanged text stops short of a first unit, at either end, in either text.
 */
export function computeMinimalTextChange(
	prev: string,
	next: string,
): { start: number; endPrev: number; insert: string } | null {
	if (prev === next) return null;
	let start = 0;
	const minLen = Math.min(prev.length, next.length);
	while (start < minLen && prev.charCodeAt(start) === next.charCodeAt(start)) start++;
	while (start > 0 && opensPair(prev.charCodeAt(start - 1))) start--;
	let endPrev = prev.length;
	let endNext = next.length;
	while (endPrev > start && endNext > start && prev.charCodeAt(endPrev - 1) === next.charCodeAt(endNext - 1)) {
		endPrev--;
		endNext--;
	}
	while (endPrev < prev.length && (opensPair(prev.charCodeAt(endPrev - 1)) || opensPair(next.charCodeAt(endNext - 1)))) {
		endPrev++;
		endNext++;
	}
	return { start, endPrev, insert: next.slice(start, endNext) };
}

/** So many steps are gone to find which lines a change left alone; a text that differs more is one stretch. */
const MOST_STEPS = 200_000;

/** The number of an item in a list, behind what stands before it. An item that is put in above gives all those below another. */
const ITS_NUMBER = /^((?:[ \t]*>)*[ \t]*)(\d{1,9})(?=[.)](?:[ \t]|$))/;
/** A line as it is told among others: an item with another number is still that item, and so is a task that is done now. */
const itself = (line: string): string => line.replace(ITS_NUMBER, "$1#").replace(/^((?:[ \t]*>)*[ \t]*(?:[-*+]|#[.)])[ \t]+\[)[xX](?=\])/, "$1 ");

/**
 * All that is another in `next`, stretch by stretch, in order. As one stretch, from the first that differs to the last, a
 * change above a table and below it replaced the table too: its cell was shut, and the letters typed next were lost. Lines
 * are compared whole, and an item with another number, or a task that is done now, is still that one: told by the letters that differ, a new one stood
 * behind the mark of the next, and the cursor there stayed in the new one.
 */
export function textChanges(prev: string, next: string): TextChange[] {
	const all = computeMinimalTextChange(prev, next);
	if (!all) return [];
	const from = all.start ? prev.lastIndexOf("\n", all.start - 1) + 1 : 0;
	const to = prev.indexOf("\n", all.endPrev) < 0 ? prev.length : prev.indexOf("\n", all.endPrev);
	const [was, now] = [prev.slice(from, to), next.slice(from, next.length - (prev.length - to))].map((text) => text.split("\n")) as [string[], string[]];
	if (was.length === 1 && now.length === 1) return [all];
	const [wasLike, nowLike] = [was, now].map((lines) => lines.map(itself)) as [string[], string[]];
	// Those that begin and end the stretch need no steps, however many come in between.
	let [head, tail] = [0, 0];
	const least = Math.min(was.length, now.length);
	while (tail < least && wasLike.at(-1 - tail) === nowLike.at(-1 - tail)) tail++;
	while (head < least - tail && wasLike[head] === nowLike[head]) head++;
	const between = [wasLike.slice(head, was.length - tail), nowLike.slice(head, now.length - tail)] as const;
	const some = between[0].length && between[1].length ? alignLines(...between, MOST_STEPS) : null;
	const rows = [...Array<number>(head).fill(LINE_SAME), ...(some ?? [...between[0].map(() => LINE_GONE), ...between[1].map(() => LINE_CAME)]), ...Array<number>(tail).fill(LINE_SAME)];
	const out: TextChange[] = [];
	// Up to where both texts are done with: the end of the last line that is in both, less its line's end.
	let [doneWas, doneNow] = [from, from];
	const upTo = (toWas: number, toNow: number) => {
		const change = computeMinimalTextChange(prev.slice(doneWas, toWas), next.slice(doneNow, toNow));
		if (change) out.push({ start: doneWas + change.start, endPrev: doneWas + change.endPrev, insert: change.insert });
	};
	let [atWas, atNow, w, n] = [from, from, 0, 0];
	for (const row of rows) {
		if (row === LINE_SAME) {
			upTo(atWas, atNow);
			const [before, after] = [was[w]!, now[n]!];
			const marks = computeMinimalTextChange(before, after);
			if (marks) out.push({ start: atWas + marks.start, endPrev: atWas + marks.endPrev, insert: marks.insert });
			doneWas = atWas + before.length;
			doneNow = atNow + after.length;
		}
		if (row !== LINE_CAME) atWas += was[w++]!.length + 1;
		if (row !== LINE_GONE) atNow += now[n++]!.length + 1;
	}
	// With the end of the last line, so that a line that comes in below it does so at the beginning of the next one.
	const end = Math.min(to + 1, prev.length);
	upTo(end, next.length - (prev.length - end));
	return out;
}
