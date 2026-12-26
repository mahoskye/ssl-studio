// Where an export goes (ADR 0092): browsed for, and in the app anywhere on the disk, since an export is mostly made
// to be handed to somebody. A browser tab writes only in the open folders.
import { baseName, dirName, resolvePath } from "../shared/paths";
import { isAbsolutePath } from "../shared/workspaceFile";
import { browsePath } from "./dialogs";
import { canonical, foldersToBrowse, isInsideWorkspace, isPathReadOnly, READ_ONLY_HERE, relativeInWorkspace } from "./state";

export type ExportPlace = {
	dest: string;
	/** Outside every open folder: written by `backend.writeOutside`, with no history and no open copy of it. */
	away: boolean;
	/** The person has said yes to replacing the file that is there. */
	replacing: boolean;
};

/** The folder the last export of this session went to, when it was outside the open folders: the next is mostly for the same person. */
let handedTo: string | null = null;

/** `usually` is where it goes unless the person says otherwise: from the project's folder, or a whole path. */
export async function exportPlace(title: string, root: string, usually: string, options: { anywhere: boolean; endings?: readonly string[] }): Promise<ExportPlace | null> {
	const usual = isAbsolutePath(usually) ? usually : resolvePath(root, usually);
	// Not to begin where nothing can be saved: beside, in a folder that takes it, or in the person's own.
	const usualDir = !isInsideWorkspace(usual) || !isPathReadOnly(usual) ? dirName(usual) : (foldersToBrowse().find((folder) => !isPathReadOnly(folder.path))?.path ?? (options.anywhere ? "" : dirName(usual)));
	const picked = await browsePath({
		title,
		mode: "save",
		dir: options.anywhere && handedTo ? handedTo : usualDir,
		name: baseName(usual),
		endings: options.endings,
		...(options.anywhere ? { places: foldersToBrowse() } : { within: foldersToBrowse() }),
		problem: (path) => (isInsideWorkspace(path) && isPathReadOnly(path) ? READ_ONLY_HERE : ""),
	});
	if (!picked) return null;
	const away = !isInsideWorkspace(picked.path);
	handedTo = away ? dirName(picked.path) : null;
	return { dest: away ? picked.path : canonical(picked.path), away, replacing: picked.replacing };
}

/** An export's place as a notice says it: by the project where it is in one, else whole. */
export const placeSaid = (place: ExportPlace): string => (place.away ? place.dest : relativeInWorkspace(place.dest));
