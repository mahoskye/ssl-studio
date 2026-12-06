// Shown until a folder is open.
import { createEffect, For, Show } from "solid-js";
import { createAsyncQuery } from "./asyncQuery";
import { backend, inApp } from "./backend";
import { ask } from "./dialogs";
import { canonical, openFolder, openWorkspaceFile, recentVersion, setState, state } from "./state";
import { baseName } from "../shared/paths";
import { isWorkspaceFilePath } from "../shared/workspaceFile";
import { FileMark } from "./FileMark";

/** What a folder opens to, for someone who has not seen it: each view by its name, and what it is for. */
const VIEWS: readonly (readonly [name: string, what: string])[] = [
	["Text and Blocks", "A script as it is written, or as blocks to fold, move and edit. Either one changes the other."],
	["Docs and Tickets", "Tickets, specs, decisions, schema tables, and registries linked straight to your scripts."],
	["Call graph", "Which script calls which, folder by folder, down to the procedure."],
	["Plans", "A flow chart of what to build, checked against the code it becomes."],
	["Agent", "A model on your own machine by default. Every change is shown before it is kept."],
];
/** What can be done before a folder is open, beside opening one. */
const ALSO: readonly (readonly [id: string, label: string])[] = [
	["command-palette", "All commands"],
	["settings", "Settings"],
];

/** True when `path` is already the currently open single-folder or `.ssl-workspace` workspace. */
export function isCurrentRecentWorkspace(
	ws: { root: string; workspaceFile?: string; folders?: readonly unknown[] } | null | undefined,
	path: string,
): boolean {
	if (!ws) return false;
	if (isWorkspaceFilePath(path)) {
		return Boolean(ws.workspaceFile && canonical(ws.workspaceFile) === canonical(path));
	}
	return Boolean(!ws.workspaceFile && (ws.folders?.length ?? 1) <= 1 && canonical(ws.root) === canonical(path));
}

export function Welcome() {
	const [recent, { refetch }] = createAsyncQuery(
		() => state.workspace?.root ?? "",
		() => backend.recent().catch(() => [] as string[]),
	);
	createEffect(
		() => recentVersion(),
		(v) => {
			if (v > 0) refetch();
		},
	);
	// commands.ts imports the editors, so it is loaded here when it is needed, not at the top.
	const commandsPromise = import("./commands").catch(() => null);
	const [loaded] = createAsyncQuery(() => commandsPromise);
	const keys = (id: string) => loaded()?.keysFor(id) ?? "";
	const runAlso = async (id: string) => {
		const mod = loaded() ?? (await commandsPromise);
		mod?.runCommand(id);
	};
	const open = async () => {
		if (inApp) return openFolder();
		const path = await ask("Folder to open (absolute path)");
		if (path) await openFolder(path);
	};
	const openWorkspace = async () => {
		if (inApp) return openWorkspaceFile();
		const path = await ask("Workspace file to open (.ssl-workspace or .code-workspace path)");
		if (path) await openWorkspaceFile(path);
	};
	return (
		<div class="welcome">
			<h1>SSL Studio</h1>
			<p class="hint">An SSL workspace: code, blocks, docs & tickets, a call graph and plans, all grounded in plain text.</p>
			<div class="welcome-open">
				<button class="primary" onClick={() => void open()}>
					Open folder…
				</button>
				<Show when={keys("open-folder")}>
					<kbd>{keys("open-folder")}</kbd>
				</Show>
				<button onClick={() => void openWorkspace()}>
					Open workspace…
				</button>
				<Show when={state.workspace}>
					{(ws) => (
						<button onClick={() => setState((s) => { s.centerView = "editors"; })}>
							Return to {ws().name}
						</button>
					)}
				</Show>
			</div>
			<Show when={recent()?.length}>
				<h2>Recent</h2>
				<ul class="recent">
					<For each={recent()}>
						{(path) => {
							const isWs = isWorkspaceFilePath(path);
							const current = () => isCurrentRecentWorkspace(state.workspace, path);
							const label = isWs ? baseName(path).replace(/\.(ssl|code)-workspace$/i, "") : baseName(path);
							return (
								<li>
									<button
										title={current() ? `Return to ${path}` : `Open ${path}`}
										onClick={() => {
											if (current()) setState((s) => { s.centerView = "editors"; });
											else if (isWs) void openWorkspaceFile(path);
											else void openFolder(path);
										}}
									>
										<FileMark name={path} folder={isWs ? undefined : { open: current() }} />
										<span class="recent-name">{label}</span>
										<Show when={isWs}>
											<span class="welcome-recent-badge">Workspace</span>
										</Show>
										<Show when={current()}>
											<span class="recent-current">Open now</span>
										</Show>
										{/* A long path keeps its end, which is the part that tells two folders apart. */}
										<span class="hint">
											<bdi>{path}</bdi>
										</span>
									</button>
								</li>
							);
						}}
					</For>
				</ul>
			</Show>
			<h2>What a folder opens to</h2>
			<dl class="welcome-views">
				<For each={VIEWS}>
					{([name, what]) => (
						<div>
							<dt>{name}</dt>
							<dd>{what}</dd>
						</div>
					)}
				</For>
			</dl>
			<Show when={state.info && !state.info.lsp.ok}>
				<p class="warn">{state.info?.lsp.message}</p>
			</Show>
			<p class="welcome-also">
				<For each={ALSO}>
					{([id, label]) => (
						<button class="link" onClick={() => void runAlso(id)}>
							{label}
							<Show when={keys(id)}>
								<kbd>{keys(id)}</kbd>
							</Show>
						</button>
					)}
				</For>
			</p>
		</div>
	);
}
