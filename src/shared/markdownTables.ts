// Pure GFM Markdown pipe-table engine (Obsidian Advanced Tables parity).
// Zero DOM or editor dependencies — every operation is a deterministic transformation
// of plain Markdown lines so every edit remains undoable plain text (ADR 0002).
import { fenced } from "./catalog";
import { scanQuotePrefix } from "./codeTokens";
import { alignLines, LINE_CAME, LINE_GONE } from "./lineDiff";

export type TableAlign = "none" | "left" | "center" | "right";

export type MarkdownTable = {
	/** 0-based inclusive start line index in the document. */
	startLine: number;
	/** 0-based inclusive end line index in the document. */
	endLine: number;
	/** Leading indentation / optional blockquote prefix preserved on every table line. */
	prefix: string;
	/** Column alignments parsed from the delimiter row. */
	alignments: TableAlign[];
	/** Normalized rows: row 0 is the header, rows 1..N are body rows. */
	rows: string[][];
	/**
	 * The cells a row has beyond the header's columns, by row (`extra[r]` belongs to `rows[r]`); not set when no
	 * row has any. GFM draws a table without them, but they are text of the file: `rows` alone held the header's
	 * count of cells for each row, and a table written back from it had lost the rest.
	 */
	extra?: string[][];
	/**
	 * The table's lines as they stand in the document, by row, and the one under the header; not set for a table whose
	 * columns are lined up with blanks. A table written without them is not lined up for a row more: for one new row
	 * git showed every line of it as changed (ADR 0093).
	 */
	written?: { rows: (string | undefined)[]; delimiter: string };
};

export type TableEdit = {
	/** 0-based inclusive start line index to replace. */
	startLine: number;
	/** 0-based inclusive end line index to replace. */
	endLine: number;
	/** Replacement Markdown text for lines [startLine..endLine]. */
	text: string;
	/** Resulting formatted lines (same as `text.split("\n")`). */
	lines: string[];
	/** Target logical row index (0 = header, 1+ = body) to focus after edit. */
	focusRow: number;
	/** Target column index (0-based) to focus after edit. */
	focusCol: number;
	/** Select the cell's text when true, otherwise place cursor at cell text end. */
	selectCell?: boolean;
};

const DELIM_CELL = /^:?-{1,}:?$/;

/** True when `str[i]` is `|` preceded by an even number of backslashes (GFM §4.10 unescaped pipe). */
function isUnescapedPipe(str: string, i: number, minIdx = 0): boolean {
	if (str[i] !== "|") return false;
	let bs = 0;
	for (let k = i - 1; k >= minIdx && str[k] === "\\"; k--) bs++;
	return bs % 2 === 0;
}

/** Splits a single Markdown pipe-table row into trimmed cell texts per GFM §4.10 (splitting on unescaped `|`, honoring `\|` everywhere including inside backticks). */
export function splitTableRow(rawLine: string, prefix = ""): string[] | null {
	const stripped = prefix && rawLine.startsWith(prefix) ? rawLine.slice(prefix.length) : rawLine;
	const trimmed = stripped.trim();
	if (!trimmed.includes("|")) return null;

	const cells: string[] = [];
	let cur = "";

	// Strip optional leading and trailing unescaped pipes.
	let start = 0;
	let end = trimmed.length;
	if (trimmed[start] === "|") start++;
	if (end > start && isUnescapedPipe(trimmed, end - 1, start)) end--;

	for (let i = start; i < end; i++) {
		if (isUnescapedPipe(trimmed, i, start)) {
			cells.push(cur.trim());
			cur = "";
			continue;
		}
		cur += trimmed[i]!;
	}
	cells.push(cur.trim());
	return cells;
}

/** Parses a GFM delimiter row (`| --- | :---: | ---: |`) into alignments, or null if not a delimiter row. */
export function parseDelimiterRow(rawLine: string, prefix = ""): TableAlign[] | null {
	const cells = splitTableRow(rawLine, prefix);
	if (!cells || cells.length === 0) return null;
	// Require at least one pipe-bounded cell or 2+ columns with valid dash markers.
	const stripped = (prefix && rawLine.startsWith(prefix) ? rawLine.slice(prefix.length) : rawLine).trim();
	if (cells.length === 1 && !(stripped.startsWith("|") && stripped.endsWith("|"))) return null;
	const aligns: TableAlign[] = [];
	for (const cell of cells) {
		const c = cell.replace(/\s+/g, "");
		if (!DELIM_CELL.test(c)) return null;
		const left = c.startsWith(":");
		const right = c.endsWith(":");
		aligns.push(left && right ? "center" : right ? "right" : left ? "left" : "none");
	}
	return aligns;
}

function linePrefix(line: string): string {
	const { offset } = scanQuotePrefix(line);
	let end = offset;
	while (end < line.length && (line[end] === " " || line[end] === "\t")) end++;
	return line.slice(0, end);
}

/** A line of a table may be set in by up to three blanks more or less than the others. One that begins an item of a list is none, as in Markdown itself. */
function looksLikeTableLine(line: string, prefix: string): boolean {
	const own = linePrefix(line);
	if (/^(?:[-*+]|1[.)])\s+\S/.test(line.slice(own.length)) && !parseDelimiterRow(line, own)) return false;
	const uneven = own.trimEnd() === prefix.trimEnd() && !`${own}${prefix}`.includes("\t") && Math.abs(own.length - prefix.length) < 4;
	return (line.startsWith(prefix) || uneven) && line.slice(Math.min(own.length, prefix.length)).includes("|");
}

