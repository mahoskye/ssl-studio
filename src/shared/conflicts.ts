// The places in a file where two sides of a merge changed the same lines, as git marks them. Kept free of the editor:
// it draws them and offers what can be done (view/editor/conflictMarks.ts). Lines are counted from 1.

export type Conflict = {
	/** The lines of git's marks: `<<<<<<<`, `=======` and `>>>>>>>`, and `|||||||` where git was told to show what was there before. */
	start: number;
	base?: number;
	middle: number;
	end: number;
	/** What git calls the two sides: "HEAD", "pipettes". */
	current: string;
	incoming: string;
	/** A line of either side looks like git's own `=======` (a heading underlined in Markdown): where one side ends is not known. */
	unclear?: true;
};

/** The conflicts of a file, in order. One whose marks are not whole, since somebody is settling it by hand, is none. */
export function conflictsIn(lines: readonly string[]): Conflict[] {
	const found: Conflict[] = [];
	let open: Partial<Conflict> | undefined;
	lines.forEach((line, at) => {
		const n = at + 1;
		const mark = /^([<|=>])\1{6}(?: (.*))?\r?$/.exec(line);
		if (!mark) return;
		const name = mark[2]?.trim() ?? "";
		if (mark[1] === "<") open = { start: n, current: name };
		else if (!open) return;
		else if (mark[1] === "|" && !open.middle) open.base = n;
		else if (mark[1] === "=" && open.middle) open.unclear = true;
		else if (mark[1] === "=") open.middle = n;
		else if (mark[1] === ">" && open.middle) {
			found.push({ ...open, end: n, incoming: name } as Conflict);
			open = undefined;
		}
	});
	return found;
}

export type Side = "current" | "incoming" | "both";

/** The lines that stay when a side is taken. Both: what was here first, then what comes in. */
export function linesTaken(lines: readonly string[], conflict: Conflict, side: Side): string[] {
	const current = lines.slice(conflict.start, (conflict.base ?? conflict.middle) - 1);
	const incoming = lines.slice(conflict.middle, conflict.end - 1);
	return side === "current" ? current : side === "incoming" ? incoming : [...current, ...incoming];
}

/** The edits that take a side in some of a text's conflicts. Their lines go with their ends, so that no empty line is left. */
export const takingEdits = (lines: readonly string[], conflicts: readonly Conflict[], side: Side, eol: string) =>
	conflicts.map((conflict) => {
		const taken = linesTaken(lines, conflict, side);
		const last = conflict.end === lines.length;
		return {
			range: last ? { startLineNumber: conflict.start, startColumn: 1, endLineNumber: conflict.end, endColumn: lines.at(-1)!.length + 1 } : { startLineNumber: conflict.start, startColumn: 1, endLineNumber: conflict.end + 1, endColumn: 1 },
			text: taken.join(eol) + (last || !taken.length ? "" : eol),
		};
	});

/** The conflict to go to from a line: the next one after it or the last one before, round the ends. */
export function conflictFrom<T extends { start: number }>(conflicts: readonly T[], line: number, back = false): T | undefined {
	return back ? (conflicts.findLast((each) => each.start < line) ?? conflicts.at(-1)) : (conflicts.find((each) => each.start > line) ?? conflicts[0]);
}
