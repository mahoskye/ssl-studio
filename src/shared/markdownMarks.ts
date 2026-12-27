// Bold and its like, put around words or taken from them, as in a word processor: the letters stay where they are, and
// only the marks between them change. Which marks a text has is asked of the parser it is drawn with.
import { lineSegments, type TextChange } from "./markdownEdit";
import { reader } from "./markdownBlocks";
import { findInlineMathSpans, HIGHLIGHT } from "./markdownText";
import { wordRuns } from "./markdownWords";

type Place = { from: number; to: number };
/** Words with marks around them: from the first of these to the last, and what is between them. */
type Marked = Place & { begins: number; ends: number };

/** What the parser calls the words with these marks around them. A highlight it does not know. */
const NODE: Record<string, string> = { "*": "Emphasis", "**": "StrongEmphasis", "~~": "Strikethrough", "`": "InlineCode" };
/** What has marks of its own around words, and what the parser calls those. A link has its address behind them too. */
const MARKS: Record<string, string> = { Emphasis: "EmphasisMark", StrongEmphasis: "EmphasisMark", Strikethrough: "StrikethroughMark", InlineCode: "CodeMark", Link: "LinkMark" };
/** What is one sign however it is written: nothing goes between its letters. */
const ONE_SIGN = new Set(["InlineCode", "Image", "Escape", "Entity", "URL", "Autolink", "HTMLTag", "Comment", "ProcessingInstruction"]);
const NAMED_LINK_OR_FOOTNOTE = /!?\[\[[^[\]\n]+\]\]|\[\^[^\]\s]+\]/g;

type Named = { name: string; span: Marked };
/** Words that marks can go around together, of a line, a cell or a paragraph, with the marks and the signs that are in them. */
type Part = Place & { marked: Named[]; signs: Place[] };

const overlap = (a: Place, b: Place) => a.from < b.to && a.to > b.from;
const within = (inner: Place, outer: Place) => inner.from >= outer.from && inner.to <= outer.to;
/** Which of these a place reaches into: the first of them, and the one after the last. They are in the order of the text. */
function reached(parts: readonly Place[], { from, to }: Place): [number, number] {
	let [first, end] = [0, parts.length];
	while (first < end) {
		const middle = (first + end) >> 1;
		if (parts[middle]!.to > from) end = middle;
		else first = middle + 1;
	}
	while (end < parts.length && parts[end]!.from < to) end++;
	return [first, end];
}

type Read = { text: string; parts: Part[]; addresses: Place[] };
let read: Read | null = null;
/**
 * The words of a text and what is in them, as it is drawn, and the addresses, whose letters are none of the words: what is
 * behind the words of a link, and all of a line that says where a link by name goes. Asked again for the same text, it is
 * not read again.
 */