/** How far the words of the list item are set in that a line stands in; 0 in none. A line that is less so is not in it. */
function itemIndent(lines: readonly string[], at: number): number {
	const own = linePrefix(lines[at]!).length;
	for (let i = at - 1; own && i >= 0; i--) {
		const line = lines[i]!;
		const lead = linePrefix(line);
		if (lead.length === line.length) continue;
		const words = lead.length + (/^(?:[-*+]|\d+[.)])\s+/.exec(line.slice(lead.length))?.[0].length ?? 0);
		if (words > lead.length && words <= own) return words;
		if (!/\s/.test(lead)) return 0;
	}
	return 0;
}

/**
 * Detects whether `cursorLine` (0-based) sits inside a valid GFM pipe table
 * (header + delimiter + optional body rows) and returns the parsed table.
 */
export function parseMarkdownTable(lines: readonly string[], cursorLine: number): MarkdownTable | null {
	if (cursorLine < 0 || cursorLine >= lines.length) return null;
	const curText = lines[cursorLine]!;
	let prefix = linePrefix(curText);
	if (!looksLikeTableLine(curText, prefix)) return null;

	// Walk upwards to find the top contiguous pipe-containing line with the same prefix.
	let start = cursorLine;
	while (start > 0 && looksLikeTableLine(lines[start - 1]!, prefix)) start--;
	// Walk downwards to find the bottom contiguous pipe-containing line.
	let end = cursorLine;
	while (end + 1 < lines.length && looksLikeTableLine(lines[end + 1]!, prefix)) end++;

	if (end - start < 1) return null;

	// Locate the delimiter row (normally `start + 1`, or allow finding within contiguous block).
	let headerIdx = -1;
	let aligns: TableAlign[] | null = null;
	for (let i = start + 1; i <= end; i++) {
		const parsed = parseDelimiterRow(lines[i]!, lines[i]!.startsWith(prefix) ? prefix : linePrefix(lines[i]!));
		if (parsed) {
			headerIdx = i - 1;
			aligns = parsed;
			break;
		}
	}
	if (headerIdx < 0 || !aligns) return null;
	if (cursorLine < headerIdx) return null;
	start = headerIdx;
	if (/^\d+[.)]\s+\|/.test(lines[start]!.trimStart())) return null;
	const least = itemIndent(lines, start);
	const outside = lines.findIndex((line, i) => i > start && i <= end && linePrefix(line).length < least);
	if (outside > 0) end = outside - 1;
	if (end === start) return null;
	// That of the line that is set in the least: all of them begin with it.
	for (const own of lines.slice(start, end + 1).map(linePrefix)) if (prefix.startsWith(own)) prefix = own;

	const headerCells = splitTableRow(lines[start]!, prefix);
	if (!headerCells || headerCells.length === 0) return null;

	const colCount = Math.max(headerCells.length, aligns.length);
	const normalize = (cells: string[]): string[] => {
		const out = cells.slice(0, colCount);
		while (out.length < colCount) out.push("");
		return out;
	};
	const alignments = aligns.slice(0, colCount);
	while (alignments.length < colCount) alignments.push("none");

	const rows: string[][] = [normalize(headerCells)];
	const extra: string[][] = [[]];
	for (let i = start + 2; i <= end; i++) {
		const rowCells = splitTableRow(lines[i]!, prefix);
		if (!rowCells) {
			end = i - 1;
			break;
		}
		rows.push(normalize(rowCells));
		extra.push(rowCells.slice(colCount));
	}

	if (cursorLine > end) return null;
	const own = lines.slice(start, end + 1);
	return {
		startLine: start,
		endLine: end,
		prefix,
		alignments,
		rows,
		...(extra.some((cells) => cells.length) ? { extra } : {}),
		...(linedUp(own) ? {} : { written: { rows: [own[0], ...own.slice(2)], delimiter: own[1]! } }),
	};
}

/**
 * Whether somebody has lined the columns of a table up: the pipes of most of its lines stand under each other, and it
 * took blanks to get them there. One blank too many in a single row is no reason to write every other row anew.
 */
function linedUp(lines: readonly string[]): boolean {
	const alike = new Map<string, string[]>();
	for (const line of lines) {
		const pipes = Array.from({ length: line.length }, (_, i) => i).filter((i) => isUnescapedPipe(line, i)).join();
		const those = alike.get(pipes);
		if (those) those.push(line);
		else alike.set(pipes, [line]);
	}
	return [...alike.values()].some((those) => those.length * 2 > lines.length && those.some((line) => /[^\s|] {2,}\||(?<!\\)\| {2,}[^\s|]/.test(line)));
}

/**
 * The lines of a table after an edit: lined up where it was, and otherwise each row that is the same as it stands. A row
 * may be written with fewer cells than the table has columns: the one that the cursor goes to has a place for it.
 */
function tableLines(table: MarkdownTable, focusRow = -1, focusCol = -1): string[] {
	const { written, prefix } = table;
	if (!written) return formatTableLines(table);
	const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((cell, i) => cell === b[i]);
	const cols = table.alignments.length;
	const plain = (cells: readonly string[]) => `${prefix}| ${cells.join(" | ")} |`;
	const row = (cells: string[], r: number) => {
		const beyond = table.extra?.[r] ?? [];
		const all = [...Array.from({ length: cols }, (_, c) => cells[c] ?? ""), ...beyond];
		const line = written.rows[r];
		const stands = (line !== undefined && splitTableRow(line, prefix)) || [];
		if (r === focusRow && focusCol >= stands.length) return plain(all);
		// A row may be written without its last cells: it is the same row while those are empty.
		while (stands.length && stands.length < cols && !beyond.length) stands.push("");
		return same(stands, all) ? line! : plain(all);
	};
	const marks = { none: "---", left: ":---", center: ":---:", right: "---:" };
	const delimiter = same(parseDelimiterRow(written.delimiter, prefix) ?? [], table.alignments) ? written.delimiter : plain(table.alignments.map((align) => marks[align]));
	return [row(table.rows[0] ?? [], 0), delimiter, ...table.rows.slice(1).map((cells, r) => row(cells, r + 1))];
}

