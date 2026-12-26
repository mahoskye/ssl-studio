// What the Explorer offers for a file or a folder, and what it refuses. Pure,
// so it can be tested.
import { OS } from "../../shared/osWords";
import type { RowMenuEntry } from "../../shared/contextMenu";
import { level } from "../../shared/houseStyle";
import { dirName, isInside, joinPath, relativeTo } from "../../shared/paths";
import { isScript } from "../quickRank";

export const OPEN = "Open";
export const OPEN_SIDE = "Open to the side";
export const NEW_FILE = "New file";
export const NEW_FOLDER = "New folder";
export const FIND_IN_FOLDER = "Find in folder…";
export const RENAME = "Rename";
/** Into another folder, which is browsed for: a drag needs both on screen, and cut and paste two trips. */
export const MOVE = "Move to folder…";
/** One wording for the menu, the confirmation and its button. */
export const TRASH = OS.moveToBin;
export const CUT = "Cut";
export const COPY = "Copy";
export const PASTE = "Paste";
export const COPY_PATH = "Copy path";
export const COPY_RELATIVE = "Copy path in the project";
export const COPY_NAME = "Copy name";
export const REVEAL_IN_FILE_MANAGER = `Reveal in ${OS.fileManager}`;
export const OPEN_IN_TERMINAL = "Open in terminal";
export const SCHEMA_FROM_SQL = "Generate / sync schema doc from SQL…";
export const OPEN_GOVERNING_DOC = "Open governing doc…";
export const ATTACH_TO_AGENT = "Attach to Agent";
export const ADD_FOLDER_TO_WORKSPACE = "Add Folder to Workspace…";
export const REMOVE_FOLDER_FROM_WORKSPACE = "Remove Folder from Workspace";
export const SET_PRIMARY_FOLDER = "Set as Primary Folder";
export const TOGGLE_FOLDER_READONLY = "Toggle Read-Only";
export const RENAME_FOLDER_LABEL = "Rename Label…";
export type Action =
	| typeof OPEN
	| typeof OPEN_SIDE
	| typeof NEW_FILE
	| typeof NEW_FOLDER
	| typeof FIND_IN_FOLDER
	| typeof CUT
	| typeof COPY
	| typeof PASTE
	| typeof RENAME
	| typeof MOVE
	| typeof TRASH
	| typeof COPY_PATH
	| typeof COPY_RELATIVE
	| typeof COPY_NAME
	| typeof REVEAL_IN_FILE_MANAGER
	| typeof OPEN_IN_TERMINAL
	| typeof SCHEMA_FROM_SQL
	| typeof OPEN_GOVERNING_DOC
	| typeof ATTACH_TO_AGENT
	| typeof ADD_FOLDER_TO_WORKSPACE
	| typeof REMOVE_FOLDER_FROM_WORKSPACE
	| typeof SET_PRIMARY_FOLDER
	| typeof TOGGLE_FOLDER_READONLY
	| typeof RENAME_FOLDER_LABEL;
export type MenuEntry = RowMenuEntry;
export type ExplorerMenuExtra = {
	sql?: boolean;
	governingCount?: number;
	attachable?: boolean;
	readOnly?: boolean;
	/** False in browser host where OS trash is unavailable; omits Move to trash from menus. Defaults to true. */
	canTrash?: boolean;
	workspaceFolder?: { primary: boolean; readOnly: boolean; readOnlyBlockerName?: string; canRemove: boolean };
};

/** True for a workspace folder root and for anything that holds it: never renamed or trashed from here. */
export const holdsRoot = (root: string | readonly string[], path: string) =>
	typeof root === "string" ? isInside(path, root) : root.some((r) => isInside(path, r));

/**
 * The menu for an entry (flat action list kept for pure checks). The workspace folder gets only what adds to it:
 * it is never cut, copied, renamed or trashed from here.
 */
