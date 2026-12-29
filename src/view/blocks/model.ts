// The blocks view's tree, built from the language server's syntax tree (L1 in
// docs/LSP-REQUESTS.md). No SSL is parsed here (ADR 0003).
//
// Everything is line ranges, 1-based and inclusive. The tree covers the
// file exactly: every line belongs to one leaf, in order (ADR 0002).

export type NodeKind = "file" | "region" | "procedure" | "block" | "comment" | "text" | "blank" | "raw";
export type Node = {
	kind: NodeKind;
	start: number;
	end: number;
	name?: string;
	params?: string[];
	/** A block's opening statement, when the server gives it on one line (L1). */
	header?: Header;
	/** A statement's leading keyword, uppercase without its colon, as the server names it ("DECLARE", "INHERIT"). */
	keyword?: string;
	/** A comment the server says is the doc block of the procedure below it. */
	doc?: boolean;
	/** One of the comments a file begins with, when it is known to be the first of the first procedure's own, and not of the file's header (`settleHeader`). */
	head?: boolean;
	/** The head of a class file: `:CLASS`, with the `:INHERIT` and field `:DECLARE` lines under it. */
	classHead?: boolean;
	/** A container's closing line (`:ENDPROC;`, `:ENDIF;`, `/* endregion;`, etc.), kept in place. */
	closer?: boolean;
	children: Node[];
	/** Stable across edits that do not move the node: kind, name and start. */
	key: string;
	/** What the block's fold is remembered by (`nameFolds`): its place in the structure, not its line. Leaves have none. */
	fold?: string;
};

/** A one-line statement's place: 1-based line, Monaco columns (end exclusive), and its keyword. */
export type Header = { line: number; startColumn: number; endColumn: number; keyword: string };

const LEAVES = new Set<NodeKind>(["text", "blank", "raw"]);

/** Fills the lines no child covers with text and blank leaves. */
function fill(node: Node, lines: string[], closers?: WeakMap<Node, { start: number; end: number }>) {
	if (LEAVES.has(node.kind)) return;
	const filled: Node[] = [];
	const closer = closers?.get(node);
	// A container's own first line is its header; leaves start after it.
	let line = node.kind === "file" ? node.start : node.start + 1;
	const gap = (from: number, to: number) => {
		let i = from;
		while (i <= to) {
			const blank = !lines[i - 1]!.trim();
			const isCloser = Boolean(closer && i >= closer.start && i <= closer.end);
			let j = i;
			while (
				j + 1 <= to &&
				!lines[j]!.trim() === blank &&
				Boolean(closer && j + 1 >= closer.start && j + 1 <= closer.end) === isCloser
			)
				j++;
			const leaf: Node = { kind: blank ? "blank" : "text", start: i, end: j, children: [], key: `${blank ? "blank" : "text"}:${i}` };
			if (isCloser && !blank) leaf.closer = true;
			filled.push(leaf);
			i = j + 1;
		}
	};
	for (const child of node.children) {
		if (child.start > line) gap(line, child.start - 1);
		fill(child, lines, closers);
		filled.push(child);
		line = child.end + 1;
	}
	if (line <= node.end) gap(line, node.end);
	node.children = filled;
}

/** Each line's leaf, in order: the coverage property's witness. */
export function coveredLines(node: Node): number[] {
	if (LEAVES.has(node.kind)) return Array.from({ length: node.end - node.start + 1 }, (_, i) => node.start + i);
	return [...(node.kind === "file" ? [] : [node.start]), ...node.children.flatMap(coveredLines)];
}

/** The innermost node holding a line, with its ancestors. */
export function pathTo(node: Node, line: number): Node[] {
	for (const child of node.children) if (child.start <= line && line <= child.end) return [child, ...pathTo(child, line)];
	return [];
}

/** Siblings a node can swap with: skipping blank leaves and container closing lines. */
export function neighbour(parent: Node, node: Node, direction: -1 | 1): Node | undefined {
	const movable = parent.children.filter((c) => c.kind !== "blank" && !c.closer);
	const index = movable.indexOf(node);
	if (index < 0) return undefined;
	return movable[index + direction];
}

/** A run of whole lines, 1-based and inclusive. */
export type Span = { start: number; end: number };

/**
 * The lines a node is drawn in as one card: for a procedure, its doc block and the annotation between them
 * (`procedureGroups`), from the doc block's first line to the procedure's last. Any other node is its own lines.
 * A card is moved and wrapped whole, whichever of its parts is asked: taken apart, a doc block is left above
 * another procedure, or under its own.
 */
export function cardOf(parent: Node, node: Node): Span {
	const group = procedureGroups(parent.children).find((g) => g.includes(node));
	return group ? { start: group[0]!.start, end: group.at(-1)!.end } : { start: node.start, end: node.end };
}

/**
 * The line a drop on a node goes in at. A drop lands above what it is dropped on, and above the whole card when
 * that is part of one (`cardOf`): above the doc block, for a procedure that has one. Dropped on such a
 * procedure's header, text went in at the procedure's own first line, between it and its doc block; so did text
 * dropped on the blank line or the annotation that stands between the two. Whichever part of a card's head is
 * dropped on, nothing goes in between a doc block and its procedure.
 */
export function dropLine(parent: Node, node: Node): number {
	return cardOf(parent, node).start;
}

/** The cards in a node, each with all its parts. Blank lines and a container's closing line are none. */
const cardsIn = (parent: Node): Node[][] => procedureGroups(parent.children).filter((g) => g.length > 1 || (g[0]!.kind !== "blank" && !g[0]!.closer));
/** From the first line of some nodes in a row to the last. */
const spanOver = (nodes: readonly Node[]): Span => ({ start: nodes[0]!.start, end: nodes.at(-1)!.end });

/**
 * A move of a node's card past the card next to it: the two runs of lines to swap (`a` above `b`), and the line
 * the node's own first line is on once they are swapped. The neighbour is the next card, not the next node: a
 * procedure's doc block is not something to swap it with. Blank lines and container closing lines are stepped
 * over and stay where they are, as `neighbour` has it. Undefined when there is nothing that way to move past.
 */
export function cardMove(parent: Node, node: Node, direction: -1 | 1): { a: Span; b: Span; line: number } | undefined {
	const movable = cardsIn(parent);
	const index = movable.findIndex((g) => g.includes(node));
	const other = index < 0 ? undefined : movable[index + direction];
	if (!other) return undefined;
	const [own, there] = [spanOver(movable[index]!), spanOver(other)];
	// Moved up, the card starts where the other did; moved down, it ends where the other did.
	const start = direction < 0 ? there.start : there.end - (own.end - own.start);
	const line = start + (node.start - own.start);
	return direction < 0 ? { a: there, b: own, line } : { a: own, b: there, line };
}

/**
 * The text after swapping two sibling ranges, as one replacement of the span
 * from the first's start to the second's end (1-based lines, a before b).
 */
export function swapLines(lines: string[], a: { start: number; end: number }, b: { start: number; end: number }) {
	const first = lines.slice(a.start - 1, a.end);
	const between = lines.slice(a.end, b.start - 1);
	const second = lines.slice(b.start - 1, b.end);
	return { start: a.start, end: b.end, lines: [...second, ...between, ...first] };
}

/**
 * The lines an edit made in the blocks leaves to be formatted (ADR 0002: an edit, then a range format of what it
 * touched), in the text as it is after the edit. `text` is what was put at line `start`, in place of the lines
 * that were there or between two lines: those are its own lines. Null is a deletion of whole lines from `start`:
 * what it touched is where the text now joins, the line before and the line that moved up, as far as there are
 * such lines. `lineCount` is the text's after the edit.
 */
export function editedLines(start: number, text: string | null, lineCount: number): Span {
	const last = Math.max(1, lineCount);
	const within = (line: number) => Math.min(Math.max(1, line), last);
	if (text === null) return { start: within(start - 1), end: within(start) };
	// A line break that ends the text ends its last line: it does not begin another.
	const count = text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n").length;
	return { start: within(start), end: within(start + count - 1) };
}

/** An edit as Monaco has one: 1-based lines and columns, the end not included. */
export type RangeEdit = { range: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }; text: string | null };

/** A text's lines as they would be with edits made to it. The edits do not overlap; the lines given are not changed. */
export function linesWithEdits(lines: string[], edits: RangeEdit[]): string[] {
	const starts: number[] = [];
	let offset = 0;
	for (const line of lines) {
		starts.push(offset);
		offset += line.length + 1;
	}
	// A place before the text is its start and one past it its end, as the editor's model has it.
	const at = (line: number, column: number) => {
		if (line < 1) return 0;
		if (line > lines.length) return Math.max(0, offset - 1);
		return starts[line - 1]! + Math.min(Math.max(1, column) - 1, lines[line - 1]!.length);
	};
	let text = lines.join("\n");
	const placed = edits
		.map((edit) => ({ from: at(edit.range.startLineNumber, edit.range.startColumn), to: at(edit.range.endLineNumber, edit.range.endColumn), text: (edit.text ?? "").replace(/\r\n?/g, "\n") }))
		.sort((a, b) => b.from - a.from || b.to - a.to);
	for (const edit of placed) text = text.slice(0, edit.from) + edit.text + text.slice(edit.to);
	return text.split("\n");
}

/**
 * True when what a range format answered changes lines of the span it was asked for and no others: every line
 * above the span and every line below it stands as it did. The server formats whole statements, and a statement
 * it cannot find the end of (a bracket left open) reaches to the end of its procedure: asked for one line, it
 * answered for seven, and each of them was pushed in by a dozen spaces. `before` and `after` are the text's
 * lines without the answer and with it.
 */
export function formatStaysWithin(before: string[], after: string[], span: Span): boolean {
	const moved = after.length - before.length;
	// No more lines can go than the span has.
	if (span.end + moved < span.start - 1) return false;
	for (let i = 0; i < span.start - 1; i++) if (before[i] !== after[i]) return false;
	for (let i = span.end; i < before.length; i++) if (before[i] !== after[i + moved]) return false;
	return true;
}

/** The lines within a span that are code the server could not read (raw leaves), as spans in order. */
export function rawSpans(node: Node | null, within: Span): Span[] {
	if (!node || node.end < within.start || node.start > within.end) return [];
	if (node.kind === "raw") return [{ start: Math.max(node.start, within.start), end: Math.min(node.end, within.end) }];
	return node.children.flatMap((child) => rawSpans(child, within));
}

/** A span with others cut out of it: the runs of lines that are left, in order. */
export function cutOut(span: Span, holes: Span[]): Span[] {
	const runs: Span[] = [];
	let from = span.start;
	for (const hole of [...holes].sort((a, b) => a.start - b.start)) {
		if (hole.end < from || hole.start > span.end) continue;
		if (hole.start > from) runs.push({ start: from, end: hole.start - 1 });
		from = Math.max(from, hole.end + 1);
	}
	if (from <= span.end) runs.push({ start: from, end: span.end });
	return runs;
}

