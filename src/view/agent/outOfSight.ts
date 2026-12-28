// What goes on with the agent while its panel is not on the screen (ADR 0088). Called once, from the window.
import { createEffect, createSignal, onSettled, snapshot } from "solid-js";
import { sameLines } from "../../shared/stageParts";
import { backend, fileExists } from "../backend";
import { gitRepos, repoForPath } from "../git";
import { isShown } from "../panels/registry";
import { canonical, documents, state, workspaceKey } from "../state";
import { changes, followStoredChanges, keepChanges, letGo, restoreChanges, stillHas, textOf } from "./editorTools";
import { agent } from "./store";

/** An answer has come while the panel was covered or closed. The panel's button says so until the panel is shown. */
const [answerUnseen, setAnswerUnseen] = createSignal(false);
export { answerUnseen };

/**
 * The files the agent made that are not there: thrown away by hand, or put aside with a stash. They stay in the list that is
 * kept (ADR 0088), for a stash brings them back, and are not shown nor read for as long. A stash brings a file back as it
 * went, however much of it the person had rewritten. What stands there again with another text, and is not nearer to the
 * agent's than to an empty file, is somebody's own file of that name.
 */
const [goneNow, setGoneNow] = createSignal<ReadonlySet<string>>(new Set());
export const isGone = (path: string) => goneNow().has(canonical(path));
/** The text on the disk of each file that the agent made, as it was seen last, by path. Of one that was never seen nothing is told. */
const lastSeen = new Map<string, string>();

/** What git had of a file when the agent's change in it was first looked at, by path. Null for one that is new. */
const firstInGit = new Map<string, { branch: string; text: string | null; out?: true }>();

/**
 * Of the files the agent changed, those that are staged or committed whole are kept: who puts a change into a commit has
 * decided about it, as in VS Code (ADR 0088). Told by git's own text: the file is as git has it, with the agent's change
 * in it. That holds for a commit made while the app was closed too. It does not for a file that git ignores, for one
 * staged in part, for a change that is only in the editor, or for one that a stash has taken out of the file.
 *
 * Who writes the agent's lines anew and commits them has decided too, though nothing of the agent's is left to tell it
 * by. Then git has another text of the file than it had when the change was first looked at, on the same branch. Not so
 * once the file was seen as it was before the change: a stash or an undo took it out, and what git gets then is no word on it.
 */
async function keepWhatIsInGit(unstaged: ReadonlySet<string>) {
	const workspace = workspaceKey(snapshot(state).workspace);
	await Promise.resolve();
	restoreChanges();
	const listed = new Set(snapshot(changes).list.map((change) => canonical(change.path)));
	for (const known of [firstInGit, lastSeen]) for (const path of known.keys()) if (!listed.has(path)) known.delete(path);
	const absent = new Set<string>();
	const others: string[] = [];
	const seen = new Map<string, string>();
	for (const change of snapshot(changes).list) {
		if (change.before !== null) continue;
		const path = canonical(change.path);
		const wasGone = goneNow().has(path);
		if (!documents.has(path) && !(await fileExists(change.path))) {
			absent.add(path);
			continue;
		}
		const text = await textOf(change.path);
		const last = lastSeen.get(path);
		// Another program may hold it for a moment: until it can be read it is not told whose it is.
		if (text === null) wasGone && absent.add(path);
		else if (wasGone && last !== undefined && !sameLines(last, text) && !stillHas(change, text)) others.push(change.path);
		// What is typed and not saved does not go with the file, and does not come back with it.
		else if (!snapshot(state).dirty[path]) seen.set(path, text);
	}
	// An agent that has begun meanwhile may be writing one of them: it is looked at again once it is done.
	if (workspaceKey(snapshot(state).workspace) !== workspace || snapshot(agent).busy) return;
	others.forEach(letGo);
	for (const [path, text] of seen) lastSeen.set(path, text);
	if ([...absent].join("\0") !== [...goneNow()].join("\0")) setGoneNow(absent);
	for (const change of snapshot(changes).list) {
		const path = canonical(change.path);
		if (absent.has(path)) continue;
		const open = unstaged.has(path) || snapshot(state).dirty[path];
		const first = firstInGit.get(path);
		if (open && first) continue;
		const branch = repoForPath(change.path)?.status?.branch ?? "";
		const [inGit, text] = await Promise.all([backend.gitBase(change.path, "index").catch(() => undefined), open ? null : textOf(change.path)]);
		if (workspaceKey(snapshot(state).workspace) !== workspace || snapshot(agent).busy) return;
		if (inGit === undefined) continue;
		if (!first) firstInGit.set(path, { branch, text: inGit });
		if (inGit === null) continue;
		const same = snapshot(changes).list.find((each) => each.path === change.path);
		if (first && text !== null && first.text !== null && sameLines(first.text, inGit) && sameLines(inGit, text) && !stillHas(change, text)) first.out = true;
		const writtenAnew = !first?.out && first?.branch === branch && (first.text === null || !sameLines(first.text, inGit));
		if (text !== null && sameLines(inGit, text) && same?.after === change.after && (stillHas(change, text) || writtenAnew)) keepChanges([change.path]);
	}
}

export function useAgentOutOfSight() {
	onSettled(followStoredChanges);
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
