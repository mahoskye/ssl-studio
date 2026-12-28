// A JSON document written anew after a change of what it says, with the text of all that has not changed kept
// as it stands. A chart is a view of its text (ADR 0002), and that text may have been written by hand or by
// another program, with its own spacing: a change to one step is then a change of that step's line, not of
// every line of the file.

type Part = {
	from: number;
	to: number;
	value: unknown;
	/** Of an object: its names in the order they are written. */
	members?: Member[];
	/** Of a list. */
	items?: Part[];
};
type Member = { key: string; from: number; keyTo: number; part: Part };

/** Deeper than this the document is written as it was printed: no chart is. */
const MAX_DEPTH = 64;

const isBlank = (c: string | undefined) => c === " " || c === "\n" || c === "\t" || c === "\r";

/** Where each value of a document stands. The text is JSON already; anything else throws. */
function read(text: string): Part {
	let i = 0;
	const blank = () => {
		while (isBlank(text[i])) i++;
	};
	const string = (): string => {
		const from = i++;
		while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
		return JSON.parse(text.slice(from, ++i)) as string;
	};
	const value = (depth: number): Part => {
		if (depth > MAX_DEPTH) throw new Error("too deep");
		blank();
		const from = i;
		if (text[i] === "{") {
			const members: Member[] = [];
			const said: Record<string, unknown> = Object.create(null);
			i++;
			for (blank(); text[i] !== "}"; blank()) {
				if (text[i] === ",") i++;
				blank();
				const at = i;
				const key = string();
				// A name written twice: which of the two is meant is not this function's to say.
				if (key in said) throw new Error("written twice");
				const keyTo = i;
				blank();
				i++;
				const part = value(depth + 1);
				said[key] = part.value;
				members.push({ key, from: at, keyTo, part });
			}
			return { from, to: ++i, value: said, members };
		}
		if (text[i] === "[") {
			const items: Part[] = [];
			i++;
			for (blank(); text[i] !== "]"; blank()) {
				if (text[i] === ",") i++;
				items.push(value(depth + 1));
			}
			return { from, to: ++i, value: items.map((x) => x.value), items };
		}
		if (text[i] === '"') return { value: string(), from, to: i };
		while (i < text.length && !isBlank(text[i]) && !",]}".includes(text[i]!)) i++;
		return { from, to: i, value: JSON.parse(text.slice(from, i)) };
	};
	return value(0);
}

