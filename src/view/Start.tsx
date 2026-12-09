// What the editor area shows while no file is open: the project by name, and
// the ways into it, each with the keys that do the same. commands.ts imports
// the editors, so it is loaded here when it is needed, not at the top.
import { createSignal, For, onSettled, Show } from "solid-js";
import { folderParts } from "../shared/docSections";
import { baseName, joinPath } from "../shared/paths";
import { DOC_FOLDERS } from "../shared/projectDocs";
import { isMultiRootWorkspace, isPathReadOnly, isPrimaryReadOnly, state, workspaceFolders } from "./state";

type CommandsMod = typeof import("./commands");
/** Cached once loaded so Start remounts (e.g. closing ReviewView with 0 tabs) render buttons synchronously. */
let cachedCommands: CommandsMod | null = null;

/** The commands offered, in the order someone arriving would want them, each with what it is for. "setup-project" is offered only until it is done. */
const WAYS_IN: readonly (readonly [id: string, label: string, what: string])[] = [
	["quick-open", "Go to file…", "By name, ticket key, or #tag"],
	["symbols", "Go to symbol…", "A procedure, ticket, or doc anywhere in the workspace"],
	["docs", "Project docs", "Tickets, specs, decisions, schema and registries"],
	["new-ticket", "New ticket…", "Track work with specs, plans, and linked scripts"],
	["graph", "Call graph", "The scripts and the calls between them"],
	["new-plan", "New plan…", "A flow chart of what to build"],
	["new-doc", "New document…", "In the project's docs"],
	["add-workspace-folder", "Add folder to workspace…", "Open another folder alongside this one (writable or read-only)"],
	["setup-project", "Set up project", "Settings, README, AGENTS"],
	["command-palette", "All commands", ""],
];

/** Creation commands on Start that write into the Primary folder and are hidden when Primary is read-only. */
export const PRIMARY_WRITE_WAYS: ReadonlySet<string> = new Set(["setup-project", "new-ticket", "new-plan", "new-doc"]);

/** Filters `WAYS_IN` for the active project configuration, Primary & nested-subfolder read-only state, and available command IDs. */
export function visibleStartWays(opts: {
	configured: boolean;
	primaryReadOnly: boolean;
	availableIds: ReadonlySet<string>;
	ticketsReadOnly?: boolean;
	plansReadOnly?: boolean;
	docsReadOnly?: boolean;
}) {
	return WAYS_IN.filter(([id]) => {
		if (id === "setup-project" && opts.configured) return false;
		if (opts.primaryReadOnly && PRIMARY_WRITE_WAYS.has(id)) return false;
		if (id === "new-ticket" && opts.ticketsReadOnly) return false;
		if (id === "new-plan" && opts.plansReadOnly) return false;
		if (id === "new-doc" && opts.docsReadOnly) return false;
		return opts.availableIds.has(id);
	});
}

export function Start() {
	const [loaded, setLoaded] = createSignal<CommandsMod | null>(cachedCommands);
	let startEl: HTMLDivElement | undefined;
	onSettled(() => {
		if (cachedCommands) return;
		let alive = true;
		void import("./commands").then((mod) => {
			cachedCommands = mod;
			if (!alive) return;
			setLoaded(mod);
			// If focus landed on body or the Start container while commands were still loading, upgrade to the first button.
			queueMicrotask(() => {
				if (!alive) return;
				const active = document.activeElement;
				if (!active || active === document.body || active === startEl) {
					startEl?.querySelector<HTMLElement>("button:not([disabled])")?.focus();
				}
			});
		});
		return () => {
			alive = false;
		};
	});
	const ways = () => {
		const all = loaded();
		if (!all) return [];
		const availableIds = new Set(all.commands.map((c) => c.id));
		const root = state.workspace?.root;
		const docsDir = root ? joinPath(root, ...folderParts(state.project?.docs ?? "docs")) : "";
		const plansDir = root ? joinPath(root, ...folderParts(state.project?.plans ?? "design")) : "";
		return visibleStartWays({
			configured: Boolean(state.project?.configured),
			primaryReadOnly: isPrimaryReadOnly(),
			ticketsReadOnly: Boolean(docsDir && isPathReadOnly(joinPath(docsDir, DOC_FOLDERS.tickets))),
			plansReadOnly: Boolean(plansDir && isPathReadOnly(plansDir)),
			docsReadOnly: Boolean(docsDir && isPathReadOnly(docsDir)),
			availableIds,
		}).map(([id, label, what]) => ({ id, label, what, keys: all.keysFor(id) }));
	};
	const name = () =>
		isMultiRootWorkspace()
			? state.workspace?.name || "SSL Studio"
			: state.project?.name?.trim() || (state.workspace ? state.workspace.name || baseName(state.workspace.root) : "SSL Studio");
	const subtitle = () => {
		if (isMultiRootWorkspace()) {
			const list = workspaceFolders();
			const roCount = list.filter((f) => isPathReadOnly(f.path)).length;
			const parts = [`${list.length} folders`];
			if (roCount) parts.push(`${roCount} read-only`);
			if (state.workspace?.workspaceFile) parts.push(baseName(state.workspace.workspaceFile));
			return parts.join(" · ");
		}
		return state.project?.description?.trim() || state.workspace?.root;
	};
	return (
		<div class="start" ref={startEl} tabindex={-1}>
			<h2>{name()}</h2>
			<p class="hint">{subtitle()}</p>
			<ul class="start-ways" aria-label="Ways in">
				<For each={ways()}>
					{(way) => (
						<li>
							<button onClick={() => loaded()?.runCommand(way.id)}>
								<span class="start-label">{way.label}</span>
								<span class="hint">{way.what}</span>
								<Show when={way.keys}>
									<kbd>{way.keys}</kbd>
								</Show>
							</button>
						</li>
					)}
				</For>
			</ul>
			<p class="hint start-foot">Or open a file from the Explorer.</p>
		</div>
	);
}
