import { registerMarkdownLinks } from "./editor/markdownLinks";
import "./style.css";
import { createSignal, Errored, Show } from "solid-js";
import { render } from "@solidjs/web";
import { App } from "./App";
import { connect, backend, onConnectionLost } from "./backend";
import { installKeys } from "./commands";
import { installContextMenu } from "./contextMenu";
import { applyEditorKeys, readEditorKeys } from "./editor/editorKeys";
import { loadLanguageConfiguration, setEditorKeys } from "./editor/monaco";
import "./editor/opener";
import { loadGrammar } from "./editor/textmate";
import { registerProviders, session } from "./lsp/session";
import { syncWorkspaceThreads } from "./agent/store";
import { flushDebugPersistedState, hydrateActiveDebugSession, syncDebugWorkspace } from "./debug/store";
import { canonical, keepUnsavedOnLeave, loadProject, loadRecentFilesForWorkspace, loadSettings, log, notify, notSavedText, refreshRecentFolders, reloadWithoutTabs, restoreTabs, saveAllUnasked, setState, state, unsavedPaths, workspaceKey } from "./state";
import { applyFonts, applyTheme, resolveTheme, shapeEditorMenus } from "./themes/themes";
import { redactSecrets } from "../shared/redact";
import { errors } from "./errors";

export { errors };

/**
 * An error nobody caught. It is kept for the self-test, written to Output and
 * shown: a failure that only reaches the console is one the user never hears of.
 * A cancelled request is not a failure (Monaco rejects with "Canceled" when a
 * newer request replaces an older one), and neither is the browser's notice
 * that a size it watches changed again within one frame: that change is only
 * delivered a frame later. Nor is a comparison's word that it was closed
 * before it had worked its lines out, as it is when a review is accepted: it
 * used to raise "Something went wrong" over work that had gone right.
 */
function uncaught(reason: unknown) {
	const raw = String((reason as any)?.message ?? reason ?? "");
	if (!raw || /^cancel{1,2}ed$/i.test(raw) || (reason as any)?.name === "Canceled" || /^ResizeObserver loop/.test(raw) || /^no diff result available/i.test(raw)) return;
	const text = redactSecrets(raw);
	const stack = (reason as any)?.stack ? redactSecrets(String((reason as any).stack)) : "";
	errors.push(text);
	log(`uncaught: ${text}${stack ? `\n${stack}` : ""}`);
	notify(`Something went wrong: ${text}`, "error");
}