/**
 * Given a raw table line and 0-based character column offset, returns the 0-based
 * table cell index (`col`) that the cursor sits inside.
 */
export function locateTableCell(lineText: string, colOffset: number, colCount: number, prefix = ""): number {
	const startIdx = prefix && lineText.startsWith(prefix) ? prefix.length : 0;
	const trimmedStart = startIdx + (/^[ \t]*/.exec(lineText.slice(startIdx))?.[0].length ?? 0);
	const hasLeadingPipe = lineText[trimmedStart] === "|";

	let cell = 0;
	let seenFirstPipe = false;

	for (let i = trimmedStart; i < lineText.length && i < colOffset; i++) {
		if (isUnescapedPipe(lineText, i, trimmedStart)) {
			if (hasLeadingPipe && !seenFirstPipe) {
				seenFirstPipe = true;
			} else {
				cell++;
			}
		}
	}
	return Math.max(0, Math.min(colCount - 1, cell));
}

/** Converts a 0-based document line index inside `table` to a logical row index (`0` = header, `1+` = body, `-1` = delimiter). */
export function docLineToTableRow(table: MarkdownTable, docLine: number): number {
	if (docLine === table.startLine) return 0;
	if (docLine === table.startLine + 1) return -1;
	return Math.max(1, Math.min(table.rows.length - 1, docLine - table.startLine - 1));
}

/** Converts a logical row index (`0` = header, `1+` = body) to its 0-based document line index. */
export function tableRowToDocLine(table: Pick<MarkdownTable, "startLine">, rowIdx: number): number {
	return rowIdx <= 0 ? table.startLine : table.startLine + rowIdx + 1;
}

/** Formats a `MarkdownTable` cleanly with padded columns and alignment markers. */
export function formatTableLines(table: MarkdownTable): string[] {
	const cols = table.alignments.length;
	const widths: number[] = Array.from({ length: cols }, (_, c) => {
		const align = table.alignments[c] ?? "none";
		let max = align === "center" ? 5 : align === "left" || align === "right" ? 4 : 3;
		for (const row of table.rows) {
			max = Math.max(max, (row[c] ?? "").length);
		}
		return max;
	});

	// A row's cells beyond the header's columns follow its last column as they were written, unpadded: they
	// belong to no column. They were left out, so every action that writes the table again (a cell edited, Tab,
	// a row added, Format) deleted them from rows the user had not touched.
	const renderRow = (cells: string[], extra: readonly string[] = []): string => {
		const parts: string[] = widths.map((w, c) => {
			const val = cells[c] ?? "";
			const align = table.alignments[c] ?? "none";
			const pad = Math.max(0, w - val.length);
			if (align === "right") return `${" ".repeat(pad)}${val}`;
			if (align === "center") {
				const leftPad = Math.floor(pad / 2);
				return `${" ".repeat(leftPad)}${val}${" ".repeat(pad - leftPad)}`;
			}
			return `${val}${" ".repeat(pad)}`;
		});
		return `${table.prefix}| ${[...parts, ...extra].join(" | ")} |`;
	};

	const renderDelim = (): string => {
		const parts = widths.map((w, c) => {
			const align = table.alignments[c] ?? "none";
			if (align === "center") return `:${"-".repeat(Math.max(3, w - 2))}:`;
			if (align === "left") return `:${"-".repeat(Math.max(3, w - 1))}`;
			if (align === "right") return `${"-".repeat(Math.max(3, w - 1))}:`;
			return "-".repeat(Math.max(3, w));
		});
		return `${table.prefix}| ${parts.join(" | ")} |`;
	};

	const out: string[] = [renderRow(table.rows[0] ?? []), renderDelim()];
	for (let r = 1; r < table.rows.length; r++) out.push(renderRow(table.rows[r]!, table.extra?.[r]));
	return out;
}

/**
 * Returns the 0-based `[from, to]` character range inside a single formatted table line
 * corresponding to the trimmed text of cell `colIdx` (or the cell's insertion point if empty).
 */
export function cellRangeInLine(lineText: string, colIdx: number, prefix = ""): { from: number; to: number } {
	const startIdx = prefix && lineText.startsWith(prefix) ? prefix.length : 0;
	const trimmedStart = startIdx + (/^[ \t]*/.exec(lineText.slice(startIdx))?.[0].length ?? 0);
	const hasLeadingPipe = lineText[trimmedStart] === "|";
	const pipePositions: number[] = [];

	for (let i = trimmedStart; i < lineText.length; i++) {
		if (isUnescapedPipe(lineText, i, trimmedStart)) pipePositions.push(i);
	}

	let rawStart: number;
	let rawEnd: number;
	if (hasLeadingPipe) {
		rawStart = colIdx < pipePositions.length ? pipePositions[colIdx]! + 1 : lineText.length;
		rawEnd = pipePositions[colIdx + 1] ?? lineText.length;
	} else {
		rawStart = colIdx === 0 ? trimmedStart : colIdx - 1 < pipePositions.length ? pipePositions[colIdx - 1]! + 1 : lineText.length;
		rawEnd = pipePositions[colIdx] ?? lineText.length;
	}
	const slice = lineText.slice(rawStart, rawEnd);
	const trimmed = slice.trim();
	if (!trimmed) {
		// Place cursor one space after opening pipe (`| |`) if available.
		const pos = rawStart < rawEnd && lineText[rawStart] === " " ? rawStart + 1 : rawStart;
		return { from: pos, to: pos };
	}
	const lead = slice.indexOf(trimmed);
	return { from: rawStart + lead, to: rawStart + lead + trimmed.length };
}

