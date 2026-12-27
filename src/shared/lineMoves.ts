// Where a line of a script is after a change to its text. A breakpoint goes with it (ADR 0055).

/** A change as the code editor tells it: what stood in the range is `text` now. Lines and columns count from 1. */
export type LineEdit = { range: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }; text: string };

/** The line a line is now. `itself` is false where that is only the place at which it was, with another line there. */
export type LineNow = { line: number; itself: boolean };

/** A line as it is told among others: laid out anew, or with its keywords in capitals, it is still that line. */
const told = (line: string): string => line.replace(/\s+/g, "").toLowerCase();

const newLines = (text: string): number => text.split(/\r\n?|\n/).length - 1;

/** A stretch of whole lines that changes touch, and what it is afterwards. */
type Stretch = { from: number; to: number; now: number; edits: { edit: LineEdit; adds: number }[] };

/**
 * Tells of each line of `was` where it is in `now`, which is `was` with these edits made. Null when it was taken out.
 *
 * It is where its words are: taken out here and put in there in one step, as when lines are sorted or moved, it is the
 * line that says the same. Otherwise it is where its first letter went, or its last one if that is all that is left.
 */
export function linesAfter(was: readonly string[], now: readonly string[], edits: readonly LineEdit[]): (line: number) => LineNow | null {
	const stretches: Stretch[] = [];
	let moved = 0;
	const inOrder = [...edits].sort((a, b) => a.range.startLineNumber - b.range.startLineNumber || a.range.startColumn - b.range.startColumn || a.range.endLineNumber - b.range.endLineNumber || a.range.endColumn - b.range.endColumn);
	for (const edit of inOrder) {
		const { startLineNumber: from, endLineNumber: to } = edit.range;
		const adds = newLines(edit.text) - (to - from);
		const last = stretches.at(-1);
		if (last && from <= last.to) {
			last.to = Math.max(last.to, to);
			last.edits.push({ edit, adds });
		} else stretches.push({ from, to, now: from + moved, edits: [{ edit, adds }] });
		moved += adds;
	}

	/** The lines in all that was changed that say the same, in their order: by what they say, before and after. */
	const alike = (all: readonly string[], ends: (stretch: Stretch) => [number, number]) => {
		const found = new Map<string, number[]>();
		for (const stretch of stretches) {
			const [first, last] = ends(stretch);
			for (let line = first; line <= last; line++) {
				const says = told(all[line - 1] ?? "");
				if (says) found.set(says, [...(found.get(says) ?? []), line]);
			}
		}
		return found;
	};
	let lines: { before: Map<string, number[]>; after: Map<string, number[]> } | null = null;

	return (line) => {
		const stretch = stretches.find(({ to }) => line <= to);
		if (!stretch) return { line: line + moved, itself: true };
		if (line < stretch.from) return { line: line + stretch.now - stretch.from, itself: true };
		const text = was[line - 1] ?? "";
		const says = told(text);
		lines ??= {
			before: alike(was, ({ from, to }) => [from, to]),
			after: alike(now, ({ from, to, now, edits }) => [now, now + to - from + edits.reduce((all, { adds }) => all + adds, 0)]),
		};
		const [before, after] = [lines.before.get(says) ?? [], lines.after.get(says) ?? []];
		if (says && before.length === after.length) return { line: after[before.indexOf(line)]!, itself: true };

		/** The line of the stretch that a place is in, after the edits in front of it. */
		const lineOf = (at: number, column: number) =>
			stretch.edits.reduce(
				(now, { edit: { range }, adds }) => (range.endLineNumber < at || (range.endLineNumber === at && range.endColumn <= column) ? now + adds : now),
				stretch.now + at - stretch.from,
			);
		/** The edit that took out what stood from one column to another. */
		const taken = (from: number, to: number) =>
			stretch.edits.find(
				({ edit: { range } }) =>
					(range.startLineNumber < line || (range.startLineNumber === line && range.startColumn <= from)) && (range.endLineNumber > line || (range.endLineNumber === line && range.endColumn >= to)),
			)?.edit;
		if (!says) {
			// An empty line is gone with the line end behind it, or the one in front of it.
			const gone = stretch.edits.some(
				({ edit: { range } }) =>
					(range.endLineNumber > line && (range.startLineNumber < line || (range.startLineNumber === line && range.startColumn === 1))) ||
					(range.startLineNumber < line && range.endLineNumber === line && range.endColumn > text.length),
			);
			return gone ? null : { line: lineOf(line, 1), itself: true };
		}
		const [first, last] = [text.length - text.trimStart().length + 1, text.trimEnd().length];
		for (const column of [first, last]) if (!taken(column, column + 1)) return { line: lineOf(line, column), itself: true };
		const { range, text: instead } = taken(first, first + 1)!;
		const begins = lineOf(range.startLineNumber, range.startColumn);
		// Written over within itself, it is still a line.
		if (range.startLineNumber === range.endLineNumber) return { line: begins, itself: true };
		const place = begins + Math.min(line - range.startLineNumber, newLines(instead));
		return told(instead) && told(now[place - 1] ?? "") ? { line: place, itself: false } : null;
	};
}
