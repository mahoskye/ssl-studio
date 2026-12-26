// What the person changes in a file while the agent works in it stays as the person has it (ADR 0094). An agent that reads
// the file again finds it other than it wrote it, and takes the difference for a mistake: it put a wrong line back over
// the correction of it, and header lines that had been deleted, just before they were committed.

/** Compared without blanks: a passage that was only laid out anew is the same one. */
const bare = (text: string) => text.replace(/\s+/g, "");
const times = (text: string, part: string) => (part ? text.split(part).length - 1 : 0);
const linesOf = (text: string) => text.replace(/\r\n/g, "\n").split("\n");

/** Each stretch in which two texts differ: the lines that went and the ones that came. */
export function stretches(before: readonly string[], after: readonly string[], maxCells = 4_000_000): { gone: string[]; came: string[] }[] {
	let head = 0;
	while (head < before.length && head < after.length && before[head] === after[head]) head++;
	let tail = 0;
	while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
	const a = before.slice(head, before.length - tail);
	const b = after.slice(head, after.length - tail);
	if (!a.length && !b.length) return [];
	if (a.length * b.length > maxCells) return [{ gone: a, came: b }];
	// The longest run of lines both have in order, from the end, so that walking forward can follow it.
	const width = b.length + 1;
	const table = new Uint32Array((a.length + 1) * width);
	for (let i = a.length - 1; i >= 0; i--)
		for (let j = b.length - 1; j >= 0; j--) table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
	const found: { gone: string[]; came: string[] }[] = [];
	let open: { gone: string[]; came: string[] } | null = null;
	for (let i = 0, j = 0; i < a.length || j < b.length; ) {
		if (i < a.length && j < b.length && a[i] === b[j]) {
			open = null;
			i++, j++;
			continue;
		}
		if (!open) found.push((open = { gone: [], came: [] }));
		if (j >= b.length || (i < a.length && table[(i + 1) * width + j]! >= table[i * width + j + 1]!)) open.gone.push(a[i++]!);
		else open.came.push(b[j++]!);
	}
	return found;
}

type Theirs = { written: string[]; removed: string[][] };
const MOST = 6;
const shown = (lines: readonly string[]) => [...lines.slice(0, MOST).map((line) => `  ${line.trim().slice(0, 160)}`), ...(lines.length > MOST ? [`  and ${lines.length - MOST} more`] : [])].join("\n");

/** What is the person's in the files the agent works in, for one turn: the next question may ask for anything. */
export function theirLines() {
	const seen = new Map<string, string>();
	const theirs = new Map<string, Theirs>();

	/** The lines of theirs that `text` still has, and the passages of the agent's that they took out and that are still out. */
	const standing = (path: string, text: string): Theirs => {
		const all = bare(text);
		const { written, removed } = theirs.get(path) ?? { written: [], removed: [] };
		return {
			written: written.filter((line) => all.includes(bare(line))),
			removed: removed.map((run) => run.filter((line) => !all.includes(bare(line)))).filter((run) => run.length),
		};
	};

	return {
		/** The agent has read the file, or left it so: any other text it has later is somebody else's. */
		left: (path: string, text: string) => void seen.set(path, text),
		/** The file as the agent finds it. What differs from how it last saw it, the person has done. */
		found(path: string, now: string) {
			const last = seen.get(path);
			seen.set(path, now);
			if (last === undefined || last === now) return;
			const own = theirs.get(path) ?? { written: [], removed: [] };
			for (const { gone, came } of stretches(linesOf(last), linesOf(now))) {
				if (bare(gone.join("")) === bare(came.join(""))) continue;
				own.written.push(...came.filter((line) => bare(line) && !own.written.includes(line)));
				const out = gone.filter((line) => bare(line));
				if (out.length) own.removed.push(out);
			}
			theirs.set(path, own);
		},
		/** What is said with the text of a file in which something is theirs. */
		said(path: string, text: string): string {
			const { written, removed } = standing(path, text);
			if (!written.length && !removed.length) return "";
			return ["(The user has changed this file while you work, and wants it so.", ...(written.length ? [`Written by the user:\n${shown(written)}`] : []), ...(removed.length ? [`Taken out by the user:\n${shown(removed.flat())}`] : []), "Leave these as they are.)"].join("\n");
		},
		/** Why an edit is not made: it takes away what the person wrote, or puts back what they took out. */
		refusal(path: string, now: string, next: string): string | null {
			const { written, removed } = standing(path, now);
			const [had, has] = [bare(now), bare(next)];
			const lost = written.filter((line) => times(has, bare(line)) < Math.min(times(had, bare(line)), written.filter((other) => bare(other) === bare(line)).length));
			const back = removed.filter((run) => run.filter((line) => has.includes(bare(line))).length > run.length / 2).flat();
			if (!lost.length && !back.length) return null;
			return [
				"Not changed: the user has been at these lines while you work, and they stay as the user has them.",
				...(lost.length ? [`Your edit takes away what the user wrote:\n${shown(lost)}`] : []),
				...(back.length ? [`Your edit puts back what the user took out:\n${shown(back)}`] : []),
				"Go on without them. If what was asked for cannot be done so, say that in your answer.",
			].join("\n");
		},
	};
}
