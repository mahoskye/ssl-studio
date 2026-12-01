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
	const multiRoot = ws ? workspaceFoldersOf(ws).length > 1 : false;

	for (const path of tabs) {
		if (path.startsWith("untitled:")) {
			labels.set(path, path.slice("untitled:".length));
			continue;
		}
		if (!tabs.some((other) => other !== path && baseName(other) === baseName(path))) {
			labels.set(path, baseName(path));
			continue;
		}
		if (multiRoot && ws) {
			const owner = folderForPath(workspaceFoldersOf(ws), path);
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
