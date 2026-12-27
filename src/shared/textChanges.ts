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
export const cursorAfter = (at: number, changes: readonly TextChange[], text: string): number => (changes.length ? placed(at, changes, text, linesAfter(changes, text)) : at);

function placed(at: number, changes: readonly TextChange[], text: string, lines: LinesAfter): number {
	const withLine = lines.with(at);
	if (withLine !== null) return withLine;
	// At the beginning of a line it stays with that line where whole lines come in above it, and with its words where it gets
	// marks or an indentation.
	if (at === 0 || text[at - 1] === "\n") {
		const came = (line: boolean) => changes.find(({ start, endPrev, insert }) => start === at && endPrev === at && insert.endsWith("\n") === line)?.insert ?? "";
		const [above, marks] = [came(true), came(false)];
		const words = marks && !marks.includes("\n") && behindMarks(marks + text.slice(at).split("\n", 1)[0]!) >= marks.length ? marks.length : 0;
		if (above || words) return placeAfter(at, changes) + above.length + words;
	}
	const over = changes.find(({ start, endPrev }) => start < at && at <= endPrev);
	// A change is told by the letters that differ, and may end within the cursor's word: it is looked for whole.
	const begin = (at: number) => at - /[\p{L}\p{N}_]*$/u.exec(text.slice(0, at))![0].length;
	const end = (at: number) => at + /^[\p{L}\p{N}_]*/u.exec(text.slice(at))![0].length;
	const [begins, ends] = [begin(at), end(at)];
	const nth = over ? changes.indexOf(over) : changes.findIndex(({ start, endPrev }) => (start < ends && endPrev > begins) || (start < at && endPrev >= begins));
	if (nth >= 0) {
		/** Where its word is in what these changes made of the text. */
		const among = (first: number, last: number): number | null => {
			const from = Math.max(changes[first - 1]?.endPrev ?? 0, begin(Math.min(changes[first]!.start, begins)));
			const to = Math.min(changes[last + 1]?.start ?? text.length, end(Math.max(changes[last]!.endPrev, ends)));
			const of = changes.slice(first, last + 1).map(({ start, endPrev, insert }) => ({ start: start - from, endPrev: endPrev - from, insert }));
			const inWord = placeInWord(text.slice(from, to), changed(of, text.slice(from, to)), at - from);
			return inWord === null ? null : from + movedBy(changes.slice(0, first)) + inWord;
		};
		// In the line above or below too, where that was changed with it: words go from one to the other.
		const beside = (a: TextChange | undefined, b: TextChange | undefined) => Boolean(a && b) && text.slice(a!.endPrev, b!.start).split("\n").length < 3;
		const [first, last] = [beside(changes[nth - 1], changes[nth]) ? nth - 1 : nth, beside(changes[nth], changes[nth + 1]) ? nth + 1 : nth];
		const inWord = among(nth, nth) ?? among(first, last);
		if (inWord !== null) return inWord;
	}
	const place = placeAfter(at, changes);
	if (!over) return place;
	// Its line is gone, and the next one begins there: it goes to that line's words. Before a box to tick the next letter made the task none.
	const { now } = lines;
	if ((!place || now[place - 1] === "\n") && text[at - 1] !== "\n") return place + behindMarks(now.slice(place).split("\n", 1)[0]!);
	if (at === over.endPrev) return place;
	const [came, rest] = [over.insert.slice(0, at - over.start), over.insert.slice(at - over.start) + text.slice(over.endPrev)];
	return /[\p{L}\p{N}_]$/u.test(came) ? place + /^[\p{L}\p{N}_]*/u.exec(rest)![0].length : place;
}

/** So far the text behind changes to it is moved by them. */
const movedBy = (changes: readonly TextChange[]): number => changes.reduce((moved, { start, endPrev, insert }) => moved + insert.length - (endPrev - start), 0);

/** The text after changes to it. */
function changed(changes: readonly TextChange[], text: string): string {
	let [now, done] = ["", 0];
	for (const { start, endPrev, insert } of changes) (now += text.slice(done, start) + insert), (done = endPrev);
	return now + text.slice(done);
}

type LinesAfter = {
	now: string;
	/**
	 * Where a place is when its line is in the text once, before and after, wherever that is now: moved, as in a list that
	 * was sorted, or not. A line that is indented further, as within an `:IF` that somebody put around it, is that line where
	 * there is no other like it. Null otherwise.
	 */
	with: (at: number) => number | null;
	/** Whether the line that a place is in is there no more, and others are in its place, or none. */
	gone: (at: number) => boolean;
};

