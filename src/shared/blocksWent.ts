// Where the tables and callouts of a document went when it was changed: which one after the change is which one before.

/** What a block says, without the blanks and bars that only line it up. */
const plain = (text: string) => text.replace(/[ \t|:-]+/g, " ");
const firstLine = (text: string) => text.slice(0, text.indexOf("\n") >>> 0);

/** How many of the words of the shorter of two texts the other one has, too, from none (0) to all (1). */
function alike(a: string, b: string): number {
	const words = (text: string) => text.match(/[\p{L}\p{N}]+/gu) ?? [];
	const [some, others] = [words(a), words(b)];
	const left = new Map<string, number>();
	for (const word of others) left.set(word, (left.get(word) ?? 0) + 1);
	const both = some.filter((word) => {
		const more = left.get(word) ?? 0;
		left.set(word, more - 1);
		return more > 0;
	});
	const least = Math.min(some.length, others.length);
	return least ? both.length / least : Number(some.length === others.length);
}

/**
 * Tells for each block of `was` which one of `now` it is, or `null` when it is gone. One that says the same is the same.
 * Of the others, those that are most alike belong together: one that stands where the old one stood (`stands`) with the
 * same head, or with half of its words; one elsewhere with most of them. What was being written in one that is gone went
 * on in another at the far end of the document.
 */
export function whereBlocksWent(was: readonly string[], now: readonly string[], stands: (from: number, to: number) => boolean = () => false): (number | null)[] {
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
	const left = [...was.keys()].filter((from) => went[from] === null);
	const pairs = left.flatMap((from) =>
		[...free].flatMap((to) => {
			const much = alike(before[from]!, after[to]!);
			const same = stands(from, to) ? much >= 0.5 || firstLine(before[from]!) === firstLine(after[to]!) : much > 0.6;
			return same ? [{ from, to, much }] : [];
		}),
	);
	for (const { from, to } of pairs.sort((a, b) => b.much - a.much)) if (went[from] === null && free.has(to)) pair(from, to);
	return went;
}
