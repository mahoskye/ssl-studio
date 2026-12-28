// The list of what the agent changed (ADR 0088), which stands over the question box until each is kept or undone.
import { createEffect, createMemo, flush, For, Show, snapshot } from "solid-js";
import { baseName, dirName, relativeTo } from "../../shared/paths";
import { Icon } from "../Icon";
import { activeDoc, activePath, folderForPath, primaryFolder, relativeInWorkspace, workspaceKey } from "../state";
import { changes, keep, mark, newProblems, restoreChanges, see, seeProblem, undo, type AgentChange } from "./editorTools";
import { isGone } from "./outOfSight";
import { agent } from "./store";

/** The files the agent changed, until they are kept or undone: as VS Code has them, over the question box. */
export function ChangedFiles(props: { leave: () => void }) {
	// What the agent made and somebody has taken away since is nothing to keep or to undo.
	const list = () => changes.list.filter((change) => !isGone(change.path));
	const shown = () => list().map((change) => change.path);
	const total = () => list().reduce((sum, c) => ({ added: sum.added + c.added, removed: sum.removed + c.removed }), { added: 0, removed: 0 });
	const isBusy = () => agent.busy && !agent.elsewhere;
	// The button that was pressed goes with its file: the keyboard goes on to the next one, or to the question. Several
	// files go one after another, and each is saved: that is looked at once the last of them is done.
	let section: HTMLElement | undefined;
	const press = (act: () => Promise<unknown>) => () =>
		void act().then(() => {
			flush();
			if (document.activeElement && document.activeElement !== document.body) return;
			const next = list().length ? section?.querySelector<HTMLElement>("button.primary") : null;
			if (next) next.focus();
			else props.leave();
		});
	createEffect(() => workspaceKey(), () => restoreChanges());
	// A file that is opened again has its marks again.
	createEffect(
		() => [activePath(), activeDoc()?.model, list().find((c) => c.path === activePath())?.after] as const,
		([path, model, after]) => {
			if (path && model && after !== undefined) mark(path, snapshot(changes).list.find((c) => c.path === path));
		},
	);
	/** Beside the name, as in the lists of files: seven README.md are seven files. Another folder of the workspace is named before it, the project's own where there is nothing else to say. */
	const folder = (path: string) => {
		const root = folderForPath(path);
		if (!root) return dirName(path);
		const inside = dirName(relativeTo(root.path, path).replace(/\\/g, "/"));
		return inside && root.path === primaryFolder()?.path ? inside : [root.name || baseName(root.path), inside].filter(Boolean).join("/");
	};
	return (
		<Show when={list().length}>
			<section ref={section} class="agent-changes" aria-label="Files the agent changed">
				<Show when={list().length > 1}>
					<div class="agent-change">
						<strong>{list().length} files changed</strong>
						<Counts of={total()} />
						<NewProblems of={list()} />
						<button type="button" class="primary" disabled={isBusy()} title="Keep every change" onClick={press(() => keep(shown()))}>Keep</button>
						<button type="button" disabled={isBusy()} title="Put every file back as it was" onClick={press(() => undo(shown()))}>Undo</button>
					</div>
				</Show>
				<ul>
					<For each={list()}>
						{(change) => (
							<li class="agent-change">
								<button type="button" class="link agent-change-name" title={`See what changed in ${relativeInWorkspace(change.path)}`} onClick={() => see(change.path)}>
									<span class="agent-change-file">{baseName(change.path)}</span> <span class="agent-change-folder"><bdi>{folder(change.path)}</bdi></span>
								</button>
								<Show when={change.before === null}><span class="agent-change-new">new</span></Show>
								<Counts of={change} />
								<NewProblems of={[change]} />
								<button type="button" class={{ primary: list().length === 1 }} disabled={isBusy()} aria-label={`Keep the change in ${relativeInWorkspace(change.path)}`} onClick={press(() => keep([change.path]))}>Keep</button>
								<button type="button" disabled={isBusy()} aria-label={`Undo the change in ${relativeInWorkspace(change.path)}`} onClick={press(() => undo([change.path]))}>Undo</button>
							</li>
						)}
					</For>
				</ul>
			</section>
		</Show>
	);
}

/** How many problems the language server finds in these files that were not there before the agent, and the way to the first. */
function NewProblems(props: { of: readonly AgentChange[] }) {
	const withSome = createMemo(() => props.of.map((change) => ({ change, found: newProblems(change) })).filter((each) => each.found.length));
	const many = () => withSome().reduce((sum, each) => sum + each.found.length, 0);
	const words = () => `${many()} new ${many() === 1 ? "problem" : "problems"}`;
	return (
		<Show when={many()}>
			<button
				type="button"
				class={["link agent-change-problems", { error: withSome().some((each) => each.found[0]!.severity === 1) }]}
				aria-label={props.of.length === 1 ? `${words()} in ${relativeInWorkspace(props.of[0]!.path)}` : `${words()} in the changed files`}
				title={`${words()} since the agent's change:\n${withSome().flatMap((each) => each.found.map((d) => `${baseName(each.change.path)}:${d.line} ${d.message}`)).slice(0, 5).join("\n")}`}
				onClick={() => void seeProblem(withSome()[0]!.change)}
			>
				<Icon name={withSome().some((each) => each.found[0]!.severity === 1) ? "error" : "warning"} /> {many()}
			</button>
		</Show>
	);
}

function Counts(props: { of: { added: number; removed: number } }) {
	return (
		<span class="agent-change-counts" aria-label={`${props.of.added} lines added, ${props.of.removed} removed`}>
			<span class="added">+{props.of.added}</span> <span class="removed">−{props.of.removed}</span>
		</span>
	);
}