function readOf(text: string): Read {
	if (read?.text === text) return read;
	const addresses: Place[] = [];
	const parts = wordRuns(text).map(([from, to]): Part => ({ from, to, marked: [], signs: [] }));
	/** Whether the next one is another cell of the same line. */
	const cells = parts.map(({ to }, i) => Boolean(parts[i + 1]) && !text.slice(to, parts[i + 1]!.from).includes("\n"));
	reader.parse(text).iterate({
		enter: ({ name, from, to, node }) => {
			if (name === "LinkReference") {
				addresses.push({ from, to });
				for (const part of parts.slice(...reached(parts, { from, to }))) for (part.from = Math.max(part.from, Math.min(to, part.to)); part.from < part.to && /\s/.test(text[part.from]!); ) part.from++;
				return false;
			}
			const isSign = ONE_SIGN.has(name) && !(name === "URL" && node.parent?.name === "Link");
			const own = MARKS[name] ? node.getChildren(MARKS[name]) : [];
			if (!isSign && own.length < 2) return;
			const [first, end] = reached(parts, { from, to });
			// A star in one cell and a star in the next are no pair, also in a row that is no table yet.
			for (let i = first; i < end - 1; i++) if (cells[i]) return;
			// A link's words end where the second of its marks stands.
			if (name === "Link" && own.length > 1) addresses.push({ from: own[1]!.from, to });
			const mark = own.length > 1 ? { name, span: { from, to, begins: own[0]!.to, ends: own[1]!.from } } : null;
			// The blanks that keep a backtick apart from those around it are part of these.
			if (mark && name === "InlineCode" && /^ .*[^ ].* $/s.test(text.slice(mark.span.begins, mark.span.ends)) && (text[mark.span.begins + 1] === "`" || text[mark.span.ends - 2] === "`")) mark.span.begins++, mark.span.ends--;
			for (const part of parts.slice(first, end)) {
				// An address takes the marks behind it that end a highlight for its own.
				const its = name === "URL" && /==$/.test(text.slice(from, to)) && /==[^\s=]/.test(text.slice(Math.max(part.from, text.lastIndexOf("\n", from) + 1), from) + text[from]) ? to - 2 : to;
				if (isSign) part.signs.push({ from, to: its });
				if (mark) part.marked.push(mark);
			}
		},
	});
	for (const { from: begin, to: end, marked, signs } of parts) {
		// What the parser does not know is looked for in what is no sign yet.
		let words = text.slice(begin, end);
		const hide = (from: number, to: number) => (words = words.slice(0, Math.max(from, 0)) + "\uE000".repeat(Math.min(to, words.length) - Math.max(from, 0)) + words.slice(to));
		for (const { from, to } of signs) hide(from - begin, to - begin);
		for (const { index, 0: sign } of [...words.matchAll(NAMED_LINK_OR_FOOTNOTE)]) {
			const all = { from: begin + index, to: begin + index + sign.length };
			signs.push(all), hide(index, index + sign.length);
			// What the parser takes for a link in it is none.
			for (let i = marked.length; i--; ) if (marked[i]!.name === "Link" && within(marked[i]!.span, all)) marked.splice(i, 1);
		}
		for (const { from, to } of findInlineMathSpans(words)) signs.push({ from: begin + from, to: begin + to }), hide(from, to);
		for (const { index, 0: all } of words.matchAll(HIGHLIGHT)) {
			const [from, to] = [begin + index, begin + index + all.length];
			marked.push({ name: "Highlight", span: { from, to, begins: from + 2, ends: to - 2 } });
		}
	}
	read = { text, parts: parts.filter(({ from, to }) => from < to), addresses };
	return read;
}

/** Whether marks between these two are some for Markdown: the words are on the side of `inside`. */
const holds = (outside: string, inside: string): boolean => /\S/.test(inside) && (!/[\p{P}\p{S}]/u.test(inside) || /[\s\p{P}\p{S}]/u.test(outside));

/** The marks right around two places, or else at the ends of what is between them, told by their letters. Of three stars one is for italic and two are for bold. */
function lettersAround(text: string, { from, to }: Place, marker: string): Marked | null {
	const m = marker.length;
	const run = (at: number, step: 1 | -1, until: number) => {
		let n = 0;
		while (at + n * step !== until && text[at + n * step] === marker[0]) n++;
		return marker === "*" ? n % 2 === 1 : marker === "**" ? n > 1 : n === m;
	};
	if (run(from - 1, -1, -1) && run(to, 1, text.length)) return { from: from - m, to: to + m, begins: from, ends: to };
	if (to - from >= m * 2 && run(from, 1, to) && run(to - 1, -1, from - 1)) return { from, to, begins: from + m, ends: to - m };
	return null;
}

type Letter = { at: number; on: boolean; chosen: boolean; of: Marked | null; one: Place | null };

/**
 * Puts `marker` (`**`, `*`, `~~`, `` ` ``, `==`) around the words at each place, or takes it from them when all have it:
 *
 * - Words that are chosen get one pair in each line, cell and paragraph, and words right beside them that have it are in
 *   that pair too. Within a longer pair they lose it alone.
 * - What is one sign, as a link by name or a piece of code is, has them around all of it.
 * - In code what has no blank in it is one word, and one behind a backslash takes that along, which is no sign there.
 * - A cursor in a word or beside it is for that word, also where marks that are not shown stand between them. At the end
 *   of a pair's words the key goes out of the pair, and from right behind it in again: bold ends with the key that began it.
 * - The address of a link has none, and the key does nothing there: code in it was no code, and the link led nowhere.
 * - Anywhere else there is an empty pair around the cursor, which goes with the next press.
 *
 * What is chosen stays that. The places come in the order of the text.
 */
