import { registerMarkdownLinks } from "./editor/markdownLinks";
import "./styles";
import { Errored, untrack } from "solid-js";
import { render } from "@solidjs/web";
import { App } from "./App";
import { connect, backend, inApp, onConnectionLost } from "./backend";
import { altForTheMenuBar, keepBrowserKeysOut, noSelectingTheWindow, oneAnswerToAKey } from "./browserKeys";
import { installKeys, menuBarByAlt } from "./commands";
import { installContextMenu } from "./contextMenu";
import { applyEditorKeys, readEditorKeys } from "./editor/editorKeys";
import { nameFilesBy } from "./editor/fileLabels";
import { loadLanguageConfiguration, setEditorKeys } from "./editor/monaco";
import "./editor/opener";
import { loadGrammar } from "./editor/textmate";
import { registerProviders, session } from "./lsp/session";
import { bringTheRest } from "./late";
import { viewOf } from "./pieces";
import { syncWorkspaceThreads } from "./agent/store";
import { flushDebugPersistedState, hydrateActiveDebugSession, syncDebugWorkspace } from "./debug/store";
import { bringViewsBy, canonical, keepUnsavedOnLeave, loadProject, loadRecentFilesForWorkspace, loadSettings, log, notify, refreshRecentFolders, relativeInWorkspace, restoreTabs, setState, state, workspaceKey } from "./state";
import { applyFonts, applyTheme, resolveTheme, shapeEditorMenus } from "./themes/themes";
import { tellTrayTo } from "../shared/firstLook";
import { redactSecrets } from "../shared/redact";
import { errorCard } from "./errorCard";
import { errors } from "./errors";
import { readThroughTheApp } from "./appClipboard";
import { isWindowsPlatform } from "./keys";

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
	// Before anything else listens for keys.
	oneAnswerToAKey(window, isWindowsPlatform());
	await connect();
	if (inApp) readThroughTheApp(navigator, backend);
	// A window that was reloaded starts with no view open that holds typed text, and the backend still has what the
	// page before it said (state.ts, `tellHolding`): told now, a close is not sent round by the view for nothing.
	void backend.typingChanged(false).catch(() => undefined);
	nameFilesBy(relativeInWorkspace);
	setEditorKeys();
	// The editor's keys as they come, read before any change of the user's is put on them (ADR 0039).
	readEditorKeys();
	await Promise.all([loadGrammar(), loadLanguageConfiguration(), loadSettings(true)]);
	applyEditorKeys();
	applyFonts(state.settings);
	if (inApp) tellTrayTo((tray) => void backend.windowColour(tray).catch(() => undefined));
	applyTheme(resolveTheme(state.settings.theme, state.themes, undefined, state.settings.themeMaterial));
	shapeEditorMenus();
	registerProviders((text) => notify(text));
	registerMarkdownLinks();
	installKeys();
	installContextMenu();
	noSelectingTheWindow(window);
	if (inApp && isWindowsPlatform()) {
		keepBrowserKeysOut(window);
		altForTheMenuBar(window, menuBarByAlt);
	}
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
	bringViewsBy(viewOf);
	document.getElementById("first-look")?.remove();
	render(
		() => (
			<Errored
				fallback={(err, reset) => untrack(() => errorCard(err(), reset))}
			>
				<App />
			</Errored>
		),
		document.getElementById("app")!,
	);
	// The folder opens with the files it was left with.
	await restoreTabs();
	// The window is there: now what it did without comes too, whether or not it is asked for, so that nothing has to
	// be read from beside the page later, when the app may have been updated.
	let said = false;
	const rest = bringTheRest((why) => {
		log(`a part of the window could not be read: ${(why as Error)?.message ?? why}`);
		if (!said) notify("A part of SSL Studio could not be read, so not everything opens. Start it again; if that does not help, install it again.", "error");
		said = true;
	});
	if (workspace) void hydrateActiveDebugSession();
	if (state.info?.selftest || state.info?.selftestClose) await rest;
	if (state.info?.selftestClose) void import("./selftestClose").then((m) => m.selftestClose());
	else if (state.info?.selftest) void import("./selftest").then((m) => m.selftest());
}

start().catch((e) => {
	document.getElementById("first-look")?.remove();
	const msg = redactSecrets(String(e?.message ?? e));
	const stack = e?.stack ? redactSecrets(String(e.stack)) : undefined;
	document.body.textContent = `SSL Studio failed to start: ${msg}`;
	console.error(`SSL Studio failed to start: ${msg}`, stack);
});
