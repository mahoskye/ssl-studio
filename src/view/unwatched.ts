// Folders of which the system does not tell every change that another program makes. Linux lets one user watch only so
// many folders at a time, and an editor or two with large projects take them all: from then on a file changed by
// another program, or by a pull in a terminal, stood in the app as it had been, and nobody was told.
import { createEffect, onSettled, snapshot } from "solid-js";
import { baseName } from "../shared/paths";
import { backend, on } from "./backend";
import { documents, fileChangedOnDisk, isUntitled, notify, setState, state, workspaceResetEpoch } from "./state";

/** Looks for what the system did not tell of: every open file is compared with the disk, and the lists are read again. */
async function lookAgain(): Promise<void> {
	if (!snapshot(state).workspace?.unwatched?.length) return;
	const epoch = workspaceResetEpoch();
	await backend.watchAgain().catch(() => {});
	for (const path of [...documents.keys()]) {
		if (workspaceResetEpoch() !== epoch) return;
		if (!isUntitled(path)) await fileChangedOnDisk(path, { treeAfter: true });
	}
	if (workspaceResetEpoch() !== epoch) return;
	setState((s) => {
		s.treeVersion += 1;
	});
}

/** Says once for each project that is opened that changes may come late, and looks for them each time the window is come back to. */
export function useUnwatched(): void {
	let said: number | undefined;
	createEffect(
		() => (state.workspace?.unwatched ?? []).join("\0"),
		(folders) => {
			if (!folders || said === workspaceResetEpoch()) return;
			said = workspaceResetEpoch();
			const names = folders.split("\0").map((folder) => `“${baseName(folder)}”`);
			notify(`What other programs change in ${names.join(", ")} may show late: the system does not watch all of it. It is looked for each time you come back to this window. Output says why.`);
		},
	);
	onSettled(() => {
		const off = on("unwatched", ({ folders }) =>
			setState((s) => {
				if (!s.workspace) return;
				if (folders.length) s.workspace.unwatched = folders;
				else delete s.workspace.unwatched;
			}),
		);
		const back = () => void lookAgain();
		window.addEventListener("focus", back);
		return () => {
			off();
			window.removeEventListener("focus", back);
		};
	});
}
