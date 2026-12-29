function timeOf<T>(call: (text: T) => unknown, texts: T[]): number {
	const start = performance.now();
	for (const text of texts) call(text);
	return performance.now() - start;
}

/**
 * Whether the work doubles with every part of the text or two, so that it would never be done with a hundred of them.
 * That is found at a few: forty parts take no time worth the name where it does not.
 */
export function explodes<T = string>(textOf: (parts: number) => T, call: (text: T) => unknown, most = 40): boolean {
	for (let parts = 2; parts <= most; parts += 2) {
		// Ten times running: a busy machine stops a call for as long now and then.
		for (let slow = 0; timeOf(call, [textOf(parts)]) > 50; ) if (++slow === 10) return true;
	}
	return false;
}

/** The clock of Windows goes in steps of a ten-thousandth of a millisecond: what is over in a hundred of them has no time to compare. */
const TOO_QUICK = 0.01;

/**
 * The two are timed in turn and the quickest time of each counts: a pause makes a time longer, never shorter. What
 * takes less than a millisecond is timed two hundred times whatever is said. And an answer over the limit is not taken
 * at once: a machine that was busy all through those rounds is timed for five seconds more, or until the call was seen
 * to be quick.
 */
function timings(rounds: number) {
	let [short, long, done] = [Infinity, Infinity, 0];
	const begun = performance.now();
	const tooQuick = () => long < TOO_QUICK;
	return {
		goOn: () => done < rounds || (long < 1 && done < 200) || (!tooQuick() && long / short >= LINEAR && performance.now() - begun < 5_000),
		tooQuick,
		took(shorts: number, longs: number) {
			[short, long, done] = [Math.min(short, shorts), Math.min(long, longs), done + 1];
		},
		growth: () => long / short,
	};
}

/**
 * How the work of a call grows with the length of its text: a text of 100 parts read sixteen times against one of 1600
 * read once. About 1 where the work grows with the length, and 16 where it grows with its square. A limit in
 * milliseconds says how busy the computer is instead.
 *
 * Each call is given a text made for it: what the app keeps of a text that it has seen would hide the first reading of
 * it, and that is the one a person waits for. `rounds` is how often the two are timed. Fewer do for a call that takes
 * tens of milliseconds: a slow way is far from a quick one there, and twelve rounds of it take long.
 *
 * What is too quick for the clock with texts of these lengths is asked with ten times as many parts, and a hundred times.
 */
export function growth<T = string>(textOf: (parts: number) => T, call: (text: T) => unknown, rounds = 12): number {
	if (explodes(textOf, call)) return Infinity;
	for (let size = 1; ; size *= 10) {
		const timed = timings(rounds);
		while (timed.goOn()) timed.took(timeOf(call, Array.from({ length: 16 }, () => textOf(100 * size))), timeOf(call, [textOf(1600 * size)]));
		if (!timed.tooQuick() || size === 100) return timed.growth();
	}
}

/** The same of work that is waited for, such as a command of the backend. */
export async function growthOfWork<T>(partsOf: (parts: number) => T, work: (of: T) => Promise<unknown>, rounds = 3): Promise<number> {
	const time = async (of: T[]) => {
		const start = performance.now();
		for (const each of of) await work(each);
		return performance.now() - start;
	};
	const timed = timings(rounds);
	while (timed.goOn()) timed.took(await time(Array.from({ length: 16 }, () => partsOf(100))), await time([partsOf(1600)]));
	return timed.growth();
}

/** Below this the work grows with the length: as far from 1 as from 16. */
export const LINEAR = 4;

/**
 * How many cells of number tables a call makes. For a comparison of two texts that is its work: a table of every line
 * against every line has the product of their lengths, and is counted here without a clock.
 * Work in plain lists is not seen: ask for the growth of the call beside it.
 */