export function toggleMarks(text: string, places: readonly Place[], marker: string): { edits: TextChange[]; chosen: Place[] } {
	const m = marker.length;
	const { parts: all, addresses } = readOf(text);
	/** The same without the blanks at its ends. */
	const trimmed = (from: number, to: number): [number, number] => {
		while (from < to && /\s/.test(text[from]!)) from++;
		while (to > from && /\s/.test(text[to - 1]!)) to--;
		return [from, to];
	};
	// A highlight ends with its line, the others with their paragraph.
	const parts =
		marker in NODE
			? all
			: all.flatMap((part) =>
					lineSegments(part.from, part.to, (pos) => (text.indexOf("\n", pos) + 1 || text.length + 1) - 1).map(([start, end]): Part => {
						const [from, to] = trimmed(start, end);
						return { from, to, marked: part.marked.filter(({ span }) => overlap(span, { from, to })), signs: part.signs.filter((sign) => overlap(sign, { from, to })) };
					}),
				);
	/** The words from one place to another. */
	const wordsIn = (place: Place): Place[] =>
		parts.slice(...reached(parts, place)).flatMap((part) => {
			const [from, to] = trimmed(Math.max(part.from, place.from), Math.min(part.to, place.to));
			return from < to ? { from, to } : [];
		});
	const NONE: Part = { from: 0, to: 0, marked: [], signs: [] };
	/** The words that a place is in, or at the end of. */
	const partAt = (at: number): Part => {
		const part = parts[reached(parts, { from: at - 1, to: at })[0]];
		return part && part.from <= at ? part : NONE;
	};
	const isIts = ({ name }: Named) => name === (NODE[marker] ?? "Highlight");
	const inMarks = (at: number, { from, to, begins, ends }: Marked) => (at >= from && at < begins) || (at >= ends && at < to);
	const known = (at: number) => {
		const { marked, signs } = partAt(at);
		return marked.some(({ span }) => inMarks(at, span)) || signs.some((sign) => at >= sign.from && at < sign.to);
	};

	/**
	 * Whether these marks are a pair that was put there and that the parser takes for something else, or for nothing. The
	 * star behind the backslash of a path is a star for it, and with a star among the words the first pair ends there.
	 */
	const isPair = ({ from, ends }: Marked) => {
		const escaped = (at: number) => partAt(at).signs.some((sign) => text[sign.from] === "\\" && sign.from === at - 1 && sign.to === at + 1);
		const ofOne = (at: number) => partAt(at).marked.some((each) => isIts(each) && inMarks(at, each.span)) && !partAt(at).signs.some((sign) => at >= sign.from && at < sign.to);
		return escaped(from) || escaped(ends) || (!known(from) && !known(ends)) || (ofOne(from) && !known(ends)) || (ofOne(ends) && !known(from));
	};
	/** What of the text is code with these words. Half an address was code with all of it, and half of it was so when it was taken off. */
	const asCode = (place: Place): Place => {
		let { from, to } = place;
		if (marker !== "`" || !partAt(to).to) return place;
		const inside = (at: number) => partAt(at).marked.find((each) => isIts(each) && at >= each.span.begins && at <= each.span.ends)?.span;
		const [first, last] = [inside(from), inside(to)];
		while (first && from > first.begins && /\S/.test(text[from - 1]!)) from--;
		while (last && to < last.ends && /\S/.test(text[to]!)) to++;
		// A link by name has blanks, and is one there too.
		for (const { index, 0: sign } of first && first === last ? text.slice(first.begins, first.ends).matchAll(NAMED_LINK_OR_FOOTNOTE) : []) {
			const [begins, ends] = [first!.begins + index, first!.begins + index + sign.length];
			if (from < ends && to > begins) [from, to] = [Math.min(from, begins), Math.max(to, ends)];
		}
		while (!first && text[from - 1] === "\\") from--;
		// Beside a backtick that is a letter the marks would be more backticks: what is glued on there is code as well then.
		const { from: begin, to: end } = partAt(to);
		if (!first && !last) {
			const [before, behind] = [text[from - 1] === "`", text[to] === "`"];
			while (before && from > begin && /\S/.test(text[from - 1]!) && !inside(from - 1)) from--;
			while (behind && to < end && /\S/.test(text[to]!) && !inside(to + 1)) to++;
		}
		return { from, to };
	};

	/** The word that a cursor is in or beside, or the sign that it is in. */
	const wordAt = (at: number): Place | null => {
		const isWord = (at: number) => /[\p{L}\p{N}_-]/u.test(text[at] ?? "");
		let [from, to] = [at, at];
		if (!isWord(at - 1) && !isWord(at)) {
			const { marked, signs } = partAt(at);
			// Beside a word but for marks, which may not be shown.
			for (let next: Marked | undefined; (next = marked.find(({ span }) => span.from === to)?.span); ) to = next.begins;
			for (let next: Marked | undefined; (next = marked.find(({ span }) => span.to === from)?.span); ) from = next.ends;
			if (isWord(to)) from = to;
			else if (isWord(from - 1)) to = from;
			else return signs.find((sign) => sign.from < at && at < sign.to) ?? null;
		}
		while (isWord(from - 1)) from--;
		while (isWord(to)) to++;
		return { from, to };
	};
	/** Where the key takes a cursor out of a pair whose words end there, or from behind the pair into it. Null where it does neither. */
	const goes = (at: number, way?: "out" | "in"): number | null => {
		const part = partAt(at);
		// Three stars end two pairs. Where both begin with three as well either can end first, and else the one within.
		let [from, to] = [at, at];
		while (marker[0] === "*" && text[from - 1] === "*") from--;
		while (marker[0] === "*" && text[to] === "*") to++;
		const ends = part.marked.filter(({ name, span }) => MARKS[name] === "EmphasisMark" && span.ends >= from && span.to <= to);
		const [mine, other] = [ends.find(isIts)?.span, ends.find((each) => !isIts(each))?.span];
		if (mine && ends.reduce((sum, { span }) => sum + span.to - span.ends, 0) === to - from) {
			if (other && (mine.begins === other.from || other.begins === mine.from)) return from + ((at - from) ^ m);
			if (!other || mine.from > other.from) return at === from ? from + m : from;
			return at === to ? from + other.to - other.ends : to;
		}
		for (const each of part.marked) {
			const { span } = each;
			if (way !== "in" && span.ends === at && span.begins < at) return isIts(each) ? span.to : goes(span.to, "out");
			if (way !== "out" && span.to === at) return isIts(each) ? span.ends : goes(span.ends, "in");
		}
		// Before more words the parser does not take the marks behind a colon for some: they are those that were typed for it.
		if (part.from >= at || at >= part.to || known(at) || !text.startsWith(marker, at) || /\s/.test(text[at - 1]!)) return null;
		const opens = text.lastIndexOf(marker, at - m - 1);
		return opens >= part.from && !known(opens) && /^\S/.test(text.slice(opens + m)) && /[^\s*~=`]/.test(text.slice(opens + m, at)) ? at + m : null;
	};
	// Among other places such a cursor is for its word as they are.
	const moves = places.every(({ from, to }) => from === to && goes(from) !== null);

	const edits: TextChange[] = [];
	/** The words that each place is for; those of code are letters, and are in no line of words. */
	const runs: Place[] = [];
	/** Where each place is afterwards, once all the edits are known. */
	const then: (() => Place)[] = [];
	for (const each of places) {
		// Right before the end of a link's words, and right behind the link, a cursor is in none of it.
		if (addresses.some((address) => within(each, address) && (each.from < each.to || text[address.from] !== "]" || (each.from > address.from && each.to < address.to)))) {
			then.push(() => ({ from: before(each.from), to: before(each.to) }));
			continue;
		}
		const { from, to } = each.from < each.to ? asCode(each) : each;
		const letters = (place: Place): Place => {
			const inside = text.slice(place.from, place.to);
			// The end of a line alone has none around it: those are of the words in the two lines.
			const has = /\S/.test(inside) || !inside.includes("\n") ? lettersAround(text, place, marker) : null;
			if (has) edits.push({ from: has.from, to: has.begins, insert: "" }, { from: has.ends, to: has.to, insert: "" });
			// Around blanks alone marks are none.
			else if (/\S/.test(inside)) edits.push({ from: place.from, to: place.from, insert: marker }, { from: place.to, to: place.to, insert: marker });
			return has ? { from: has.begins, to: has.ends } : place;
		};
		if (from < to) {
			const words = wordsIn({ from, to });
			runs.push(...words);
			if (!words.length) {
				const [first, end] = trimmed(from, to);
				const inside = letters(first < end ? { from: first, to: end } : { from, to });
				then.push(() => ({ from: behind(inside.from), to: before(inside.to) }));
			} else if (words.length === 1 && !text.slice(from, to).trimEnd().includes("\n")) {
				// The words themselves are chosen, without marks at their ends.
				const [run] = words;
				const its = partAt(run!.to).marked.filter(isIts);
				const own = (at: number) => its.some(({ span }) => inMarks(at, span));
				let [first, last] = [run!.from, run!.to];
				while (first < last && own(first)) first++;
				while (last > first && own(last - 1)) last--;
				then.push(() => ({ from: behind(first), to: before(last) }));
			} else then.push(() => ({ from: before(from), to: behind(to) }));
			continue;
		}
		const empty = lettersAround(text, { from, to }, marker);
		if (empty && isPair(empty)) {
			edits.push({ from: empty.from, to: empty.to, insert: "" });
			then.push(() => ({ from: before(empty.from), to: before(empty.from) }));
			continue;
		}
		if (moves) {
			const now = goes(from)!;
			then.push(() => ({ from: before(now), to: before(now) }));
			continue;
		}
		const word = wordAt(from);
		if (!word) {
			const pair = { from, to, insert: marker + marker };
			edits.push(pair);
			then.push(() => {
				const at = before(from) + (edits.includes(pair) ? m : 0);
				return { from: at, to: at };
			});
			continue;
		}
		const words = wordsIn(asCode(word));
		if (words.length) runs.push(...words);
		else letters(word);
		const at = () => (from < word.to ? behind(from) : before(from));
		then.push(() => ({ from: at(), to: at() }));
	}

	const regions = regionsOf(text, parts, runs, isIts, marker, isPair);
	const lettersOf = regions.map(({ from, to, part, its, runs }): Letter[] => {
		const [region, letters] = [{ from, to }, [] as Letter[]];
		const signs = part.signs.filter((sign) => overlap(sign, region) && !its.some((span) => within(span, sign)));
		// Within code all other marks are letters.
		const others = marker === "`" ? [] : part.marked.flatMap((each) => (isIts(each) || !overlap(each.span, region) || signs.some((sign) => within(each.span, sign)) ? [] : each.span));
		for (let at = from; at < to; at++) {
			if (its.some((span) => inMarks(at, span))) continue;
			const one = signs.find((each) => at >= each.from && at < each.to) ?? null;
			letters.push({ at, on: its.some((span) => at >= span.from && at < span.to), chosen: runs.some((run) => (one ? overlap(run, one) : at >= run.from && at < run.to)), of: one ? null : (others.find((span) => inMarks(at, span)) ?? null), one });
		}
		return letters;
	});
	const isWord = ({ at, of }: Letter) => !of && /\S/.test(text[at]!);
	const chosen = lettersOf.flat().filter((letter) => letter.chosen && isWord(letter));
	// A comma that is glued to its word can have no marks: it does not count beside words.
	const counts = chosen.filter(({ at, one }) => one || /[\p{L}\p{N}]/u.test(text[at]!));
	const on = !(counts.length ? counts : chosen).every((letter) => letter.on);
	for (const [i, region] of regions.entries()) edits.push(...marksIn(text, region, lettersOf[i]!, on, marker));

	edits.sort((a, b) => a.from - b.from || a.to - b.to);
	// With several cursors one can be between the two stars that the word of another loses. Nothing is put in there.
	for (let i = 1; i < edits.length; ) edits[i]!.from < edits[i - 1]!.to ? edits.splice(i, 1) : i++;
	/** Where a place is afterwards: before what is put in there, or behind it. In what was taken out it is where that began, or ended. */
	const before = (at: number) => {
		let moved = 0;
		for (const { from, to, insert } of edits) {
			if (from >= at) break;
			if (to > at) return from + moved;
			moved += insert.length - (to - from);
		}
		return at + moved;
	};
	const behind = (at: number) => {
		let moved = 0;
		for (const { from, to, insert } of edits) {
			if (from > at) break;
			moved += insert.length - (to - from);
			if (to > at) return to + moved;
		}
		return at + moved;
	};
	return { edits, chosen: then.map((place) => place()) };
}

