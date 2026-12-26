// What goes on with the agent while its panel is not on the screen (ADR 0088). Called once, from the window.
import { createEffect, createSignal, snapshot } from "solid-js";
import type { GitFile } from "../../shared/gitStatus";
import { gitRepos } from "../git";
import { isShown } from "../panels/registry";
import { canonical, state, workspaceKey } from "../state";
import { changes, keepChanges, stillHas, textOf } from "./editorTools";
import { keptByGit } from "./keptByGit";
import { agent } from "./store";

/** An answer has come while the panel was covered or closed. The panel's button says so until the panel is shown. */
const [answerUnseen, setAnswerUnseen] = createSignal(false);
export { answerUnseen };

export function useAgentOutOfSight() {
	createEffect(
		() => agent.busy && !agent.elsewhere,
		(asked, wasAsked) => {
			if (wasAsked && !asked && !isShown("agent")) setAnswerUnseen(true);
		},
	);
	createEffect(
		() => [isShown("agent"), workspaceKey(state.workspace)] as const,
		([shown, workspace], was) => {
			if (shown || workspace !== was?.[1]) setAnswerUnseen(false);
		},
	);

	let files: { workspace: string | null; of: GitFile[] } | undefined;
	createEffect(
		() => [gitRepos(), agent.busy] as const,
		([repos, busy]) => {
			// While the agent writes, what git said a moment ago may be of the file before its last edit.
			if (busy) return;
			const workspace = workspaceKey(snapshot(state).workspace);
			// Git that did not answer says nothing about a file.
			if (!repos || repos.some((repo) => repo.error)) return void (files = undefined);
			const now = repos.flatMap((repo) => (repo.status?.files ?? []).map((file) => ({ ...file, path: canonical(file.path) })));
			const before = files?.workspace === workspace ? files.of : undefined;
			files = { workspace, of: now };
			if (!before) return;
			const listed = new Set(now.map((file) => file.path));
			const kept = new Set(keptByGit(snapshot(changes).list.map((change) => canonical(change.path)), before, now));
			for (const change of snapshot(changes).list) {
				// What is only in the editor was in nothing that was staged.
				if (!kept.has(canonical(change.path)) || snapshot(state).dirty[canonical(change.path)]) continue;
				if (listed.has(canonical(change.path))) keepChanges([change.path]);
				// Not listed any more: committed, or stashed away with the change in it.
				else
					void textOf(change.path).then((text) => {
						const same = snapshot(changes).list.find((each) => each.path === change.path);
						if (text !== null && same?.after === change.after && workspaceKey(snapshot(state).workspace) === workspace && stillHas(change, text)) keepChanges([change.path]);
					});
			}
		},
	);
}
