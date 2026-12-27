// What the person changes in a file while the agent works in it stays as the person has it (ADR 0094). An agent that reads
// the file again finds it other than it wrote it, and takes the difference for a mistake: it put a wrong line back over
// the correction of it, and header lines that had been deleted, just before they were committed.

/** Compared without blanks: a line that was only moved in or out, or a passage laid out anew, is the same one. */
const bare = (text: string) => text.replace(/\s+/g, "");
const linesOf = (text: string) => text.replace(/\r\n/g, "\n").split("\n");
const words = (text: string) => text.match(/[\p{L}\p{N}_]+/gu)?.length ?? 0;

/** A place in which two texts differ: how many lines went from there in the one, and how many came there in the other. */
export type Stretch = { at: number; gone: number; to: number; came: number };

/** Each place in which two lists of lines differ, in order. */
export function stretches(before: readonly string[], after: readonly string[], maxCells = 4_000_000): Stretch[] {
	const found: Stretch[] = [];
	const between = (from: number, until: number, to: number, end: number) => {
		while (from < until && to < end && before[from] === after[to]) from++, to++;
		while (from < until && to < end && before[until - 1] === after[end - 1]) until--, end--;
		const [a, b] = [until - from, end - to];
		if (!a && !b) return;
		if (!a || !b) return void found.push({ at: from, gone: a, to, came: b });
		if (a * b > maxCells) {
			// Too much to compare each line with each: what stands once in both divides it.
			const shared = onceInBoth(before.slice(from, until), after.slice(to, end));
			if (!shared.length) return void found.push({ at: from, gone: a, to, came: b });
			let [i, j] = [from, to];
			for (const [x, y] of shared) between(i, from + x, j, to + y), (i = from + x + 1), (j = to + y + 1);
			return between(i, until, j, end);
		}
		// The longest run of lines both have in order, from the end, so that walking forward can follow it.
		const width = b + 1;
		const table = new Uint32Array((a + 1) * width);
		for (let i = a - 1; i >= 0; i--)
			for (let j = b - 1; j >= 0; j--) table[i * width + j] = before[from + i] === after[to + j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
		let open: Stretch | null = null;
		for (let i = 0, j = 0; i < a || j < b; ) {
			if (i < a && j < b && before[from + i] === after[to + j]) {
				open = null;
				i++, j++;
				continue;
			}
			if (!open) found.push((open = { at: from + i, gone: 0, to: to + j, came: 0 }));
			if (j >= b || (i < a && table[(i + 1) * width + j]! >= table[i * width + j + 1]!)) open.gone++, i++;
			else open.came++, j++;
		}
	};
	between(0, before.length, 0, after.length);
	return found;
}

/** Where each line of one text is in a later one: its place there, or -1 for one that went. */
export function placesIn(before: readonly string[], after: readonly string[]): Int32Array {
	const places = new Int32Array(before.length);
	let [at, by] = [0, 0];
	for (const each of [...stretches(before, after), { at: before.length, gone: 0, to: 0, came: 0 }]) {
		for (; at < each.at; at++) places[at] = at + by;
		for (; at < each.at + each.gone; at++) places[at] = -1;
		by = each.to + each.came - each.at - each.gone;
	}
	return places;
}

/** The lines that stand once in each of two lists, as pairs of places that go up in both. */
function onceInBoth(a: readonly string[], b: readonly string[]): [number, number][] {
	const places = (lines: readonly string[]) => {
		const at = new Map<string, number>();
		lines.forEach((line, i) => at.set(line, at.has(line) ? -1 : i));
		return at;
	};
	const [inA, inB] = [places(a), places(b)];
	const pairs = [...inA].flatMap(([line, i]): [number, number][] => (line && i >= 0 && (inB.get(line) ?? -1) >= 0 ? [[i, inB.get(line)!]] : [])).toSorted((x, y) => x[0] - y[0]);
	// The longest row of them that goes up in the second list as well.
	const ends: number[] = [];
	const previous: number[] = [];
	pairs.forEach(([, y], n) => {
		let [low, high] = [0, ends.length];
		while (low < high) {
			const middle = (low + high) >> 1;
			if (pairs[ends[middle]!]![1] < y) low = middle + 1;
			else high = middle;
		}
		previous[n] = low ? ends[low - 1]! : -1;
		ends[low] = n;
	});
	const row: [number, number][] = [];
	for (let n = ends.at(-1) ?? -1; n >= 0; n = previous[n]!) row.unshift(pairs[n]!);
	return row;
}

/** Where a passage stands in a list of lines, line by line or laid out over more or fewer of them. Null where it does not. */
function placed(passage: string, lines: readonly string[]): [from: number, until: number] | null {
	for (let from = 0; from < lines.length; from++) {
		if (!lines[from]) continue;
		let so = "";
		for (let i = from; i < lines.length && so.length < passage.length; i++) if ((so += lines[i]) === passage) return [from, i + 1];
	}
	return null;
}

/** Lines of the agent's that the person took out, and the lines between which they stood (what came for them is there now). */
type Gap = { from: number; until: number; lines: string[] };
type File = { text: string; theirs: ReadonlySet<number>; out: readonly Gap[] };

/** What is known of a file, for the text it has next. `byThem`: the person has made that one, else the agent or a save. */
function goneOn(file: File, text: string, byThem: boolean): File {
	if (text === file.text) return file;
	if (!byThem && !file.theirs.size && !file.out.length) return { ...file, text };
	const [before, after] = [linesOf(file.text), linesOf(text)];
	const [a, b] = [before.map(bare), after.map(bare)];
	const found = stretches(a, b);
	const theirs = new Set<number>();
	const out: Gap[] = [];
	/** Where a place of the text before is in the one after. A gap keeps what came in its place: `from` stays before it, `until` behind. */
	const moved = (at: number, as: "line" | "from" | "until") => {
		let by = 0;
		for (const each of found) {
			const end = each.at + each.gone;
			if (end < at || (end === at && (each.gone || as === "line"))) by = each.to + each.came - end;
			else if (each.at < at || (each.at === at && !each.gone)) return as === "from" ? each.to : each.to + each.came;
			else break;
		}
		return at + by;
	};
	const cut = new Set(found.flatMap((each) => Array.from({ length: each.gone }, (_, i) => each.at + i)));
	for (const at of file.theirs) if (!cut.has(at)) theirs.add(moved(at, "line"));
	const cutLines = new Set([...cut].map((at) => a[at]).filter((line) => line && words(line) > 1));
	for (const each of found) {
		const [went, came] = [a.slice(each.at, each.at + each.gone), b.slice(each.to, each.to + each.came)];
		const laidOut = went.join("") === came.join("");
		// Theirs in another layout, or in capitals after a save that formats, is theirs still.
		const low = came.map((line) => line.toLowerCase());
		for (let i = 0; i < each.gone; i++) {
			if (!file.theirs.has(each.at + i) || !went[i]) continue;
			const at = placed(went[i]!.toLowerCase(), low);
			if (at) for (let n = at[0]; n < at[1]; n++) theirs.add(each.to + n);
		}
		if (!byThem || laidOut) continue;
		// What they put back of the agent's own is the agent's again, and what they only moved is so still.
		const again = new Set(file.out.filter((gap) => touches(gap, each, a)).flatMap((gap) => gap.lines.map(bare)));
		came.forEach((line, i) => void (line && !again.has(line) && !cutLines.has(line) && theirs.add(each.to + i)));
		const lines = before.slice(each.at, each.at + each.gone).filter((line, i) => bare(line) && !file.theirs.has(each.at + i));
		if (lines.length) out.push({ from: each.to, until: each.to + each.came, lines });
	}
	for (const gap of file.out) {
		const place = { from: moved(gap.from, "from"), until: moved(gap.until, "until") };
		const back = new Set(byThem ? found.filter((each) => touches(gap, each, a)).flatMap((each) => b.slice(each.to, each.to + each.came)) : []);
		const lines = gap.lines.filter((line) => !back.has(bare(line)));
		if (lines.length) out.push({ ...place, until: Math.max(place.from, place.until), lines });
	}
	return { text, theirs, out };
}

/** Whether a change is made where something was taken out, empty lines aside. */
function touches(gap: Gap, { at, gone }: Stretch, lines: readonly string[]): boolean {
	let { from, until } = gap;
	while (from > 0 && !lines[from - 1]) from--;
	while (until < lines.length && !lines[until]) until++;
	return at <= until && at + gone >= from;
}

/**
 * The text before the agent, with what the person has changed since the agent left it (ADR 0106): `left` is how the
 * agent left the file, `now` what it is. Null where the person has been at the agent's own lines, or right at a place
 * where the agent took some out: there it cannot be told what the text would be without the agent.
 */
export function withTheirs(before: string, left: string, now: string): string | null {
	const [was, agents, theirs] = [linesOf(before), linesOf(left), linesOf(now)];
	const byAgent = stretches(was, agents);
	const out = was.slice();
	// From the end, so that the places before it stay what they are.
	for (const each of stretches(agents, theirs).toReversed()) {
		const end = each.at + each.gone;
		let by = 0;
		for (const { to, came, gone } of byAgent) {
			if (to + came <= each.at && (came || to < each.at)) by += gone - came;
			else if (to < end || (to === end && !came)) return null;
		}
		out.splice(each.at + by, each.gone, ...theirs.slice(each.to, each.to + each.came));
	}
	return out.join(before.includes("\r\n") ? "\r\n" : "\n");
}

/**
 * Whether the agent's change is out of a file, whatever else is different in it: all that the person changed is beside it
 * in the text before the agent. Or they took lines of their own out as well, and nothing came or changed its place: a
 * stash does that, right beside the agent's lines too.
 */
export function agentIsOut(before: string, left: string, now: string): boolean {
	const [was, agents, is] = [timesIn(before), timesIn(left), timesIn(now)];
	const [came, went] = [[...agents].some(([line, times]) => times > (was.get(line) ?? 0)), [...was].filter(([line, times]) => times > (agents.get(line) ?? 0))];
	// One of several lines that are the same may be missing beside the place or at it: each that the agent took out has to be back.
	if (!went.every(([line, times]) => (is.get(line) ?? 0) >= times)) return false;
	if (withTheirs(left, before, now) !== null) return true;
	if (!(came || went.length) || !went.every(([line, times]) => is.get(line) === times)) return false;
	// All that is there stood there before the agent, in that order.
	const first = linesOf(before).values();
	return linesOf(now).every((line) => {
		if (!line.trim()) return true;
		for (let each = first.next(); !each.done; each = first.next()) if (each.value === line) return true;
		return false;
	});
}

/** How often each line stands in a text, empty ones aside. */
function timesIn(text: string): Map<string, number> {
	const lines = new Map<string, number>();
	for (const line of linesOf(text)) if (line.trim()) lines.set(line, (lines.get(line) ?? 0) + 1);
	return lines;
}

/** Whether a text has anything of what the agent did: a line that came with it, or one missing that it took out. */
export function someOfAgent(before: string, left: string, text: string): boolean {
	const [was, agents, is] = [timesIn(before), timesIn(left), timesIn(text)];
	return [...new Set([...was.keys(), ...agents.keys()])].some((line) => {
		const [had, has, there] = [was, agents, is].map((times) => times.get(line) ?? 0) as [number, number, number];
		return has > had ? there > had : has < had && there < had;
	});
}

const MOST = 6;
const shown = (lines: readonly string[]) => [...lines.slice(0, MOST).map((line) => `  ${line.trim().slice(0, 160)}`), ...(lines.length > MOST ? [`  and ${lines.length - MOST} more`] : [])].join("\n");

/** What is the person's in the files the agent works in, for one turn: the next question may ask for anything. */
export function theirLines() {
	const files = new Map<string, File>();
	const renamed = new Map<string, string>();

	return {
		/** The text the agent knows the file by, or has left it with: any other it has later is somebody else's. */
		left: (path: string, text: string) => void files.set(path, goneOn(files.get(path) ?? { text, theirs: new Set(), out: [] }, text, false)),
		/** The file as the agent finds it. What differs from how it last saw it, the person has done. */
		found: (path: string, now: string) => void files.set(path, goneOn(files.get(path) ?? { text: now, theirs: new Set(), out: [] }, now, true)),
		/** Whether the file was there in this turn, for one that is not there any more. */
		knows: (path: string) => files.has(path),
		/** What the person has called a file since, that the agent knows by another name. */
		nameNow: (path: string) => renamed.get(path),
		moved(rename: (path: string) => string) {
			for (const [path, file] of [...files]) {
				const to = rename(path);
				if (to === path) continue;
				files.delete(path);
				files.set(to, file);
				for (const [old, name] of renamed) if (name === path) renamed.set(old, to);
				renamed.set(path, to);
				renamed.delete(to);
			}
		},
		/** What is said with the text of a file in which something is theirs. */
		said(path: string): string {
			const file = files.get(path);
			const written = file ? linesOf(file.text).filter((_, i) => file.theirs.has(i)) : [];
			const removed = file?.out.flatMap((gap) => gap.lines) ?? [];
			if (!written.length && !removed.length) return "";
			return ["(The user has changed this file while you work, and wants it so.", ...(written.length ? [`Written by the user:\n${shown(written)}`] : []), ...(removed.length ? [`Taken out by the user:\n${shown(removed)}`] : []), "Leave these as they are.)"].join("\n");
		},
		/** Why an edit of the file as it was last found is not made: it takes away what the person wrote, or puts back what they took out. */
		refusal(path: string, next: string): string | null {
			const file = files.get(path);
			if (!file || (!file.theirs.size && !file.out.length)) return null;
			const now = linesOf(file.text);
			const [a, b] = [now.map(bare), linesOf(next).map(bare)];
			const lost: string[] = [];
			const back = new Set<string>();
			const found = stretches(a, b);
			const cameIn = (each: Stretch) => b.slice(each.to, each.to + each.came);
			for (const each of found) {
				const came = cameIn(each);
				if (a.slice(each.at, each.at + each.gone).join("") === came.join("")) continue;
				for (let i = each.at; i < each.at + each.gone; i++) if (a[i] && file.theirs.has(i) && !found.some((other) => placed(a[i]!, cameIn(other)))) lost.push(now[i]!);
				for (const gap of file.out) {
					if (!touches(gap, each, a)) continue;
					const again = gap.lines.filter((line) => placed(bare(line), came));
					// A line of one word (":ENDIF;") stands in much that is new as well: it counts where little else has come.
					if (again.some((line) => words(line) > 1) || again.length * 2 >= came.filter(Boolean).length) again.forEach((line) => back.add(line));
				}
			}
			if (!lost.length && !back.size) return null;
			return [
				"Not changed: the user has been at these lines while you work, and they stay as the user has them.",
				...(lost.length ? [`Your edit takes away what the user wrote:\n${shown(lost)}`] : []),
				...(back.size ? [`Your edit puts back what the user took out:\n${shown([...back])}`] : []),
				"Go on without them. If what was asked for cannot be done so, say that in your answer.",
			].join("\n");
		},
	};
}