/** What of some words has its marks written anew: the words that are chosen in it, and the pairs that hold some of what is in it. */
type Region = Place & { part: Part; its: Marked[]; runs: Place[] };

/**
 * Where marks change with those of the words in `runs`: these words, the pairs that hold some of them, and those right
 * beside them. A pair may go on in the next line of an item or a quote, whose sign is no word.
 */
function regionsOf(text: string, parts: readonly Part[], runs: readonly Place[], isIts: (each: Named) => boolean, marker: string, isPair: (marks: Marked) => boolean): Region[] {
	const regions = new Map<number, Region>();
	const add = (place: Place) => {
		const [first, end] = reached(parts, place);
		for (let i = first; i < end; i++) {
			const part = parts[i]!;
			const [from, to, had] = [Math.max(part.from, place.from), Math.min(part.to, place.to), regions.get(i)];
			if (had && within({ from, to }, had)) continue;
			const region = had ?? { from, to, part, its: part.marked.filter(isIts).map(({ span }) => span), runs: [] };
			[region.from, region.to] = [Math.min(region.from, from), Math.max(region.to, to)];
			regions.set(i, region);
		}
	};
	const isBlank = (at: number) => /[ \t]/.test(text[at]!);
	for (const run of runs) {
		add(run);
		const region = regions.get(reached(parts, run)[0])!;
		const { part, its } = region;
		region.runs.push(run);
		// Marks right around it that are none for the parser, as in `**Total:**5`, go with the others.
		const has = lettersAround(text, run, marker);
		if (has && isPair(has)) {
			// What the parser made of one of them is no pair then.
			const shares = ({ from, to, begins, ends }: Marked) => [from, ends].some((at) => (at >= has.from && at < has.begins) || (at >= has.ends && at < has.to)) || (has.from >= from && has.from < begins) || (has.ends >= ends && has.ends < to);
			region.its = [...its.filter((span) => !shares(span)), has];
		}
		for (const sign of part.signs) if (overlap(sign, run)) add(sign);
		let [near, far] = [run.from, run.to];
		while (near > part.from && isBlank(near - 1)) near--;
		while (far < part.to && isBlank(far)) far++;
		for (const span of region.its) if (span.from <= far && span.to >= near) add(span);
	}
	return [...regions].sort(([a], [b]) => a - b).map(([, region]) => region);
}