export function menuFor(kind: "file" | "dir", path: string, root: string | readonly string[], canPaste = false): Action[] {
	const paste: Action[] = canPaste ? [PASTE] : [];
	if (holdsRoot(root, path)) return [NEW_FILE, NEW_FOLDER, ...paste, COPY_PATH];
	const own: Action[] = [CUT, COPY, ...paste, COPY_PATH, COPY_RELATIVE, COPY_NAME, RENAME, MOVE, TRASH];
	return kind === "dir" ? [NEW_FILE, NEW_FOLDER, ...own] : own;
}

/** The menu of several rows chosen together: what can be done to all of them at once. */
export function menuForSeveral({ readOnly = false, canTrash = true }: { readOnly?: boolean; canTrash?: boolean }): MenuEntry[] {
	const item = (value: Action, label: string = value, keys?: string, danger?: boolean): MenuEntry => ({ label, value, keys, danger });
	return [
		...(readOnly ? [] : [item(CUT, CUT, "Ctrl+X")]),
		item(COPY, COPY, "Ctrl+C"),
		"separator",
		item(COPY_PATH, "Copy paths"),
		item(COPY_RELATIVE, "Copy paths in the project"),
		...(readOnly ? [] : (["separator", item(MOVE)] as MenuEntry[])),
		...(readOnly || !canTrash ? [] : (["separator", item(TRASH, TRASH, "Delete", true)] as MenuEntry[])),
	];
}

/**
 * Sectioned Explorer context menu with dividers, a Copy path submenu,
 * shortcut hints, and isolated destructive actions.
 */
export function menuEntriesFor(
	kind: "file" | "dir",
	path: string,
	root: string | readonly string[],
	canPaste = false,
	extra?: ExplorerMenuExtra,
): MenuEntry[] {
	const item = (value: Action, label: string = value, keys?: string, danger?: boolean): MenuEntry => ({ label, value, keys, danger });
	const readOnly = Boolean(extra?.readOnly ?? extra?.workspaceFolder?.readOnly);
	const allowTrash = extra?.canTrash !== false;
	const paste: MenuEntry[] = canPaste && !readOnly ? [item(PASTE, PASTE, "Ctrl+V")] : [];
	if (extra?.workspaceFolder) {
		const wf = extra.workspaceFolder;
		const entries: MenuEntry[] = [];
		if (!readOnly) {
			entries.push(item(NEW_FILE, "New file…"), item(NEW_FOLDER, "New folder…"), "separator");
		}
		entries.push(item(FIND_IN_FOLDER));
		if (paste.length) entries.push("separator", ...paste);
		entries.push("separator", item(ADD_FOLDER_TO_WORKSPACE));
		if (!wf.primary) entries.push(item(SET_PRIMARY_FOLDER));
		const toggleLabel = wf.readOnly
			? "Make Writable"
			: wf.readOnlyBlockerName
				? `Unlock “${wf.readOnlyBlockerName}”`
				: "Mark as Read-Only";
		entries.push(item(TOGGLE_FOLDER_READONLY, toggleLabel));
		entries.push(item(RENAME_FOLDER_LABEL));
		entries.push("separator", item(COPY_PATH), item(REVEAL_IN_FILE_MANAGER), item(OPEN_IN_TERMINAL));
		if (wf.canRemove) entries.push("separator", item(REMOVE_FOLDER_FROM_WORKSPACE));
		return entries;
	}
	if (holdsRoot(root, path)) {
		if (readOnly) {
			return [item(FIND_IN_FOLDER), "separator", item(COPY_PATH), item(REVEAL_IN_FILE_MANAGER), item(OPEN_IN_TERMINAL)];
		}
		return [
			item(NEW_FILE, "New file…"),
			item(NEW_FOLDER, "New folder…"),
			"separator",
			item(FIND_IN_FOLDER),
			...(paste.length ? (["separator", ...paste] as MenuEntry[]) : []),
			"separator",
			item(COPY_PATH),
			item(REVEAL_IN_FILE_MANAGER),
			item(OPEN_IN_TERMINAL),
		];
	}
	const clipGroup: MenuEntry[] = readOnly
		? [item(COPY, COPY, "Ctrl+C")]
		: [item(CUT, CUT, "Ctrl+X"), item(COPY, COPY, "Ctrl+C"), ...paste];
	const pathSubmenu: MenuEntry = {
		label: "Copy path",
		children: [item(COPY_PATH), item(COPY_RELATIVE), item(COPY_NAME)],
	};
	const revealItem = item(REVEAL_IN_FILE_MANAGER);
	const terminalItem = item(OPEN_IN_TERMINAL);
	const renameItem = item(RENAME, RENAME, "F2");
	const trashSection: MenuEntry[] = allowTrash ? ["separator", item(TRASH, TRASH, "Delete", true)] : [];
	if (kind === "dir") {
		if (readOnly) {
			return [item(FIND_IN_FOLDER), "separator", ...clipGroup, "separator", pathSubmenu, revealItem, terminalItem];
		}
		return [
			item(NEW_FILE, "New file…"),
			item(NEW_FOLDER, "New folder…"),
			"separator",
			item(FIND_IN_FOLDER),
			"separator",
			...clipGroup,
			"separator",
			pathSubmenu,
			revealItem,
			terminalItem,
			"separator",
			renameItem,
			item(MOVE),
			...trashSection,
		];
	}
	const docGroup: MenuEntry[] = [];
	if (extra?.sql) docGroup.push(item(SCHEMA_FROM_SQL));
	if ((extra?.governingCount ?? 0) > 0) {
		docGroup.push(item(OPEN_GOVERNING_DOC, extra!.governingCount === 1 ? "Open governing doc" : `Open governing doc (${extra!.governingCount})…`));
	}
	if (extra?.attachable) docGroup.push(item(ATTACH_TO_AGENT));
	if (readOnly) {
		return [
			item(OPEN),
			item(OPEN_SIDE),
			...(docGroup.length ? (["separator", ...docGroup] as MenuEntry[]) : []),
			"separator",
			...clipGroup,
			"separator",
			pathSubmenu,
			revealItem,
			terminalItem,
		];
	}
	return [
		item(OPEN),
		item(OPEN_SIDE),
		...(docGroup.length ? (["separator", ...docGroup] as MenuEntry[]) : []),
		"separator",
		...clipGroup,
		"separator",
		pathSubmenu,
		revealItem,
		terminalItem,
		"separator",
		renameItem,
		item(MOVE),
		...trashSection,
	];
}