/**
 * Where a run of lines stands once the runs `a` and `b` are swapped (`swapLines`): one in `b` moves up to where
 * `a` began, one in `a` down to where `b` ended, one between the two by the difference of their lengths.
 */
export function spanAfterSwap(span: Span, a: Span, b: Span): Span {
	const inside = (outer: Span) => span.start >= outer.start && span.end <= outer.end;
	const by = inside(b) ? a.start - b.start : inside(a) ? b.end - a.end : span.start > a.end && span.end < b.start ? b.end - b.start - (a.end - a.start) : 0;
	return { start: span.start + by, end: span.end + by };
}

/**
 * The line that a line has become once a formatter's edits are made. An edit above it moves it by as many lines as that
 * is longer. In one that takes it in, it begins with the same character as before: a formatter moves the blanks between
 * them. The edits do not overlap, and are given for the text as `lines` has it.
 */
export function lineAfter(line: number, lines: readonly string[], edits: readonly RangeEdit[]): number {
	const breaks = (text: string) => text.split("\n").length - 1;
	const solid = (text: string) => text.replace(/\s+/g, "").length;
	let now = line;
	for (const { range, text } of edits) {
		const put = (text ?? "").replace(/\r\n?/g, "\n");
		if (range.startLineNumber > line || (range.startLineNumber === line && range.startColumn > 1)) continue;
		if (range.endLineNumber < line || (range.endLineNumber === line && range.endColumn === 1)) {
			now += breaks(put) - (range.endLineNumber - range.startLineNumber);
			continue;
		}
		const above = [(lines[range.startLineNumber - 1] ?? "").slice(range.startColumn - 1), ...lines.slice(range.startLineNumber, line - 1)];
		let left = range.startLineNumber === line ? 0 : solid(above.join(""));
		const at = [...put].findIndex((char) => char.trim() !== "" && left-- === 0);
		now += range.startLineNumber + breaks(at < 0 ? put : [...put].slice(0, at).join("")) - line;
	}
	return now;
}

/**
 * What was typed in place of a statement, at the depth the statement stood at. The edit box shows the statement
 * with its indentation, and one typed anew without it went into the text at the left edge, inside a block whose
 * other lines are a tab in. The range format that follows settles spacing, not depth, and a save did not either.
 * Typed with any indentation of its own, the text is taken as it is. Only white space at line starts is read.
 */
export function keepDepth(original: string, typed: string): string {
	const depth = /^[ \t]*/.exec(original)![0];
	const lines = typed.split("\n");
	const first = lines.find((line) => line.trim());
	if (!depth || first === undefined || /^[ \t]/.test(first)) return typed;
	return lines.map((line) => (line.trim() ? depth + line : line)).join("\n");
}

const leadingIndent = (line: string | undefined) => /^[ \t]*/.exec(line ?? "")![0];

/** First non-blank, non-closer line's indentation inside a container, preferring lines at or after `fromLine`, then before. */
function containerBodyIndent(lines: string[], parent: Node, fromLine: number): string | null {
	const candidates = parent.children.filter((c) => c.kind !== "blank" && !c.closer);
	const after = candidates.find((c) => c.start >= fromLine && lines[c.start - 1]?.trim());
	if (after) return leadingIndent(lines[after.start - 1]);
	for (let i = candidates.length - 1; i >= 0; i--) {
		const c = candidates[i]!;
		if (c.start < fromLine && lines[c.start - 1]?.trim()) return leadingIndent(lines[c.start - 1]);
	}
	return null;
}

/**
 * Indents a dropped or Palette-inserted template/snippet to match the depth of `targetLine` (1-based).
 * Uses only leading whitespace and the language server's syntax tree structure (ADR 0003: never parses SSL).
 * Strips any uniform common indentation from `text` first so snippets copied from indented blocks land cleanly.
 */
export function indentForDrop(lines: string[], targetLine: number, text: string, root?: Node | null, indentUnit = "\t"): string {
	const normalized = text.replace(/\r?\n/g, "\n");
	const textLines = normalized.split("\n");
	const nonBlank = textLines.filter((l) => l.trim().length > 0);
	if (!nonBlank.length) return normalized;

	let depth = "";
	if (targetLine >= 1 && targetLine <= lines.length) {
		const path = root ? pathTo(root, targetLine) : [];
		const leaf = path.at(-1);
		const parent = path.length >= 2 ? path.at(-2)! : root ?? null;
		const lineText = lines[targetLine - 1] ?? "";
		if (leaf?.closer && parent) {
			const sibling = containerBodyIndent(lines, parent, targetLine);
			if (sibling !== null) depth = sibling;
			else if (parent.kind === "procedure" || parent.kind === "block") depth = leadingIndent(lines[parent.start - 1]) + indentUnit;
			else if (parent.kind === "region") depth = leadingIndent(lines[parent.start - 1]);
		} else if (lineText.trim().length > 0) {
			depth = leadingIndent(lineText);
		} else if (parent) {
			const sibling = containerBodyIndent(lines, parent, targetLine);
			if (sibling !== null) depth = sibling;
			else if (parent.kind === "procedure" || parent.kind === "block") depth = leadingIndent(lines[parent.start - 1]) + indentUnit;
			else if (parent.kind === "region") depth = leadingIndent(lines[parent.start - 1]);
		}
	}

	// Dedent any common leading whitespace on non-blank lines so pre-indented snippets re-anchor cleanly.
	let common = leadingIndent(nonBlank[0]);
	for (const line of nonBlank.slice(1)) {
		const cur = leadingIndent(line);
		let i = 0;
		while (i < common.length && i < cur.length && common[i] === cur[i]) i++;
		common = common.slice(0, i);
		if (!common) break;
	}
	const stripped = common ? textLines.map((l) => (l.startsWith(common) ? l.slice(common.length) : l)) : textLines;
	if (!depth) return stripped.join("\n");
	return stripped.map((l) => (l.trim().length > 0 ? depth + l : "")).join("\n");
}

function parentOfNode(root: Node, target: Node): Node | null {
	for (const child of root.children) {
		if (child === target) return root;
		const found = parentOfNode(child, target);
		if (found) return found;
	}
	return null;
}

/**
 * 1-based line where a Palette click-to-insert should place new text in Blocks mode.
 * Never splits a procedure from its doc block/annotation card (`cardOf`), never inserts a block
 * inside a collapsed container, and inserts above container closers (`:ENDPROC;`, `:ENDIF;`, `/* endregion;`).
 * Returns `lineCount + 1` to append at end of file.
 */
export function insertionLineFor(root: Node | null, selected: Node | null, lineCount: number, isCollapsed?: (n: Node) => boolean): number {
	const count = Math.max(0, lineCount);
	if (!root || count === 0) return 1;
	if (!selected) return count + 1;
	if (selected.closer) return selected.start;
	const parent = parentOfNode(root, selected);
	const card = parent ? cardOf(parent, selected) : { start: selected.start, end: selected.end };
	if (selected.kind === "region" && !isCollapsed?.(selected)) {
		const closer = [...selected.children].reverse().find((c) => c.closer);
		if (closer) return closer.start;
	}
	if (selected.kind === "procedure") return card.end + 1;
	// An annotation or doc block attached to a procedure card inserts after the whole card, never splitting it.
	if (card.end > selected.end) return card.end + 1;
	return selected.end + 1;
}

/** The line behind the last one that says something, of some nodes in a row; `none` where there is no such node. */
const behindLast = (nodes: readonly Node[], none: number) => (nodes.findLast((n) => n.kind !== "blank" && !n.closer)?.end ?? none) + 1;

const hasProcedure = (n: Node): boolean => n.kind === "procedure" || n.children.some(hasProcedure);
const hasCode = (n: Node): boolean => !n.closer && (["text", "block", "raw"].includes(n.kind) || n.children.some(hasCode));

/**
 * Where a new procedure goes in, and its text with the empty lines that set it apart. A procedure within another is no
 * SSL, and one between two statements of the main code cuts that in two. So it stands behind the whole of what holds the
 * chosen line: behind that procedure's card, or behind the main code up to the next procedure. That is within the region
 * it is in, which a chosen region is itself. A region with statements in it and no procedure is a part of the main code.
 * With nothing chosen it is the last thing in the file, where a new region always goes.
 */
export function newProcedureAt(root: Node | null, chosen: Node | null, lines: readonly string[], body: string): { line: number; text: string } {
	let line = lines.findLastIndex((l) => l.trim() !== "") + 2;
	if (root && chosen) {
		const path = pathTo(root, chosen.start);
		const holds = (n: Node) => n.children.some(hasProcedure) || (n.kind === "region" && !hasCode(n));
		const depth = path.findIndex((n) => !holds(n));
		const inside = depth < 0 ? (path.at(-1) ?? root) : (path[depth - 1] ?? root);
		const at = depth < 0 || path[depth]!.closer ? undefined : path[depth];
		const groups = procedureGroups(inside.children);
		const from = groups.findIndex((g) => at !== undefined && g.includes(at));
		const next = groups.findIndex((g, i) => i > from && g.some(hasProcedure));
		if (from < 0) line = behindLast(inside.children, inside.start);
		else if (groups[from]!.at(-1)!.kind === "procedure") line = groups[from]!.at(-1)!.end + 1;
		else line = behindLast(groups.slice(from, next < 0 ? undefined : next).flat().filter((n) => !holds(n)), at!.end);
	}
	const goesOn = Boolean(lines[line - 1]?.trim()) && !(root && pathTo(root, line).at(-1)?.closer);
	return { line, text: `${lines[line - 2]?.trim() ? "\n" : ""}${body.replace(/\n*$/, "\n")}${goesOn ? "\n" : ""}` };
}

/**
 * Text put in as whole lines above `line`, where one past the last line is the end of the file. The end stays as it was:
 * a line end there is still the last of the file, and a file without one gets none. `start` is the text's first line.
 */
export function insertionAt(lines: readonly string[], line: number, text: string): { start: number; edit: RangeEdit } {
	const count = lines.length;
	const whole = text.replace(/\n?$/, "\n");
	const last = lines[count - 1] ?? "";
	// Behind the last line end there is no line, only the place where one would begin.
	if (line > count && last) return { start: count + 1, edit: { range: { startLineNumber: count, startColumn: last.length + 1, endLineNumber: count, endColumn: last.length + 1 }, text: `\n${whole.slice(0, -1)}` } };
	const start = Math.max(1, Math.min(line, count));
	return { start, edit: { range: { startLineNumber: start, startColumn: 1, endLineNumber: start, endColumn: 1 }, text: whole } };
}

/** The lines that go with a card that is deleted. The last one of a file takes the blank lines above it along: they stood between it and what is left. */
export function linesToDelete(lines: readonly string[], card: Span): Span {
	let start = card.start;
	if (!lines.slice(card.end).some((l) => l.trim())) while (start > 1 && !lines[start - 2]!.trim()) start--;
	return { start, end: card.end };
}