/** Returns the `[from, to]` character offset within `edit.text` for `(edit.focusRow, edit.focusCol)`. */
export function focusRangeInTableEdit(edit: TableEdit, prefix = ""): { from: number; to: number } {
	const lineIdx = edit.focusRow <= 0 ? 0 : Math.min(edit.lines.length - 1, edit.focusRow + 1);
	let lineStart = 0;
	for (let i = 0; i < lineIdx; i++) lineStart += edit.lines[i]!.length + 1;
	const cell = cellRangeInLine(edit.lines[lineIdx]!, edit.focusCol, prefix);
	if (edit.selectCell) return { from: lineStart + cell.from, to: lineStart + cell.to };
	return { from: lineStart + cell.to, to: lineStart + cell.to };
}

/** What writes `table` over the one it was made from. */
export function makeEdit(table: MarkdownTable, focusRow: number, focusCol: number, selectCell = false, lines = tableLines(table, focusRow, focusCol)): TableEdit {
	return {
		startLine: table.startLine,
		endLine: table.endLine,
		lines,
		text: lines.join("\n"),
		focusRow: Math.max(0, Math.min(table.rows.length - 1, focusRow)),
		focusCol: Math.max(0, Math.min(table.alignments.length - 1, focusCol)),
		selectCell,
	};
}

function cloneTable(table: MarkdownTable): MarkdownTable {
	return {
		...table,
		alignments: [...table.alignments],
		rows: table.rows.map((r) => [...r]),
		...(table.extra ? { extra: table.extra.map((cells) => [...cells]) } : {}),
		...(table.written ? { written: { ...table.written, rows: [...table.written.rows] } } : {}),
	};
}

/**
 * Adds, removes or reorders rows, each with the cells it has beyond the header's columns: those are the row's
 * own text and go where the row goes. (A column added, removed or moved leaves them where they are, after the
 * row's last column: they belong to no column.)
 */
function editRows(table: MarkdownTable, edit: (rows: { cells: string[]; extra: string[]; line?: string }[]) => void): void {
	const paired: { cells: string[]; extra: string[]; line?: string }[] = table.rows.map((cells, r) => ({ cells, extra: table.extra?.[r] ?? [], line: table.written?.rows[r] }));
	edit(paired);
	table.rows = paired.map((row) => row.cells);
	if (table.extra) table.extra = paired.map((row) => row.extra);
	if (table.written) table.written.rows = paired.map((row) => row.line);
}

/** Parses a raw Markdown table string directly into a `MarkdownTable` (0-based line indices). */
export function parseTableRaw(raw: string): MarkdownTable | null {
	const lines = raw.replace(/\r\n/g, "\n").split("\n");
	return parseMarkdownTable(lines, 0);
}

/** Cells of a table that stand together, by their first and last row and column. */
export type TableCellRange = {
	minRow: number;
	maxRow: number;
	minCol: number;
	maxCol: number;
};

/** Where a line is after a change, and whether it is there no more: then the place is that of what stands there now. */
type Went = { place: number; gone: boolean };

/**
 * Tells of each line of `was` where it is in `now`: wherever it went, when it is still there word for word; else, as it
 * was changed itself, at its place between those that were not.
 */
function whereLinesWent(was: readonly string[], now: readonly string[]): (at: number) => Went {
	const steps = alignLines(was, now);
	const stayed = new Map<number, number>();
	let [i, j] = [0, 0];
	for (const step of steps ?? []) {
		if (step === LINE_GONE) i++;
		else if (step === LINE_CAME) j++;
		else stayed.set(i++, j++);
	}
	const taken = new Set(stayed.values());
	return (at) => {
		const same = stayed.get(at) ?? (!steps && now[at] === was[at] ? at : now.findIndex((line, place) => line === was[at] && !taken.has(place)));
		if (same >= 0 || !steps) return { place: same >= 0 ? same : at, gone: false };
		// The stretch of lines that differ, between the last that stayed before it and the first behind it.
		let [before, behind] = [at - 1, at + 1];
		while (before >= 0 && !stayed.has(before)) before--;
		while (behind < was.length && !stayed.has(behind)) behind++;
		const begins = before < 0 ? 0 : stayed.get(before)! + 1;
		const ends = behind < was.length ? stayed.get(behind)! : now.length;
		const place = begins + at - before - 1;
		return { place: Math.min(place, Math.max(begins, ends - 1)), gone: place >= ends };
	};
}

/**
 * Where the rows and columns of a table went when it was changed from outside. Kept by its numbers, a cell was another one
 * once a row had come in above it, and the next letters went into that. The columns are known by their heads, and the
 * rows by what they say in the columns that both tables have.
 */
function whereCellsWent(was: MarkdownTable, now: MarkdownTable): { row: (row: number) => Went; col: (col: number) => Went } {
	const [heads, headsNow] = [was.rows[0] ?? [], now.rows[0] ?? []];
	const col = whereLinesWent(heads, headsNow);
	const both = heads.flatMap((head, c) => (headsNow[col(c).place] === head ? [[c, col(c).place] as const] : []));
	const lines = (table: MarkdownTable, side: 0 | 1) => table.rows.slice(1).map((cells) => both.map((pair) => cells[pair[side]] ?? "").join("\u0000"));
	const body = whereLinesWent(lines(was, 0), lines(now, 1));
	return {
		col,
		row: (row) => {
			if (row === 0) return { place: 0, gone: false };
			const went = body(row - 1);
			return { place: went.place + 1, gone: went.gone };
		},
	};
}