/** The marks before these words as code: other than the backticks in them, and than those that stand alone in what is `around`. */
function codeMarks(words: string, around: string): string {
	const has = new Set(`${words} ${around}`.match(/`+/g)?.map((run) => run.length));
	let n = 1;
	while (has.has(n)) n++;
	return "`".repeat(n) + (/^`|`$/.test(words) ? " " : "");
}

/** What has to be written so that the letters of a part of a line that are to have the marks are those that have them. */
function marksIn(text: string, region: Region, letters: Letter[], on: boolean, marker: string): TextChange[] {
	const isWord = ({ at, of }: Letter) => !of && /\S/.test(text[at]!);
	const had = letters.map((letter) => letter.on);
	for (const letter of letters) if (letter.chosen) letter.on = on;
	// Other marks go with the words between them: around some of these only, one pair would begin in the other.
	const goes = new Map<Marked, boolean>();
	for (const letter of letters) {
		const { of } = letter;
		if (!of) continue;
		if (!goes.has(of)) goes.set(of, within(of, region) && letters.every((each) => each.on || !isWord(each) || each.at < of.begins || each.at >= of.ends));
		letter.on = goes.get(of)!;
	}
	// A word that gets it beside one that had it goes into the pair of that, with the blanks between them. Two words with a
	// cursor each have a pair each.
	for (let i = 0, before = -1; i < letters.length; i++) {
		if (!/\S/.test(text[letters[i]!.at]!)) continue;
		if (on && before >= 0 && letters[before]!.on && letters[i]!.on) for (let blank = before + 1; blank < i; blank++) if (letters[blank]!.chosen || (marker !== "`" && (had[before] || had[i]))) letters[blank]!.on = true;
		before = i;
	}
	const [opens, closes] = [new Map<number, string>(), new Map<number, string>()];
	/** The words around it that are no code: a backtick that stands alone there would begin some with one of the marks. */
	const loose = () => {
		const { from, to } = region.part;
		let [out, at] = ["", from];
		for (const { name, span } of region.part.marked) if (name === "InlineCode" && span.from >= at) (out += `${text.slice(at, span.from)} `), (at = span.to);
		return out + text.slice(at, to);
	};
	const letterAt = (i: number, outside: string) => (letters[i] ? text[letters[i]!.at]! : outside);
	const [left, right] = [text[region.from - 1] ?? " ", text[region.to] ?? " "];
	for (let i = 0, end = 0; i < letters.length; i = end) {
		end = i;
		while (end < letters.length && letters[end]!.on === letters[i]!.on) end++;
		if (!letters[i]!.on) continue;
		const same = marker === "`" && region.its.find((span) => span.begins === letters[i]!.at && span.ends === letters[end - 1]!.at + 1);
		if (same) {
			opens.set(i, text.slice(same.from, same.begins)), closes.set(end, text.slice(same.ends, same.to));
			continue;
		}
		// The marks stand at words: beside a blank they are none, nor between a word and a colon that is left alone with
		// them. Other marks, and what is one sign, are gone past with all that is between them.
		let [open, close] = [i, end];
		const stands = marker in NODE && marker !== "`" ? holds : (_outside: string, inside: string) => /\S/.test(inside);
		const past = (nth: number) => letters[nth]!.of ?? letters[nth]!.one;
		// Within marks that hold all of them there is a place for both ends, where there is none outside for one.
		const clear = () => stands(letterAt(open - 1, left), letterAt(open, right)) && stands(letterAt(close, right), letterAt(close - 1, left));
		for (let of: Marked | null; !clear() && (of = letters[open]!.of) && of === letters[close - 1]!.of; ) {
			while (open < close && letters[open]!.at < of.begins) open++;
			while (close > open && letters[close - 1]!.at >= of.ends) close--;
			if (open === close) break;
		}
		while (open < close && !stands(letterAt(open - 1, left), letterAt(open, right))) {
			const over = past(open);
			open++;
			while (over && open < close && letters[open]!.at < over.to) open++;
		}
		while (close > open && !stands(letterAt(close, right), letterAt(close - 1, left))) {
			const over = past(close - 1);
			close--;
			while (over && close > open && letters[close - 1]!.at >= over.from) close--;
		}
		if (open === close) continue;
		const its = letters.slice(open, close).map(({ at }) => text[at]).join("");
		const marks = marker === "`" ? codeMarks(its, loose()) : marker;
		opens.set(open, marks), closes.set(close, [...marks].reverse().join(""));
	}
	const edits: TextChange[] = [];
	for (let i = 0; i <= letters.length; i++) {
		const [from, to] = [i ? letters[i - 1]!.at + 1 : region.from, letters[i]?.at ?? region.to];
		const insert = (closes.get(i) ?? "") + (opens.get(i) ?? "");
		if (text.slice(from, to) !== insert) edits.push({ from, to, insert });
	}
	return edits;
}
