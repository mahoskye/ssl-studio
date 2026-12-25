// Moving and copying in the Explorer: what a paste or a drop would do, what
// the copy is called, and what is refused. Pure, so it can be tested; the
// panel asks here before it touches a file.
import { baseName, dirName, isInside } from "../../shared/paths";

const samePath = (a: string, b: string) => isInside(a, b) && isInside(b, a);

export type OutsideFile = { path: string; kind: "file" | "dir" };

/**
 * What was cut or copied in the tree: one thing, and `more` that were chosen with it. `offered` are their paths
 * as the system's clipboard has them, once they are there: as long as those are what the clipboard holds, nothing was
 * copied elsewhere since.
 */
export type Clip = OutsideFile & { more?: OutsideFile[]; cut: boolean; offered?: string[] };

export const clipItems = ({ path, kind, more }: Clip): OutsideFile[] => [{ path, kind }, ...(more ?? [])];

/** What is held once each path is looked at again: another path where it moved, null where it is gone. The same object when nothing changed. */
export function clipFollows(held: Clip | null, now: (path: string) => string | null): Clip | null {
	if (!held) return null;
	const was = clipItems(held);
	const items = was.flatMap((item) => {
		const path = now(item.path);
		return path === null ? [] : [{ path, kind: item.kind }];
	});
	if (items.length === was.length && items.every((item, i) => item.path === was[i]!.path)) return held;
	const [first, ...more] = items;
	if (!first) return null;
	const { more: _was, ...rest } = held;
	return { ...rest, ...first, ...(more.length ? { more } : {}) };
}

/** Several chosen things without those that lie in another of them: a folder goes with what is in it. */
export const outermost = <T extends { path: string }>(chosen: readonly T[]): T[] => chosen.filter((one) => !chosen.some((other) => other !== one && isInside(other.path, one.path)));

/** "3 files", "2 folders", "4 files and folders". */
export function countSaid(chosen: readonly { kind: "file" | "dir" }[]): string {
	const folders = chosen.filter((one) => one.kind === "dir").length;
	return `${chosen.length} ${!folders ? "files" : folders === chosen.length ? "folders" : "files and folders"}`;
}

/**
 * What a paste is of: the files the system's clipboard holds, or null for what was cut or copied here. What was copied
 * last is pasted. Where the system could not take what was copied here, what it holds may be older, and is passed over.
 */
export function pastedFromOutside(held: Clip | null, outside: OutsideFile[] | null): OutsideFile[] | null {
	if (!outside?.length) return null;
	if (!held) return outside;
	if (!held.offered) return null;
	// What was moved, renamed or thrown away here since is no longer found by the name it was offered under.
	const still = clipItems(held).filter((item) => held.offered!.some((path) => samePath(path, item.path)));
	return outside.length >= still.length && outside.every((file) => held.offered!.includes(file.path)) ? null : outside;
}

/** The folder a paste or a drop goes into: the row itself when it is a folder, else the folder it is in. */
export const folderOf = (onto: { path: string; kind: "file" | "dir" }) => (onto.kind === "dir" ? onto.path : dirName(onto.path));

/**
 * A name for a copy that is not taken: "DueRules copy.ssl", then
 * "DueRules copy 2.ssl". The word goes before the first dot, so that what a
 * file is (".plan.json", ".plan.md") stays whole; a name that begins with a
 * dot keeps its dot. A folder's name has no such end: the word goes last.
 */
export function copyName(name: string, taken: (name: string) => boolean, kind: "file" | "dir" = "file"): string {
	const dot = kind === "dir" ? -1 : name.indexOf(".", 1);
	const stem = dot < 0 ? name : name.slice(0, dot);
	const rest = dot < 0 ? "" : name.slice(dot);
	for (let n = 1; ; n++) {
		const next = `${stem} copy${n > 1 ? ` ${n}` : ""}${rest}`;
		if (!taken(next)) return next;
	}
}

const rootsOf = (root: string | readonly string[]) => (typeof root === "string" ? [root] : root);

/** Why something cannot be moved into a folder, or "" when it can. */
export function moveProblem(from: string, into: string, root: string | readonly string[]): string {
	const roots = rootsOf(root);
	if (roots.some((r) => isInside(from, r))) return "The workspace folder itself cannot be moved from here.";
	if (!roots.some((r) => isInside(r, from))) return `${baseName(from)} is outside the workspace.`;
	if (!roots.some((r) => isInside(r, into))) return "That folder is outside the workspace.";
	if (isInside(from, into)) return `${baseName(from)} cannot be moved into itself.`;
	if (samePath(dirName(from), into)) return `${baseName(from)} is already in ${baseName(into)}.`;
	return "";
}

/** Why something cannot be copied into a folder, or "" when it can. A copy beside the original is fine: it gets a new name. */
export function copyProblem(from: string, into: string, root: string | readonly string[]): string {
	const roots = rootsOf(root);
	if (roots.some((r) => isInside(from, r))) return "The workspace folder itself cannot be copied from here.";
	if (!roots.some((r) => isInside(r, from))) return `${baseName(from)} is outside the workspace.`;
	if (!roots.some((r) => isInside(r, into))) return "That folder is outside the workspace.";
	if (isInside(from, into)) return `${baseName(from)} cannot be copied into itself.`;
	return "";
}
