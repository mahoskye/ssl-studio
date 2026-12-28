/**
 * How the work of a call grows with the length of its text: a text of 100 parts read sixteen times against one of 1600
 * read once. About 1 where the work grows with the length, and 16 where it grows with its square. A limit in
 * milliseconds says how busy the computer is instead. The two are timed in turn and the quickest time of each counts:
 * a pause makes a time longer, never shorter.
 */
export function growth(textOf: (parts: number) => string, call: (text: string) => unknown): number {
	const short = textOf(100);
	const long = textOf(1600);
	const time = (text: string, times: number) => {
		const start = performance.now();
		for (let i = 0; i < times; i++) call(text);
		return performance.now() - start;
	};
	// Work that doubles with every part would never be done with 100: it is found at a few.
	for (let parts = 2; parts <= 40; parts += 2) if (Math.min(time(textOf(parts), 1), time(textOf(parts), 1)) > 50) return Infinity;
	let [shorts, longs] = [Infinity, Infinity];
	for (let i = 0; i < 12; i++) {
		shorts = Math.min(shorts, time(short, 16));
		longs = Math.min(longs, time(long, 1));
	}
	return longs / shorts;
}

/** Below this the work grows with the length: as far from 1 as from 16. */
export const LINEAR = 4;