/** The place of a cell of `was` in `now`, or null when its row or its column is there no more. */
export function cellAfterChange(was: MarkdownTable, now: MarkdownTable, cell: { row: number; col: number }): { row: number; col: number } | null {
	const went = whereCellsWent(was, now);
	const [row, col] = [went.row(cell.row), went.col(cell.col)];
	return row.gone || col.gone ? null : { row: row.place, col: col.place };
}

/**
 * Where the cells are now that were marked, without those that are gone. Null when none is left, or when they stand in
 * another order: others would be marked with them, and copied.
 */
export function rangeAfterChange(was: MarkdownTable, now: MarkdownTable, range: TableCellRange): TableCellRange | null {
	const went = whereCellsWent(was, now);
	const stretch = (first: number, last: number, where: (at: number) => Went) => {
		const places: number[] = [];
		for (let at = first; at <= last; at++) {
			const { place, gone } = where(at);
			if (gone) continue;
			if (places.length && place <= places.at(-1)!) return null;
			places.push(place);
		}
		return places.length ? ([places[0]!, places.at(-1)!] as const) : null;
	};
	const [rows, cols] = [stretch(range.minRow, range.maxRow, went.row), stretch(range.minCol, range.maxCol, went.col)];
	return rows && cols && { minRow: rows[0], maxRow: rows[1], minCol: cols[0], maxCol: cols[1] };
}

/** Converts a raw GFM cell string into comfortable multi-line editor text (`<br>` → newline, `\|` → `|`). */
export function cellValueForEdit(rawCell: string): string {
	return rawCell
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/\\\|/g, "|");
}

/**
 * The place in a cell's own text `raw` of each place in the box it is edited in (see `cellValueForEdit`): a line break
 * is one there and `<br>` here, a bar `|` there and `\\|` here.
 */
function cellPlaces(raw: string): number[] {
	const places: number[] = [];
	const longer = /<br\s*\/?>|\\\|/iy;
	for (let at = 0; at < raw.length; ) {
		places.push(at);
		longer.lastIndex = at;
		at += longer.exec(raw)?.[0].length ?? 1;
	}
	places.push(raw.length);
	return places;
}

/**
 * What to choose in a cell's box so that `from` to `to` of the cell's own text is chosen: only the caret when the cell
 * ends before `to`, and null when `from` is not in it.
 */
export function chosenInBox(raw: string, from: number, to: number): [number, number] | null {
	if (from < 0 || from > raw.length) return null;
	const places = cellPlaces(raw);
	const inBox = (at: number) => places.findLastIndex((place) => place <= at);
	return [inBox(from), inBox(to <= raw.length ? to : from)];
}

/** The other way: where `start` to `end` of a box that says `value` is in the cell's own text, once that is written. */
export function chosenInCell(raw: string, value: string, start: number, end: number): [number, number] {
	const places = cellPlaces(raw);
	// A cell is written without the blanks before its words.
	const lead = /^[ \t]*/.exec(value)![0].length;
	const inText = (at: number) => places[Math.max(0, Math.min(places.length - 1, at - lead))]!;
	return [inText(start), inText(end)];
}

/** Serializes edited cell text safely back into a single GFM table cell (newlines → `<br>`, every unescaped `|` → `\|`, including inside inline code per GFM §4.10). */
export function serializeTableCell(edited: string): string {
	const singleLine = edited.replace(/\r\n/g, "\n").replace(/\n/g, "<br>").trim();
	let out = "";
	for (let i = 0; i < singleLine.length; i++) {
		if (isUnescapedPipe(singleLine, i, 0)) {
			out += "\\|";
		} else {
			out += singleLine[i]!;
		}
	}
	return out;
}

/** Updates a single cell `(row, col)` in `table` and returns the cleanly formatted `TableEdit`. */
export function updateTableCell(table: MarkdownTable, row: number, col: number, value: string): TableEdit {
	const next = cloneTable(table);
	if (row >= 0 && row < next.rows.length && col >= 0 && col < next.alignments.length) {
		next.rows[row]![col] = serializeTableCell(value);
	}
	return makeEdit(next, Math.max(0, row), Math.max(0, col), false);
}

/** One cell's change as a change of text: `from` and `to` are offsets in the table as it is written. */
export type TableCellTextEdit = { from: number; to: number; insert: string };

/**
 * The edit of one cell `(row, col)` as a change of that cell's own text in `raw`, the table as it is written
 * (`table` is `raw` parsed, see `parseTableRaw`); null when the cell already says `value`.
 *
 * The live table wrote the whole table again, padded, for every letter typed in a cell (`updateTableCell`): the
 * lines the user was not in were rewritten with it, and what a rewrite does not carry was gone from them. Here
 * nothing but the cell is touched: every other line, and the rest of its own line, stays byte for byte.
 *
 * - A cell the row does not have (it is shorter than the header) is written after the row's last cell, with the
 *   empty cells between; nothing is written for it while it is empty.
 * - A value that ends in a backslash gets a space before a pipe that follows it directly, or the backslash would
 *   escape that pipe and join the cell to the next.
 * - The first cell of a row written without a leading pipe is emptied by writing that pipe: left bare, the
 *   row's first separator would be read as one and every cell would move a column to the left.
 */