/** A line as a question about it shows it. */
export function shownLine(line: string, most = 60): string {
	const words = line.trim().replace(/\s+/g, " ");
	return words.length > most ? `${words.slice(0, most - 1).trimEnd()}…` : words;
}

/**
 * Why a name cannot be written as a region's name, or null when it can. "Wrap in a region" writes the name into
 * a comment (`/* region Name;`), and a comment in SSL runs to its first semicolon and ends there: a name with one
 * in it ended the comment early, and the rest of the name was left in the text as a statement. A name with a line
 * break in it broke the region's line in two. That one fact about a comment is all that is read here, the same
 * one a file dropped on code is refused by (`droppedFileNote`); what else a name may hold is not this view's to say.
 */
export function regionNameRefusal(name: string, action = "wrapped"): string | null {
	if (!name.trim()) return `Nothing was ${action}: a region's name cannot be blank.`;
	if (name.includes(";")) return `Nothing was ${action}: the name has “;” in it, which ends a comment in SSL.`;
	if (/[\r\n]/.test(name)) return `Nothing was ${action}: the name has a line break in it, and a region's name is one line.`;
	return null;
}

/** The most of the view's height the box a block is edited in grows to by what is typed in it. */
export const EDIT_BOX_SHARE = 0.6;

/**
 * How tall the box a block is edited in is to stand, in pixels. The box opened as tall as the block's lines and
 * stayed so: Enter in a one-line block scrolled the line just typed on out of sight, in a box one line tall. It
 * grows with its text, so that all of it shows, up to a share of the view's height (`EDIT_BOX_SHARE`); past that
 * it scrolls in itself, and the view keeps room for the blocks around it. It is never made smaller: not under the
 * height it opened with, which a long block's is, and not under one the user dragged it to.
 *
 * `now` is the box's height, `text` the height that shows all of its text, `view` the height of the view.
 */
export function editBoxHeight(now: number, text: number, view: number): number {
	return Math.max(now, Math.min(text, Math.floor(view * EDIT_BOX_SHARE)));
}

// --- From the server's syntax tree (L1, docs/LSP-REQUESTS.md) ------------------
//
// starlims-lsp's ssl/syntaxTree, shape version 1 (its catalog entry
// feature.syntax_tree). Kinds a later server adds degrade to a plain block or
// chip rather than breaking the view.

export type Position = { line: number; character: number };
type RangeIn = { start: Position; end: Position };
export type SyntaxNodeIn = { kind: string; range: RangeIn; keyword?: string; name?: string; headerRange?: RangeIn; closerRange?: RangeIn; children?: SyntaxNodeIn[] };

function viewKind(kind: string, hasChildren: boolean): NodeKind {
	const k = kind.toLowerCase().replace(/[^a-z]/g, "");
	if (k === "region" || k === "commentregion") return "region";
	if (k === "procedure") return "procedure";
	if (k.includes("banner") || k.includes("docblock") || k === "comment") return "comment";
	if (k === "blank" || k.includes("blankline")) return "blank";
	if (k === "error" || k.includes("unparsed") || k === "raw") return "raw";
	// Statements are chips even when the server details their parts.
	if (k === "statement" || k === "parameters" || k === "default" || k === "declare" || k === "parameter") return "text";
	return hasChildren ? "block" : "text";
}

const lastLine = (r: { start: Position; end: Position }) => (r.end.character === 0 && r.end.line > r.start.line ? r.end.line - 1 : r.end.line);

/**
 * The blocks tree from a syntax tree; gaps the tree leaves are filled, so coverage still holds. `heads` is what is
 * remembered of this file's cards from one reading to the next (`settleHeader`).
 */
export function treeFromSyntax(lines: string[], nodes: SyntaxNodeIn[], paramsOf?: (procedure: string) => string[] | undefined, heads?: CardHeads): Node {
	const count = lines.length;
	const root: Node = { kind: "file", start: 1, end: count, children: [], key: "file" };
	const statementRanges = new WeakMap<Node, RangeIn>();
	const closers = new WeakMap<Node, { start: number; end: number }>();
	const convert = (n: SyntaxNodeIn, parent: Node) => {
		// `if` and `try` hold only branches, and the first one opens on the block's
		// own first line: its body is the block's body, the later arms nest inside.
		if ((n.kind === "if" || n.kind === "try") && n.children?.[0]?.kind === "branch" && n.children[0].range.start.line === n.range.start.line) {
			const [first, ...rest] = n.children;
			n = { ...n, keyword: first!.keyword, headerRange: first!.headerRange, children: [...(first!.children ?? []), ...rest] };
		}
		let start = n.range.start.line + 1;
		const end = Math.min(count, lastLine(n.range) + 1);
		if (start < 1 || end < start || start < parent.start || end > parent.end) return;
		// A container's first line is its header; a child must start after it.
		if (parent.kind !== "file" && start <= parent.start) return;
		const children = n.children ?? [];
		const kind = viewKind(n.kind, children.length > 0);
		const previous = parent.children.at(-1);
		if (previous && start <= previous.end) {
			if (kind === "raw" && end > previous.end) start = previous.end + 1;
			else return;
		}
		const params = kind === "procedure" ? paramsOf?.(n.name ?? "") : undefined;
		const node: Node = { kind, start, end, name: n.name, params, children: [], key: `${kind}:${n.name ?? ""}:${start}` };
		if (kind === "text" && n.keyword) {
			node.keyword = n.keyword.toUpperCase();
			statementRanges.set(node, n.range);
		}
		if (kind === "comment" && n.kind.toLowerCase() === "docblock") node.doc = true;
		const h = n.headerRange;
		if (kind === "block" && h && n.keyword && h.start.line === h.end.line && h.start.line + 1 === start)
			node.header = { line: start, startColumn: h.start.character + 1, endColumn: h.end.character + 1, keyword: n.keyword };
		if (!LEAVES.has(kind) && kind !== "comment" && n.closerRange) {
			const cStart = n.closerRange.start.line + 1;
			const cEnd = Math.min(count, lastLine(n.closerRange) + 1);
			if (cStart > start && cEnd >= cStart && cEnd <= end) closers.set(node, { start: cStart, end: cEnd });
		}
		parent.children.push(node);
		if (!LEAVES.has(kind) && kind !== "comment") for (const c of children) convert(c, node);
	};
	for (const n of nodes) convert(n, root);
	groupClassHead(root, statementRanges);
	fill(root, lines, closers);
	settleHeader(root, lines, heads);
	nameFolds(root);
	return root;
}

/** The procedures of a script that were seen with comments on them, by how such a card begins, and how many lines under the first one the doc block does. */
export type CardHeads = Map<string, number>;

/**
 * Whose the comments are that a file begins with. With an empty line under them they are its header, all of them: the
 * server says so of one, and calls the last of several the doc block of the first procedure. Without one the text does
 * not say it, and the upper ones are taken for the header (`procedureGroups`). But a procedure that was seen with its
 * comments elsewhere in the script has them here too, when it was moved up or what stood above it is gone. Without that a
 * step up to the first line and a step down again left its first comment behind, on its neighbour.
 */
function settleHeader(root: Node, lines: string[], heads: CardHeads = new Map()) {
	const headOf = (card: Node[]) => {
		const [top, procedure] = [card[0]!, card.at(-1)!];
		return [procedure.name, procedure.start - top.start, ...lines.slice(top.start - 1, top.end).map((line) => line.trim())].join("\n");
	};
	const first = root.children.slice(0, root.children.findIndex((n) => n.kind !== "comment" && n.kind !== "blank") + 1);
	const own = first.at(-1)?.kind === "procedure" ? first.findIndex((n, i) => n.kind === "comment" && heads.has(headOf(first.slice(i)))) : -1;
	if (own >= 0) {
		const doc = first[own]!.start + heads.get(headOf(first.slice(own)))!;
		first[own]!.head = true;
		for (const n of first) if (n.start === doc) n.doc = true;
	} else {
		const under = first.findIndex((n) => n.kind !== "comment");
		if (under > 1 && first[under]!.kind === "blank") first[under - 1]!.doc = false;
	}
	const walk = (parent: Node) => {
		for (const card of procedureGroups(parent.children)) {
			if (card[0]!.kind === "region") walk(card[0]!);
			else if (card.length > 1) heads.set(headOf(card), card.find((n) => n.doc)!.start - card[0]!.start);
		}
	};
	walk(root);
}

/** What may sit under `:CLASS` in a class's head. */
const CLASS_HEAD = new Set(["INHERIT", "DECLARE"]);

/**
 * A class file opens with `:CLASS Name;`, then perhaps `:INHERIT` and the
 * `:DECLARE`s of its fields. The server gives each as a statement with its
 * keyword; here they become one block, headed by the `:CLASS` line, so that a
 * class reads as a class. Nothing is read from the text: the grouping is by
 * the server's own keywords, and blank lines between them go along.
 */
function groupClassHead(root: Node, ranges: WeakMap<Node, RangeIn>) {
	const at = root.children.findIndex((c) => c.kind === "text" && c.keyword === "CLASS" && c.start === c.end);
	if (at < 0) return;
	const head = root.children[at]!;
	let last = at;
	for (let i = at + 1; i < root.children.length; i++) {
		const c = root.children[i]!;
		if (c.kind === "blank") continue;
		if (c.kind !== "text" || !c.keyword || !CLASS_HEAD.has(c.keyword)) break;
		last = i;
	}
	const inside = root.children.slice(at + 1, last + 1);
	const range = ranges.get(head);
	const node: Node = { kind: "block", start: head.start, end: inside.at(-1)?.end ?? head.end, classHead: true, children: inside, key: `class:${head.start}` };
	if (range && range.start.line === range.end.line) node.header = { line: head.start, startColumn: range.start.character + 1, endColumn: range.end.character + 1, keyword: "CLASS" };
	root.children.splice(at, last - at + 1, node);
}

/**
 * What a view draws as one card: a procedure with the doc block the server
 * says is its own, and whatever sits between the two (a visibility
 * annotation, blank lines). Comments that stand on the doc block without an
 * empty line between belong to it: the server names only the last of them.
 * Such a stack that begins in the first line is the file's header, and the
 * procedure has its doc block alone, unless it is known to be the procedure's
 * (`settleHeader`). Every other node is a group of one. The tree is not changed:
 * each line still belongs to the node it did.
 */
export function procedureGroups(children: Node[]): Node[][] {
	const groups: Node[][] = [];
	for (let i = 0; i < children.length; i++) {
		const child = children[i]!;
		if (child.head) {
			const at = children.findIndex((n) => n.kind === "procedure");
			groups.push(children.slice(i, at + 1));
			i = at;
			continue;
		}
		if (child.kind === "comment" && child.doc) {
			let j = i + 1;
			// Between a doc block and its procedure: blank lines, and comments of one line (the annotation).
			while (j < children.length && (children[j]!.kind === "blank" || (children[j]!.kind === "comment" && !children[j]!.doc && children[j]!.start === children[j]!.end))) j++;
			if (children[j]?.kind === "procedure") {
				let top = i;
				while (top > 0 && children[top - 1]!.kind === "comment" && children[top - 1]!.end === children[top]!.start - 1) top--;
				if (children[top]!.start === 1) top = i;
				groups.splice(groups.length - (i - top));
				groups.push(children.slice(top, j + 1));
				i = j;
				continue;
			}
		}
		groups.push([child]);
	}
	return groups;
}

