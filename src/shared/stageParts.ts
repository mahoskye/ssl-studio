// A part of a file's changes, put into the next commit or taken out of it: which lines that is, and what the text
// git holds becomes by it (ADR 0087). Two texts in, one out: no git and no file is touched here.

import { alignLines, LINE_CAME, LINE_SAME } from "./lineDiff";

/** Lines that differ: in the text before from `from` up to `fromEnd`, in the text after from `to` up to `toEnd`. From 1, the ends not among them. */
export type PartChange = { from: number; fromEnd: number; to: number; toEnd: number };

/** Lines someone chose, both ends among them, in the text before or the one after. */
export type ChosenLines = { first: number; last: number; side: "before" | "after" };

type Lines = { lines: string[]; ends: string[] };

/** A text as its lines and what ends each. The last line has no end: a text that ends in one has an empty line after it, as in the editor. */
function linesOf(text: string): Lines {
	const lines: string[] = [];
	const ends: string[] = [];
	let at = 0;
	for (const found of text.matchAll(/\r\n|\r|\n/g)) {
		lines.push(text.slice(at, found.index));
		ends.push(found[0]);
		at = found.index + found[0].length;
	}
	lines.push(text.slice(at));
	return { lines, ends };
}

/** Whether two texts have the same lines, however these end. */
export const sameLines = (a: string, b: string): boolean => a === b || a.replace(/\r\n?/g, "\n") === b.replace(/\r\n?/g, "\n");

/** The changes between two texts; null where so much differs that its lines cannot be told apart. */
export function partsBetween(before: string, after: string): PartChange[] | null {
	const found = alignLines(linesOf(before).lines, linesOf(after).lines);
	if (!found) return null;
	const out: PartChange[] = [];
	let open: PartChange | undefined;
	let from = 1;
	let to = 1;
	for (const how of found) {
		if (how === LINE_SAME) {
			open = undefined;
			from++;
			to++;
			continue;
		}
		if (!open) out.push((open = { from, fromEnd: from, to, toEnd: to }));
		if (how === LINE_CAME) open.toEnd = ++to;
		else open.fromEnd = ++from;
	}
	return out;
}

/**
 * Whether these are the changes between the two texts: each has lines that differ, and all of them made in the one give the
 * other. A diff editor goes on showing the changes of the texts before for a moment, and their line numbers mean other
 * lines in the new ones, or one that was just staged and is no change any more.
 */
export function fitTexts(changes: readonly PartChange[], before: string, after: string): boolean {
	const [old, now] = [linesOf(before).lines, linesOf(after).lines];
	const differs = ({ from, fromEnd, to, toEnd }: PartChange) => old.slice(from - 1, fromEnd - 1).join("\n") !== now.slice(to - 1, toEnd - 1).join("\n") || fromEnd - from !== toEnd - to;
	try {
		return changes.every(differs) && sameLines(withChanges(before, after, changes), after);
	} catch {
		return false;
	}
}

/** The changes the other way round: what takes the text after back to the one before. */
export const turned = (changes: readonly PartChange[]): PartChange[] => changes.map(({ from, fromEnd, to, toEnd }) => ({ from: to, fromEnd: toEnd, to: from, toEnd: fromEnd }));

/** A diff editor's change: an end of 0 stands for no lines on that side, and its start for the line they would come after. */
export function partChange(change: { originalStartLineNumber: number; originalEndLineNumber: number; modifiedStartLineNumber: number; modifiedEndLineNumber: number }): PartChange {
	const side = (start: number, end: number): [number, number] => (end === 0 ? [start + 1, start + 1] : [start, end + 1]);
	const [from, fromEnd] = side(change.originalStartLineNumber, change.originalEndLineNumber);
	const [to, toEnd] = side(change.modifiedStartLineNumber, change.modifiedEndLineNumber);
	return { from, fromEnd, to, toEnd };
}

/** The change a line is in or, where lines are only gone, stands beside. */
export const changeAt = (changes: readonly PartChange[], line: number, side: "before" | "after" = "after"): PartChange | undefined => changes.find((change) => touches(change, line, line, side));

function touches(change: PartChange, first: number, last: number, side: "before" | "after"): boolean {
	const [start, end] = side === "after" ? [change.to, change.toEnd] : [change.from, change.fromEnd];
	if (start < end) return first < end && last >= start;
	const beside = Math.max(1, start - 1);
	return first <= beside && last >= beside;
}

/**
 * What of the changes is in the lines chosen. Of a change that is only partly among them that part: where it has as
 * many lines on both sides each line goes with its own, elsewhere the chosen lines with all there was on the other side.
 */
export function chosenOf(changes: readonly PartChange[], { first, last, side }: ChosenLines): PartChange[] {
	if (side === "before") return turned(chosenOf(turned(changes), { first, last, side: "after" }));
	return changes.flatMap((change) => {
		if (!touches(change, first, last, "after")) return [];
		if (change.to === change.toEnd) return [change];
		const to = Math.max(first, change.to);
		const toEnd = Math.min(last + 1, change.toEnd);
		if (change.toEnd - change.to !== change.fromEnd - change.from) return [{ ...change, to, toEnd }];
		const by = change.from - change.to;
		return [{ from: to + by, fromEnd: toEnd + by, to, toEnd }];
	});
}

/**
 * The text before with those changes made in it and no other. Every line that is not in one keeps its own end; one
 * that comes in is ended as the text it comes into is, where that is one way throughout: a file with Windows line ends
 * whose text git keeps with plain ones would otherwise be left with some of each. `ends` is for a text before that has
 * no line end to go by.
 */
export function withChanges(before: string, after: string, changes: readonly PartChange[], ends?: string): string {
	if (!changes.length) return before;
	const old = linesOf(before);
	const now = linesOf(after);
	const kinds = new Set(old.ends);
	const usual = kinds.size === 1 ? old.ends[0] : kinds.size ? undefined : ends;
	const out: { line: string; end: string | undefined }[] = [];
	let at = 1;
	for (const { from, fromEnd, to, toEnd } of changes.toSorted((a, b) => a.from - b.from || a.to - b.to)) {
		if (from < at || fromEnd < from || toEnd < to || to < 1 || fromEnd > old.lines.length + 1 || toEnd > now.lines.length + 1) throw new Error("These lines are not in the file as it is.");
		for (; at < from; at++) out.push({ line: old.lines[at - 1]!, end: old.ends[at - 1] });
		for (let line = to; line < toEnd; line++) out.push({ line: now.lines[line - 1]!, end: usual ?? now.ends[line - 1] });
		at = fromEnd;
	}
	for (; at <= old.lines.length; at++) out.push({ line: old.lines[at - 1]!, end: old.ends[at - 1] });
	const any = usual ?? old.ends[0] ?? now.ends[0] ?? "\n";
	return out.map(({ line, end }, i) => (i < out.length - 1 ? line + (end ?? any) : line)).join("");
}