export function tableCellTextEdit(raw: string, table: MarkdownTable, row: number, col: number, value: string): TableCellTextEdit | null {
	if (row < 0 || row >= table.rows.length || col < 0 || col >= table.alignments.length) return null;
	const lines = raw.split("\n");
	const lineIdx = row === 0 ? 0 : row + 1;
	const lineText = lines[lineIdx];
	if (lineText === undefined) return null;
	let lineStart = 0;
	for (let i = 0; i < lineIdx; i++) lineStart += lines[i]!.length + 1;
	const text = serializeTableCell(value);
	const rowStart = table.prefix && lineText.startsWith(table.prefix) ? table.prefix.length : 0;
	const contentStart = rowStart + (/^[ \t]*/.exec(lineText.slice(rowStart))?.[0].length ?? 0);
	const written = splitTableRow(lineText, table.prefix)?.length ?? 0;

	if (col >= written) {
		if (!text) return null;
		// Before what ends the line (spaces, and the `\r` of a table read with its CRLF line ends).
		const end = lineText.trimEnd().length;
		const closed = end - 1 > contentStart && isUnescapedPipe(lineText, end - 1, contentStart);
		const between = "  |".repeat(col - written);
		const at = lineStart + end;
		return { from: at, to: at, insert: closed ? `${between} ${text} |` : ` |${between} ${text}` };
	}

	const cell = cellRangeInLine(lineText, col, table.prefix);
	const was = lineText.slice(cell.from, cell.to);
	if (was === text) return null;
	// Where the columns are lined up the cell keeps its width for as long as it has blanks to give or to take.
	if (!table.written && text && !text.endsWith("\\")) {
		const blanks = /^ */.exec(lineText.slice(cell.to))![0].length;
		const left = Math.max(1, blanks - (text.length - was.length));
		if (left !== blanks && blanks && /^(?:none|left)$/.test(table.alignments[col]!) && lineText[cell.to + blanks] === "|") {
			return { from: lineStart + cell.from, to: lineStart + cell.to + blanks, insert: text + " ".repeat(left) };
		}
	}
	let insert = text;
	if (!text && col === 0 && lineText[contentStart] !== "|") insert = "|";
	else if (text.endsWith("\\") && lineText[cell.to] === "|") insert = `${text} `;
	return { from: lineStart + cell.from, to: lineStart + cell.to, insert };
}

/** The edits that empty the cells of `range`, each in its own text of `raw` (see `tableCellTextEdit`), from the first on. */
export function emptyCellsEdits(raw: string, table: MarkdownTable, range: TableCellRange): TableCellTextEdit[] {
	const edits: TableCellTextEdit[] = [];
	for (let row = range.minRow; row <= range.maxRow; row++)
		for (let col = range.minCol; col <= range.maxCol; col++) {
			const edit = tableCellTextEdit(raw, table, row, col, "");
			if (edit) edits.push(edit);
		}
	return edits;
}

/** Lines the columns of the table up while keeping cursor in `(row, col)`. */
export function formatTable(table: MarkdownTable, row: number, col: number): TableEdit {
	return makeEdit(cloneTable(table), Math.max(0, row), col, false, formatTableLines(table));
}

/** `Tab` / `Shift+Tab` cell navigation. Moving past the last cell automatically appends a new row. */
export function stepTableCell(table: MarkdownTable, row: number, col: number, dir: 1 | -1): TableEdit {
	const next = cloneTable(table);
	const cols = next.alignments.length;
	const curRow = row < 0 ? 1 : row;
	if (dir === 1) {
		if (col + 1 < cols) return makeEdit(next, curRow, col + 1, true);
		if (curRow + 1 < next.rows.length) return makeEdit(next, curRow + 1, 0, true);
		// At the very last cell: append a new empty body row.
		next.rows.push(Array.from({ length: cols }, () => ""));
		return makeEdit(next, next.rows.length - 1, 0, true);
	}
	if (col > 0) return makeEdit(next, curRow, col - 1, true);
	if (curRow > 0) return makeEdit(next, curRow - 1, cols - 1, true);
	return makeEdit(next, 0, 0, true);
}

/** `Enter` inside a table: formats and advances to the same column in the next row (appending one if on the last row). */
export function enterTableRow(table: MarkdownTable, row: number, col: number): TableEdit {
	const next = cloneTable(table);
	const curRow = row < 0 ? 0 : row;
	if (curRow + 1 < next.rows.length) return makeEdit(next, curRow + 1, col, true);
	next.rows.push(Array.from({ length: next.alignments.length }, () => ""));
	return makeEdit(next, next.rows.length - 1, col, true);
}

/** Inserts an empty row above or below `row` (header row 0 always stays on top). */
export function insertTableRow(table: MarkdownTable, row: number, where: "above" | "below"): TableEdit {
	const next = cloneTable(table);
	const empty = Array.from({ length: next.alignments.length }, () => "");
	const curRow = row < 0 ? 0 : row;
	let insertAt: number;
	if (curRow === 0) {
		// Cannot insert above header row; both "above" and "below" on header insert as first body row.
		insertAt = 1;
	} else {
		insertAt = where === "above" ? curRow : curRow + 1;
	}
	editRows(next, (rows) => rows.splice(insertAt, 0, { cells: empty, extra: [] }));
	return makeEdit(next, insertAt, 0, true);
}

/** Deletes body row `row`. Header row 0 cannot be deleted (returns null). */
export function deleteTableRow(table: MarkdownTable, row: number, col: number): TableEdit | null {
	if (row <= 0 || row >= table.rows.length) return null;
	const next = cloneTable(table);
	editRows(next, (rows) => rows.splice(row, 1));
	const focusRow = Math.min(row, next.rows.length - 1);
	return makeEdit(next, focusRow, col, false);
}

/** Moves body row `row` up (-1) or down (+1). Cannot cross above header row 0. */
export function moveTableRow(table: MarkdownTable, row: number, col: number, dir: -1 | 1): TableEdit | null {
	if (row <= 0 || row >= table.rows.length) return null;
	const target = row + dir;
	if (target < 1 || target >= table.rows.length) return null;
	const next = cloneTable(table);
	editRows(next, (rows) => {
		const tmp = rows[row]!;
		rows[row] = rows[target]!;
		rows[target] = tmp;
	});
	return makeEdit(next, target, col, false);
}