async function start() {
	await connect();
	// A window that was reloaded starts with no view open that holds typed text, and the backend still has what the
	// page before it said (state.ts, `tellHolding`): told now, a close is not sent round by the view for nothing.
	void backend.typingChanged(false).catch(() => undefined);
	setEditorKeys();
	// The editor's keys as they come, read before any change of the user's is put on them (ADR 0039).
	readEditorKeys();
	await Promise.all([loadGrammar(), loadLanguageConfiguration(), loadSettings(true)]);
	applyEditorKeys();
	applyFonts(state.settings);
	applyTheme(resolveTheme(state.settings.theme, state.themes, undefined, state.settings.themeMaterial));
	shapeEditorMenus();
	registerProviders((text) => notify(text));
	registerMarkdownLinks();
	installKeys();
	installContextMenu();
	const info = await backend.info();
	setState((s) => {
		s.info = info;
	});
	window.addEventListener("error", (e) => uncaught(e.error ?? e.message));
	window.addEventListener("unhandledrejection", (e) => uncaught(e.reason));
	// Prevent OS file drops outside explicit drop zones from navigating the webview away from SSL Studio.
	const preventFileDropNavigation = (e: DragEvent) => {
		const types = e.dataTransfer?.types;
		if (types && Array.from(types).includes("Files")) e.preventDefault();
	};
	window.addEventListener("dragover", preventFileDropNavigation);
	window.addEventListener("drop", preventFileDropNavigation);
	// Closing or reloading the window with edits that are not on disk asks nothing: their text is sent to be kept
	// as the page goes, a cell still being typed in with it, and comes back with the folder (ADR 0042).
	window.addEventListener("beforeunload", () => keepUnsavedOnLeave());
	window.addEventListener("beforeunload", () => void flushDebugPersistedState(true));
	onConnectionLost(() => notify("The connection to SSL Studio was lost, so nothing can be read or saved. Reload the page: unsaved text comes back as it was kept before the connection was lost. What was typed since is not kept, so copy it out first.", "error"));
	// The app may have been started with a folder: pick it up.
	const workspace = await backend.workspace();
	void refreshRecentFolders();
	if (workspace) {
		setState((s) => {
			s.workspace = workspace;
		});
		const wsKey = workspaceKey(workspace) ?? workspace.root;
		syncWorkspaceThreads(canonical(wsKey), wsKey);
		if (wsKey !== workspace.root) syncDebugWorkspace(canonical(wsKey), workspace.root, false, wsKey);
		else syncDebugWorkspace(canonical(workspace.root), workspace.root);
		loadRecentFilesForWorkspace(wsKey);
		const lsp = await backend.lspState();
		setState((s) => {
			s.lsp = lsp;
		});
		await Promise.all([loadSettings(true), loadProject()]);
		session.setRoot(workspace.root);
		if (state.lsp.state === "running") void session.ensureStarted(workspace.root).catch(() => {});
	}
	render(
		() => (
			<Errored
				fallback={(err, reset) => {
					const message = () => {
						const e = err();
						return redactSecrets(e instanceof Error ? e.message : String(e ?? "Unknown error"));
					};
					// "Save all" answers on the card itself. The notices and the dialogs are part of what the card stands in
					// place of: a save that failed said nothing here, and a file that needs a question (changed on disk,
					// no name yet) asked it where nobody saw it, and the button never came back.
					const [saving, setSaving] = createSignal(false);
					const [outcome, setOutcome] = createSignal<string | null>(null);
					const saveAllHere = async () => {
						setSaving(true);
						try {
							setOutcome(notSavedText(await saveAllUnasked()));
						} catch (e) {
							setOutcome(redactSecrets(`Not saved: ${e instanceof Error ? e.message : String(e)}`));
						} finally {
							setSaving(false);
						}
					};
					return (
						<div
							role="alert"
							style={{
								display: "flex",
								"flex-direction": "column",
								"align-items": "flex-start",
								gap: "12px",
								padding: "24px",
								margin: "48px auto",
								"max-width": "560px",
								// The side panels' own colour, which every theme sets (`--panel` was never one: the card stayed dark
								// under the light themes' dark text, and could not be read).
								background: "var(--side-bg, #1e1e1e)",
								color: "var(--fg, #e0e0e0)",
								border: "1px solid var(--border, #3c3c3c)",
								"border-radius": "6px",
								"font-family": "var(--ui-font, system-ui, sans-serif)",
							}}
						>
							<h2 style={{ margin: "0", "font-size": "16px" }}>SSL Studio encountered a display error</h2>
							<p style={{ margin: "0", "font-size": "13px", opacity: "0.85", "white-space": "pre-wrap", "word-break": "break-word" }}>
								{message()}
							</p>
							{/* The documents are still held behind this card, so what is unsaved can be saved before a reload drops it. */}
							<Show when={unsavedPaths().length > 0}>
								<p style={{ margin: "0", "font-size": "13px", "word-break": "break-word" }}>
									{unsavedPaths().length === 1 ? "1 file has" : `${unsavedPaths().length} files have`} unsaved changes (
									{unsavedPaths()
										.map((path) => path.split(/[\\/]/).pop())
										.join(", ")}
									). Reloading discards them.
								</p>
							</Show>
							{/* What the last "Save all" came to: the files it could not save and why, or that everything is saved. */}
							<Show when={outcome() !== null && (outcome() || unsavedPaths().length === 0)}>
								<p role="status" style={{ margin: "0", "font-size": "13px", "white-space": "pre-wrap", "word-break": "break-word" }}>
									{outcome() || "All changes were saved."}
								</p>
							</Show>
							<div style={{ display: "flex", "flex-wrap": "wrap", gap: "8px" }}>
								<button type="button" class="primary" onClick={() => reset()}>
									Try again
								</button>
								<Show when={unsavedPaths().length > 0}>
									<button type="button" disabled={saving()} onClick={() => void saveAllHere()}>
										{saving() ? "Saving…" : "Save all"}
									</button>
								</Show>
								<button type="button" onClick={() => window.location.reload()}>
									Reload window
								</button>
								<button type="button" title="Reloads with no tabs open, for when a reopened tab is what fails" onClick={() => reloadWithoutTabs()}>
									Reload without reopening tabs
								</button>
							</div>
						</div>
					);
				}}
			>
				<App />
			</Errored>
		),
		document.getElementById("app")!,
	);
	// The folder opens with the files it was left with.
	await restoreTabs();
	if (workspace) void hydrateActiveDebugSession();
	if (state.info?.selftestClose) void import("./selftestClose").then((m) => m.selftestClose());
	else if (state.info?.selftest) void import("./selftest").then((m) => m.selftest());
}

start().catch((e) => {
	const msg = redactSecrets(String(e?.message ?? e));
	const stack = e?.stack ? redactSecrets(String(e.stack)) : undefined;
	document.body.textContent = `SSL Studio failed to start: ${msg}`;
	console.error(`SSL Studio failed to start: ${msg}`, stack);
});
