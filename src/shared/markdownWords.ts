// Where the words stand in a part of a Markdown document that a mark can be put around: bold, italic, struck, code.
import { fenced } from "./catalog";
import { bodyOffset } from "./frontMatter";
import { cellRangeInLine, parseMarkdownTable, splitTableRow, type MarkdownTable } from "./markdownTables";
import { behindMarks } from "./markdownText";

/** What stands before a footnote's words. */
const BEFORE_WORDS = /^\[\^[^\]\s]+\]:[ \t]*/;
/** The first line of a callout. Its title is drawn as it is written, marks and all. */
const TITLE = /^(?:[ \t]*>)+[ \t]*\[![\w-]+\]/;
/** A rule across the page, and the line under a heading. */
const NO_WORDS = /^(?:=+|-{2,}|([-*_])(?:[ \t]*\1){2,})$/;

/**
 * The runs of words between two places, each with its own marks: Markdown ends bold with its paragraph. A line of a list,
 * a quote or a heading is one from behind its sign, a cell of a table is one, and lines of prose that belong together
 * are one. Code, a callout's title and what stands above the document have none.
 */
export function wordRuns(text: string, from: number, to: number): [number, number][] {
	const [lines, code, body] = [text.split("\n"), fenced(text), bodyOffset(text)];
	const runs: [number, number][] = [];
	let table: MarkdownTable | null = null;
	/** Whether the last one goes on in the line below. */
	let prose = false;
	for (let i = 0, at = 0; i < lines.length && at < to; at += lines[i++]!.length + 1) {
		const line = lines[i]!;
		if (at + line.length <= from) continue;
		const add = (start: number, end: number, isProse: boolean) => {
			const goesOn = isProse && prose;
			prose = isProse;
			[start, end] = [Math.max(start, from), Math.min(end, to)];
			while (start < end && /\s/.test(text[start]!)) start++;
			while (end > start && /\s/.test(text[end - 1]!)) end--;
			// Another cell of the line, or what stands before the choice, has no part in it.
			if (start >= end) return;
			if (goesOn && runs.length) runs[runs.length - 1]![1] = end;
			else runs.push([start, end]);
		};
		if (at < body || TITLE.test(line) || NO_WORDS.test(line.trim()) || !line.trim() || code.some(([start, end]) => at >= start && at <= end)) {
			prose = false;
			continue;
		}
		if (!table || i > table.endLine) table = line.includes("|") ? parseMarkdownTable(lines, i) : null;
		if (table) {
			prose = false;
			if (i === table.startLine + 1) continue;
			for (let col = 0; col < (splitTableRow(line, table.prefix)?.length ?? 0); col++) {
				const cell = cellRangeInLine(line, col, table.prefix);
				add(at + cell.from, at + cell.to, false);
			}
			continue;
		}
		const marks = behindMarks(line);
		const begins = marks + (BEFORE_WORDS.exec(line.slice(marks))?.[0].length ?? 0);
		add(at + begins, at + line.length, begins === 0);
	}
	return runs;
}
