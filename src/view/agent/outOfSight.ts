// What goes on with the agent while its panel is not on the screen (ADR 0088). Called once, from the window.
import { createEffect, createSignal, snapshot } from "solid-js";
import type { GitFile } from "../../shared/gitStatus";
import { gitRepos } from "../git";
import { isShown } from "../panels/registry";
import { canonical, state, workspaceKey } from "../state";
import { changes, keepChanges } from "./editorTools";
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
		() => gitRepos(),
		(repos) => {
			const workspace = workspaceKey(snapshot(state).workspace);
			// Git that did not answer says nothing about a file.
			if (!repos || repos.some((repo) => repo.error)) return void (files = undefined);
			const now = repos.flatMap((repo) => (repo.status?.files ?? []).map((file) => ({ ...file, path: canonical(file.path) })));
			const before = files?.workspace === workspace ? files.of : undefined;
			files = { workspace, of: now };
			if (!before) return;
			const changed = snapshot(changes).list.map((change) => change.path);
			const kept = keptByGit(changed.map(canonical), before, now);
			if (kept.length) keepChanges(changed.filter((path) => kept.includes(canonical(path))));
		},
	);
}
