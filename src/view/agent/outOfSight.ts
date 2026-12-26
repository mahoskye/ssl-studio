// What goes on with the agent while its panel is not on the screen (ADR 0088). Called once, from the window.
import { createEffect, createSignal, snapshot } from "solid-js";
import { sameLines } from "../../shared/stageParts";
import { backend } from "../backend";
import { gitRepos } from "../git";
import { isShown } from "../panels/registry";
import { canonical, state, workspaceKey } from "../state";
import { changes, keepChanges, restoreChanges, stillHas, textOf } from "./editorTools";
import { agent } from "./store";

/** An answer has come while the panel was covered or closed. The panel's button says so until the panel is shown. */
const [answerUnseen, setAnswerUnseen] = createSignal(false);
export { answerUnseen };

/**
 * Of the files the agent changed, those that are staged or committed whole are kept: who puts a change into a commit has
 * decided about it, as in VS Code (ADR 0088). Told by git's own text: the file is as git has it, with the agent's change
 * in it. That holds for a commit made while the app was closed too. It does not for a file that git ignores, for one
 * staged in part, for a change that is only in the editor, or for one that a stash has taken out of the file.
 */
async function keepWhatIsInGit(unstaged: ReadonlySet<string>) {
	const workspace = workspaceKey(snapshot(state).workspace);
	await Promise.resolve();
	restoreChanges();
	for (const change of snapshot(changes).list) {
		const path = canonical(change.path);
		if (unstaged.has(path) || snapshot(state).dirty[path]) continue;
		const [inGit, text] = await Promise.all([backend.gitBase(change.path, "index").catch(() => null), textOf(change.path)]);
		if (workspaceKey(snapshot(state).workspace) !== workspace || snapshot(agent).busy) return;
		const same = snapshot(changes).list.find((each) => each.path === change.path);
		if (inGit !== null && text !== null && sameLines(inGit, text) && same?.after === change.after && stillHas(change, text)) keepChanges([change.path]);
	}
}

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

	createEffect(
		() => [gitRepos(), agent.busy] as const,
		([repos, busy]) => {
			// While the agent writes nothing is decided, and git that did not answer says nothing about a file.
			if (busy || !repos || repos.some((repo) => repo.error)) return;
			void keepWhatIsInGit(new Set(repos.flatMap((repo) => repo.status?.files ?? []).filter((file) => file.unstaged).map((file) => canonical(file.path))));
		},
	);
}
