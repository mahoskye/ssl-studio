// Choosing several rows of a list with Ctrl and Shift, as VS Code's lists do: one of these for each list, and one way
// of doing it in all of them. What may be done with the rows is the panel's.
import { createEffect, createSignal, untrack } from "solid-js";
import { rowsBetween } from "./rowMoves";

export type RowPick<T> = {
	/** For a row while it is drawn: what it stands for. */
	drawn(key: () => string, item: () => T): void;
	/** Whether the row is one of several chosen. */
	has(key: string): boolean;
	/** Whether anything is chosen. */
	any(): boolean;
	none(): void;
	/** A click on a row. With Ctrl or Shift held it chooses the row with the others, and does nothing else: true. */
	click(key: string, e: MouseEvent): boolean;
	/** Escape lets go of all that are chosen, Ctrl+A chooses every row: true when it was one of these. */
	key(e: KeyboardEvent): boolean;
	/** The keyboard went from one row to another, with Shift or without. */
	step(from: string, to: string, extend: boolean): void;
	/** What something done on a row is for: all that are chosen where the row is one of them, else the row alone. */
	with(key: string, item: T): T[];
};

export function rowPick<T>(rows: () => readonly string[]): RowPick<T> {
	const there = new Map<string, T>();
	const [picked, setPicked] = createSignal<ReadonlySet<string>>(new Set());
	/** Where the choosing began: Shift takes the rows from here on. */
	let from: string | null = null;
	const none = () => {
		if (untrack(picked).size) setPicked(new Set<string>());
	};
	const reach = (key: string) => setPicked(new Set(rowsBetween(rows(), from ?? key, key).filter((one) => there.has(one))));
	return {
		drawn: (key, item) =>
			createEffect(
				() => [key(), item()] as const,
				([at, now]) => {
					there.set(at, now);
					return () => {
						if (there.get(at) !== now) return;
						there.delete(at);
						// Read again, as after a file was written, every row goes and one of its key comes in its place, before or after
						// it: only then is it known which are gone. One that comes back later was chosen for something else.
						queueMicrotask(() => {
							if (!there.has(at) && untrack(picked).has(at)) setPicked((all) => new Set([...all].filter((one) => one !== at)));
						});
					};
				},
			),
		has: (key) => picked().size > 1 && picked().has(key),
		any: () => picked().size > 0,
		none,
		click(key, e) {
			if (e.shiftKey) return reach(key), true;
			if (!e.ctrlKey && !e.metaKey) {
				none();
				from = key;
				return false;
			}
			const next = new Set([...untrack(picked)].filter((one) => there.has(one)));
			// The row clicked before this one, without a key held, is the first of them.
			if (!next.size && from && from !== key && there.has(from)) next.add(from);
			if (!next.delete(key)) next.add(key);
			from = key;
			setPicked(next);
			return true;
		},
		key(e) {
			if (e.key === "Escape") {
				if (!untrack(picked).size) return false;
				none();
				// The next row chosen with Ctrl is the first.
				from = null;
				return true;
			}
			if (e.key.toLowerCase() !== "a" || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return false;
			setPicked(new Set(rows().filter((one) => there.has(one))));
			return true;
		},
		step(at, to, extend) {
			if (!extend) from = to;
			else if (!untrack(picked).size) from = at;
			if (extend) reach(to);
			else none();
		},
		with(key, item) {
			const all = untrack(picked);
			if (all.size < 2 || !all.has(key)) return [item];
			const chosen = [...all].flatMap((one) => (there.has(one) ? [there.get(one)!] : []));
			return chosen.length ? chosen : [item];
		},
	};
}
