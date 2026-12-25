// Pure Markdown list-line prefix parser and hanging-indent calculator for CodeMirror 6
// Live & Read modes. Computes exact visual indentation (`indentEm`) and marker column
// width (`hangEm`) so wrapped continuation lines align cleanly under the item's text start.

import { scanQuotePrefix } from "./codeTokens";

const RULE_RE = /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const TASK_RE = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)\[([ xX])\](?:([ \t]+)|(?=$))/;
const BULLET_RE = /^([ \t]*)([-*+])([ \t]+)/;
const ORDERED_RE = /^([ \t]*)(\d{1,9}[.)])([ \t]+)/;

export type ListLineInfo = {
	kind: "task" | "bullet" | "ordered";
	/** Character length of any leading blockquote prefix (`> `). */
	quoteLen: number;
	/** Character length of leading list indentation spaces/tabs after `quoteLen`. */
	wsLen: number;
	/** Start offset within the line of the list marker (`-`, `1.`). */
	markerFrom: number;
	/** End offset within the line of the marker + trailing space (and `[ ] ` for tasks). */
	markerTo: number;
	/** Raw marker text (e.g. `-`, `1.`, `10)`). */
	markerText: string;
	/** Offset within the line of `[` for task checkboxes. */
	bracketOffset?: number;
	/** Checked state for task checkboxes. */
	checked?: boolean;
	/** Visual nesting indent in `em` (2 spaces = 1.4em, tab = 2.8em). */
	indentEm: number;
	/** Visual width of the marker gutter in `em` (applied as hanging text-indent). */
	hangEm: number;
};

/** Counts visual indentation columns for leading list whitespace (space = 1, tab = 4). */
export function countIndentCols(ws: string): number {
	let cols = 0;
	for (let i = 0; i < ws.length; i++) {
		cols += ws[i] === "\t" ? 4 : 1;
	}
	return cols;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Parses a Markdown line into structured list geometry for hanging-indent alignment, or `null` if not a list item. */
export function parseListLine(text: string): ListLineInfo | null {
	const { offset: quoteLen } = scanQuotePrefix(text);
	const rest = text.slice(quoteLen);

	if (RULE_RE.test(rest)) return null;

	const taskMatch = TASK_RE.exec(rest);
	if (taskMatch) {
		const ws = taskMatch[1]!;
		const marker = taskMatch[2]!;
		const gap = taskMatch[3]!;
		const mark = taskMatch[4]!;
		const trail = taskMatch[5] ?? "";
		const wsLen = ws.length;
		const markerFrom = quoteLen + wsLen;
		const bracketOffset = markerFrom + marker.length + gap.length;
		const markerTo = bracketOffset + 3 + trail.length;
		const cols = countIndentCols(ws);
		return {
			kind: "task",
			quoteLen,
			wsLen,
			markerFrom,
			markerTo,
			markerText: marker,
			bracketOffset,
			checked: mark.toLowerCase() === "x",
			indentEm: round2(cols * 0.7),
			hangEm: 1.7,
		};
	}

	const bMatch = BULLET_RE.exec(rest);
	if (bMatch) {
		const ws = bMatch[1]!;
		const marker = bMatch[2]!;
		const gap = bMatch[3]!;
		const wsLen = ws.length;
		const markerFrom = quoteLen + wsLen;
		const markerTo = markerFrom + marker.length + gap.length;
		const cols = countIndentCols(ws);
		return {
			kind: "bullet",
			quoteLen,
			wsLen,
			markerFrom,
			markerTo,
			markerText: marker,
			indentEm: round2(cols * 0.7),
			hangEm: 1.5,
		};
	}

	const oMatch = ORDERED_RE.exec(rest);
	if (oMatch) {
		const ws = oMatch[1]!;
		const marker = oMatch[2]!;
		const gap = oMatch[3]!;
		const wsLen = ws.length;
		const markerFrom = quoteLen + wsLen;
		const markerTo = markerFrom + marker.length + gap.length;
		const cols = countIndentCols(ws);
		const hangEm = Math.max(1.75, round2(marker.length * 0.62 + 0.55));
		return {
			kind: "ordered",
			quoteLen,
			wsLen,
			markerFrom,
			markerTo,
			markerText: marker,
			indentEm: round2(cols * 0.7),
			hangEm,
		};
	}

	return null;
}

/**
 * Where the text of a line stands that goes on with a list item from a line above: written under the item, with spaces
 * before it. `above` gives the line so many lines further up, and undefined before the first. Null for any other line.
 */
export function continuesItem(text: string, above: (up: number) => string | undefined): { wsLen: number; leadCols: number; indentEm: number; hangEm: number } | null {
	const lead = /^[ \t]+/.exec(text)?.[0];
	if (!lead || lead.length === text.length || parseListLine(text)) return null;
	const leadCols = countIndentCols(lead);
	let blank = false;
	for (let up = 1; up <= 200; up++) {
		const line = above(up);
		if (line === undefined) return null;
		if (!line.trim()) {
			blank = true;
			continue;
		}
		const item = parseListLine(line);
		if (item) {
			if (item.quoteLen) return null;
			const starts = countIndentCols(line.slice(0, item.wsLen));
			// An item further out may be the one it goes on with. After an empty line, four more columns are code.
			if (leadCols <= starts) continue;
			if (blank && leadCols >= starts + item.markerText.length + 5) return null;
			return { wsLen: lead.length, leadCols, indentEm: item.indentEm, hangEm: item.hangEm };
		}
		if (!/^[ \t]/.test(line)) return null;
	}
	return null;
}