/** Why a typed name cannot be used, or "" when it can. */
export function nameProblem(name: string): string {
	const trimmed = name.trim();
	if (!trimmed) return "A name is needed.";
	if (/[\u0000-\u001f\u007f]/.test(trimmed)) return "That name contains control characters that cannot be used here.";
	const parts = trimmed.split(/[\\/]/);
	if (parts.some((part) => !part || part === "." || part === "..")) return `“${trimmed}” is not a name that can be used here.`;
	if (parts.some((part) => part.toLowerCase().endsWith(".ssl-studio-tmp"))) return "Names ending in .ssl-studio-tmp are reserved for temporary saves.";
	return "";
}

/**
 * Where a name typed for something in `folder` puts it, or why it cannot go there. The name may have folders in it, and
 * may begin beside the folder: `../Shared/DayCount.ssl`.
 */
export function placeNamed(folder: string, name: string, roots: readonly string[]): { path: string; problem?: undefined } | { path?: undefined; problem: string } {
	const parts = name.trim().split(/[\\/]/);
	let base = folder;
	while (parts.length > 1 && parts[0] === "..") base = dirName(base), parts.shift();
	const problem = nameProblem(parts.join("/"));
	if (problem) return { problem };
	const path = joinPath(base, ...parts);
	return roots.some((root) => isInside(root, path) && !sameFolder(root, path)) ? { path } : { problem: `“${name.trim()}” is outside the open folder.` };
}

