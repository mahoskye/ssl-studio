// What the Explorer offers for a file or a folder, and what it refuses. Pure,
// so it can be tested.
import type { RowMenuEntry } from "../../shared/contextMenu";
import { dirName, isInside } from "../../shared/paths";

export const OPEN = "Open";
export const OPEN_SIDE = "Open to the side";
export const NEW_FILE = "New file";
export const NEW_FOLDER = "New folder";
export const FIND_IN_FOLDER = "Find in folder…";
export const RENAME = "Rename";
/** One wording for the menu, the confirmation and its button. */
export const TRASH = "Move to trash";
export const CUT = "Cut";
export const COPY = "Copy";
export const PASTE = "Paste";
export const COPY_PATH = "Copy path";
export const COPY_RELATIVE = "Copy path in the project";
export const COPY_NAME = "Copy name";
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
	| typeof TRASH
	| typeof COPY_PATH
	| typeof COPY_RELATIVE
	| typeof COPY_NAME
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
	const own: Action[] = [CUT, COPY, ...paste, COPY_PATH, COPY_RELATIVE, COPY_NAME, RENAME, TRASH];
	return kind === "dir" ? [NEW_FILE, NEW_FOLDER, ...own] : own;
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
		entries.push("separator", item(COPY_PATH));
		if (wf.canRemove) entries.push("separator", item(REMOVE_FOLDER_FROM_WORKSPACE));
		return entries;
	}
	if (holdsRoot(root, path)) {
		if (readOnly) {
			return [item(FIND_IN_FOLDER), "separator", item(COPY_PATH)];
		}
		return [
			item(NEW_FILE, "New file…"),
			item(NEW_FOLDER, "New folder…"),
			"separator",
			item(FIND_IN_FOLDER),
			...(paste.length ? (["separator", ...paste] as MenuEntry[]) : []),
			"separator",
			item(COPY_PATH),
		];
	}
	const clipGroup: MenuEntry[] = readOnly
		? [item(COPY, COPY, "Ctrl+C")]
		: [item(CUT, CUT, "Ctrl+X"), item(COPY, COPY, "Ctrl+C"), ...paste];
	const pathSubmenu: MenuEntry = {
		label: "Copy path",
		children: [item(COPY_PATH), item(COPY_RELATIVE), item(COPY_NAME)],
	};
	const renameItem = item(RENAME, RENAME, "F2");
	const trashItem = item(TRASH, TRASH, "Delete", true);
	if (kind === "dir") {
		if (readOnly) {
			return [item(FIND_IN_FOLDER), "separator", ...clipGroup, "separator", pathSubmenu];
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
			"separator",
			renameItem,
			"separator",
			trashItem,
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
		"separator",
		renameItem,
		"separator",
		trashItem,
	];
}

/** Why a typed name cannot be used, or "" when it can. */
export function nameProblem(name: string): string {
	const parts = name.trim().split(/[\\/]/);
	if (!name.trim()) return "A name is needed.";
	if (parts.some((part) => !part || part === "." || part === "..")) return `“${name.trim()}” is not a name that can be used here.`;
	return "";
}

/** The folder a new file goes in: the focused row's (itself, when it is a folder), else the active file's, else the workspace's. */
export function folderFor(focused: { path: string; kind: "file" | "dir" } | null, active: string | null, root: string | readonly string[]): string {
	const roots = typeof root === "string" ? [root] : root;
	const primary = roots[0] ?? "";
	if (focused) return focused.kind === "dir" ? focused.path : dirName(focused.path);
	if (active) {
		const owner = roots.find((r) => isInside(r, active) && active !== r);
		if (owner) return dirName(active);
	}
	return primary;
}

/** Paths as they are after `from` was renamed to `to`: the path itself and everything under it follow. */
export function retarget(paths: Iterable<string>, from: string, to: string): string[] {
	return [...paths].map((path) => (path === from ? to : isInside(from, path) ? to + path.slice(from.length) : path));
}

/** Paths left after `removed` went: it and everything under it are dropped. */
export function without(paths: Iterable<string>, removed: string): string[] {
	return [...paths].filter((path) => !isInside(removed, path));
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