/** What became of the lines of a text by changes to it. */
function linesAfter(changes: readonly TextChange[], text: string): LinesAfter {
	const now = changed(changes, text);
	type Line = { from: number; line: string };
	/** The lines that a text has once, each by how it is told, whatever number it has as an item, done or not. Asked for first when it is needed. */
	const once = (text: string, told: (line: string) => string) => {
		let found: Map<string, Line | null> | null = null;
		return (line: string): Line | null => {
			if (!found) {
				found = new Map();
				let from = 0;
				for (const each of text.split("\n")) {
					found.set(told(each), found.has(told(each)) ? null : { from, line: each });
					from += each.length + 1;
				}
			}
			return found.get(told(line)) ?? null;
		};
	};
	const ways = [itself, (line: string) => itself(unindented(line))].map((told) => [once(text, told), once(now, told)] as const);
	const lineAt = (at: number): Line => {
		const from = at ? text.lastIndexOf("\n", at - 1) + 1 : 0;
		return { from, line: text.slice(from).split("\n", 1)[0]! };
	};
	const there = (line: string): Line | null => {
		for (const [before, after] of line.trim() ? ways : []) {
			const found = before(line) && after(line);
			if (found) return found;
		}
		return null;
	};
	return {
		now,
		with: (at) => {
			const { from, line } = lineAt(at);
			const found = there(line);
			if (!found) return null;
			// Before its words, or its number, it stays before them, and behind them where it was.
			const [lead, leadNow] = [line, found.line].map((each) => (ITS_NUMBER.exec(each)?.[1] ?? /^[ \t]*/.exec(each)![0]).length) as [number, number];
			const nth = at - from;
			if (nth <= lead) return found.from + (nth === lead ? leadNow : Math.min(nth, leadNow));
			return found.from + Math.max(leadNow, nth + found.line.length - line.length);
		},
		gone: (at) => {
			const { from, line } = lineAt(at);
			return changes.some(({ start, endPrev }) => start <= from && endPrev >= from + line.length && endPrev > from) && !there(line);
		},
	};
}

/**
 * All the cursors of an editor, and what each has chosen, after somebody else's changes to its text. What comes in right
 * before what is chosen is not chosen, nor what comes in below the last line of it. Where the two ends have changed places,
 * as in a list that was sorted, nothing is, nor where all that was chosen is gone: the next letter would replace what nobody
 * chose.
 */
export function cursorsAfter(ranges: readonly { anchor: number; head: number }[], changes: readonly TextChange[], text: string): { anchor: number; head: number }[] {
	if (!changes.length) return ranges.map(({ anchor, head }) => ({ anchor, head }));
	const lines = linesAfter(changes, text);
	const { now } = lines;
	return ranges.map(({ anchor, head }) => {
		const cursor = () => ({ anchor: placed(head, changes, text, lines), head: placed(head, changes, text, lines) });
		if (anchor === head) return cursor();
		let [front, back] = [Math.min(anchor, head), Math.max(anchor, head)];
		const chosen = (first: number, last: number) => (anchor < head ? { anchor: first, head: last } : { anchor: last, head: first });
		// Of lines that are gone nothing is chosen, nor of what stands there instead.
		const hasEnd = text.slice(front, back).includes("\n");
		while (hasEnd && front < back && lines.gone(front)) front = Math.min(back, text.indexOf("\n", front) + 1 || back);
		while (hasEnd && front < back && lines.gone(back - 1)) back = Math.max(front, back > 1 ? text.lastIndexOf("\n", back - 2) + 1 : 0);
		if (front === back) return cursor();
		// Within more that was written anew it is chosen where it still is, once.
		const over = changes.find(({ start, endPrev }) => start <= front && back <= endPrev);
		if (over && lines.with(front) === null) {
			const [first, last] = [over.insert.indexOf(text.slice(front, back)), over.insert.lastIndexOf(text.slice(front, back))];
			if (first < 0 || first !== last) return cursor();
			const from = over.start + movedBy(changes.slice(0, changes.indexOf(over))) + first;
			return chosen(from, from + back - front);
		}
		const before = changes.find(({ start, endPrev }) => start === front && endPrev === front)?.insert.length ?? 0;
		let first = Math.max(placed(front, changes, text, lines), before && placeAfter(front, changes) + before);
		// Lines that are chosen whole are so with the indentation they have now.
		const begins = first ? now.lastIndexOf("\n", first - 1) + 1 : 0;
		if ((!front || text[front - 1] === "\n") && !now.slice(begins, first).trim()) first = begins;
		const last = text[back - 1] === "\n" ? behindLine(back - 1, changes, lines) : placed(back, changes, text, lines);
		return first < last ? chosen(first, last) : anchor < head ? { anchor: last, head: last } : { anchor: first, head: first };
	});
}

