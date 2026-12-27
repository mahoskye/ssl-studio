// Where one is in an open file: the cursor and the scroll, the chosen cell and what is filtered, the part of a chart that is
// looked at. A view is made anew each time its tab comes in front, or its file goes on under another name, and takes up here
// what it left.

/** By the tab, since two groups show one file at two places, and by the file alone, for a group that shows it the first time. */
const keyOf = (path: string, group?: number) => `${group ?? ""}:${path}`;
const pathOf = (key: string) => key.slice(key.indexOf(":") + 1);
const shelves: { at: Map<string, unknown>; most: number }[] = [];

/** The places that one kind of view keeps. A group that has none of a file yet begins where another one is in it now. With `most` that many outlive their tabs; otherwise a file that is closed opens at its top. */
export function placesByTab<T>(most = 0) {
	const at = new Map<string, T>();
	shelves.push({ at, most });
	return {
		of: (path: string, group = 0): T | undefined => at.get(keyOf(path, group)) ?? (keepPlaces(path, undefined, group), at.get(keyOf(path))),
		keep(path: string, group = 0, place: T) {
			for (const key of [keyOf(path, group), keyOf(path)]) {
				at.delete(key);
				at.set(key, place);
			}
			while (most && at.size > most) at.delete(at.keys().next().value!);
		},
	};
}

/** The same for a map that a view keeps by the tab itself, as `<group>:<path>`. */
export function keptByTab<M extends Map<string, any>>(map: M): M {
	shelves.push({ at: map, most: 0 });
	return map;
}

const byPath: Map<string, unknown>[] = [];
/** The same for one kept by the path itself, or by the path, a line end or a colon, and what in the file it is of. */
export function keptByPath<M extends Map<string, any>>(map: M): M {
	byPath.push(map);
	return map;
}

const showing = new Set<(path: string, group?: number, butNot?: number) => void>();
/** A view that is shown says how it keeps its place, for when it has to at once. Returns how to end that. */
export function whileShown(path: () => string | null, group: () => number | undefined, keep: () => void): () => void {
	const told = (of: string, at?: number, butNot?: number) => {
		const here = group() ?? 0;
		if (of === path() && here !== butNot && (at === undefined || at === here)) keep();
	};
	showing.add(told);
	return () => void showing.delete(told);
}

/** Has the views that show a file keep where they are in it now, in one group or in all but one that has just been given it and is at its top. */
export const keepPlaces = (path: string, group?: number, butNot?: number): void => showing.forEach((told) => told(path, group, butNot));

/** An open file goes on under another path: where one was in it is there as well. */
export function placesGoAlong(from: string, to: string) {
	keepPlaces(from);
	for (const { at } of shelves)
		for (const [key, place] of [...at])
			if (pathOf(key) === from) {
				at.delete(key);
				at.set(key.slice(0, -from.length) + to, place);
			}
	for (const map of byPath)
		for (const [key, place] of [...map])
			if (isOf(key, from)) {
				map.delete(key);
				map.set(to + key.slice(from.length), place);
			}
}
const isOf = (key: string, path: string) => key.startsWith(path) && /^(?:[:\n]|$)/.test(key.slice(path.length));

/** Lets go of all that is kept by a path: its file has another one now, and what comes to be there is a new one. */
export function forgetPath(path: string) {
	for (const { at } of shelves) for (const key of [...at.keys()]) if (pathOf(key) === path) at.delete(key);
	for (const map of byPath) for (const key of [...map.keys()]) if (isOf(key, path)) map.delete(key);
}

/** Lets go of the places: of all files, of one that was closed, or of one in the group whose tab was. */
export function forgetPlaces(path?: string, group?: number) {
	for (const { at, most } of shelves)
		if (path === undefined) at.clear();
		else if (group !== undefined) at.delete(keyOf(path, group));
		else if (!most) for (const key of [...at.keys()]) if (pathOf(key) === path) at.delete(key);
}