/** Inserts a new empty column left or right of `col`. */
export function insertTableColumn(table: MarkdownTable, row: number, col: number, where: "left" | "right"): TableEdit {
	const next = cloneTable(table);
	const insertAt = where === "left" ? Math.max(0, col) : Math.min(next.alignments.length, col + 1);
	next.alignments.splice(insertAt, 0, "none");
	for (let r = 0; r < next.rows.length; r++) {
		next.rows[r]!.splice(insertAt, 0, r === 0 ? "Column" : "");
	}
	return makeEdit(next, Math.max(0, row), insertAt, true);
}

/** Deletes column `col`. Keeps at least one column (returns null when table has only 1 column). */
export function deleteTableColumn(table: MarkdownTable, row: number, col: number): TableEdit | null {
	if (table.alignments.length <= 1 || col < 0 || col >= table.alignments.length) return null;
	const next = cloneTable(table);
	next.alignments.splice(col, 1);
	for (const r of next.rows) r.splice(col, 1);
	return makeEdit(next, Math.max(0, row), Math.min(col, next.alignments.length - 1), false);
}

/** Moves column `col` left (-1) or right (+1). */
export function moveTableColumn(table: MarkdownTable, row: number, col: number, dir: -1 | 1): TableEdit | null {
	const target = col + dir;
	if (col < 0 || col >= table.alignments.length || target < 0 || target >= table.alignments.length) return null;
	const next = cloneTable(table);
	const tmpAlign = next.alignments[col]!;
	next.alignments[col] = next.alignments[target]!;
	next.alignments[target] = tmpAlign;
	for (const r of next.rows) {
		const tmp = r[col]!;
		r[col] = r[target]!;
		r[target] = tmp;
	}
	return makeEdit(next, Math.max(0, row), target, false);
}

/** Sets alignment (`left` / `center` / `right`) on column `col`. */
export function setTableAlignment(table: MarkdownTable, row: number, col: number, align: TableAlign): TableEdit {
	const next = cloneTable(table);
	if (col >= 0 && col < next.alignments.length) next.alignments[col] = align;
	return makeEdit(next, Math.max(0, row), col, false);
}

