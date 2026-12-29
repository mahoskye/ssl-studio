// Which row the keyboard lands on, in a list or a tree. Pure arithmetic, so
// it can be tested; Rows.tsx applies it to the rows on screen.

export type MoveKey = "ArrowDown" | "ArrowUp" | "Home" | "End" | "PageDown" | "PageUp";
const MOVE_KEYS = new Set(["ArrowDown", "ArrowUp", "Home", "End", "PageDown", "PageUp"]);
export const isMoveKey = (key: string): key is MoveKey => MOVE_KEYS.has(key);

/**
 * The row a movement key lands on, or -1 in an empty list. `current` is -1
 * when no row has focus yet: Down then starts at the top and Up at the bottom.
 * A list stops at its ends; a menu (`wrap`) goes round.
 */
export function moveIndex(count: number, current: number, key: MoveKey, options: { page?: number; wrap?: boolean } = {}): number {
	if (count <= 0) return -1;
	const last = count - 1;
	if (key === "Home") return 0;
	if (key === "End") return last;
	const back = key === "ArrowUp" || key === "PageUp";
	if (current < 0 || current > last) return back ? last : 0;
	const size = key === "PageDown" || key === "PageUp" ? Math.max(1, options.page ?? 10) : 1;
	const next = current + (back ? -size : size);
	if (options.wrap && size === 1) return next < 0 ? last : next > last ? 0 : next;
	return Math.max(0, Math.min(last, next));
}

/** A tree row as the keyboard sees it. `expanded` is undefined for a row with nothing under it. */
export type TreeRow = { level: number; expanded?: boolean };

/**
 * What Left or Right does on a tree row. Right opens a closed row, then steps
 * to its first child. Left closes an open row, then steps to its parent.
 */
export function treeStep(rows: TreeRow[], current: number, key: "ArrowLeft" | "ArrowRight"): { toggle: boolean; index: number } {
	const row = rows[current];
	const stay = { toggle: false, index: current };
	if (!row) return stay;
	if (key === "ArrowRight") {
		if (row.expanded === false) return { toggle: true, index: current };
		const child = rows[current + 1];
		return row.expanded && child && child.level > row.level ? { toggle: false, index: current + 1 } : stay;
	}
	if (row.expanded) return { toggle: true, index: current };
	for (let i = current - 1; i >= 0; i--) if (rows[i]!.level < row.level) return { toggle: false, index: i };
	return stay;
}

/**
 * The row typed letters land on: the next one whose label starts with them,
 * going round. One letter, or the same letter again, steps through the rows
 * that start with it. -1 when no row does.
 */
export function typeAhead(labels: string[], current: number, typed: string): number {
	const want = typed.toLowerCase();
	if (!want || !labels.length) return -1;
	const same = [...want].every((c) => c === want[0]);
	const prefix = same ? want[0]! : want;
	const start = same ? current + 1 : Math.max(0, current);
	for (let step = 0; step < labels.length; step++) {
		const at = (start + step) % labels.length;
		if (labels[at]!.trim().toLowerCase().startsWith(prefix)) return at;
	}
	return -1;
}

/** How long typed letters are read as one word. */
const TYPE_AHEAD_MS = 700;

/** Reads letters typed one soon after another as one word: "do" is Done, and not a D and then an O. */
export function typedWord(): (key: string) => string {
	let typed = "";
	let at = 0;
	return (key) => {
		const now = Date.now();
		typed = now - at > TYPE_AHEAD_MS ? key : typed + key;
		at = now;
		return typed;
	};
}

/**
 * The one row Tab stops on: the one that held the stop before, else the
 * selected row, else the first. -1 in an empty list.
 */
export function stopIndex(rows: { key: string; selected: boolean }[], stopKey: string | null): number {
	if (!rows.length) return -1;
	const kept = stopKey ? rows.findIndex((r) => r.key === stopKey) : -1;
	if (kept >= 0) return kept;
	return Math.max(0, rows.findIndex((r) => r.selected));
}

/**
 * Where focus goes when the focused row was redrawn or removed: the row with
 * the same key, else the one that stands now where it stood among the rows
 * that are left of `before`, else the last. Its number in the list does not
 * say that: a file that is staged goes from one group to one above it. -1 in
 * an empty list.
 */
export function restoreIndex(keys: string[], key: string, before: string[]): number {
	if (!keys.length) return -1;
	if (key && keys.includes(key)) return keys.indexOf(key);
	const at = before.indexOf(key);
	const isLeft = (each: string) => keys.includes(each);
	const above = before.slice(0, Math.max(0, at)).findLast(isLeft);
	if (above !== undefined) return Math.min(keys.indexOf(above) + 1, keys.length - 1);
	const below = before.slice(at + 1).find(isLeft);
	return below !== undefined ? keys.indexOf(below) : Math.max(0, Math.min(at, keys.length - 1));
}

/**
 * Whether `<Rows>` should restore keyboard focus after its children change:
 * - Always when the focused row was removed and focus dropped to `document.body` (`dropped`),
 *   even when `listCount === 0` (so focus lands on the list container instead of `document.body`, C2-D6).
 * - When the list container itself holds focus and rows have reappeared (`listCount > 0 && activeIsList`).
 */
export const shouldRestoreFocus = (listCount: number, dropped: boolean, activeIsList: boolean): boolean =>
	dropped || (listCount > 0 && activeIsList);

/** One step round a ring of `count` things, either way. From outside the ring (-1), forward lands on the first and backward on the last. */
export function ringStep(index: number, step: 1 | -1, count: number): number {
	if (count <= 0) return -1;
	if (index < 0 || index >= count) return step === 1 ? 0 : count - 1;
	return (index + step + count) % count;
}

/** The folded groups as they were kept, read with suspicion: only a list of names counts, each once. */
export function foldedFrom(kept: string | null): string[] {
	try {
		const list: unknown = JSON.parse(kept ?? "[]");
		return Array.isArray(list) ? [...new Set(list.filter((name): name is string => typeof name === "string" && name !== ""))] : [];
	} catch {
		return [];
	}
}

/** The folded groups after one was shut or opened. */
export const withFold = (folded: readonly string[], name: string, shut: boolean): string[] => (shut ? [...folded.filter((other) => other !== name), name] : folded.filter((other) => other !== name));

/** The rows from one to another, as they stand in the list, whichever is above. */
export function rowsBetween(keys: readonly string[], from: string, to: string): string[] {
	const [a, b] = [keys.indexOf(from), keys.indexOf(to)];
	if (b < 0) return [];
	return a < 0 ? [to] : keys.slice(Math.min(a, b), Math.max(a, b) + 1);
}
