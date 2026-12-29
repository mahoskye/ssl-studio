// Folders of which the system does not tell every change that another program makes. Linux lets one user watch only so
// many folders at a time, and an editor or two with large projects take them all: from then on a file changed by
// another program, or by a pull in a terminal, stood in the app as it had been, and nobody was told.
import { createEffect, onSettled, snapshot } from "solid-js";
import { baseName } from "../shared/paths";
import type { Unwatched } from "../shared/protocol";
import { backend, on } from "./backend";
import { log, notify, setState, state, workspaceResetEpoch } from "./state";

/** Has what the system did not tell of looked for: each file that changed is told of as if it had. A folder without a file is seen only when the Explorer reads its own again. */
async function lookAgain(): Promise<void> {
	const [late, epoch] = [snapshot(state).workspace?.unwatched?.length, workspaceResetEpoch()];
	await backend.watchAgain().catch(() => {});
	if (late && workspaceResetEpoch() === epoch) setState((s) => void (s.treeVersion += 1));
}

/** Says once for each project that is opened that changes may come late, and looks for them each time the window is come back to. */
export function useUnwatched(): void {
	const said = new Set<string>();
	let epoch: number | undefined;
	createEffect(
		() => JSON.stringify(state.workspace?.unwatched ?? []),
		(now) => {
			if (epoch !== workspaceResetEpoch()) said.clear();
			epoch = workspaceResetEpoch();
			const more = (JSON.parse(now) as Unwatched[]).filter(({ folder }) => !said.has(folder));
			for (const { folder, why } of more) log(`Not every change in ${folder} is told of by the system: ${why}`, "studio", "warn");
			if (more.length && !said.size)
				notify(`What other programs change in ${more.map(({ folder }) => `“${baseName(folder)}”`).join(", ")} may show late: the system does not watch all of it. It is looked for each time you come back to this window. Output says why.`);
			for (const { folder } of more) said.add(folder);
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