/** Held this long over a folder that is closed, something dragged opens it, as in VS Code. */
export const OPENS_AFTER_MS = 500;
const EDGE = 32;
const MOST_A_STEP = 14;
/** How far a list goes on under something held near its upper or lower edge, a step: the nearer, the farther. */
export function edgeStep(y: number, top: number, bottom: number): number {
	const near = Math.min(EDGE, (bottom - top) / 4);
	const into = y < top + near ? y - (top + near) : y > bottom - near ? y - (bottom - near) : 0;
	return into ? Math.sign(into) * Math.ceil(MOST_A_STEP * Math.min(1, Math.abs(into) / near)) : 0;
}

/** How a file stands to the house limit. It is one of scripts: a price list or a log may be as long as it is. */
export const sizeMark = (name: string, size: number | undefined, limit: number) => (isScript(name) ? level(size ?? 0, limit) : "ok");

const sameFolder = (a: string, b: string) => isInside(a, b) && isInside(b, a);

/** The folder a new file goes in: the focused row's (itself, when it is a folder), else the active file's, else the default/primary workspace root. */
export function folderFor(
	focused: { path: string; kind: "file" | "dir" } | null,
	active: string | null,
	root: string | readonly string[],
	defaultRoot?: string,
): string {
	const roots = typeof root === "string" ? [root] : root;
	const primary = defaultRoot && roots.some((r) => sameFolder(r, defaultRoot)) ? defaultRoot : (roots[0] ?? "");
	if (focused) return focused.kind === "dir" ? focused.path : dirName(focused.path);
	if (active) {
		const owner = roots.find((r) => isInside(r, active) && !sameFolder(r, active));
		if (owner) return dirName(active);
	}
	return primary;
}

/** Paths as they are after `from` was renamed to `to`: the path itself and everything under it follow. */
export function retarget(paths: Iterable<string>, from: string, to: string): string[] {
	const cleanFrom = from.replace(/[\\/]+$/, "");
	const cleanTo = to.replace(/[\\/]+$/, "");
	if (!cleanFrom) return [...paths];
	const sep = cleanTo.includes("\\") && !cleanTo.includes("/") ? "\\" : "/";
	return [...paths].map((path) => {
		if (!isInside(cleanFrom, path)) return path;
		const rel = relativeTo(cleanFrom, path);
		if (!rel) return cleanTo;
		return `${cleanTo}${sep}${sep === "\\" ? rel.replace(/\//g, "\\") : rel}`;
	});
}

/** Paths left after `removed` went: it and everything under it are dropped. */
export function without(paths: Iterable<string>, removed: string): string[] {
	return [...paths].filter((path) => !isInside(removed, path));
}

/** Retains only paths lying inside at least one of the currently open workspace `roots`. */
export function prunePathsToRoots(paths: Iterable<string>, roots: readonly string[]): string[] {
	if (!roots.length) return [];
	return [...paths].filter((path) => roots.some((r) => isInside(r, path)));
}

/**
 * Returns every ancestor folder of `entryPath` strictly inside `viewRoot` (and optionally
 * `viewRoot` itself when `includeRoot` is true, as in multi-root Explorer mode).
 */
export function ancestorDirs(entryPath: string, viewRoot: string, includeRoot = false): string[] {
	const out: string[] = [];
	if (!viewRoot || !isInside(viewRoot, entryPath)) return out;
	const cleanRoot = viewRoot.replace(/[\\/]+$/, "");
	for (let dir = dirName(entryPath); dir && isInside(cleanRoot, dir); ) {
		const sameAsRoot = isInside(cleanRoot, dir) && isInside(dir, cleanRoot);
		if (sameAsRoot) {
			if (includeRoot) out.push(viewRoot);
			break;
		}
		out.push(dir);
		const next = dirName(dir);
		if (!next || next === dir) break;
		dir = next;
	}
	return out;
}

/** The open folders as they were kept, read with suspicion: only paths inside the workspace count. */
export function openFolders(kept: string | null, root: string | readonly string[]): string[] {
	const roots = typeof root === "string" ? [root] : root;
	try {
		const list: unknown = JSON.parse(kept ?? "[]");
		return Array.isArray(list) ? list.filter((p): p is string => typeof p === "string" && roots.some((r) => isInside(r, p))) : [];
	} catch {
		return [];
	}
}