/** Where the line is over whose end is at `at`: behind its end, wherever that is now. */
function behindLine(at: number, changes: readonly TextChange[], { now, with: withItsLine }: LinesAfter): number {
	const gone = changes.some(({ start, endPrev }) => start <= at && at < endPrev);
	// An end that is there still has what was written before it in front of it.
	const there = () => at + movedBy(changes.filter(({ start }) => start <= at));
	const end = withItsLine(at) ?? (gone ? placeAfter(at, changes) : there());
	return now[end] === "\n" ? end + 1 : end;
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
const words = (line: string): string[] => line.match(/[\p{L}\p{N}_]+/gu) ?? [];
const unindented = (line: string): string => line.replace(/^[ \t]+/, "");

const signs = (text: string): string[] => text.match(/[\p{L}\p{N}_]+|[^\p{L}\p{N}_]/gu) ?? [];
/** How much of two texts is in both, from 0 to 1, of what they begin and end with: whole words and signs. */
function endsAlike(a: string, b: string): number {
	const [ofA, ofB] = [signs(a), signs(b)];
	const least = Math.min(ofA.length, ofB.length);
	let [first, last] = [0, 0];
	while (first < least && ofA[first] === ofB[first]) first++;
	while (last < least - first && ofA.at(-1 - last) === ofB.at(-1 - last)) last++;
	return (2 * [...ofA.slice(0, first), ...ofA.slice(ofA.length - last)].join("").length) / (a.length + b.length || 1);
}

/** How much of two lines is in both, from 0 to 1: of their words, or of what they begin and end with. */
function likeness(a: string, b: string): number {
	const [ofA, ofB] = [words(a), words(b)];
	const left = [...ofB];
	const both = ofA.filter((word) => left.includes(word) && left.splice(left.indexOf(word), 1)).length;
	return Math.max(endsAlike(a, b), (2 * both) / (ofA.length + ofB.length || 1));
}

/** So many pairs of lines are compared, one after another, to find which of them is which. */
const MOST_PAIRS = 5_000;

/**
 * The lines of a stretch in which none is the same, as rows of an alignment: each beside the one that it was changed into.
 * As one change, a line that was taken out and the next one with another number were one, and who had chosen the first
 * had part of the second.
 */
function pairs(was: readonly string[], now: readonly string[], most: number): number[] {
	const apart = () => [...was.map(() => LINE_GONE), ...now.map(() => LINE_CAME)];
	if (was.length * now.length > most) return apart();
	const like = was.map((a) => now.map((b) => likeness(unindented(a), unindented(b))));
	// A line that was cut in two, or two that were joined, are more like each other together.
	const [joinedWas, joinedNow] = [was, now].map((lines) => lines.map(unindented).join("\n")) as [string, string];
	if (was.length !== now.length && endsAlike(joinedWas, joinedNow) >= Math.max(...like.flat())) return apart();
	/** The most that is alike from these two lines on. */
	const best = Array.from({ length: was.length + 1 }, () => Array<number>(now.length + 1).fill(0));
	for (let w = was.length - 1; w >= 0; w--)
		for (let n = now.length - 1; n >= 0; n--) best[w]![n] = Math.max(best[w + 1]![n]!, best[w]![n + 1]!, like[w]![n]! > 0.5 ? like[w]![n]! + best[w + 1]![n + 1]! : 0);
	const rows: number[] = [];
	let [w, n] = [0, 0];
	while (w < was.length && n < now.length) {
		if (like[w]![n]! > 0.5 && best[w]![n] === like[w]![n]! + best[w + 1]![n + 1]!) w++, n++, rows.push(LINE_SAME);
		else if (best[w]![n] === best[w + 1]![n]) w++, rows.push(LINE_GONE);
		else n++, rows.push(LINE_CAME);
	}
	return [...rows, ...was.slice(w).map(() => LINE_GONE), ...now.slice(n).map(() => LINE_CAME)];
}

/**
 * What differs between two texts, as `computeMinimalTextChange` tells it, but at whole words where the same letters can be
 * told so: with "two " taken from "one two three", it is "wo t" that differs, and who was behind "two" was within "three".
 */
function change(prev: string, next: string): TextChange | null {
	const all = computeMinimalTextChange(prev, next);
	if (!all || (all.insert && all.endPrev > all.start)) return all;
	const [text, size] = all.insert ? [next, all.insert.length] : [prev, all.endPrev - all.start];
	const within = (at: number) => /^[\p{L}\p{N}_]{2}$/u.test(text.slice(at - 1, at + 1)) || opensPair(text.charCodeAt(at - 1));
	for (let start = all.start; ; start--) {
		if (!within(start) && !within(start + size)) return all.insert ? { start, endPrev: start, insert: text.slice(start, start + size) } : { start, endPrev: start + size, insert: "" };
		if (!start || text[start - 1] !== text[start + size - 1]) return all;
	}
}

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
	if (was.length === 1 && now.length === 1) {
		const one = change(prev, next)!;
		// Another line in its place, and not this one with other words.
		const other = one.insert && one.endPrev > one.start && likeness(unindented(was[0]!), unindented(now[0]!)) <= 0.5;
		return [other ? { start: from, endPrev: to, insert: now[0]! } : one];
	}
	const [wasLike, nowLike] = [was, now].map((lines) => lines.map((line) => itself(unindented(line)))) as [string[], string[]];
	// Those that begin and end the stretch need no steps, however many come in between.
	let [head, tail] = [0, 0];
	const least = Math.min(was.length, now.length);
	while (tail < least && wasLike.at(-1 - tail) === nowLike.at(-1 - tail)) tail++;
	while (head < least - tail && wasLike[head] === nowLike[head]) head++;
	const between = [wasLike.slice(head, was.length - tail), nowLike.slice(head, now.length - tail)] as const;
	const some = between[0].length && between[1].length ? alignLines(...between, MOST_STEPS) : null;
	const rows = Array<number>(head).fill(LINE_SAME);
	// A stretch in which no line is the same is looked at once more.
	let most = MOST_PAIRS;
	let [gone, came, w, n] = [0, 0, head, head];
	const stretch = () => {
		if (gone && came) rows.push(...pairs(was.slice(w - gone, w), now.slice(n - came, n), most));
		else rows.push(...Array<number>(gone).fill(LINE_GONE), ...Array<number>(came).fill(LINE_CAME));
		most -= gone * came;
		gone = came = 0;
	};
	for (const row of some ?? [...between[0].map(() => LINE_GONE), ...between[1].map(() => LINE_CAME)]) {
		if (row === LINE_SAME) stretch(), rows.push(row);
		if (row === LINE_GONE) gone++;
		if (row === LINE_CAME) came++;
		if (row !== LINE_CAME) w++;
		if (row !== LINE_GONE) n++;
	}
	stretch();
	rows.push(...Array<number>(tail).fill(LINE_SAME));
	const out: TextChange[] = [];
	// Up to where both texts are done with: the end of the last line that is in both, less its line's end.
	let [doneWas, doneNow] = [from, from];
	const upTo = (toWas: number, toNow: number) => {
		const [before, after] = [prev.slice(doneWas, toWas), next.slice(doneNow, toNow)];
		const all = change(before, after);
		if (!all) return;
		// Where letters came alone, or went alone, lines came, or went, or one was cut in two. Else these are other lines, and are so whole.
		const others = all.insert && all.endPrev > all.start;
		const [begins, ends] = [Number(before.startsWith("\n") && after.startsWith("\n")), Number(before.endsWith("\n") && after.endsWith("\n"))];
		if (!others) out.push({ start: doneWas + all.start, endPrev: doneWas + all.endPrev, insert: all.insert });
		else out.push({ start: doneWas + begins, endPrev: toWas - ends, insert: after.slice(begins, after.length - ends) });
	};
	let [atWas, atNow] = [from, from];
	[w, n] = [0, 0];
	for (const row of rows) {
		if (row === LINE_SAME) {
			upTo(atWas, atNow);
			const [before, after] = [was[w]!, now[n]!];
			const marks = change(before, after);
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
