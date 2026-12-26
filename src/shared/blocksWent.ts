// Where the tables and callouts of a document went when it was changed: which one after the change is which one before.

/** What a block says, without the blanks and bars that only line it up. */
const plain = (text: string) => text.replace(/[ \t|:-]+/g, " ");

/** How much of the shorter of two texts the other one has, too: lines that both have, or the same beginning and end. */
function alike(a: string, b: string): number {
	const lines = (text: string) => text.split("\n").filter((line) => /[^\s>]/.test(line));
	const [some, others] = [lines(a), new Set(lines(b))];
	const both = some.filter((line) => others.has(line)).length / Math.max(1, Math.min(some.length, others.size));
	const least = Math.min(a.length, b.length);
	let [start, end] = [0, 0];
	while (start < least && a[start] === b[start]) start++;
	while (end < least - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
	return Math.max(both, (start + end) / Math.max(1, least));
}

/**
 * Tells for each block of `was` which one of `now` it is, or `null` when it is gone. One that says the same is the same.
 * Of the others, those that are most alike belong together; and where as many are left as there were, each is what stands
 * at its place.
 */
export function whereBlocksWent(was: readonly string[], now: readonly string[]): (number | null)[] {
	const went: (number | null)[] = was.map(() => null);
	const [before, after] = [was.map(plain), now.map(plain)];
	const free = new Set(now.keys());
	const pair = (from: number, to: number) => void ((went[from] = to), free.delete(to));
	for (const same of [(from: number, to: number) => was[from] === now[to], (from: number, to: number) => before[from] === after[to]])
		for (const from of was.keys()) {
			if (went[from] !== null) continue;
			const to = [...free].find((each) => same(from, each));
			if (to !== undefined) pair(from, to);
		}
	const left = () => [...was.keys()].filter((from) => went[from] === null);
	const pairs = left().flatMap((from) => [...free].map((to) => ({ from, to, much: alike(before[from]!, after[to]!) })));
	for (const { from, to, much } of pairs.sort((a, b) => b.much - a.much)) if (much >= 0.5 && went[from] === null && free.has(to)) pair(from, to);
	const [olds, news] = [left(), [...free]];
	if (olds.length === news.length) olds.forEach((from, i) => pair(from, news[i]!));
	return went;
}