/** The last line of the file's header: of the comments the file begins with, one on the other, that are no procedure's own. 0 without one. */
function headerEnd(root: Node): number {
	let end = 0;
	for (const [node, ...more] of procedureGroups(root.children)) {
		if (more.length || node!.kind !== "comment" || node!.start !== end + 1) break;
		end = node!.end;
	}
	return end;
}

/** What a node is in, and the procedure whose card it is drawn on when it is not that procedure itself. */
export type NodePlace = { parent: Node; group: Node[]; owner: Node | null };

/**
 * The place of every node of a tree, found in one walk. The view asks for places for each row it draws: looked up
 * by a walk of its own each time, a script of 6,000 lines held the window for minutes.
 */
export function nodePlaces(root: Node): Map<Node, NodePlace> {
	const places = new Map<Node, NodePlace>();
	const walk = (parent: Node) => {
		for (const group of procedureGroups(parent.children)) {
			const last = group.at(-1)!;
			for (const child of group) {
				places.set(child, { parent, group, owner: child !== last && last.kind === "procedure" ? last : null });
				walk(child);
			}
		}
	};
	walk(root);
	return places;
}

/**
 * Gives every block that can be folded the name its fold is remembered by. The name is the block's place in the
 * structure, never the line it starts on: remembered by line, a fold sat on whichever block had come to start
 * there once a line was added or removed above, and the block that had been folded sprang open.
 *
 * - A procedure is known by its name, wherever in the file it is: moved, or wrapped in a region, it stays folded.
 * - A doc block is known by the procedure it is drawn with.
 * - Anything else (a region, a control-flow block, a comment, a class's head) is known by what it is, under what
 *   it is in: `procedure:Run/block:IF#2` is the second `:IF` block directly in Run.
 *
 * All of it is the language server's own: names, kinds, keywords, and the order of a node's children. What it
 * cannot tell apart, this cannot either. A procedure or a region that is renamed is a new one: its fold, and the
 * folds in it, are not carried over, and it shows unfolded. And when a block is added or removed before another
 * of its kind under the same parent, the folds of the later ones of that kind there move on by one. Nothing else
 * moves a fold, and a name whose block is gone is kept: the block is folded again if it comes back (an undo).
 */
function nameFolds(root: Node) {
	const taken = new Set<string>();
	// One name, one block: a name that is taken (the second `:IF` of its parent, a second procedure of one name) is counted on.
	const unique = (name: string) => {
		let key = name;
		for (let n = 2; taken.has(key); n++) key = `${name}#${n}`;
		taken.add(key);
		return key;
	};
	const label = (node: Node) => {
		if (node.kind === "region") return `region:${node.name ?? ""}`;
		if (node.kind === "block") return node.classHead ? "class" : `block:${node.header?.keyword.toUpperCase() ?? ""}`;
		return node.kind;
	};
	const walk = (parent: Node, path: string) => {
		for (const group of procedureGroups(parent.children)) {
			const procedure = group.length > 1 ? group.at(-1)! : group[0]!.kind === "procedure" ? group[0]! : undefined;
			if (procedure) procedure.fold = unique(`procedure:${procedure.name ?? ""}`);
			for (const child of group) {
				if (LEAVES.has(child.kind)) continue;
				if (child !== procedure) child.fold = unique(procedure && child.doc ? `doc:${procedure.fold}` : `${path}${label(child)}`);
				walk(child, `${child.fold}/`);
			}
		}
	};
	walk(root, "");
}

/** A file longer than this opens as an outline. */
const OUTLINE_OVER_LINES = 300;

/** The folds a file is first shown with: its banner folded, and a long file as an outline, every procedure and comment in it folded. */
export function openingFolds(root: Node, lineCount: number): string[] {
	// A set: in a long file the banner is one of the comments too.
	const folds = new Set<string>();
	const banner = root.children.find((c) => c.kind === "comment" && c.start === 1);
	if (banner?.fold) folds.add(banner.fold);
	if (lineCount > OUTLINE_OVER_LINES) {
		const walk = (n: Node) => n.children.forEach((c) => (c.kind === "procedure" || c.kind === "comment" ? c.fold && folds.add(c.fold) : walk(c)));
		walk(root);
	}
	return [...folds];
}

/**
 * Which blocks are folded, by file, for as long as the app runs: each file's folded blocks by fold name
 * (`nameFolds`), and whether the file's opening folds have been set. It is the view's own and no part of the
 * text (ADR 0002), and it is kept apart from the view, which is made anew each time its tab or the Blocks mode
 * is switched to.
 */
export type FoldMemory = Map<string, { folded: Set<string>; opened: boolean }>;

/** A file's folded blocks, by fold name. */
export function foldsOf(memory: FoldMemory, path: string): Set<string> {
	let file = memory.get(path);
	if (!file) memory.set(path, (file = { folded: new Set(), opened: false }));
	return file.folded;
}

/**
 * Sets the folds a file opens with (`openingFolds`), the first time its blocks are read and never again: true
 * when they were set now. Each new view set them anew, so a banner the user had unfolded was folded again on the
 * way back from Text or from another tab, and in a long file every procedure was. After the first time a file is
 * as the user left it.
 */
export function openFolds(memory: FoldMemory, path: string, root: Node, lineCount: number): boolean {
	const folded = foldsOf(memory, path);
	const file = memory.get(path)!;
	if (file.opened) return false;
	file.opened = true;
	for (const fold of openingFolds(root, lineCount)) folded.add(fold);
	return true;
}

/**
 * Why the blocks cannot be changed just now. The tree says which lines a block is, and it is only trusted for the
 * text it was read from: with the language server starting or stopped there is no such tree, and just after an
 * edit it is still being read.
 */
export type Stale = "starting" | "stopped" | "silent" | "reading";

/**
 * The reason, from the language server's state: with the server running and answering, the tree is merely behind
 * the text. One that runs and does not answer (`answering` false) will not catch up "in a moment".
 */
export function staleReason(lspState: string, answering = true): Stale {
	if (lspState === "running") return answering ? "reading" : "silent";
	return lspState === "starting" || lspState === "restarting" ? "starting" : "stopped";
}

/**
 * What is said when a change is not made because of it: for a move, a delete, a wrap or a drop, that nothing was
 * changed; for an inline edit, that it is kept open with what was typed. Said, because a click or a key that did
 * nothing read as a broken view, and an edit closed without being made was text lost without a word.
 */
export function staleNotice(reason: Stale, what: "change" | "edit"): string {
	if (what === "edit") {
		if (reason === "starting") return "The language server is still starting, so the edit is not made yet. It is kept open: confirm it again in a moment, or press Escape to drop it.";
		if (reason === "stopped") return "The language server is not running, so the edit is not made yet. It is kept open: restart the server from the status bar and confirm it again, or press Escape to drop it.";
		if (reason === "silent") return "The language server is not answering, so the edit is not made yet. It is kept open: restart the server from the status bar and confirm it again, or press Escape to drop it.";
		return "The blocks are still being read from the text, so the edit is not made yet. It is kept open: confirm it again in a moment, or press Escape to drop it.";
	}
	if (reason === "starting") return "The language server is still starting, and blocks cannot be changed until it is running. Nothing was changed.";
	if (reason === "stopped") return "The language server is not running, and blocks cannot be changed without it. Nothing was changed: restart it from the status bar, or switch to Text.";
	if (reason === "silent") return "The language server is not answering, and blocks cannot be changed without it. Nothing was changed: restart it from the status bar, or switch to Text.";
	return "The blocks are still being read from the text. Nothing was changed: try again in a moment.";
}

/**
 * A header statement split around what follows its keyword, the part a block
 * edits as a field: `:IF ` · `a > b` · `;`. The server's range ends at the
 * statement's own `;`, so one inside a string stays in the condition. Null
 * when nothing follows the keyword (`:ELSE;`, `:BEGINCASE;`).
 */
export function splitHeader(text: string, keyword: string): { before: string; condition: string; after: string } | null {
	const open = new RegExp(`^:${keyword.replace(/[^A-Za-z]/g, "")}(?![A-Za-z0-9_])\\s*`, "i").exec(text);
	if (!open || !text.endsWith(";")) return null;
	const condition = text.slice(open[0].length, -1).trimEnd();
	if (!condition || /[\r\n]/.test(condition)) return null;
	return { before: open[0], condition, after: text.slice(open[0].length + condition.length) };
}

// --- Script & Procedure Card Workbench helpers ---------------------------------
// Plain-text comment metadata summaries, display dedenting, LSP call graph projection,
// and atomic card relocation (zero SSL parsing, ADR 0002 & ADR 0003).

export type BannerModification = { summary: string; author?: string; date?: string };
export type BannerSummary = {
	title?: string;
	description: string;
	parameters?: string;
	returns?: string;
	author?: string;
	date?: string;
	modifications: BannerModification[];
	structured: boolean;
};