export function cellsMade(call: () => unknown): number {
	const kinds = ["Uint8Array", "Uint16Array", "Uint32Array", "Int32Array", "Float64Array"] as const;
	const real = kinds.map((kind) => globalThis[kind]);
	let cells = 0;
	kinds.forEach((kind, at) => {
		(globalThis as any)[kind] = new Proxy(real[at]!, {
			construct(Kind: any, args) {
				const made = new Kind(...args);
				// A window on cells that are there already makes none.
				if (typeof args[0] === "number") cells += made.length;
				return made;
			},
		});
	});
	try {
		call();
	} finally {
		kinds.forEach((kind, at) => ((globalThis as any)[kind] = real[at]));
	}
	return cells;
}

/**
 * How many characters of `text` a call goes through with `indexOf`, which is all the work of a scanner made of it. It is over in
 * a few steps of the clock of Windows, which says nothing then. A scanner made another way is counted as Infinity: ask for the
 * growth of that one.
 */
export function charactersSearched(text: string, call: (text: string) => unknown): number {
	const { indexOf } = String.prototype;
	let searched = 0;
	String.prototype.indexOf = function (this: string, words: string, from = 0) {
		const at = indexOf.call(this, words, from);
		searched += (at < 0 ? this.length : at + words.length) - from;
		return at;
	};
	try {
		call(text);
	} finally {
		String.prototype.indexOf = indexOf;
	}
	return searched || Infinity;
}

/**
 * How many matches of a regular expression a search begins when its time is up as soon as the first one has ended: the
 * clock that the app reads is put on by an hour then. One, where the clock is looked at before the next.
 */
export async function matchesBegun(expression: string, search: () => Promise<unknown>): Promise<number> {
	const { exec } = RegExp.prototype;
	const { now } = performance;
	let begun = 0;
	let ended = 0;
	RegExp.prototype.exec = function (text: string) {
		if (this.source !== expression) return exec.call(this, text);
		begun++;
		const found = exec.call(this, text);
		ended++;
		return found;
	};
	performance.now = () => now.call(performance) + (ended ? 3_600_000 : 0);
	try {
		await search();
	} finally {
		RegExp.prototype.exec = exec;
		performance.now = now;
	}
	return begun;
}

/**
 * The longest time-out of the app, in milliseconds, that `work` waited for: of those that were set while it ran, the ones
 * that came. How soon a thing is there is asked so without a clock: a busy machine makes every wait longer, and this one
 * says how long the app means to wait. What a test sets itself counts too, so its own waits are to be short ones.
 */
export async function longestWait(work: () => Promise<unknown>): Promise<number> {
	const { setTimeout: timer } = globalThis;
	const { sleep } = Bun;
	let longest = 0;
	const came = (ms: number) => void (longest = Math.max(longest, ms));
	(globalThis as any).setTimeout = (call: (...args: any[]) => void, ms = 0, ...args: any[]) => timer(() => (came(ms), call(...args)), ms);
	(Bun as any).sleep = (ms: number | Date) => sleep(ms).then(() => came(typeof ms === "number" ? ms : 0));
	try {
		await work();
	} finally {
		globalThis.setTimeout = timer;
		(Bun as any).sleep = sleep;
	}
	return longest;
}

/**
 * Work that must not wait for a time-out: those of the app of `from` milliseconds or more never come while it runs. Where
 * it needs one to go on it does not end, on any machine, and where it does not it ends on the slowest one.
 */
export async function withoutTimeouts<T>(from: number, work: () => Promise<T>): Promise<T> {
	const { setTimeout: timer } = globalThis;
	const { sleep } = Bun;
	(globalThis as any).setTimeout = (call: (...args: any[]) => void, ms = 0, ...args: any[]) => timer(call, ms >= from ? 2 ** 31 - 1 : ms, ...args);
	(Bun as any).sleep = (ms: number | Date) => (typeof ms === "number" && ms >= from ? new Promise(() => {}) : sleep(ms));
	try {
		return await work();
	} finally {
		globalThis.setTimeout = timer;
		(Bun as any).sleep = sleep;
	}
}
