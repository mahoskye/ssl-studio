// What a tab says: pure, so it can be tested without an editor.
import type { Workspace } from "../../shared/protocol";
import { baseName, dirName, relativeTo } from "../../shared/paths";
import { folderForPath, workspaceFoldersOf } from "../../shared/workspaceFile";

/**
 * Two open files with one name (README.md in the root and in docs, or across two workspace folders)
 * each add the folder they are in, so the tabs can be told apart.
 */
export function tabLabels(tabs: string[], rootOrWorkspace?: string | Workspace | null): Map<string, string> {
	const labels = new Map<string, string>();
	const ws = rootOrWorkspace && typeof rootOrWorkspace === "object" ? rootOrWorkspace : null;
	const root = typeof rootOrWorkspace === "string" ? rootOrWorkspace : (ws?.root ?? null);
	// Once for them all: asked for each tab, with each compared to every other, opening a file took half a second
	// where fifty were open.
	const folders = ws ? workspaceFoldersOf(ws) : [];
	const named = new Map<string, number>();
	for (const path of tabs) named.set(baseName(path), (named.get(baseName(path)) ?? 0) + 1);

	for (const path of tabs) {
		if (path.startsWith("untitled:")) {
			labels.set(path, path.slice("untitled:".length));
			continue;
		}
		if (named.get(baseName(path))! < 2) {
			labels.set(path, baseName(path));
			continue;
		}
		if (folders.length > 1) {
			const owner = folderForPath(folders, path);
			if (owner) {
				const relDir = relativeTo(owner.path, dirName(path));
				const tail = relDir && relDir !== "." ? relDir.split(/[\\/]/).filter(Boolean).slice(-1).join("/") : "";
				const where = tail ? `${owner.name}/${tail}` : owner.name;
				labels.set(path, `${baseName(path)} · ${where}`);
				continue;
			}
		}
		const folder = relativeTo(root, dirName(path));
		const where = root && (folder === "" || folder === ".") ? baseName(root) : folder.split(/[\\/]/).filter(Boolean).slice(-2).join("/");
		labels.set(path, where ? `${baseName(path)} · ${where}` : baseName(path));
	}
	return labels;
}

/** What a tab is called for who does not see its marks: the same in every strip, whatever is in front, and a word for each mark. */
export const tabSaid = (name: string, is: { readOnly?: boolean; preview?: boolean; pinned?: boolean; conflict?: boolean | "gone"; dirty?: boolean }): string =>
	[name, is.readOnly && "read-only", is.preview && "opened for a look", is.pinned && "pinned", is.conflict && (is.conflict === "gone" ? "no longer on disk" : "changed on disk"), is.dirty && "unsaved changes"].filter(Boolean).join(", ");