const isRuleLine = (s: string) => /^[/*=_-\s;]+$/.test(s);
const cleanCommentLine = (line: string) =>
	line
		.replace(/^\s*\/\*+/, "")
		.replace(/\*+\/\s*;?\s*$/, "")
		.replace(/;\s*$/, "")
		.replace(/^\s*\*\s?/, "");

/**
 * Extracts structured prose fields from a file banner comment already identified by the
 * language server (`node.kind === "comment" && node.start === 1`). Supports standard
 * Designer banners (Program Decision 0005), SSL Data Source banners, and freeform headers.
 */
export function parseBannerSummary(text: string): BannerSummary {
	const rawLines = text.replace(/\r\n/g, "\n").split("\n");
	const cleaned = rawLines.map((l) => cleanCommentLine(l));
	const summary: BannerSummary = { description: "", modifications: [], structured: false };

	let section: "description" | "parameters" | "returns" | "author" | "date" | "mod" | null = null;
	let currentMod: BannerModification | null = null;
	const descLines: string[] = [];
	const paramLines: string[] = [];
	const retLines: string[] = [];
	const fallbackLines: string[] = [];

	const pushValue = (target: string[], val: string) => {
		const v = val.trim();
		if (v && v !== "-") target.push(v);
	};

	for (const raw of cleaned) {
		const trimmed = raw.trim();
		if (!trimmed || isRuleLine(trimmed)) continue;

		// Data Source banner fields: DATA SOURCE:, PURPOSE:, PARAMS:, RETURNS:, MODIFIED:
		const dsMatch = /^(DATA\s+SOURCE|PURPOSE|PARAMS|RETURNS|MODIFIED)\s*:\s*(.*)$/i.exec(trimmed);
		// Standard Designer banner fields: Description.. :, Parameters... :, Returns...... :, Author....... :, Date......... :, Modification. :
		const stdMatch = /^(Description|Parameters|Returns|Author|Date|Modification)[\s.]*:\s*(.*)$/i.exec(trimmed);
		const match = dsMatch ?? stdMatch;

		if (match) {
			summary.structured = true;
			const key = match[1]!.toLowerCase().replace(/\s+/g, " ");
			const val = match[2]!.trim();
			if (key === "data source") {
				summary.title = val || undefined;
				section = null;
			} else if (key === "description" || key === "purpose") {
				section = "description";
				pushValue(descLines, val);
			} else if (key === "parameters" || key === "params") {
				section = "parameters";
				pushValue(paramLines, val);
			} else if (key === "returns") {
				section = "returns";
				pushValue(retLines, val);
			} else if (key === "modification" || key === "modified") {
				currentMod = { summary: val === "-" ? "" : val };
				if (currentMod.summary) summary.modifications.push(currentMod);
				section = "mod";
			} else if (key === "author") {
				if (currentMod) currentMod.author = val || undefined;
				else summary.author = val || undefined;
				section = "author";
			} else if (key === "date") {
				if (currentMod) currentMod.date = val || undefined;
				else summary.date = val || undefined;
				section = "date";
			}
			continue;
		}

		// Continuation line for the current structured field, or plain fallback prose.
		if (section === "description") pushValue(descLines, trimmed);
		else if (section === "parameters") pushValue(paramLines, trimmed);
		else if (section === "returns") pushValue(retLines, trimmed);
		else if (section === "mod" && currentMod) {
			currentMod.summary = currentMod.summary ? `${currentMod.summary} ${trimmed}` : trimmed;
			if (!summary.modifications.includes(currentMod) && currentMod.summary) summary.modifications.push(currentMod);
		} else {
			fallbackLines.push(trimmed);
		}
	}

	summary.description = descLines.join(" ") || (!summary.structured ? fallbackLines.slice(0, 3).join(" ") : "");
	if (paramLines.length) summary.parameters = paramLines.join("; ");
	if (retLines.length) summary.returns = retLines.join(" ");
	return summary;
}

export type DocParamInfo = { name: string; description: string };
export type DocBlockSummary = {
	description: string;
	params: DocParamInfo[];
	returns?: string;
	structured: boolean;
};

/**
 * Extracts Description, Parameters, and Returns prose from a procedure doc block comment
 * already identified by the language server (`node.doc === true`).
 */
export function parseDocBlockSummary(text: string): DocBlockSummary {
	const cleaned = text.replace(/\r\n/g, "\n").split("\n").map(cleanCommentLine);
	const out: DocBlockSummary = { description: "", params: [], structured: false };
	let section: "procedure" | "description" | "parameters" | "returns" | null = null;
	const descLines: string[] = [];
	const retLines: string[] = [];
	const fallbackLines: string[] = [];

	for (const raw of cleaned) {
		const trimmed = raw.trim();
		if (!trimmed || isRuleLine(trimmed)) continue;

		const field = /^(Procedure|Description|Parameters|Returns)\s*:\s*(.*)$/i.exec(trimmed);
		if (field) {
			out.structured = true;
			const key = field[1]!.toLowerCase();
			const val = field[2]!.trim();
			if (key === "procedure") {
				section = "procedure";
			} else if (key === "description") {
				section = "description";
				if (val && val !== "-") descLines.push(val);
			} else if (key === "parameters") {
				section = "parameters";
				if (val && val !== "-" && !/^none$/i.test(val)) {
					const pm = /^([A-Za-z_][A-Za-z0-9_]*)\s*[-–—:]\s*(.*)$/.exec(val);
					if (pm) out.params.push({ name: pm[1]!, description: pm[2]!.trim() });
				}
			} else if (key === "returns") {
				section = "returns";
				if (val && val !== "-" && !/^nothing$/i.test(val)) retLines.push(val);
			}
			continue;
		}

		if (section === "description") {
			descLines.push(trimmed);
		} else if (section === "returns") {
			retLines.push(trimmed);
		} else if (section === "parameters") {
			const pm = /^([A-Za-z_][A-Za-z0-9_]*)\s*[-–—:]\s*(.*)$/.exec(trimmed);
			if (pm) {
				out.params.push({ name: pm[1]!, description: pm[2]!.trim() });
			} else if (out.params.length) {
				const last = out.params.at(-1)!;
				last.description = last.description ? `${last.description} ${trimmed}` : trimmed;
			}
		} else if (section !== "procedure") {
			fallbackLines.push(trimmed);
		}
	}

	out.description = descLines.join(" ") || (!out.structured ? fallbackLines.join(" ") : "");
	if (retLines.length) out.returns = retLines.join(" ");
	return out;
}

/** Reads a 1-line visibility annotation comment attached to a procedure card (`/*@private;`, `/* @visibility public;`). */
export function parseVisibilityAnnotation(text: string): "private" | "protected" | "public" | null {
	const match = /@(?:visibility\s+)?(private|protected|public)\b/i.exec(text);
	return match ? (match[1]!.toLowerCase() as "private" | "protected" | "public") : null;
}

export type ClassSummary = { name: string; inherits?: string; fields: string[] };

/** Reads class name, parent class, and declared fields from the LSP-grouped `classHead` block. */
export function parseClassSummary(lines: string[], classNode: Node): ClassSummary {
	const first = lines[classNode.start - 1]?.trim() ?? "";
	const name = splitHeader(first, "CLASS")?.condition ?? first;
	let inherits: string | undefined;
	const fields: string[] = [];
	for (const child of classNode.children) {
		if (child.kind !== "text") continue;
		const text = lines.slice(child.start - 1, child.end).join(" ").trim();
		if (child.keyword === "INHERIT") {
			inherits = splitHeader(text, "INHERIT")?.condition ?? text;
		} else if (child.keyword === "DECLARE") {
			const list = splitHeader(text, "DECLARE")?.condition;
			if (list) {
				for (const item of list.split(",")) {
					const clean = item.trim();
					if (clean) fields.push(clean);
				}
			}
		}
	}
	return { name, inherits, fields };
}

/** Computes the minimum common leading whitespace across non-blank lines in `span` (1-based inclusive). */
export function baseIndentOf(lines: string[], span: Span): string {
	let common: string | null = null;
	for (let i = Math.max(1, span.start); i <= Math.min(lines.length, span.end); i++) {
		const line = lines[i - 1] ?? "";
		if (!line.trim()) continue;
		const ind = leadingIndent(line);
		if (common === null) {
			common = ind;
		} else {
			let k = 0;
			while (k < common.length && k < ind.length && common[k] === ind[k]) k++;
			common = common.slice(0, k);
		}
		if (common === "") break;
	}
	return common ?? "";
}

/** Strips `baseIndent` (or common leading indentation) from each line for single-indented display in code frames. */
export function dedentForDisplay(text: string, baseIndent?: string): string {
	const rawLines = text.replace(/\r\n/g, "\n").split("\n");
	let prefix = baseIndent;
	if (prefix === undefined) {
		const nonBlank = rawLines.filter((l) => l.trim().length > 0);
		if (!nonBlank.length) return rawLines.join("\n");
		prefix = leadingIndent(nonBlank[0]);
		for (const l of nonBlank.slice(1)) {
			const ind = leadingIndent(l);
			let k = 0;
			while (k < prefix.length && k < ind.length && prefix[k] === ind[k]) k++;
			prefix = prefix.slice(0, k);
			if (!prefix) break;
		}
	}
	if (!prefix) return rawLines.join("\n");
	return rawLines.map((l) => (l.startsWith(prefix!) ? l.slice(prefix!.length) : l)).join("\n");
}

export type RelocatedCard = {
	/** Minimal 1-based inclusive span of lines to replace in the document. */
	start: number;
	end: number;
	/** Replacement lines for `start..end`. */
	lines: string[];
	/** New 1-based start line of the moved card after replacement. */
	newStart: number;
	/** Maps any raw/unparsed span inside `start..end` to its post-move 1-based lines. */
	mapSpan: (span: Span) => Span;
};

/**
 * Moves a whole card (`card.start..card.end`, 1-based inclusive) to just before `targetLine`
 * (1-based, or `lines.length + 1` to append at EOF) as a single contiguous replacement.
 * Absorbs a duplicate adjacent blank line where the card leaves and ensures clean single blank-line
 * separation where it lands. Returns null when the move is a no-op.
 */
export function relocateCard(lines: string[], card: Span, targetLine: number): RelocatedCard | null {
	const count = lines.length;
	if (card.start < 1 || card.end > count || card.start > card.end) return null;
	// Behind the last line end there is no line: a card that goes to the end goes before it, and it stays the file's last.
	const target = Math.max(1, Math.min(targetLine, lines[count - 1] ? count + 1 : count));
	if (target >= card.start && target <= card.end + 1) return null;

	const cardBody = lines.slice(card.start - 1, card.end);
	const movingDown = target > card.end + 1;

	// Absorb at most one blank separator line left redundant when removing `card`.
	let cutStart = card.start;
	let cutEnd = card.end;
	const hasBlankBefore = card.start > 1 && lines[card.start - 2]!.trim() === "";
	const hasBlankAfter = card.end < count && lines[card.end]!.trim() === "";
	if (hasBlankAfter && (card.start === 1 || hasBlankBefore) && (!movingDown || card.end + 1 < target)) {
		cutEnd = card.end + 1;
	} else if (hasBlankBefore && card.end === count && (movingDown || card.start - 1 > target)) {
		cutStart = card.start - 1;
	}

	if (movingDown) {
		const start = cutStart;
		const end = target - 1;
		const between = lines.slice(cutEnd, target - 1);
		if (!between.some((l) => l.trim() !== "")) return null;
		const needLeadBlank = between.length > 0 && between.at(-1)!.trim() !== "";
		const needTrailBlank = target <= count && lines[target - 1]!.trim() !== "";
		const out = [...between, ...(needLeadBlank ? [""] : []), ...cardBody, ...(needTrailBlank ? [""] : [])];
		const newStart = start + between.length + (needLeadBlank ? 1 : 0);
		const cardDelta = newStart - card.start;
		const betweenDelta = start - (cutEnd + 1);
		return {
			start,
			end,
			lines: out,
			newStart,
			mapSpan: (s) => {
				if (s.start >= card.start && s.end <= card.end) return { start: s.start + cardDelta, end: s.end + cardDelta };
				if (s.start > cutEnd && s.end < target) return { start: s.start + betweenDelta, end: s.end + betweenDelta };
				return s;
			},
		};
	}

	// Moving up: target < card.start
	const start = target;
	const end = cutEnd;
	const between = lines.slice(target - 1, cutStart - 1);
	if (!between.some((l) => l.trim() !== "")) return null;
	const needLeadBlank = target > 1 && lines[target - 2]!.trim() !== "";
	const needTrailBlank = between.length > 0 && between[0]!.trim() !== "";
	const out = [...(needLeadBlank ? [""] : []), ...cardBody, ...(needTrailBlank ? [""] : []), ...between];
	const newStart = start + (needLeadBlank ? 1 : 0);
	const cardDelta = newStart - card.start;
	const betweenDelta = newStart + cardBody.length + (needTrailBlank ? 1 : 0) - target;
	return {
		start,
		end,
		lines: out,
		newStart,
		mapSpan: (s) => {
			if (s.start >= card.start && s.end <= card.end) return { start: s.start + cardDelta, end: s.end + cardDelta };
			if (s.start >= target && s.end < cutStart) return { start: s.start + betweenDelta, end: s.end + betweenDelta };
			return s;
		},
	};
}

/** The line that closes a region, as a card can be put above it. One that shares its line with code has none. */
const closerOf = (region: Node): Node | undefined => region.children.findLast((c) => c.closer);

/**
 * A step of cards that stand one behind the other: past the card beside them, or over the edge of a region, into an open
 * one that is next to them and out of the one they are in. A region is entered at the side they come from. Folded, it is
 * one card like another, and it is passed. Regions themselves do not go into each other (`canRelocateSpan`).
 *
 * Past a card the two change places. So do a statement or a comment and the line that opens or closes the region; a
 * procedure has an empty line on either side there, as where it is dropped (`relocateCard`).
 *
 * What a file has to begin with stays above the procedures and the regions: its header, and the head of a class, which
 * has nothing but comments above it.
 *
 * "apart" when the cards do not stand one behind the other, and null when there is nothing that way.
 */
export function stepCards(lines: string[], places: ReadonlyMap<Node, NodePlace>, cards: readonly Node[], direction: -1 | 1, isFolded: (region: Node) => boolean): RelocatedCard | "apart" | null {
	const parent = cards.length ? places.get(cards[0]!)?.parent : undefined;
	if (!parent) return null;
	const all = cardsIn(parent);
	const at = cards.map((card) => all.findIndex((group) => group.includes(card)));
	const [first, last] = [Math.min(...at), Math.max(...at)];
	if (first < 0 || last - first + 1 > new Set(at).size) return cards.length > 1 ? "apart" : null;
	const own = spanOver(all.slice(first, last + 1).flat());
	const next = all[direction < 0 ? first - 1 : last + 1];
	const [upper, lower] = direction < 0 ? [next ?? [], all.slice(first, last + 1).flat()] : [all.slice(first, last + 1).flat(), next ?? []];
	const header = parent.kind === "file" ? headerEnd(parent) : 0;
	if (upper.some((n) => n.classHead) && lower.some((n) => n.kind !== "comment")) return null;
	if (upper.some((n) => n.end <= header) && lower.some((n) => n.kind === "procedure" || n.kind === "region" || n.classHead)) return null;
	const past = (other: Span): RelocatedCard => {
		const [a, b] = direction < 0 ? [other, own] : [own, other];
		const swapped = swapLines(lines, a, b);
		// A procedure that comes to stand on the header takes it for its own comment: an empty line keeps them apart.
		const apart = header > 0 && a.start === header + 1 && lower.some((n) => n.kind === "procedure") ? 1 : 0;
		const mapSpan = (span: Span) => {
			const there = spanAfterSwap(span, a, b);
			return { start: there.start + apart, end: there.end + apart };
		};
		return { ...swapped, lines: apart ? ["", ...swapped.lines] : swapped.lines, newStart: mapSpan(own).start, mapSpan };
	};
	const goesIn = cards.every((card) => card.kind !== "region" && !card.classHead);
	const into = goesIn && next?.length === 1 && next[0]!.kind === "region" && !isFolded(next[0]!) ? next[0]! : undefined;
	const outOf = goesIn && !next && parent.kind === "region" ? parent : undefined;
	const region = into ?? outOf;
	const closer = region && closerOf(region);
	if (!region || !closer) return next ? past(spanOver(next)) : null;
	const overTop = into ? direction > 0 : direction < 0;
	if (!cards.some((card) => places.get(card)!.group.some((n) => n.kind === "procedure"))) return past(overTop ? { start: region.start, end: region.start } : closer);
	const target = outOf ? (overTop ? region.start : region.end + 1) : overTop ? spanOver(cardsIn(region)[0] ?? [closer]).start : closer.start;
	return relocateCard(lines, own, target);
}

/** Lines as they are after a move of several cards, and where a run of them has gone. */
export type MovedCards = { lines: string[]; at: (span: Span) => Span };

/** Puts cards one behind the other before a line, in the order given. One that stands there already stays as it is. */
export function gatherCards(lines: string[], cards: readonly Span[], target: number): MovedCards {
	const steps: ((span: Span) => Span)[] = [];
	const at = (span: Span) => steps.reduce((now, step) => step(now), span);
	let [now, before] = [lines, target];
	for (const card of cards) {
		const own = at(card);
		const moved = relocateCard(now, own, before);
		if (!moved) {
			before = Math.max(before, own.end + 1);
			continue;
		}
		now = [...now.slice(0, moved.start - 1), ...moved.lines, ...now.slice(moved.end)];
		const behind = moved.start + moved.lines.length;
		const more = behind - (moved.end + 1);
		const step = (span: Span): Span => (span.start > moved.end ? { start: span.start + more, end: span.end + more } : span.end < moved.start ? span : moved.mapSpan(span));
		before = own.start < before ? behind : step({ start: before, end: before }).start;
		steps.push(step);
	}
	return { lines: now, at };
}

/** The regions that a card can stand in, in the order of the text, and what each is in. One within the code of a procedure is none of them. */
export function regionsOf(root: Node): { region: Node; within: Node[] }[] {
	const walk = (parent: Node, within: Node[]): { region: Node; within: Node[] }[] =>
		parent.children.flatMap((n) => (n.kind === "region" ? [...(closerOf(n) ? [{ region: n, within }] : []), ...walk(n, [...within, n])] : []));
	return walk(root, []);
}

/**
 * Brings cards into a region, as its last ones and in the order of the text, or with null out of every region: each then
 * stands behind the outermost one it was in. Null when all of them are there already.
 */
export function cardsToRegion(lines: string[], places: ReadonlyMap<Node, NodePlace>, cards: readonly Node[], region: Node | null): MovedCards | null {
	const outermost = (card: Node) => {
		let top: Node | undefined;
		for (let up = places.get(card)?.parent; up && up.kind !== "file"; up = places.get(up)?.parent) top = up;
		return top;
	};
	/** Where they go, by the region they go into or come out of. */
	const going = new Map<Node, Span[]>();
	for (const card of [...cards].sort((a, b) => a.start - b.start)) {
		const place = places.get(card);
		const by = region ?? outermost(card);
		if (!place || !by || place.parent === region) continue;
		going.set(by, [...(going.get(by) ?? []), spanOver(place.group)]);
	}
	if (!going.size) return null;
	let moved: MovedCards = { lines, at: (span) => span };
	for (const [by, spans] of going) {
		const target = region ? closerOf(region)?.start : by.end + 1;
		if (!target) return null;
		const before = moved;
		const gathered = gatherCards(before.lines, spans.map(before.at), before.at({ start: target, end: target }).start);
		moved = { lines: gathered.lines, at: (span) => gathered.at(before.at(span)) };
	}
	return moved;
}

/** The one run of lines in which a text has changed, and what stands there now. Never none: an empty run is no place for an edit of whole lines. */
export function changedLines(before: readonly string[], left: readonly string[]): { start: number; end: number; lines: string[] } | null {
	// A text that nothing is left of still has its one empty line.
	const after = left.length ? left : [""];
	const most = Math.min(before.length, after.length);
	let top = 0;
	while (top < most && before[top] === after[top]) top++;
	if (top === before.length && top === after.length) return null;
	let below = 0;
	while (below < most - top && before[before.length - 1 - below] === after[after.length - 1 - below]) below++;
	if (top + below === before.length || top + below === after.length) top > 0 ? top-- : below--;
	return { start: top + 1, end: before.length - below, lines: after.slice(top, after.length - below) };
}

/**
 * Reports whether a dragged `procedure` or `region` card can legally land at `targetLine`
 * (1-based line before which it will be inserted, or `lineCount + 1` for EOF):
 * - Never a no-op drop inside or immediately adjacent to itself (`card.start..card.end + 1`).
 * - Never inside a procedure body or class header, and never above the file's header or the head of its class.
 * - For a dragged `region`, never inside another region (prevents accidental nesting) —
 *   dropping at `otherRegion.start` (above it) or after `otherRegion.end` IS allowed.
 */
export function canRelocateSpan(
	root: Node | null,
	card: Span,
	kind: "procedure" | "region",
	targetLine: number,
	lines?: readonly string[],
): boolean {
	if (targetLine < 1) return false;
	if (targetLine >= card.start && targetLine <= card.end + 1) return false;
	if (lines) {
		const gapStart = targetLine > card.end ? card.end + 1 : targetLine;
		const gapEnd = targetLine > card.end ? targetLine - 1 : card.start - 1;
		let hasContentBetween = false;
		for (let l = gapStart; l <= gapEnd; l++) {
			if (lines[l - 1]?.trim()) {
				hasContentBetween = true;
				break;
			}
		}
		if (!hasContentBetween) return false;
	}
	if (!root) return true;
	const head = root.children.find((n) => n.classHead);
	if (targetLine <= headerEnd(root) || (head && targetLine <= head.start && card.start > head.start)) return false;
	const blockedInside = (n: Node): boolean => {
		for (const c of n.children) {
			if (targetLine > c.start && targetLine <= c.end) {
				if (c.kind === "procedure") return true;
				if (c.kind === "block") return true;
				if (c.kind === "comment") return true;
				if (kind === "region" && c.kind === "region") return true;
				if (blockedInside(c)) return true;
			}
		}
		return false;
	};
	return !blockedInside(root);
}

/**
 * Resolves a hovered drop line for a dragged procedure or region card so visual
 * indicators (`dropAt`) and drop execution (`dropCardPayload`) always agree:
 * - Returns `rawTargetLine` when `canRelocateSpan` allows it directly.
 * - When dragging a `region` over any line inside another top-level region `R`,
 *   snaps to `R.start` (above `R`) if legal — making the whole region a drop target
 *   without ever nesting regions.
 * - When dragging a `procedure` over any line inside another procedure `P` (e.g. when
 *   `P`'s embedded code frame is expanded), snaps to `dropLine(parent, P)` (above `P`'s
 *   card and doc block) if legal — never nesting procedures.
 * - When dragging over a line inside a top-level control-flow block (e.g. `:IF`/`:TRY`),
 *   snaps to the block's first line if legal — never inserting inside control flow.
 * - Returns `null` for self-drops, no-op blank-gap adjacencies, or illegal targets.
 */
export function resolveRelocateTarget(
	root: Node | null,
	card: Span,
	kind: "procedure" | "region",
	rawTargetLine: number,
	lines?: readonly string[],
): number | null {
	if (canRelocateSpan(root, card, kind, rawTargetLine, lines)) return rawTargetLine;
	if (!root || rawTargetLine < 1) return null;
	if (rawTargetLine >= card.start && rawTargetLine <= card.end) return null;
	if (kind === "region") {
		for (const c of root.children) {
			if ((c.kind === "region" || c.kind === "block") && rawTargetLine > c.start && rawTargetLine <= c.end) {
				return canRelocateSpan(root, card, kind, c.start, lines) ? c.start : null;
			}
		}
		return null;
	}
	const findEnclosingTarget = (parent: Node): number | null => {
		for (const c of parent.children) {
			if (rawTargetLine > c.start && rawTargetLine <= c.end) {
				if (c.kind === "procedure") {
					const top = dropLine(parent, c);
					return canRelocateSpan(root, card, kind, top, lines) ? top : null;
				}
				if (c.kind === "block" && !c.classHead) {
					return canRelocateSpan(root, card, kind, c.start, lines) ? c.start : null;
				}
				const nested = findEnclosingTarget(c);
				if (nested !== null) return nested;
			}
		}
		return null;
	};
	return findEnclosingTarget(root);
}

export type CardPlacement = {
	/** 1-based line passed to `relocateCard`. */
	targetLine: number;
	/** Which seam of the hovered card the indicator sits on. */
	edge: "above" | "below";
};

/**
 * Picks whether a dragged `procedure` or `region` card should land `"above"` or `"below"`
 * a hovered card (`hovered`, 1-based inclusive) based on the pointer's vertical half (`preferBelow`):
 * - Tries the preferred edge first (`below` -> `hovered.end + 1`, `above` -> `hovered.start`).
 * - If the preferred edge is illegal or a blank-gap no-op (e.g. dragging `ApplyDueDates` over the
 *   top half of `PlanDueDate`, or `PlanDueDate` over the bottom half of `ApplyDueDates`), falls
 *   back to the opposite edge when legal — so move-above and move-below work identically with zero
 *   dead half-cards.
 * - Returns `null` when hovering the dragged card itself (or anything inside it) or when neither
 *   edge produces a real move.
 */
export function chooseCardPlacement(
	root: Node | null,
	dragged: Span,
	kind: "procedure" | "region",
	hovered: Span,
	preferBelow: boolean,
	lines?: readonly string[],
): CardPlacement | null {
	if (hovered.start >= dragged.start && hovered.end <= dragged.end) return null;
	const above: CardPlacement = { targetLine: hovered.start, edge: "above" };
	const below: CardPlacement = { targetLine: hovered.end + 1, edge: "below" };
	const order = preferBelow ? [below, above] : [above, below];
	for (const candidate of order) {
		if (canRelocateSpan(root, dragged, kind, candidate.targetLine, lines)) return candidate;
	}
	return null;
}

export type CardCallRef = {
	label: string;
	targetPath?: string;
	targetProc?: string;
	targetLine?: number;
	kind: "local" | "external" | "datasource" | "class" | "method" | "inherit" | "unresolved";
	relation: string;
	siteLine?: number;
};

export type CardCallerRef = {
	name: string;
	path: string;
	line: number;
	local: boolean;
};

export type ProcCallInfo = {
	outgoing: CardCallRef[];
	includes: CardCallRef[];
	callers: CardCallerRef[];
};

export type CallGraphPayload = {
	nodes?: { id: string; kind: string; name: string; container?: string; location?: { uri: string; range: { start: Position; end: Position } }; isClass?: boolean }[];
	edges?: { from: string; to: string; kind?: string; target?: string; resolved?: boolean; location?: { uri: string; range: { start: Position; end: Position } } }[];
};

/**
 * Projects an `ssl/callGraph` response into per-procedure (and top-level `""` script body)
 * outgoing call pills, resolved include links, and incoming caller lists for `filePath`.
 */
export function extractScriptCalls(
	graph: CallGraphPayload | null | undefined,
	filePath: string,
	toPath: (uri: string) => string,
	canonicalPath: (path: string) => string = (p) => p,
): Map<string, ProcCallInfo> {
	const result = new Map<string, ProcCallInfo>();
	if (!graph?.nodes?.length || !graph.edges?.length) return result;

	const selfCanon = canonicalPath(filePath);
	type NodeMeta = { id: string; kind: string; name: string; path: string; canon: string; line: number; isClass?: boolean };
	const byId = new Map<string, NodeMeta>();
	const scriptIds = new Set<string>();
	const localProcNames = new Map<string, string>(); // nodeId -> lower proc name (or "" for script top-level)

	for (const n of graph.nodes) {
		const rawUri = n.location?.uri ?? n.container;
		const path = rawUri ? toPath(rawUri) : "";
		const canon = path ? canonicalPath(path) : "";
		const line = (n.location?.range.start.line ?? 0) + 1;
		const meta: NodeMeta = { id: n.id, kind: n.kind, name: n.name, path, canon, line, isClass: n.isClass };
		byId.set(n.id, meta);
		if (n.kind === "script") {
			scriptIds.add(n.id);
			if (canon === selfCanon) localProcNames.set(n.id, "");
		} else if (canon === selfCanon && n.kind !== "unresolved" && n.kind !== "dataSource") {
			localProcNames.set(n.id, n.name.toLowerCase());
		}
	}

	const ensure = (key: string) => {
		let info = result.get(key);
		if (!info) result.set(key, (info = { outgoing: [], includes: [], callers: [] }));
		return info;
	};
	const scriptLabel = (path: string) => path.replace(/\\/g, "/").split("/").pop()?.replace(/\.[^.]+$/, "") ?? "";
	const selfName = scriptLabel(filePath) || "Main";

	for (const e of graph.edges) {
		const fromNode = byId.get(e.from);
		const toNode = byId.get(e.to);
		if (!fromNode || !toNode) continue;

		const edgeKind = (e.kind ?? "call").toLowerCase();
		const siteLine = e.location ? e.location.range.start.line + 1 : undefined;

		// Outgoing edges from this file (either top-level script body "" or a procedure in this file).
		const fromKey = localProcNames.get(e.from);
		if (fromKey !== undefined) {
			if (e.from === e.to) continue;
			const info = ensure(fromKey);
			if (edgeKind === "include") {
				const incLabel = e.target || toNode.name || scriptLabel(toNode.path);
				if (!info.includes.some((x) => x.label.toLowerCase() === incLabel.toLowerCase())) {
					info.includes.push({
						label: incLabel,
						targetPath: toNode.path || undefined,
						targetLine: toNode.line,
						kind: "external",
						relation: e.kind ?? "Include",
						siteLine,
					});
				}
				continue;
			}

			let kind: CardCallRef["kind"] = "external";
			let label = toNode.name;
			let targetProc: string | undefined;

			if (toNode.kind === "unresolved" || e.resolved === false) {
				kind = "unresolved";
				label = e.target || toNode.name;
			} else if (edgeKind.startsWith("inherit")) {
				kind = "inherit";
				label = toNode.name || scriptLabel(toNode.path);
			} else if (edgeKind.startsWith("create")) {
				kind = "class";
				label = toNode.name || scriptLabel(toNode.path);
			} else if (toNode.kind === "dataSource" || edgeKind === "runds") {
				kind = "datasource";
				label = e.target || toNode.name;
			} else if (toNode.canon === selfCanon && !scriptIds.has(toNode.id)) {
				kind = "local";
				label = toNode.name;
				targetProc = toNode.name;
			} else if (edgeKind.startsWith("method")) {
				kind = "method";
				const owner = scriptLabel(toNode.path);
				label = owner && toNode.canon !== selfCanon ? `${owner}:${toNode.name}` : toNode.name;
				targetProc = toNode.name;
			} else {
				kind = "external";
				const owner = scriptLabel(toNode.path);
				label = scriptIds.has(toNode.id) ? (toNode.name || owner) : owner ? `${owner}.${toNode.name}` : toNode.name;
				if (!scriptIds.has(toNode.id)) targetProc = toNode.name;
			}

			const dedup = `${kind}:${label.toLowerCase()}`;
			if (!info.outgoing.some((x) => `${x.kind}:${x.label.toLowerCase()}` === dedup)) {
				info.outgoing.push({
					label,
					targetPath: toNode.path || undefined,
					targetProc,
					targetLine: toNode.line,
					kind,
					relation: e.kind ?? "call",
					siteLine,
				});
			}
		}

		// Incoming callers targeting a procedure OR the script's top-level main body (excluding Include/Inherit).
		const toKey = localProcNames.get(e.to);
		if (toKey !== undefined && e.from !== e.to && edgeKind !== "include" && !edgeKind.startsWith("inherit")) {
			const info = ensure(toKey);
			const isLocal = fromNode.canon === selfCanon;
			const callerName = scriptIds.has(fromNode.id)
				? isLocal
					? `${selfName} (main)`
					: scriptLabel(fromNode.path) || fromNode.name
				: isLocal
					? fromNode.name
					: `${scriptLabel(fromNode.path)}.${fromNode.name}`;
			const callerLine = siteLine ?? fromNode.line;
			const dedup = `${fromNode.canon}:${callerName.toLowerCase()}`;
			if (!info.callers.some((c) => `${canonicalPath(c.path)}:${c.name.toLowerCase()}` === dedup)) {
				info.callers.push({ name: callerName, path: fromNode.path, line: callerLine, local: isLocal });
			}
		}
	}

	return result;
}

export type ParamDefaults = {
	params: string[];
	defaults: Record<string, string>;
};

/**
 * True when an open inline Blocks editor's underlying document or workspace epoch
 * changed after `beginEdit()` (e.g. via WebSocket peer `fileChanged` or split-pane edit),
 * even if `treeVersionId` has since caught up (`C3-BG-03`).
 */
export function hasInlineEditDrifted(
	startVersion: number,
	currentVersion: number,
	startEpoch: number,
	currentEpoch: number,
): boolean {
	return startEpoch !== currentEpoch || (startVersion >= 0 && currentVersion !== startVersion);
}

/**
 * Reads parameter names and default values straight from LSP-tagged `:PARAMETERS` and `:DEFAULT`
 * statements inside a procedure or top-level script body (zero SSL parsing; relies on server keywords).
 */
export function parseParamDefaults(lines: string[], children: Node[]): ParamDefaults {
	const params: string[] = [];
	const defaults: Record<string, string> = Object.create(null);
	const seen = new Set<string>();
	for (const n of children) {
		if (n.kind !== "text") continue;
		const text = lines.slice(n.start - 1, n.end).join(" ").trim();
		if (n.keyword === "PARAMETERS") {
			const list = splitHeader(text, "PARAMETERS")?.condition;
			if (!list) continue;
			for (const part of list.split(",")) {
				const trimmed = part.trim();
				if (!trimmed) continue;
				const assign = /^([A-Za-z_][A-Za-z0-9_]*)\s*:=\s*(.+)$/.exec(trimmed);
				const name = assign ? assign[1]! : trimmed;
				const key = name.toLowerCase();
				if (!seen.has(key)) {
					seen.add(key);
					params.push(name);
				}
				if (assign) defaults[key] = assign[2]!.trim();
			}
		} else if (n.keyword === "DEFAULT") {
			const body = splitHeader(text, "DEFAULT")?.condition;
			if (!body) continue;
			const comma = body.indexOf(",");
			if (comma > 0) {
				const name = body.slice(0, comma).trim();
				const val = body.slice(comma + 1).trim();
				if (name && val) defaults[name.toLowerCase()] = val;
			}
		}
	}
	return { params, defaults };
}

export type EntrySummary = {
	nodes: Node[];
	start: number;
	end: number;
	includes: string[];
	locals: string[];
	params: string[];
	defaults: Record<string, string>;
	/**
	 * Classifies top-level nodes outside banner, classHead, regions, and procedures:
	 * - `"main"`: executable top-level script body (runs when the script is called directly)
	 * - `"includes"`: `:INCLUDE` directives only (e.g. procedure library scripts with no main body)
	 * - `"comments"`: stray top-level comments only (no executable code or includes)
	 */
	kind: "main" | "includes" | "comments";
	/** Convenience flag: true when top-level nodes contain only `:INCLUDE` directives / comments. */
	directivesOnly: boolean;
};

/** Summarizes top-level nodes outside banner, classHead, regions, and procedures. */
export function summarizeEntryNodes(lines: string[], nodes: Node[]): EntrySummary | null {
	const real = nodes.filter((n) => n.kind !== "blank");
	if (!real.length) return null;
	const includes: string[] = [];
	const locals: string[] = [];
	let hasExecutable = false;
	for (const n of real) {
		if (n.kind === "comment") continue;
		if (n.kind !== "text") {
			hasExecutable = true;
			continue;
		}
		const text = lines.slice(n.start - 1, n.end).join(" ").trim();
		if (n.keyword === "INCLUDE") {
			const inc = splitHeader(text, "INCLUDE")?.condition;
			if (inc) includes.push(inc);
			continue;
		}
		hasExecutable = true;
		if (n.keyword === "DECLARE") {
			const dec = splitHeader(text, "DECLARE")?.condition;
			if (dec) {
				for (const item of dec.split(",")) {
					const name = item.trim();
					if (name) locals.push(name);
				}
			}
		}
	}
	const { params, defaults } = parseParamDefaults(lines, real);
	const kind: EntrySummary["kind"] = hasExecutable ? "main" : includes.length > 0 ? "includes" : "comments";
	return {
		nodes,
		start: real[0]!.start,
		end: real.at(-1)!.end,
		includes,
		locals,
		params,
		defaults,
		kind,
		directivesOnly: kind === "includes",
	};
}

/**
 * Resolves the active cursor line to the deepest block currently shown in `visibleList` (B3).
 * When the cursor sits inside a closed procedure frame, a collapsed region, or a procedure's
 * attached docBlock/annotation, selection resolves to the visible enclosing card rather than
 * returning a hidden child key.
 */
export function resolveVisibleSelectionKey(
	root: Node,
	line: number,
	visibleList: readonly Node[],
	ownerProcedureKey?: (node: Node) => string | null,
): string | null {
	const path = pathTo(root, line);
	if (!path.length) return null;
	const visibleKeys = new Set(visibleList.map((n) => n.key));
	// A visible comment card owns every line within it.
	const commentIdx = path.findIndex((n) => n.kind === "comment");
	if (commentIdx >= 0) {
		const comment = path[commentIdx]!;
		if (visibleKeys.has(comment.key)) return comment.key;
		const ownerKey = ownerProcedureKey?.(comment);
		if (ownerKey && visibleKeys.has(ownerKey)) return ownerKey;
	}
	for (let i = path.length - 1; i >= 0; i--) {
		const node = path[i]!;
		if (visibleKeys.has(node.key)) return node.key;
		const ownerKey = ownerProcedureKey?.(node);
		if (ownerKey && visibleKeys.has(ownerKey)) return ownerKey;
	}
	return null;
}

/** Describes a top-level EntryCard slot for visibility and keyboard action resolution (N2). */
export type EntryCardDescriptor = {
	key: string;
	kind: "main" | "includes" | "comments";
	anchorKey: string;
	open: boolean;
	defaultOpen: boolean;
	span: Span;
};

/**
 * Collects every block currently rendered in the Blocks Workbench, top to bottom (N2).
 * Skips children of folded regions, closed procedure frames, closed ClassCard declarations,
 * closed EntryCard main bodies, Includes bars, and extra merged FileBannerCard comments so
 * keyboard navigation never steps onto unmounted nodes.
 */
export function collectVisibleBlocks(
	root: Node,
	opts: {
		isCollapsed: (n: Node) => boolean;
		isProcedureOpen: (n: Node) => boolean;
		isClassOpen: (n: Node) => boolean;
		matchesProcedure: (n: Node) => boolean;
		matchesRegion: (n: Node) => boolean;
		belongsToProcedureCard: (n: Node) => boolean;
		entryForNode?: (n: Node) => EntryCardDescriptor | undefined;
		isMergedBannerExtra?: (n: Node) => boolean;
		hideEntries?: boolean;
	},
): Node[] {
	const out: Node[] = [];
	const walk = (n: Node, atRoot: boolean) => {
		for (const child of n.children) {
			if (child.kind === "blank" || opts.belongsToProcedureCard(child)) continue;
			if (atRoot && opts.isMergedBannerExtra?.(child)) continue;
			// Region closing lines (`/* endregion;`) render `{null}` and procedure closing lines (`:ENDPROC;`)
			// render a drop-only spacer without a textarea; never emit them as keyboard stops (M1).
			if (child.kind === "text" && child.closer && (n.kind === "region" || n.kind === "procedure" || n.kind === "file")) continue;
			if (child.kind === "procedure") {
				if (!opts.matchesProcedure(child)) continue;
				out.push(child);
				if (opts.isProcedureOpen(child)) walk(child, false);
				continue;
			}
			if (child.kind === "region") {
				if (!opts.matchesRegion(child)) continue;
				out.push(child);
				if (!opts.isCollapsed(child)) walk(child, false);
				continue;
			}
			if (child.kind === "block" && child.classHead) {
				out.push(child);
				if (opts.isClassOpen(child)) walk(child, false);
				continue;
			}
			if (atRoot) {
				const entry = opts.entryForNode?.(child);
				if (entry) {
					if (opts.hideEntries) continue;
					if (entry.kind === "includes" || (entry.kind === "main" && !entry.open)) {
						if (child.key === entry.anchorKey) out.push(child);
						continue;
					}
				}
			}
			out.push(child);
			// CodeNode renders nested control-flow blocks (:IF/:WHILE/:FOR/:TRY) expanded unconditionally (M2).
			if (child.kind !== "comment") walk(child, false);
		}
	};
	walk(root, true);
	return out;
}

export type BlockKeyAction =
	| { type: "toggle-proc" }
	| { type: "toggle-class" }
	| { type: "toggle-entry" }
	| { type: "open-text" }
	| { type: "toggle-fold" }
	| { type: "edit-node" }
	| { type: "edit-cond" }
	| { type: "delete" }
	| { type: "none" };

/**
 * Resolves the keyboard action for a selected visible node in Blocks View (N2, Q4).
 * Never returns `edit-node` or `edit-cond` when the node's inline editor is unmounted
 * (closed ProcedureCard, closed ClassCard declaration, closed EntryCard body, or Includes bar).
 *
 * A card has three sizes: its one line (`isCollapsed`), what there is to say of it, and that with its code. Right goes
 * through them to the larger, Left back to the smaller, and Enter shows the code or hides it.
 */
export function resolveBlockKeyAction(
	node: Node,
	key: string,
	ctx: {
		isProcOpen: boolean;
		isClassOpen: boolean;
		entry?: EntryCardDescriptor;
		isCollapsed: boolean;
		editable: boolean;
		hasHeaderCond: boolean;
	},
): BlockKeyAction {
	/** Left and Right on a card whose code is shown or not. */
	const resized = (open: boolean, code: BlockKeyAction): BlockKeyAction => {
		if (key === "ArrowLeft") return open ? code : ctx.isCollapsed ? { type: "none" } : { type: "toggle-fold" };
		return open ? { type: "none" } : ctx.isCollapsed ? { type: "toggle-fold" } : code;
	};
	const sideways = key === "ArrowLeft" || key === "ArrowRight";
	if (node.kind === "procedure") {
		if (sideways) return resized(ctx.isProcOpen, { type: "toggle-proc" });
		if (key === "Enter" || key === " " || key === "F2") return { type: "toggle-proc" };
		if (key === "Delete") return { type: "delete" };
		return { type: "none" };
	}
	if (node.kind === "block" && node.classHead) {
		if (sideways) return resized(ctx.isClassOpen, { type: "toggle-class" });
		if (key === " ") return { type: "toggle-class" };
		if (key === "Enter" || key === "F2") {
			if (!ctx.isClassOpen) return { type: "toggle-class" };
			return ctx.hasHeaderCond ? { type: "edit-cond" } : { type: "toggle-class" };
		}
		if (key === "Delete") return { type: "delete" };
		return { type: "none" };
	}
	if (ctx.entry) {
		if (ctx.entry.kind === "includes") {
			if (key === "Enter" || key === "F2") return { type: "open-text" };
			if (key === "Delete") return { type: "delete" };
			return { type: "none" };
		}
		if (ctx.entry.kind === "main" && !ctx.entry.open) {
			if (sideways) return resized(false, { type: "toggle-entry" });
			if (key === "Enter" || key === " " || key === "F2") return { type: "toggle-entry" };
			if (key === "Delete") return { type: "delete" };
			return { type: "none" };
		}
	}
	// Regions and FileBannerCard (line-1 comment) are the only fold-controlled cards using `collapsed()` (M2).
	if (node.kind === "region" || (node.kind === "comment" && node.start === 1)) {
		if (key === "ArrowLeft") return !ctx.isCollapsed ? { type: "toggle-fold" } : { type: "none" };
		if (key === "ArrowRight") return ctx.isCollapsed ? { type: "toggle-fold" } : { type: "none" };
		if (key === "Enter" || key === "F2" || key === " ") return { type: "toggle-fold" };
		if (key === "Delete") return { type: "delete" };
		return { type: "none" };
	}
	// Mounted CodeNode rows (:IF/:WHILE/:FOR/:TRY, statements, raw, standalone comments): never toggle an invisible fold.
	if (key === "Enter" || key === "F2") return ctx.editable ? { type: "edit-node" } : ctx.hasHeaderCond ? { type: "edit-cond" } : { type: "none" };
	if (key === "Delete") return { type: "delete" };
	return { type: "none" };
}