function same(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
	if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
	const keys = Object.keys(a);
	return keys.length === Object.keys(b).length && keys.every((k) => k in b && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** What an entry of a list is known by when it has changed: its number, or the two ends of an arrow. */
function nameOf(part: Part): string {
	const v = part.value as Record<string, unknown> | null;
	if (part.members && v) {
		if (typeof v.id === "string") return `id ${v.id}`;
		if (typeof v.from === "string" && typeof v.to === "string") return `way ${JSON.stringify([v.from, v.to])}`;
		if (typeof v.name === "string") return `name ${v.name}`;
	}
	return `value ${JSON.stringify(part.value)}`;
}

/**
 * `printed` says what `was` is to say now, in the app's own spacing. What both say alike keeps the text it has in
 * `was`; what is new is written as its neighbours are. Where that cannot be done, `printed` is the answer.
 */
export function keepJson(was: string, printed: string): string {
	try {
		const old = read(was);
		const next = read(printed);
		if (!old.members?.length || !next.members) return printed;
		const text = was.slice(0, old.from) + rewritten(was, old, printed, next, false) + was.slice(old.to);
		return same(JSON.parse(text), next.value) ? text : printed;
	} catch {
		return printed;
	}
}

/** The space before each entry of an object or a list, and before its end. */
function spaces(text: string, part: Part) {
	const entries = part.members?.map((m) => ({ from: m.from, to: m.part.to })) ?? part.items!.map((x) => ({ from: x.from, to: x.to }));
	let at = part.from + 1;
	const before = entries.map((e) => {
		const gap = text.slice(at, e.from);
		at = e.to;
		return gap.slice(gap.indexOf(",") + 1);
	});
	return { before, end: text.slice(at, part.to - 1) };
}

/** `loose`: a list or an object that stands on one line has a space after its commas, as other programs write them. */
function rewritten(was: string, old: Part, printed: string, next: Part, loose: boolean): string {
	if (same(old.value, next.value)) return was.slice(old.from, old.to);
	const isObject = Boolean(old.members && next.members);
	const oldCount = (old.members ?? old.items)?.length;
	const nextCount = (next.members ?? next.items)?.length;
	if (!(isObject || (old.items && next.items)) || !oldCount || !nextCount) return printed.slice(next.from, next.to);

	const { before, end } = spaces(was, old);
	const colon = isObject ? was.slice(old.members![0]!.keyTo, old.members![0]!.part.from) : "";
	const between = before[1] ?? (/\n/.test(before[0]!) ? before[0]! : loose || /\s$/.test(colon) ? " " : "");
	const looseInside = before[0] === "" && /\s$/.test(colon || (between ? ": " : ""));
	const entries: { text: string; was?: number }[] = [];

	if (isObject) {
		const wanted = new Map(next.members!.map((m) => [m.key, m]));
		old.members!.forEach((m, i) => {
			const now = wanted.get(m.key);
			if (now) entries.push({ was: i, text: was.slice(m.from, m.part.from) + rewritten(was, m.part, printed, now.part, looseInside) });
		});
		const order = old.members!.filter((m) => wanted.has(m.key)).map((m) => m.key);
		next.members!.forEach((m, i) => {
			if (order.includes(m.key)) return;
			// After the name it follows in the app's own order.
			const at = i ? order.indexOf(next.members![i - 1]!.key) + 1 : 0;
			order.splice(at, 0, m.key);
			entries.splice(at, 0, { text: printed.slice(m.from, m.keyTo) + colon + printed.slice(m.part.from, m.part.to) });
		});
	} else {
		const there = new Map<string, number[]>();
		old.items!.forEach((x, i) => there.set(nameOf(x), [...(there.get(nameOf(x)) ?? []), i]));
		for (const x of next.items!) {
			const i = there.get(nameOf(x))?.shift();
			const like = old.items![0]!;
			entries.push(i === undefined ? { text: like.members && x.members ? asNeighbour(was, like, printed, x) : printed.slice(x.from, x.to) } : { was: i, text: rewritten(was, old.items![i]!, printed, x, looseInside) });
		}
	}
	const body = entries.map((e, i) => (i ? `,${e.was ? before[e.was]! : between}` : before[0]!) + e.text).join("");
	return was[old.from] + body + end + was[old.to - 1];
}

/** A new entry of a list, spaced as the first one there is. */
function asNeighbour(was: string, like: Part, printed: string, next: Part): string {
	const { before, end } = spaces(was, like);
	const first = like.members![0];
	const colon = first ? was.slice(first.keyTo, first.part.from) : "";
	// Written as the app writes a row itself.
	if (!first || (before[0] === " " && colon === ": ")) return printed.slice(next.from, next.to);
	const between = before[1] ?? (/\n/.test(before[0]!) ? before[0]! : /\s$/.test(colon) ? " " : "");
	const depth = /\n([ \t]*)$/.exec(before[0]!)?.[1];
	const unit = depth === undefined ? undefined : depth.slice(/\n([ \t]*)$/.exec(end)?.[1]?.length ?? 0) || undefined;
	const inside = (value: unknown) => (unit ? JSON.stringify(value, null, unit).replace(/\n/g, `\n${depth}`) : before[0] === "" && /\s$/.test(colon) ? spaced(value) : JSON.stringify(value));
	return `{${next.members!.map((m, i) => (i ? `,${between}` : before[0]!) + printed.slice(m.from, m.keyTo) + colon + inside(m.part.value)).join("")}${end}}`;
}

/** On one line, with a space after each comma and colon. */
function spaced(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(spaced).join(", ")}]`;
	if (typeof value === "object" && value) return `{${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${spaced(v)}`).join(", ")}}`;
	return JSON.stringify(value);
}