/** Sorts body rows (keeping header fixed) by column `col`, numeric-aware. */
export function sortTableByColumn(table: MarkdownTable, row: number, col: number, dir: "asc" | "desc"): TableEdit {
	const next = cloneTable(table);
	if (next.rows.length <= 2) return makeEdit(next, Math.max(0, row), col, false);
	// The keyboard goes with its row.
	let place = Math.max(0, row);
	const strip = (s: string) => s.replace(/[`*_~[\]]/g, "").trim();
	editRows(next, (rows) => {
		const own = rows[place];
		const body = rows.splice(1);
		body.sort((a, b) => {
			const av = strip(a.cells[col] ?? "");
			const bv = strip(b.cells[col] ?? "");
			const cmp = av.localeCompare(bv, undefined, { numeric: true, sensitivity: "base" });
			return dir === "asc" ? cmp : -cmp;
		});
		rows.push(...body);
		if (own) place = rows.indexOf(own);
	});
	return makeEdit(next, place, col, false);
}

/** Builds a clean starter GFM table with `cols` columns and `bodyRows` empty body rows. */
export function createEmptyTable(cols = 3, bodyRows = 2): { text: string; cursorOffset: number } {
	const c = Math.max(1, Math.min(8, cols));
	const r = Math.max(1, Math.min(20, bodyRows));
	const headers = Array.from({ length: c }, (_, i) => `Column ${i + 1}`);
	const table: MarkdownTable = {
		startLine: 0,
		endLine: r + 1,
		prefix: "",
		alignments: Array.from({ length: c }, () => "none"),
		rows: [headers, ...Array.from({ length: r }, () => Array.from({ length: c }, () => ""))],
	};
	const lines = formatTableLines(table);
	const text = lines.join("\n");
	const first = cellRangeInLine(lines[0]!, 0);
	return { text, cursorOffset: first.from };
}

/** What the commands for a table do to the row or the column of a cell: in a drawn table, in the text of one and in the plain source. */
export const TABLE_STEPS: Readonly<Partial<Record<string, (table: MarkdownTable, row: number, col: number) => TableEdit | null>>> = {
	"md-table-format": formatTable,
	"md-table-row-above": (table, row) => insertTableRow(table, row, "above"),
	"md-table-row-below": (table, row) => insertTableRow(table, row, "below"),
	"md-table-row-del": deleteTableRow,
	"md-table-row-up": (table, row, col) => moveTableRow(table, row, col, -1),
	"md-table-row-down": (table, row, col) => moveTableRow(table, row, col, 1),
	"md-table-col-left": (table, row, col) => insertTableColumn(table, row, col, "left"),
	"md-table-col-right": (table, row, col) => insertTableColumn(table, row, col, "right"),
	"md-table-col-del": deleteTableColumn,
	"md-table-col-move-left": (table, row, col) => moveTableColumn(table, row, col, -1),
	"md-table-col-move-right": (table, row, col) => moveTableColumn(table, row, col, 1),
	"md-table-align-left": (table, row, col) => setTableAlignment(table, row, col, "left"),
	"md-table-align-center": (table, row, col) => setTableAlignment(table, row, col, "center"),
	"md-table-align-right": (table, row, col) => setTableAlignment(table, row, col, "right"),
	"md-table-sort-asc": (table, row, col) => sortTableByColumn(table, row, col, "asc"),
	"md-table-sort-desc": (table, row, col) => sortTableByColumn(table, row, col, "desc"),
};

/** Where such a step is done for the cells that are marked, one after the other. */
function placesOf(step: string, { minRow, maxRow, minCol, maxCol }: TableCellRange): [row: number, col: number][] {
	const each = (count: number, at: (i: number) => [number, number]) => Array.from({ length: count + 1 }, (_, i) => at(i));
	const [rows, cols] = [maxRow - minRow, maxCol - minCol];
	switch (step) {
		// The next one is in its place then.
		case "md-table-row-del": return each(rows, () => [minRow, minCol]);
		case "md-table-col-del": return each(cols, () => [minRow, minCol]);
		case "md-table-row-below": return [[maxRow, minCol]];
		case "md-table-col-right": return [[minRow, maxCol]];
		// The foremost one first, so that the row beside them ends up behind them all.
		case "md-table-row-up": return each(rows, (i) => [minRow + i, minCol]);
		case "md-table-row-down": return each(rows, (i) => [maxRow - i, minCol]);
		case "md-table-col-move-left": return each(cols, (i) => [minRow, minCol + i]);
		case "md-table-col-move-right": return each(cols, (i) => [minRow, maxCol - i]);
		case "md-table-align-left":
		case "md-table-align-center":
		case "md-table-align-right": return each(cols, (i) => [minRow, minCol + i]);
		default: return [[minRow, minCol]];
	}
}

/** Does such a step for all rows or columns that are marked, as one change. Null where it cannot be done for all of them. */
export function tableStepOn(step: string, table: MarkdownTable, cells: TableCellRange): TableEdit | null {
	let latest: MarkdownTable | null = table;
	let edit: TableEdit | null = null;
	for (const [row, col] of placesOf(step, cells)) {
		edit = latest && (TABLE_STEPS[step]?.(latest, row, col) ?? null);
		if (!edit) return null;
		latest = parseTableRaw(edit.text);
	}
	return edit && { ...edit, startLine: table.startLine, endLine: table.endLine };
}

/** Where cells that are marked are after such a step, if they are to stay so: moved once, they can be moved on. */
export function markedAfter(step: string, cells: TableCellRange): TableCellRange | null {
	const [down, right] = [{ up: -1, down: 1 }[/-row-(up|down)$/.exec(step)?.[1] ?? ""] ?? 0, { left: -1, right: 1 }[/-move-(left|right)$/.exec(step)?.[1] ?? ""] ?? 0];
	if (!down && !right && !step.startsWith("md-table-align-")) return null;
	return { minRow: cells.minRow + down, maxRow: cells.maxRow + down, minCol: cells.minCol + right, maxCol: cells.maxCol + right };
}

/** What is chosen of an edit's text after such a step: the cells that were chosen before, where they stay so, or the one it was done to. */
export function chosenAfter(step: string, edit: TableEdit, cells: TableCellRange, prefix: string): { from: number; to: number } {
	const stay = cells.maxRow > cells.minRow || cells.maxCol > cells.minCol ? markedAfter(step, cells) : null;
	if (!stay) return focusRangeInTableEdit(edit, prefix);
	const cellAt = (row: number, col: number) => {
		const line = row <= 0 ? 0 : row + 1;
		const start = edit.lines.slice(0, line).reduce((all, each) => all + each.length + 1, 0);
		const { from, to } = cellRangeInLine(edit.lines[line]!, col, prefix);
		return { from: start + from, to: start + to, start, end: start + edit.lines[line]!.length };
	};
	// Of several rows whole lines are chosen.
	const [first, last] = [cellAt(stay.minRow, stay.minCol), cellAt(stay.maxRow, stay.maxCol)];
	return stay.maxRow > stay.minRow ? { from: first.start, to: last.end } : { from: first.from, to: last.to };
}

/** The table at a place of a text, by its line and what stands before it there, both from 0, and the cell. None in a block of code. */
export function tableAt(text: string, line: number, before: number): { table: MarkdownTable; row: number; col: number } | null {
	const lines = text.split("\n");
	const at = lines.slice(0, line).reduce((all, each) => all + each.length + 1, before);
	if (fenced(text).some(([from, to]) => at >= from && at <= to)) return null;
	const table = parseMarkdownTable(lines, line);
	return table && { table, row: docLineToTableRow(table, line), col: locateTableCell(lines[line]!, before, table.alignments.length, table.prefix) };
}

/**
 * The table in what is chosen of a text, and which of its cells: whole rows where it goes over several lines, and the
 * cells it touches where it stays in one. A line of which nothing is chosen but its beginning does not count.
 */
export function cellsChosen(text: string, from: { line: number; before: number }, to: { line: number; before: number }): { table: MarkdownTable; cells: TableCellRange } | null {
	const last = to.line > from.line && !to.before ? to.line - 1 : to.line;
	const lines = text.split("\n", last + 1);
	let first = from.line;
	while (first < last && !lines[first]!.includes("|")) first++;
	const at = tableAt(text, first, first === from.line ? from.before : 0);
	if (!at) return null;
	const { table, row, col } = at;
	if (last === from.line) {
		const end = to.line > from.line ? col : locateTableCell(lines[first]!, to.before, table.alignments.length, table.prefix);
		return { table, cells: { minRow: row, maxRow: row, minCol: Math.min(col, end), maxCol: Math.max(col, end) } };
	}
	const end = docLineToTableRow(table, Math.min(last, table.endLine));
	// The line under the heading is no row: those below it are.
	return { table, cells: { minRow: row < 0 && end > 0 ? 1 : row, maxRow: Math.max(row, end), minCol: col, maxCol: col } };
}

/** What to say when such a step was asked for and changed nothing. A row at the top that cannot go further up needs no word. */
export function whyNoTableStep(step: string, at: { row: number } | null): string {
	if (!at) return "Put the cursor in a table first.";
	if (/-row-(?:del|up|down)$/.test(step) && at.row <= 0) return "A table keeps its heading row.";
	return step === "md-table-col-del" ? "A table keeps at least one column." : "";
}
