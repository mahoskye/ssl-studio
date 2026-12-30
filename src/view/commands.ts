// App commands: the command list shows them, the keyboard runs them.
// A command's keys are in DEFAULT_KEYS and nowhere else; the user's own are
// in the `keys` setting.
import type { Side } from "../shared/conflicts";
import { stagedOf, stashName, type GitFile, type GitStatus } from "../shared/gitStatus";
import type { GitRemoteResult, RemoteOptions, RemoteStep } from "../shared/gitRemote";
import { OS, shownPath } from "../shared/osWords";
import { flush, snapshot, untrack } from "solid-js";
import { DEFAULT_MATERIAL, isThemeMaterial, oklchThemeId, parseOklchThemeId, TONE_INFO, TONES } from "../shared/oklchTheme";
import { ask, browsePath, browseWorkspaceFile, choose, quickPick, type QuickPickOption } from "./dialogs";
import { activeEditor, lastActiveMarkdownPath } from "./editor/EditorGroup";
import { formatFenceInModel, formatNonSslModel, hadRecentFormatError, languageName } from "./editor/languages";
import { pickLanguageMode } from "./editor/languagePicker";
import { displayEditorKey, editorKeysOf, editorTakesKey, liveTakesKey, markdownKeysNow } from "./editor/editorKeys";
import { installEditorEnterGuard } from "./editor/enterGuard";
import { editorCommandLabel, isEditorCommand, LIVE_EDITOR_COMMANDS, sentenceCase } from "../shared/editorKeymap";
import { activeLiveEditor, isInMarkdownTextEditor, markdownBoxTakes, whyNotFromABox } from "./editor/liveBridge";
import { linkWritten } from "../shared/docLinks";
import { folderParts } from "../shared/docSections";
import { canFormatNonSsl } from "../shared/format";
import { isCatalog, registryTitle, toneOf } from "../shared/projectDocs";
import { generateMermaidErDiagram, parseCreateTables, type SqlTableDef } from "../shared/sqlSchema";
import { textOrWhy, unreadFilesSaid, type UnreadFile } from "../shared/tablePower";
import { workspaceTags } from "../shared/tags";
import { shouldTerminalAllowShellCommand } from "../shared/terminal";
import { docsGoverningFile } from "../shared/workContext";
import { headingWikiLinkForDoc } from "./editor/markdownHtml";
import { runMonacoMarkdownAction } from "./editor/markdownKeys";
import { backend, fileExists } from "./backend";
import { linksTo } from "./linksTo";
import { monaco } from "./editor/monaco";
import { applyTextEdits } from "./lsp/edits";
import { FIX_ALL_IN_FILE, lspAnswering, session, sslFormatFailure } from "./lsp/session";
import { symbols } from "./panels/Objects";
import { symbolPath } from "./editor/regions";
import { placesShown } from "./editor/places";
import { changeStep, leaveReview, otherFileInFront, review } from "./editor/Review";
import { openStyleProfile } from "./StyleProfile";
import { crowdedOut, hideBottom, layoutWasReset, movePanel, narrowHosted, narrowPanels, panelOn, resetOutlineActive, resetPlanPaletteActive, setNarrowHosted, showPanel, sideOf, toggleSide } from "./panels/registry";
import { explorerDelete, explorerNewFile, explorerNewFolder, explorerMove, explorerRename, explorerRevealInFileManager, showExplorerAtOpenFile, showInExplorer } from "./panels/Explorer";
import { shouldLetSearchHandleAltKey } from "./panels/searchLines";
import { requestTerminalFind } from "./panels/terminalBridge";
import { insertTableInMd, insertTemplate, tabStopsIn } from "./panels/Palette";
import { linkStepToCode } from "./plan/planBridge";
import { TEMPLATES } from "../shared/houseStyle";
import { agentPiece } from "./pieces";
import { startTidy } from "./agent/tidy";
import { isDebugSessionActive, isDebugSteppingActive } from "./debug/store";
import { lineChanges } from "../shared/lineDiff";
import { localDay } from "../shared/dates";
import { baseName, dirName, hasDotGitSegment, isInside, joinPath, relativePath, relativeTo } from "../shared/paths";
import { defaultLayout, type DocFile, type GitBranchesResult, type GitGraphCommit, type GitMergeHow, type GitStashResult, type Settings, type SettingsPatch } from "../shared/protocol";
import { codeBlocks } from "../shared/markdownCode";
import { EDITOR_CHORD_WAIT, formatRecentFileItem, formatRecentFolderItem, menuForLetter, ON_THE_TEXT, replaceErDiagramBlock, shouldLetEditorHandleKey, startsEditorChord } from "../shared/menuBar";
import { byName } from "../shared/nameOrder";
import { isWorkspaceFilePath } from "../shared/workspaceFile";
import { installRecentTabs, stepRecent } from "./recentTabs";
import { goAlong } from "./navigation";
import { isPlanPath, newPlan, printPlan, type Plan } from "./plan/model";
import { docs, isMarkdown, isTable, newCodeFile, newDoc, setUpProject, undoSetUp, statusesFor } from "./project";
import {
	archiveTicket,
	closeoutTicket,
	createTicketFolder,
	exportDeploymentManifest,
	exportDocAs,
	exportReleaseBundle,
	exportRtm,
	exportTicketPacket,
	generateSchemaDocFromSql,
	importLegacyDoc,
	importTickets,
	isArchivedTicket,
	canExportDocx,
	linkDocumentToTicket,
	linkNonTicketToTicket,
	newKnowledge,
	newRegistry,
	newSchema,
	newSpec,
	newState,
	newTicket,
	newTicketFile,
	onboardBrownfieldWorkspace,
	pickActiveTicket,
	decisionsFolder,
	promoteQuestionToDecision,
	renameHeadingAcrossWorkspace,
	renameTagAcrossWorkspace,
	setStatus,
	startFolderCatalogs,
	ticketAtHand,
	unarchiveTicket,
	updateCatalogs,
	updateManifest,
} from "./projectDocs";
import { activeBlocksView } from "./blocks/blocksBridge";
import { insertCalloutInteractive, insertImageInteractive, insertMarkdownTemplate, manageTemplates, newNoteFromTemplate } from "./templater";
import { defaultKeysForPlatform, displayKeyForPlatform, editorKeyLeft, effectiveKeys, isMacPlatform, isModifierKey, keyNamesByLetter, keyNamesForPlatform, keysOf, type KeyPress } from "./keys";
import { anyMenuOpen, modalOpen, setFocusFallback, setPaletteKeys } from "./modal";
import { keysWaitForList, keysWaitForOpened, keysWaitOn, setTypedAhead } from "./typedAhead";
import { noteUsed } from "./quickRank";
import { clampScale, stepScale, UI_SCALE } from "./uiScale";
import {
	activeDoc,
	activePath,
	addWorkspaceFolder,
	applyAsOneStep,
	applyText,
	canonical,
	clearRecentHistory,
	closeAllTabs,
	closeOtherTabs,
	closeTab,
	closeTabsToRight,
	closeWorkspace,
	displayName,
	documents,
	editorMode,
	folderForPath,
	newUntitled,
	focusEditor,
	setEditorMode,
	focusSidePanel,
	hasClosedTabs,
	heldFromBefore,
	isFolderSettingsReadOnly,
	isInsideWorkspace,
	isPathReadOnly,
	isPrimaryReadOnly,
	isUntitled,
	isWorkspaceSettingsReadOnly,
	keepTab,
	liveSettingsForPath,
	logLines,
	markdownMode,
	nextTab,
	mentionDone,
	notify,
	lspStarts,
	notifyServerDown,
	openFile,
	openFolder,
	openFolderAsked,
	openLinePicker,
	openNewWindow,
	openToSide,
	openWorkspaceFile,
	openWorkspaceFileAsked,
	planMode,
	previousTab,
	primaryFolder,
	READ_ONLY_HERE,
	foldersToBrowse,
	readOnlyFolderForPath,
	recentFiles,
	refreshRecentFolders,
	relativeInWorkspace,
	removeWorkspaceFolder,
	renameWorkspaceFolder,
	reopenClosedTab,
	reorderWorkspaceFolders,
	restartLsp,
	revert,
	saveWorkspaceAs,
	sendTabAcross,
	setFolderReadOnly,
	setMarkdownMode,
	setPlanMode,
	setPrimaryFolder,
	setTableTextMode,
	shiftTab,
	save,
	saveAll,
	saveSetting,
	workspaceFolders,
	workspaceResetEpoch,
	setState,
	split,
	state,
	syncLivePreviewMode,
	tableTextMode,
	togglePin,
	historyChanged,
	workspaceKey,
	type PanelId,
	showNotices,
	revealInFront,
} from "./state";

const activePathNow = () => {
	const cur = snapshot(state);
	return cur.groups[cur.activeGroup]?.active ?? null;
};

/**
 * `label` is VS Code's own name for it where the command does what VS Code's does, and else a verb phrase; `detail` is
 * the quieter second line that explains it. `names` are other names it is looked for under: VS Code's, where ours is
 * called something else, and the one it had here before. The command list finds it by them.
 */
export type Command = { id: string; label: string; detail?: string; names?: string[]; /** Opens a box, a list or the terminal, though its name does not end in "…". What is typed from then on is for that (ADR 0130). */ opens?: true; /** Gives a promise where it takes its time. */ run: () => unknown };

const toggle = (key: "bottom") => {
	const cur = snapshot(state);
	if (!cur.workspace) return notify("Open a folder first.");
	if (cur.settings.layout.bottom) return hideBottom();
	// Opening the panel on the terminal is asking for the terminal.
	if (!cur.settings.layout.bottom && cur.bottomView === "terminal") return showBottom("terminal");
	setState((s) => {
		s.settings.layout[key] = !s.settings.layout[key];
	});
};
/** Shows or hides a side of the window. A side no panel is docked on has nothing to show, and says so. */
function toggleSideOf(side: "left" | "right") {
	if (!snapshot(state).workspace) return;
	if (!panelOn(side)) return notify(`No panel is docked on the ${side}. Right-click a panel's button to move it there.`);
	toggleSide(side);
}
/** The themes there are, to choose from: what Settings offers under Theme, in the material chosen there. */
async function chooseThemeCommand() {
	const { settings, themes } = snapshot(state);
	const now = parseOklchThemeId(settings.theme);
	const material = now?.material ?? (isThemeMaterial(settings.themeMaterial) ? settings.themeMaterial : DEFAULT_MATERIAL);
	const own = (theme: string, label: string, detail: string) => ({ value: theme, label, detail, ...(theme === settings.theme ? { badge: { text: "current", tone: "muted" as const } } : {}) });
	const picked = await quickPick<string>({
		title: "Color theme",
		placeholder: "Type to filter: light, dark, a theme's name…",
		items: [
			own("system", "System", "Light or dark, as the computer is set"),
			...TONES.map((tone) => {
				const { label, chromeDark, editorDark } = TONE_INFO[tone];
				return own(oklchThemeId(tone, material), label, chromeDark === editorDark ? (editorDark ? "Dark" : "Light") : "Light code, dark panels");
			}),
			own("dark", "Studio Dark", "Dark, classic"),
			own("light", "Studio Light", "Light, classic"),
			...themes.map((theme) => own(theme.id, theme.name, "Imported")),
		],
	});
	if (!picked || picked === settings.theme) return;
	const saved = await saveSetting({ theme: picked, themeMaterial: material });
	if (saved && saved.theme !== picked) notify("Saved for you, but this workspace's own settings choose another theme.");
}

/**
 * The layout as a folder first opens with: what was moved goes home, what was resized is its first size. The menu
 * bar is shown. A side that was showing a panel now docked on the other one shows one of its own (App.tsx).
 * Showing the bar saves a setting; what comes back from a save leaves the layout on screen alone (state.ts).
 */
function resetLayout() {
	const cur = snapshot(state);
	setNarrowHosted(null);
	setState((s) => {
		s.bottomMaximized = false;
		s.settings.layout = { ...defaultLayout(), dock: {} };
	});
	// The panel that closes here was not closed by hand: that is taken for a choice, and is forgotten after.
	flush();
	resetOutlineActive();
	resetPlanPaletteActive();
	layoutWasReset();
	if (cur.settings.menuBar === false) void switchSetting("menuBar", true, (settings) => settings.menuBar !== false);
}
function toggleMaximizeBottom() {
	if (!snapshot(state).workspace) return;
	setState((s) => {
		if (!s.settings.layout.bottom) {
			s.settings.layout.bottom = true;
			s.bottomMaximized = true;
			return;
		}
		s.bottomMaximized = !s.bottomMaximized;
	});
}
const showBottom = (view: "problems" | "output" | "terminal" | "debug", opts?: { focus?: boolean }) => {
	if (!snapshot(state).workspace) return notify("Open a folder first.");
	setState((s) => {
		s.bottomView = view;
		s.settings.layout.bottom = true;
	});
	if (view === "terminal" && opts?.focus !== false) {
		void import("./panels/Terminal").then((t) => queueMicrotask(() => t.focusActiveTerminal()));
	}
};
/** What has the keyboard in a panel below: the row chosen in the list, the log, the line that is evaluated. */
const BELOW = { problems: ['[data-rows] [data-row][tabindex="0"]', "[data-rows] [data-row]", "[data-rows]"], output: [".output"], debug: [".debug-repl-input", '[role="tab"][aria-selected="true"]'] } as const;
/** Asked for by a command, a panel below has the keyboard; asked for from within it, it goes. Both as in VS Code. */
const goToBelow = (view: keyof typeof BELOW) => {
	const cur = snapshot(state);
	if (cur.workspace && cur.settings.layout.bottom && cur.bottomView === view && document.activeElement?.closest?.("section.bottom")) {
		setState((s) => { s.settings.layout.bottom = false; });
		queueMicrotask(() => focusEditor());
		return true;
	}
	showBottom(view);
	// Once it is drawn.
	if (cur.workspace) setTimeout(() => {
		const panel = document.querySelector("section.bottom > :last-child");
		BELOW[view].map((part) => panel?.querySelector<HTMLElement>(part)).find(Boolean)?.focus();
	}, 0);
};
/** A shell that starts in a folder, from the Explorer's menu. */
export async function openTerminalIn(folder: string) {
	const t = await import("./panels/Terminal");
	// Asked for before the panel is there, which would otherwise start one of its own.
	const started = t.createTerminal(undefined, baseName(folder), folder);
	showBottom("terminal");
	await started;
}
const toggleTerminal = () => {
	const cur = snapshot(state);
	if (!cur.workspace) return notify("Open a folder first.");
	// In sight but without the keyboard it is gone to, as in VS Code: hidden, what is typed next goes into the script.
	if (cur.settings.layout.bottom && cur.bottomView === "terminal" && document.activeElement?.closest?.('[data-panel="terminal"]')) {
		setState((s) => { s.settings.layout.bottom = false; });
		queueMicrotask(() => focusEditor());
		// What is typed next is for the text again.
		return true;
	}
	showBottom("terminal");
	return untilTerminalIsThere();
};
/** The first one starts only when the panel is opened, and has the keyboard once its shell is there. */
const untilTerminalIsThere = async () => {
	for (let tries = 0; tries < 200 && !document.activeElement?.closest?.('[data-panel="terminal"] textarea'); tries++) await new Promise((next) => setTimeout(next, 25));
};
const showWorkspacePanel = (id: PanelId) => {
	if (!snapshot(state).workspace) return notify("Open a folder first.");
	showPanel(id);
};
/** Single-line text currently selected in the active editor, to seed Search on Ctrl+Shift+F like VS Code. */
const selectedSearchSeed = (): string | undefined => {
	if (document.activeElement?.closest('[data-panel="search"]')) return undefined;
	let raw = "";
	const live = activeLiveEditor();
	if (live) {
		raw = live.getSelectedText();
	} else {
		const editor = activeEditor();
		const model = editor?.getModel();
		const sel = editor?.getSelection();
		if (model && sel && !sel.isEmpty()) raw = model.getValueInRange(sel);
	}
	if (!raw || /[\r\n]/.test(raw) || raw.length > 200) return undefined;
	return raw;
};
/** Puts text on the clipboard: by the app's own way where there is one, by the web view's otherwise. */
export async function copyText(text: string, said?: string) {
	const copied = Boolean((await backend.clipboard(text).catch(() => false)) || (await navigator.clipboard?.writeText(text).then(() => true, () => false)));
	// What could not be copied is shown, so that it can be copied by hand.
	if (!copied) notify(`Could not reach the clipboard. It was: ${text.length > 300 ? `${text.slice(0, 300)}…` : text}`, "error");
	else if (said) notify(said);
	return copied;
}

/** A file's path, whole or from the project's folder, with the slashes the system writes; or its name alone. */
export async function copyPath(kind: "whole" | "relative" | "name", path = activePath()) {
	if (!path) return notify("No file is open to copy the path of.");
	if (isUntitled(path)) {
		const name = displayName(path);
		return copyText(name, `Copied ${name}`);
	}
	if (kind === "name") return copyText(baseName(path), `Copied ${baseName(path)}`);
	const root = state.workspace?.root;
	// The path from the folder is kept with forward slashes; where the folder's own are the other kind, so are these.
	const backward = Boolean(root && root.includes("\\") && !root.includes("/"));
	const rel = root ? relativeInWorkspace(path) : path;
	const text = kind === "relative" && root ? (backward ? rel.replace(/\//g, "\\") : rel) : shownPath(path);
	await copyText(text, `Copied ${text}`);
}

/** Follows the link the text cursor is in. Works in both CodeMirror 6 Live Preview and Monaco Source mode. */
function openLinkAtCursor() {
	const live = activeLiveEditor();
	if (live) {
		live.openLinkAtCursor();
		return;
	}
	const editor = activeEditor();
	if (editor?.getDomNode()?.offsetParent) void editor.getAction("editor.action.openLink")?.run();
}

/** What can be done to the row or the column of a document's table that has the cursor: id, name, what it does, and the names it has elsewhere. */
const TABLE_COMMANDS: readonly (readonly [id: string, label: string, detail: string, ...names: string[]])[] = [
	["md-table-row-above", "Insert row above", "In a document's table, above the row with the cursor", "Table: Add row before"],
	["md-table-row-below", "Insert row below", "In a document's table, below the row with the cursor or the rows that are marked", "Table: Add row after"],
	["md-table-col-left", "Insert column left", "In a document's table, left of the column with the cursor", "Table: Add column before"],
	["md-table-col-right", "Insert column right", "In a document's table, right of the column with the cursor or the columns that are marked", "Table: Add column after"],
	["md-table-row-up", "Move row up", "In a document's table, the row with the cursor or the rows that are marked"],
	["md-table-row-down", "Move row down", "In a document's table, the row with the cursor or the rows that are marked"],
	["md-table-col-move-left", "Move column left", "In a document's table, the column with the cursor or the columns that are marked"],
	["md-table-col-move-right", "Move column right", "In a document's table, the column with the cursor or the columns that are marked"],
	["md-table-row-del", "Delete row", "In a document's table, the row with the cursor or the rows that are marked"],
	["md-table-col-del", "Delete column", "In a document's table, the column with the cursor or the columns that are marked"],
	["md-table-align-left", "Align column left", "In a document's table, the column with the cursor or the columns that are marked", "Table: Align left"],
	["md-table-align-center", "Align column center", "In a document's table, the column with the cursor or the columns that are marked", "Table: Align center"],
	["md-table-align-right", "Align column right", "In a document's table, the column with the cursor or the columns that are marked", "Table: Align right"],
	["md-table-sort-asc", "Sort rows by column (A to Z)", "In a document's table, by the column with the cursor", "Table: Sort by column (A to Z)"],
	["md-table-sort-desc", "Sort rows by column (Z to A)", "In a document's table, by the column with the cursor", "Table: Sort by column (Z to A)"],
];

/** Runs an Obsidian Markdown formatting action in whichever text engine (CodeMirror Live or Monaco Source) is active. */
function runMarkdownEdit(id: string) {
	const p = activePath();
	if (p && isPathReadOnly(p)) {
		notify("Cannot edit a file inside a read-only workspace folder.", "error");
		return;
	}
	const live = activeLiveEditor();
	if (live) {
		live.runAction(id);
		return;
	}
	const editor = activeEditor();
	if (editor?.getDomNode()?.offsetParent && editor.getModel()?.getLanguageId() === "markdown") runMonacoMarkdownAction(editor, id);
	else if (!p || !isMarkdown(p)) notify(id.startsWith("md-table-") ? "That is for a table in a document." : "Open a Markdown document first.");
	else if (markdownMode(p, state.activeGroup) === "read") notify("The document is shown for reading. Switch it to Live or Source to change it.");
}

/** Obsidian Ctrl+E: toggles a Markdown document between Live Preview (or Source) and Read view in the active group. */
function toggleMarkdownMode() {
	const cur = snapshot(state);
	const g = cur.activeGroup;
	const path = cur.groups[g]?.active ?? null;
	if (!path || !isMarkdown(path)) return;
	const currentMode = untrack(() => markdownMode(path, g));
	const next = currentMode === "read" ? (cur.settings.livePreview === false ? "source" : "live") : "read";
	setMarkdownMode(path, next, g);
	queueMicrotask(focusEditor);
}

function foldMarkdownHeadings(fold: boolean) {
	const path = activePath();
	if (!path || !isMarkdown(path)) return notify("Open a Markdown document first.");
	const live = activeLiveEditor();
	if (live) {
		if (fold) live.foldAll?.();
		else live.unfoldAll?.();
		return;
	}
	const editor = activeEditor();
	if (editor?.getDomNode()?.offsetParent) {
		void editor.getAction(fold ? "editor.foldAll" : "editor.unfoldAll")?.run();
		return;
	}
	notify("Switch to Live or Source mode to fold Markdown headings.");
}

/** Splits the active Markdown document to the side group in Read view while keeping this group editable. */
async function splitMarkdownRead() {
	const path = activePath();
	if (!path || !isMarkdown(path)) return notify("Open a Markdown document first.");
	const other = state.activeGroup === 0 ? 1 : 0;
	await openToSide(path);
	setMarkdownMode(path, "read", other);
}

/** Opens the workspace's active working ticket in the side editor group beside SSL code. */
async function openActiveTicketToSide() {
	const key = state.settings.activeTicket?.trim() || ticketAtHand();
	if (!key) return notify("No active ticket is set. Use Ticket: Switch active working ticket… first.");
	const doc = docs().find((d) => d.exists && d.group === "tickets" && d.ticket?.toLowerCase() === key.toLowerCase());
	if (!doc) return notify(`Ticket ${key} was not found.`, "error");
	await openToSide(doc.path);
}

/**
 * Updates a layered setting (`wordWrap`, `menuBar`, `livePreview`, `markdownReadingHighlight`, `uiScale`)
 * in the narrowest overriding scope that currently controls the active file/window, refusing cleanly
 * instead of mutating User or firing doomed Workspace writes when that overriding layer is read-only (`C3-10`).
 */
export async function updateScopedSetting<
	K extends "wordWrap" | "menuBar" | "livePreview" | "markdownReadingHighlight" | "uiScale",
>(
	key: K,
	value: Settings[K],
	matches: (settings: Settings) => boolean,
	label: string,
): Promise<boolean> {
	const startEpoch = workspaceResetEpoch();
	const ws = snapshot(state).workspace;
	const startKey = workspaceKey(ws);
	if (!ws) {
		const saved = await saveSetting({ [key]: value } as SettingsPatch);
		return Boolean(saved) && matches(saved!);
	}
	const active = activePathNow();
	const folder = active && !isUntitled(active) ? folderForPath(active, ws) : null;
	const isDistinctFolder = Boolean(folder && (Boolean(ws.workspaceFile) || canonical(folder.path) !== canonical(ws.root)));
	const layers = await backend.settings(folder?.path).catch(() => null);
	const liveWs = snapshot(state).workspace;
	if (workspaceResetEpoch() !== startEpoch || workspaceKey(liveWs) !== startKey) return false;
	const liveFolder = liveWs && active && !isUntitled(active) ? folderForPath(active, liveWs) : null;
	if (folder && (!liveFolder || canonical(liveFolder.path) !== canonical(folder.path))) return false;
	const effectiveNow = (): Settings => {
		const curWs = snapshot(state).workspace;
		return curWs && (curWs.workspaceFile || workspaceFolders(curWs).length > 1)
			? liveSettingsForPath(active, curWs)
			: snapshot(state).settings;
	};

	// 1. Active file's Folder layer explicitly overrides `key` -> update that Folder (or refuse if read-only).
	if (isDistinctFolder && liveFolder && layers?.folder?.[key] !== undefined) {
		if (isFolderSettingsReadOnly(liveFolder.path, liveWs)) {
			notify(`Cannot change ${label}: “${liveFolder.name}” is read-only and overrides ${key} in folder settings.`, "error");
			return false;
		}
		const savedFolder = await saveSetting({ [key]: value } as SettingsPatch, "folder", liveFolder.path);
		return Boolean(savedFolder) && matches(effectiveNow());
	}

	// 2. Workspace layer explicitly overrides `key` -> update Workspace if writable, else distinct writable Folder, else refuse cleanly.
	if (liveWs && layers?.workspace?.[key] !== undefined) {
		if (!isWorkspaceSettingsReadOnly(liveWs)) {
			const savedWs = await saveSetting({ [key]: value } as SettingsPatch, "workspace");
			return Boolean(savedWs) && matches(effectiveNow());
		}
		if (isDistinctFolder && liveFolder && !isFolderSettingsReadOnly(liveFolder.path, liveWs)) {
			const savedFolder = await saveSetting({ [key]: value } as SettingsPatch, "folder", liveFolder.path);
			return Boolean(savedFolder) && matches(effectiveNow());
		}
		notify(`Cannot change ${label}: read-only workspace settings override ${key}.`, "error");
		return false;
	}

	// 3. No Workspace/Folder override -> write User scope only.
	const savedUser = await saveSetting({ [key]: value } as SettingsPatch);
	if (!savedUser) return false;
	if (matches(effectiveNow())) return true;
	// Fallback when `backend.settings` was unavailable (layers === null) and Workspace actually overrode `key`.
	if (!layers && liveWs && !isWorkspaceSettingsReadOnly(liveWs)) {
		const savedWs = await saveSetting({ [key]: value } as SettingsPatch, "workspace");
		return Boolean(savedWs) && matches(effectiveNow());
	}
	notify(`Saved user ${label}, but a read-only workspace or folder override still takes precedence.`, "error");
	return false;
}

const SETTING_LABELS: Record<"wordWrap" | "menuBar" | "livePreview" | "markdownReadingHighlight", string> = {
	wordWrap: "word wrap",
	menuBar: "menu bar",
	livePreview: "Markdown live preview",
	markdownReadingHighlight: "Markdown reading highlight",
};

/**
 * Switches a setting that is on or off. Where the project's or active folder's own settings hold it,
 * switches it in that controlling scope (or refuses cleanly when that scope is read-only).
 */
async function switchSetting(key: "wordWrap" | "menuBar" | "livePreview" | "markdownReadingHighlight", to: boolean, now: (settings: Settings) => boolean): Promise<boolean> {
	return updateScopedSetting(key, to, (settings) => now(settings) === to, SETTING_LABELS[key]);
}

/** What this is, and what it found to work with: for a report of a fault, and to know which version is running. */
function about() {
	const tool = (name: string, status?: { ok: boolean; version?: string }) => `${name} ${status?.ok ? (status.version ?? "found") : "not found"}`;
	const text = [`SSL Studio ${state.info?.app ?? ""}`.trim(), tool("language server", state.info?.lsp), tool("opencode", state.info?.opencode)].join(" · ");
	notify(text, "info", { label: "Copy", run: () => void copyText(text, "Copied what this is.") });
}

/** The `uiScale` setting, one step up or down, or back to 1 (respecting Workspace/Folder overrides and read-only locks). */
const zoom = (by: 1 | -1 | 0) => {
	const target = by ? stepScale(snapshot(state).settings.uiScale, by) : UI_SCALE.normal;
	void updateScopedSetting("uiScale", target, (settings) => clampScale(settings.uiScale) === target, "interface size");
};

/**
 * Closes what is in front. The graph, the settings, the start page and a review stand before the files: the file behind
 * them stays. A review is left as with Esc: nothing is taken, and it asks when it was edited.
 */
function closeFront() {
	const cur = snapshot(state);
	if (cur.workspace && cur.centerView !== "editors") return setState((s) => { s.centerView = "editors"; });
	if (leaveReview()) return;
	const p = activePathNow();
	if (p) void closeTab(p);
}

/** A new file of code, open with the cursor in the first field of its template. */
const newCode = async (kind: Parameters<typeof newCodeFile>[0]) => {
	const made = await newCodeFile(kind);
	if (made) await tabStopsIn(canonical(made.path), made.body);
};

export const commands: Command[] = [
	// Files and tabs
	{ id: "new-window", label: "File: New Window", detail: "Open a new SSL Studio window", run: () => openNewWindow() },
	{ id: "open-folder", label: "File: Open Folder…", run: () => openFolderAsked() },
	{ id: "open-workspace", label: "File: Open Workspace from File…", detail: "Open a .ssl-workspace or .code-workspace file", run: () => openWorkspaceFileAsked() },
	{ id: "add-workspace-folder", label: "Workspaces: Add Folder to Workspace…", detail: "Add another folder to the current workspace", run: () => addWorkspaceFolderCommand() },
	{ id: "remove-workspace-folder", label: "Workspaces: Remove Folder from Workspace…", detail: "Remove a folder from the current workspace without deleting files on disk", run: () => removeWorkspaceFolderCommand() },
	{ id: "save-workspace-as", label: "Workspaces: Save Workspace As…", detail: "Save the open folders, Primary/Read-Only flags, and workspace settings to a .ssl-workspace file", run: () => saveWorkspaceAsCommand() },
	{ id: "manage-workspace-folders", label: "Workspaces: Manage Workspace Folders…", detail: "Set Primary folder, toggle Read-Only, rename labels, reorder, or remove folders", run: () => manageWorkspaceFoldersCommand() },
	{ id: "toggle-primary-readonly", label: "Workspaces: Toggle Primary Folder Read-Only", detail: "Lock or unlock edits in the Primary workspace folder", run: () => togglePrimaryReadOnlyCommand() },
	{ id: "close-workspace", label: "Workspaces: Close Workspace", detail: "Close the current folder or multi-root workspace and return to Welcome", names: ["File: Close Workspace", "File: Close Folder"], run: () => closeWorkspace() },
	{ id: "open-recent", label: "File: Open Recent…", detail: "Switch to a recently opened folder, workspace, or recent file", run: () => openRecentCommand() },
	{ id: "clear-recent", label: "File: Clear Recently Opened…", detail: "Clear recently opened folders, recent workspace files, and closed-tab history", run: () => clearRecentCommand() },
	{ id: "quick-open", label: "Go to file…", names: ["File: Open File…"], run: () => setState((s) => { s.quickPick = "files"; }) },
	{ id: "quick-outline", label: "Go to Symbol in Editor…", detail: "Procedures, regions, headings, or sections in the active file", names: ["Go to symbol in file…"], run: () => (activePathNow() ? setState((s) => { s.quickPick = "outline"; }) : notify("Open a file first.")) },
	{ id: "symbols", label: "Go to Symbol in Workspace…", detail: "Anywhere in the workspace", names: ["Go to symbol…"], run: () => setState((s) => { s.quickPick = "symbols"; }) },
	{ id: "command-palette", label: "Show all commands", detail: "The app's, and the open text editor's", opens: true, run: () => setState((s) => { s.quickPick = "commands"; }) },
	{ id: "go-to-line", label: "Go to Line/Column…", detail: "In the open file", names: ["Go to line…"], run: () => openLinePicker() },
	{ id: "show-notifications", label: "Notifications: Show Notifications", detail: "Notifications you have not cleared", run: () => showNotices(true) },
	{ id: "new-untitled", label: "File: New Untitled Text File", detail: "A floating buffer that stays in memory until saved", names: ["New untitled file"], run: () => newUntitled() },
	{ id: "new-file", label: "File: New File…", detail: "In the Explorer's folder, or beside the open file", names: ["Create: New File…"], run: () => explorerNewFile() },
	{ id: "new-script", label: "New script…", detail: "With the house banner, beside the open script or in the code folder", run: () => newCode("script") },
	{ id: "new-data-source", label: "New data source…", detail: "With the house template, beside the open script or in the code folder", run: () => newCode("datasource") },
	{ id: "new-class", label: "New class…", detail: "With the house template, beside the open script or in the code folder", run: () => newCode("class") },
	{ id: "new-folder", label: "File: New Folder…", detail: "In the Explorer's folder, or beside the open file", run: () => explorerNewFolder() },
	{ id: "rename-file", label: "Rename…", detail: "The Explorer's file, or the open one", run: () => explorerRename() },
	{ id: "move-file", label: "Move file to folder…", detail: "The Explorer's file or folder, or the open file", run: () => explorerMove() },
	{ id: "trash-file", label: `${OS.moveToBin}…`, detail: "The Explorer's file, or the open one", names: ["File: Delete File…"], run: () => explorerDelete() },
	{ id: "reveal-in-file-manager", label: `Reveal in ${OS.fileManager}`, detail: "Highlight the Explorer's entry or active file in the system file manager", names: ["File: Open Containing Folder"], run: () => explorerRevealInFileManager() },
	{ id: "save", label: "File: Save", run: () => save() },
	{ id: "save-as", label: "File: Save As…", detail: "The open text under another name, or in another folder. The file it came from stays as it was saved last", run: () => save(undefined, { as: true }) },
	{ id: "save-all", label: "File: Save All", names: ["File: Save All Files"], run: () => saveAll() },
	{ id: "revert", label: "File: Revert File", detail: "Back to what is on disk", run: () => { const p = activePathNow(); if (p) void revert(p); } },
	{ id: "close", label: "View: Close Editor", detail: "What is in front: the file, or the call graph or Settings before it", names: ["Close tab"], run: closeFront },
	{ id: "close-others", label: "View: Close Other Editors in Group", detail: "The pinned ones stay", names: ["Close other tabs"], run: () => closeOtherTabs() },
	{ id: "close-right", label: "View: Close Editors to the Right in Group", names: ["Close tabs to the right"], run: () => closeTabsToRight() },
	{ id: "close-all", label: "View: Close All Editors", detail: "The pinned ones stay", names: ["Close all tabs"], run: () => closeAllTabs() },
	{ id: "keep-tab", label: "View: Keep Editor", detail: "A tab opened for a look by one click, in italics: it stays when the next file is clicked", names: ["Keep tab open"], run: () => { const cur = snapshot(state); const p = cur.groups[cur.activeGroup]?.active; if (p) keepTab(p, cur.activeGroup); } },
	{ id: "pin-tab", label: "Pin or unpin tab", detail: "A pinned tab stays first, and is not closed with the others", names: ["View: Pin Editor", "View: Unpin Editor"], run: () => togglePin() },
	{ id: "reopen-tab", label: "View: Reopen Closed Editor", names: ["Reopen closed tab"], run: () => reopenClosedTab() },
	{ id: "recent-tab", label: "View: Open Previous Recently Used Editor", detail: "And with Ctrl held, on through the ones before that", names: ["Go to the tab used before"], run: () => stepRecent(1) },
	{ id: "recent-tab-back", label: "View: Open Next Recently Used Editor", names: ["Go back through the tabs used"], run: () => stepRecent(-1) },
	{ id: "go-back", label: "Go back", detail: "To where the cursor was before: another file, or far off in this one", run: () => goAlong(-1) },
	{ id: "go-forward", label: "Go forward", detail: "Again to where “Go back” came from", run: () => goAlong(1) },
	{ id: "next-tab", label: "View: Open Next Editor", names: ["Next tab"], run: nextTab },
	{ id: "previous-tab", label: "View: Open Previous Editor", names: ["Previous tab"], run: previousTab },
	{ id: "move-tab-left", label: "View: Move Editor Left", detail: "One place along its row; the pinned stay first", names: ["Move tab left"], run: () => shiftTab(-1) },
	{ id: "move-tab-right", label: "View: Move Editor Right", names: ["Move tab right"], run: () => shiftTab(1) },
	{ id: "move-tab-across", label: "Move tab to the other group", detail: "Out of this group and into the one beside it, which is made if there is none", names: ["View: Move Editor into Next Group", "View: Move Editor into Previous Group"], run: sendTabAcross },
	{ id: "split", label: "View: Split Editor", run: split },
	{ id: "copy-path", label: "File: Copy Path of Active File", detail: "The open file's whole path", names: ["Copy path"], run: () => copyPath("whole") },
	{ id: "copy-relative-path", label: "File: Copy Relative Path of Active File", detail: "The open file's relative path, from the project's folder", names: ["Copy path in the project"], run: () => copyPath("relative") },
	{ id: "copy-file-name", label: "Copy file name", detail: "The open file's name, without its folder", run: () => copyPath("name") },
	{ id: "word-wrap", label: "View: Toggle Word Wrap", detail: "Long lines wrapped at the editor's edge, or not", run: () => (isMarkdown(otherFileInFront() ?? activePath()) ? notify("The lines of a document are always wrapped.") : switchSetting("wordWrap", !state.settings.wordWrap, (settings) => Boolean(settings.wordWrap))) },
	{ id: "live-preview", label: "Toggle Markdown live preview", detail: "A document drawn as it is written, or as its plain text", run: () => { const next = snapshot(state).settings.livePreview === false; syncLivePreviewMode(next); void switchSetting("livePreview", next, (settings) => settings.livePreview !== false).then((ok) => { if (!ok) syncLivePreviewMode(snapshot(state).settings.livePreview !== false); }); } },
	{ id: "toggle-markdown-reading-highlight", label: "Toggle Markdown reading highlight", detail: "Subtly dim lines below the active cursor or mouse pointer in Markdown Live and Read views", run: () => switchSetting("markdownReadingHighlight", state.settings.markdownReadingHighlight === false, (settings) => settings.markdownReadingHighlight !== false) },
	{ id: "toggle-markdown-mode", label: "Toggle Markdown Live / Read view", detail: "Switch a Markdown note between Live Preview editing and Reading view", names: ["Markdown: Open Preview", "Markdown: Toggle Preview"], run: toggleMarkdownMode },
	{ id: "split-markdown-read", label: "Markdown: Split Read preview to side", detail: "Keep editing in this group while previewing Read view side-by-side", names: ["Markdown: Open Preview to the Side"], run: () => splitMarkdownRead() },
	{ id: "md-insert-footnote", label: "Markdown: Insert footnote", detail: "Insert the next numbered [^N] footnote reference and definition", run: () => runMarkdownEdit("md-insert-footnote") },
	{ id: "md-bold", label: "Markdown: Toggle bold", detail: "Wrap or unwrap selection with **", run: () => runMarkdownEdit("md-bold") },
	{ id: "md-italic", label: "Markdown: Toggle italic", detail: "Wrap or unwrap selection with *", run: () => runMarkdownEdit("md-italic") },
	{ id: "md-strike", label: "Markdown: Toggle strikethrough", detail: "Wrap or unwrap selection with ~~", run: () => runMarkdownEdit("md-strike") },
	{ id: "md-code", label: "Markdown: Toggle inline code", detail: "Wrap or unwrap selection with `", run: () => runMarkdownEdit("md-code") },
	{ id: "md-highlight", label: "Markdown: Toggle highlight", detail: "Wrap or unwrap selection with ==", run: () => runMarkdownEdit("md-highlight") },
	{ id: "md-link", label: "Markdown: Insert link", detail: "Insert [label](url) at selection", run: () => runMarkdownEdit("md-link") },
	{ id: "md-checkbox", label: "Markdown: Toggle checkbox", detail: "Cycle task checkbox on the current line(s)", run: () => runMarkdownEdit("md-checkbox") },
	{ id: "md-insert-template", label: "Markdown: Insert template…", detail: "Expand a workspace or built-in Templater template at the cursor", run: () => insertMarkdownTemplate() },
	{ id: "md-new-from-template", label: "Markdown: New note from template…", detail: "Create a new note from a customizable Templater template", run: () => newNoteFromTemplate() },
	{ id: "md-manage-templates", label: "Markdown: Customize or create template…", detail: "Copy a built-in template or create a custom one in docs/templates/", run: () => manageTemplates() },
	{ id: "md-insert-callout", label: "Markdown: Insert callout…", detail: "Insert or wrap selection in > [!important], [!note], [!warning], …", run: () => insertCalloutInteractive() },
	{ id: "md-insert-table", label: "Markdown: Insert table", detail: "Insert a formatted 3×2 table with Tab/Enter cell navigation", run: () => insertTableInMd() },
	{ id: "md-format-table", label: "Markdown: Format table", detail: "Align pipes and pad columns on the table at the cursor", run: () => runMarkdownEdit("md-table-format") },
	...TABLE_COMMANDS.map(([id, label, detail, ...names]): Command => ({ id, label: `Table: ${label}`, detail, names, run: () => runMarkdownEdit(id) })),
	{ id: "md-format-code-block", label: "Markdown: Format code block", detail: "Format the fenced code block at the cursor (SSL, SQL, JS/TS, XML/XFD, JSON, HTML, CSS, YAML)", run: () => formatActiveCodeBlock() },
	{ id: "md-insert-image", label: "Markdown: Insert image…", detail: "Pick a workspace image or enter a URL (or paste/drop directly)", run: () => insertImageInteractive() },
	{ id: "md-toc", label: "Markdown: Insert / update table of contents", detail: "Insert or refresh a <!-- toc --> section list from the document's headings", run: () => upsertMarkdownToc() },
	{ id: "md-fold-all", label: "Markdown: Fold all headings", detail: "Collapse all foldable Markdown headings in the active editor", run: () => foldMarkdownHeadings(true) },
	{ id: "md-unfold-all", label: "Markdown: Unfold all headings", detail: "Expand all folded Markdown headings in the active editor", run: () => foldMarkdownHeadings(false) },
	{ id: "md-copy-heading-link", label: "Markdown: Copy link to current heading", detail: "Copy a [[doc#Heading]] wikilink for the heading at or above the cursor", run: () => copyCurrentHeadingLink() },
	{ id: "rename-heading", label: "Markdown: Rename heading across workspace…", detail: "Rename a heading and rewrite #anchor / [[Doc#Heading]] links across the project", run: () => renameHeadingAcrossWorkspace() },
	{ id: "open-link", label: "Open the link at the cursor", detail: "In a document's text: the file, heading or page its link leads to", run: openLinkAtCursor },
	{ id: "focus-editor", label: "View: Focus Active Editor Group", names: ["Focus editor"], run: focusEditor },
	{ id: "focus-side-panel", label: "View: Focus into Primary Side Bar", names: ["Focus side panel"], run: focusSidePanel },
	// The code
	{ id: "blocks", label: "Toggle blocks view", detail: "A plan shows its chart; Markdown shows rendered", run: toggleVisual },
	{ id: "change-language-mode", label: "Change Language Mode…", detail: "Select syntax highlighting and language mode for the active code editor", run: () => pickLanguageMode() },
	// The status bar has these too, but a narrow window leaves its items out. Loaded when asked for: the status bar loads this file.
	{ id: "change-indentation", label: "Change Indentation…", detail: "Tabs or spaces, the tab size, converting the file's indentation, or detecting it from the content", names: ["Select Indentation"], run: () => import("./StatusBar").then((m) => m.chooseIndentation()) },
	{ id: "change-line-ends", label: "Change End of Line Sequence…", detail: "LF or CRLF for every line of the active file", run: () => import("./StatusBar").then((m) => m.chooseLineEnds()) },
	{ id: "format-modified", label: "Format modified lines", detail: "Only those that differ from what git has of the file", run: () => formatModifiedLines() },
	{ id: "format", label: "Format document", detail: "SSL via language server; SQL, JS/TS, XML/XFD, HTML, CSS, JSON, YAML & Markdown", run: () => formatActiveDocument() },
	{ id: "ssl-fix-all", label: "SSL: Fix All Auto-Fixable Issues", detail: "Apply all safe preferred starlims-lsp quick fixes in the active SSL file", names: ["Fix All"], run: () => fixAllActiveSslDocument() },
	{ id: "copy-designer", label: "Copy for Designer", detail: "Selection, procedure or file, formatted", run: () => copyForDesigner() },
	{ id: "copy-code-citation", label: "Copy Markdown code citation", detail: "Copy a [file#L10-L25](path#L10-L25) link for the active file and selection", run: () => copyCodeCitation(false) },
	{ id: "copy-code-citation-excerpt", label: "Copy Markdown code citation + excerpt", detail: "Copy a Markdown code citation followed by a fenced excerpt of the selected lines", run: () => copyCodeCitation(true) },
	{ id: "find-in-docs", label: "Find references in Docs", detail: "Search for the selected text, word at cursor, or file stem across docs/", opens: true, run: () => findReferencesInDocs() },
	{ id: "wrap-region", label: "Wrap in region…", detail: "The selected lines, or in Blocks what is chosen", run: () => (activeBlocksView()?.wrapInRegion ?? wrapInRegion)() },
	{ id: "blocks-move-to-region", label: "Move to region…", detail: "The chosen procedures of the Blocks view, into a region or out of one", names: ["Blocks: Move to region"], run: moveToRegion },
	{ id: "insert-procedure", label: "Insert procedure", run: () => insertTemplate(TEMPLATES.find((t) => t.id === "procedure")!) },
	// The project
	{ id: "setup-project", label: "Set up project", detail: "Settings, README, AGENTS", run: () => setUpProject() },
	{ id: "undo-setup-project", label: "Undo set up project", detail: "Removes what it created and nobody has changed since", run: () => undoSetUp() },
	{ id: "project-settings", label: "Open project settings", detail: "project.toml", run: () => openProjectSettings() },
	{ id: "new-doc", label: "New document…", run: () => newDoc() },
	{ id: "new-plan", label: "New plan…", detail: "Draw a flow chart of what a script or a process does, step by step", run: () => newPlanCommand() },
	{ id: "new-ticket", label: "New ticket…", detail: "The work as it was asked for", run: () => newTicket() },
	{ id: "import-tickets", label: "Import tickets…", detail: "From a ticket system's export: a CSV table or its API's JSON", run: () => importTickets() },
	{ id: "new-spec", label: "New spec…", detail: "What is to be built, for a ticket", run: () => newSpec() },
	{ id: "new-decision", label: "New decision…", detail: "Where the project keeps its decisions; about the selected code, when there is some", run: () => newKnowledge("decisions") },
	{ id: "new-question", label: "New question…", detail: "In the knowledge base; about the selected code, when there is some", run: () => newKnowledge("questions") },
	{ id: "new-snippet", label: "New snippet…", detail: "SQL or SSL kept for use", run: () => newKnowledge("snippets") },
	{ id: "new-prompt", label: "New prompt…", detail: "A question or an instruction for the agent, kept to be put to it again", run: () => newKnowledge("prompts") },
	{ id: "new-reference", label: "New reference note…", detail: "How something works", run: () => newKnowledge("reference") },
	{ id: "new-registry", label: "New registry…", detail: "Settings, files, database objects", run: () => newRegistry() },
	{ id: "new-table", label: "New table…", detail: "A table the project reads or writes, described in the schema folder", run: () => newSchema("database") },
	{ id: "new-message", label: "New interface message…", detail: "What is exchanged with an instrument or another system, described in the schema folder", run: () => newSchema("interfaces") },
	{ id: "new-layout", label: "New file layout…", detail: "A file the project reads or writes, described in the schema folder", run: () => newSchema("files") },
	{ id: "generate-schema-doc", label: "Generate table doc from SQL…", detail: "Turn CREATE TABLE DDL under schema/ into a Markdown column reference", run: () => generateSchemaDocFromSql() },
	{ id: "generate-er-diagram", label: "Schema: Generate Mermaid ER Diagram…", detail: "Parse workspace SQL DDL into a Mermaid erDiagram block", run: () => generateErDiagramCommand() },
	{
		id: "open-schema-at-cursor",
		label: "Schema: Open schema doc for table at cursor…",
		detail: "Jump from a table or message name in SSL/SQL to its documented schema/ file",
		run: () => {
			const startRoot = state.workspace?.root;
			const startWsKey = workspaceKey(state.workspace);
			const startEpoch = workspaceResetEpoch();
			return import("./editor/schemaHover").then((m) => {
				if (sameCmdWorkspace(startRoot, startWsKey, startEpoch)) return m.openSchemaAtCursor();
			});
		},
	},
	{
		id: "add-selection-to-registry",
		label: "Registry: Add selection to registry for active ticket…",
		detail: "Append the selected constant, setting, or table name to a CSV registry linked to the active ticket",
		run: () => {
			const startRoot = state.workspace?.root;
			const startWsKey = workspaceKey(state.workspace);
			const startEpoch = workspaceResetEpoch();
			return import("./editor/schemaHover").then((m) => {
				if (sameCmdWorkspace(startRoot, startWsKey, startEpoch)) return m.addSelectionToRegistry();
			});
		},
	},
	{ id: "switch-active-ticket", label: "Ticket: Switch active working ticket…", detail: "Set or clear the workspace active ticket coordinating Agent, Git, Search, Docs & Graph", run: () => pickActiveTicket() },
	{ id: "open-active-ticket-side", label: "Ticket: Open active ticket to side", detail: "Pin the active working ticket beside your code in a split editor", run: () => openActiveTicketToSide() },
	{ id: "open-governing-doc", label: "Docs: Open governing doc for active file…", detail: "Jump from the active code or SQL file to a governing plan, spec, ticket, decision, or schema doc", run: () => openGoverningDocCommand() },
	{ id: "rename-tag", label: "Docs: Rename tag across workspace…", detail: "Rename a #tag across YAML frontmatter and Markdown prose", run: () => renameTagCommand() },
	{ id: "promote-question", label: "Docs: Promote answered question to decision…", detail: "Turn an answered knowledge/questions note into a numbered ADR decision", run: () => promoteQuestionCommand() },
	{ id: "link-doc-to-ticket", label: "Docs: Link current document to ticket…", detail: "Link the open document to a ticket, or link a document to the open ticket", run: () => linkDocToTicketCommand() },
	{ id: "archive-ticket", label: "Docs: Archive active ticket…", detail: "Move the active ticket (and its folder, if any) into tickets/archive/", run: () => archiveActiveTicketCommand() },
	{ id: "unarchive-ticket", label: "Docs: Unarchive ticket…", detail: "Restore an archived ticket from tickets/archive/ back into active tickets/", run: () => unarchiveTicketCommand() },
	{ id: "set-doc-status", label: "Docs: Change status of active document…", detail: "Set the status of the open ticket, spec or decision: in progress, done, reopen it", run: () => setDocStatusCommand() },
	{ id: "create-ticket-folder", label: "Docs: Create / add file to ticket folder…", detail: "Promote a ticket into a bundle folder or add a companion file inside it", run: () => createOrAddTicketFolderCommand() },
	{ id: "import-legacy-doc", label: "Docs: Import Word (.docx) or HTML Document…", detail: "Import a Word (.docx), HTML, or Markdown file into workspace Markdown with images", run: () => importLegacyDoc() },
	{ id: "onboard-workspace", label: "Project: Onboard Existing Workspace…", detail: "Scan existing scripts, SQL DDL, and docs to seed project setup and registries", run: () => onboardBrownfieldWorkspace() },
	{ id: "export-release-bundle", label: "Docs: Export Multi-Ticket Release Bundle…", detail: "Bundle multiple tickets by release, status, or key into a Release Bundle or Release Notes", run: () => exportReleaseBundle() },
	{ id: "export-rtm", label: "Docs: Export Requirements Traceability Matrix (RTM)…", detail: "Export CSV, Markdown, HTML, or Word traceability matrix linking tickets, specs, plans, code & tests", run: () => exportRtm() },
	{ id: "record-doc-approval", label: "Docs: Record Approval / Bump Version…", detail: "Record reviewer approval, bump semantic version, and stamp approval date on a governing doc", run: () => runProjectDocAction("recordDocApproval") },
	{ id: "generate-test-protocol", label: "Docs: Generate Test Execution Protocol (IQ/OQ/PQ)…", detail: "Generate a structured validation test execution protocol from ticket specs and plan tests", run: () => runProjectDocAction("generateTestExecutionProtocol") },
	{ id: "release-readiness", label: "Docs: Release Readiness Overview…", detail: "Review ticket completion, approvals, test runs, and deployment readiness across the project", run: () => runProjectDocAction("openReleaseReadiness") },
	{ id: "clone-ticket", label: "Ticket: Clone Ticket…", detail: "Clone an existing ticket's template, checklist, and metadata under a new key", run: () => runProjectDocAction("cloneTicket") },
	{ id: "split-ticket", label: "Ticket: Split Checklist into Sub-Ticket…", detail: "Extract checked or selected checklist items from a ticket into a linked child sub-ticket", run: () => runProjectDocAction("splitTicketSubticket") },
	{ id: "import-mermaid-plan", label: "Plan: Import Mermaid Flowchart as Plan…", detail: "Convert a Mermaid flowchart from the open document, the clipboard or a file into a .plan.json chart", run: () => importMermaidPlanCommand() },
	{ id: "plan-link-code", label: "Plan: Link Step to Code…", detail: "Pick the procedure, script or data source behind the step that is chosen in the flow chart", run: () => void (linkStepToCode() || notify("Open a flow chart and choose a step first.")) },
	{ id: "git-blame-line", label: "Git: Show Line Commit & Ticket (Blame)", detail: "Show the commit, author, date, and ticket that last modified the current line", opens: true, run: () => gitBlameLineCommand() },
	{ id: "git-switch-branch", label: "Git: Switch Branch…", detail: "Switch to another local Git branch", names: ["Git: Checkout to…"], run: () => gitSwitchBranchCommand() },
	{ id: "git-checkout-at", label: "Git: Switch to Tag or Commit…", detail: "Set the folder to a tag or a commit, on no branch: to try what was delivered", names: ["Git: Checkout to (Detached)…"], run: () => gitCheckoutAtForRepo() },
	{ id: "git-create-branch", label: "Git: Create Branch…", detail: "Make a branch where the folder stands now, and switch to it", run: () => gitCreateBranchForRepo() },
	{ id: "git-create-branch-from", label: "Git: Create Branch From…", detail: "Make a branch at a tag, another branch or a commit: the maintenance branch of a release begins at its tag", run: () => gitCreateBranchFromForRepo() },
	{ id: "git-cherry-pick", label: "Git: Cherry-Pick…", detail: "Bring one commit of another branch over to this one, such as a bug mended in a maintenance branch", names: ["Git: Cherry Pick…"], run: () => gitCherryPickForRepo() },
	{ id: "git-revert", label: "Git: Revert Commit…", detail: "Take back what one commit did, with a commit of its own: the history stays as it is", run: () => gitRevertForRepo() },
	{ id: "git-create-tag", label: "Git: Create Tag…", detail: "Name the last commit, such as release-5.1.1", run: () => gitCreateTagForRepo() },
	{ id: "git-delete-tag", label: "Git: Delete Tag…", detail: "Take a tag away on this machine", run: () => gitDeleteTagForRepo() },
	{ id: "git-push-tag", label: "Git: Push Tag…", detail: "Send a tag to the remote: a push of the branch does not take it along", names: ["Git: Push Tags"], run: () => gitPushTagForRepo() },
	{ id: "git-review-branch", label: "Git: Review Branch…", detail: "Show all that a branch brings, a colleague's too, file by file and without going to it", run: () => gitReviewBranchForRepo() },
	{ id: "git-merge-branch", label: "Git: Merge Branch…", detail: "Bring another branch into this one, one of here or one of the remote's", names: ["Git: Merge…"], run: () => gitMergeBranchForRepo() },
	{ id: "git-files-since", label: "Git: Files Changed Since…", detail: "List what changed since a tag, branch or commit, with the tickets of its commits: to compare, for a turnover or a changelog", run: () => gitFilesSinceCommand() },
	{ id: "git-abort-merge", label: "Git: Abort Merge, Cherry-Pick or Revert…", detail: "Give up a merge, or a commit that is being brought over or taken back, before it is committed, and put the files back", names: ["Git: Abort Cherry Pick"], run: () => gitAbortMergeForRepo() },
	{ id: "git-commit", label: "Git: Commit", detail: "Commit what is staged with the message in Source control, or go there to write it", names: ["Git: Commit Staged"], opens: true, run: () => gitPanelCommand("commit") },
	{ id: "git-stage-all", label: "Git: Stage All Changes", detail: "Put every changed file into the next commit", opens: true, run: () => gitPanelCommand("stage-all") },
	{ id: "git-unstage-all", label: "Git: Unstage All Changes", detail: "Take every staged file out of the next commit; its changes stay", opens: true, run: () => gitPanelCommand("unstage-all") },
	{ id: "git-stage-selected", label: "Git: Stage Selected Ranges", detail: "Put the selected lines, or the change the cursor is in, into the next commit", run: () => stagePartCommand(false) },
	{ id: "git-unstage-selected", label: "Git: Unstage Selected Ranges", detail: "Take the selected lines of a staged change, or the one the cursor is in, out of the next commit", run: () => stagePartCommand(true) },
	{ id: "next-change", label: "Go to Next Change", detail: "In a comparison, or in this file: the next lines that differ from what git has", run: () => goToChangeCommand() },
	{ id: "previous-change", label: "Go to Previous Change", detail: "Go to the one before", run: () => goToChangeCommand(true) },
	{ id: "git-next-conflict", label: "Merge Conflict: Next Conflict", detail: "Go to the next place in this file where a merge left both sides", names: ["Git: Next Conflict"], run: () => goToConflictCommand() },
	{ id: "git-previous-conflict", label: "Merge Conflict: Previous Conflict", detail: "Go to the one before", names: ["Git: Previous Conflict"], run: () => goToConflictCommand(true) },
	{ id: "git-accept-all-current", label: "Merge Conflict: Accept All Current", detail: "In every conflict of this file, keep what is here", names: ["Git: Accept All Current"], run: () => acceptAllCommand("current") },
	{ id: "git-accept-all-incoming", label: "Merge Conflict: Accept All Incoming", detail: "In every conflict of this file, take what comes in", names: ["Git: Accept All Incoming"], run: () => acceptAllCommand("incoming") },
	{ id: "git-accept-all-both", label: "Merge Conflict: Accept All Both", detail: "In every conflict of this file, keep both, what is here first", names: ["Git: Accept All Both"], run: () => acceptAllCommand("both") },
	{ id: "git-fetch", label: "Git: Fetch", detail: "Ask the remote what is new, without changing any file", run: () => gitRemoteForRepo("fetch") },
	{ id: "git-pull", label: "Git: Pull", detail: "Bring in what the branch on the remote has", run: () => gitRemoteForRepo("pull") },
	{ id: "git-push", label: "Git: Push", detail: "Send this branch's commits to the remote, or publish a branch that is new", names: ["Git: Publish Branch…"], run: () => gitRemoteForRepo("push") },
	{ id: "git-amend", label: "Git: Amend Last Commit…", detail: "Add what is staged to the last commit, or change its message, while no remote has it", names: ["Git: Commit (Amend)", "Git: Commit Staged (Amend)"], run: () => gitLastCommitCommand("amend") },
	{ id: "git-undo-commit", label: "Git: Undo Last Commit", detail: "Take the last commit back and leave its changes staged, while no remote has it", opens: true, run: () => gitLastCommitCommand("undo") },
	{ id: "git-stash-pop", label: "Git: Pop Latest Stash", detail: "Bring back what was put aside last, and take it off the list", run: () => gitPopLatestCommand() },
	{ id: "git-stash", label: "Git: Stash…", detail: "Put the changes aside, or bring back, look at or drop what was", names: ["Git: Stash (Include Untracked)", "Git: Pop Stash…", "Git: Apply Stash…", "Git: Drop Stash…", "Git: View Stash…"], run: () => gitStashCommand() },
	{ id: "project-state", label: "Project state…", detail: "Where the project stands, in plain words", run: () => newState() },
	{ id: "update-catalogs", label: "Update catalogs", detail: "Write each INDEX.md's list afresh", run: () => updateCatalogs() },
	{ id: "start-catalogs", label: "Start folder catalogs", detail: "An INDEX.md for the docs, code and tests folders, where one has none", run: () => startFolderCatalogs() },
	{ id: "update-manifest", label: "Update file manifest", detail: "Sizes and checksums of the project's files", run: () => updateManifest() },
	{ id: "copy-doc-html", label: "Copy document as HTML", detail: "Copy the open Markdown document as clean rich HTML", run: () => { const p = activePath(); if (!p || !isMarkdown(p)) return notify("Open a Markdown document first."); void exportDocAs(p, "html-copy"); } },
	{ id: "copy-doc-jira", label: "Copy document as Jira / Confluence markup", detail: "Convert the open Markdown document to Jira wiki syntax", run: () => { const p = activePath(); if (!p || !isMarkdown(p)) return notify("Open a Markdown document first."); void exportDocAs(p, "jira-copy"); } },
	{ id: "export-doc-html", label: "Export document as standalone HTML…", detail: "Download a print-ready HTML version of the open Markdown document", run: () => { const p = activePath(); if (!p || !isMarkdown(p)) return notify("Open a Markdown document first."); void exportDocAs(p, "html-download"); } },
	{ id: "export-docx", label: "Export as Word (.docx)…", detail: "Save the open Markdown document as a Word (.docx) file", names: ["Export to Word…", "Save as Word…"], run: () => { const p = activePath(); if (!p || !isMarkdown(p)) return notify("Open a Markdown document first."); void exportDocAs(p, "docx"); } },
	{ id: "print-doc", label: "Print / Save document as PDF…", detail: "Open a clean printable version of the active Markdown document", run: () => { const p = activePath(); if (!p || !isMarkdown(p)) return notify("Open a Markdown document first."); void exportDocAs(p, "print"); } },
	{ id: "export-ticket-packet", label: "Export ticket release packet…", detail: "Bundle the active ticket, specs, plans, decisions, questions, and registry rows", run: async () => {
		const startRoot = state.workspace?.root;
		const startWsKey = workspaceKey(state.workspace);
		const startEpoch = workspaceResetEpoch();
		const key = ticketAtHand();
		const ticketDoc = key ? docs().find((d) => d.exists && d.group === "tickets" && d.ticket?.toLowerCase() === key.toLowerCase()) : undefined;
		if (!key) return notify("Open or activate a ticket first.");
		if (!ticketDoc) return notify(`Ticket ${key} was not found.`, "error");
		const fmt = await quickPick<"html" | "docx" | "markdown">({
			title: `Export release packet for ${key}`,
			placeholder: "Choose export format…",
			items: [
				{ label: "HTML (.html)", value: "html" as const, detail: "Standalone printable webpage", icon: "file" as const },
				...(canExportDocx() ? [{ label: "Word (.docx)", value: "docx" as const, detail: "Microsoft Word document", icon: "file" as const }] : []),
				{ label: "Markdown (.md)", value: "markdown" as const, detail: "Combined Markdown packet", icon: "file" as const },
			],
		});
		if (!fmt || state.workspace?.root !== startRoot || workspaceKey(state.workspace) !== startWsKey || workspaceResetEpoch() !== startEpoch) return;
		await exportTicketPacket(ticketDoc.path, key, fmt);
	} },
	{ id: "export-deployment-manifest", label: "Export deployment / transport manifest…", detail: "Aggregate scripts, SQL/DDL, local Git commits, registry rows, rollback checklist & DEV->PROD sign-off", run: async () => {
		const startRoot = state.workspace?.root;
		const startWsKey = workspaceKey(state.workspace);
		const startEpoch = workspaceResetEpoch();
		const key = ticketAtHand();
		const ticketDoc = key ? docs().find((d) => d.exists && d.group === "tickets" && d.ticket?.toLowerCase() === key.toLowerCase()) : undefined;
		if (!key) return notify("Open or activate a ticket first.");
		if (!ticketDoc) return notify(`Ticket ${key} was not found.`, "error");
		const fmt = await quickPick<"markdown" | "docx" | "csv" | "html">({
			title: `Export deployment manifest for ${key}`,
			placeholder: "Choose export format…",
			items: [
				{ label: "Markdown (.md)", value: "markdown" as const, detail: "Transport runbook & checklist", icon: "file" as const },
				...(canExportDocx() ? [{ label: "Word (.docx)", value: "docx" as const, detail: "Microsoft Word sign-off packet", icon: "file" as const }] : []),
				{ label: "CSV (.csv)", value: "csv" as const, detail: "Tabular object transport sheet", icon: "table" as const },
				{ label: "HTML (.html)", value: "html" as const, detail: "Standalone printable manifest", icon: "file" as const },
			],
		});
		if (!fmt || state.workspace?.root !== startRoot || workspaceKey(state.workspace) !== startWsKey || workspaceResetEpoch() !== startEpoch) return;
		await exportDeploymentManifest(ticketDoc.path, key, fmt);
	} },
	{ id: "closeout-ticket", label: "Ticket: Close out active ticket…", detail: "Review readiness, mark done, record milestone in STATE.md / README.md & check catalogs", run: () => {
		const key = ticketAtHand();
		if (!key) return notify("Open or activate a ticket first.");
		const ticketDoc = docs().find((d) => d.exists && d.group === "tickets" && d.ticket?.toLowerCase() === key.toLowerCase());
		if (!ticketDoc) return notify(`Ticket ${key} was not found.`, "error");
		void closeoutTicket(ticketDoc.path, key);
	} },
	// Panels: one form, "Show" and the panel's name
	{ id: "explorer", label: "View: Show Explorer", run: () => (snapshot(state).workspace ? showExplorerAtOpenFile() : notify("Open a folder first.")) },
	{ id: "docs", label: "View: Show Docs", run: () => showWorkspacePanel("docs") },
	{ id: "objects", label: "View: Show Document outline", detail: "Headings, regions and procedures of the open file", names: ["Explorer: Focus on Outline View"], run: () => showWorkspacePanel("objects") },
	{ id: "palette", label: "View: Show Palette", detail: "Templates, process shapes and graph controls", run: () => showWorkspacePanel("palette") },
	{ id: "reference", label: "View: Show Reference", detail: "Built-in functions, classes and keywords", opens: true, run: () => showWorkspacePanel("reference") },
	{ id: "search", label: "View: Show Search", names: ["Search: Find in Files"], opens: true, run: () => {
		if (!snapshot(state).workspace) return notify("Open a folder first.");
		const startEpoch = workspaceResetEpoch();
		const startWs = workspaceKey(snapshot(state).workspace);
		const seed = selectedSearchSeed();
		return import("./panels/Search").then((search) => {
			const ws = snapshot(state).workspace;
			if (!ws || workspaceResetEpoch() !== startEpoch || workspaceKey(ws) !== startWs) return;
			search.focusSearch(seed);
		});
	} },
	{ id: "replace-in-files", label: "Search: Replace in Files", detail: "In Search: what would change is shown first, and nothing is written until it is confirmed", opens: true, run: () => {
		if (!snapshot(state).workspace) return notify("Open a folder first.");
		const startEpoch = workspaceResetEpoch();
		const startWs = workspaceKey(snapshot(state).workspace);
		const seed = selectedSearchSeed();
		return import("./panels/Search").then((search) => {
			const ws = snapshot(state).workspace;
			if (!ws || workspaceResetEpoch() !== startEpoch || workspaceKey(ws) !== startWs) return;
			search.showReplace(seed);
		});
	} },
	{ id: "search-next-match", label: "Search: Focus Next Search Result", detail: "Jump to the next match listed in the Search panel", run: () => {
		if (!snapshot(state).workspace) return notify("Open a folder first.");
		const startEpoch = workspaceResetEpoch();
		const startWs = workspaceKey(snapshot(state).workspace);
		return import("./panels/Search").then((search) => {
			const ws = snapshot(state).workspace;
			if (!ws || workspaceResetEpoch() !== startEpoch || workspaceKey(ws) !== startWs) return;
			if (!search.stepSearchResult(1)) notify("No search results to navigate.");
		});
	} },
	{ id: "search-prev-match", label: "Search: Focus Previous Search Result", detail: "Jump to the previous match listed in the Search panel", run: () => {
		if (!snapshot(state).workspace) return notify("Open a folder first.");
		const startEpoch = workspaceResetEpoch();
		const startWs = workspaceKey(snapshot(state).workspace);
		return import("./panels/Search").then((search) => {
			const ws = snapshot(state).workspace;
			if (!ws || workspaceResetEpoch() !== startEpoch || workspaceKey(ws) !== startWs) return;
			if (!search.stepSearchResult(-1)) notify("No search results to navigate.");
		});
	} },
	{ id: "git", label: "View: Show Source Control", detail: "What has changed since the last commit, and the next commit", opens: true, run: () => showWorkspacePanel("git") },
	{ id: "debug-panel", label: "View: Show Run and Debug", detail: "Scripts, data sources, breakpoints, variables and watches", run: () => showWorkspacePanel("debug") },
	{ id: "history", label: "View: Show History", detail: "Local snapshots on save and Git commit history", names: ["Explorer: Focus on Timeline View"], run: () => showWorkspacePanel("history") },
	{ id: "health", label: "View: Show Health", detail: "The script against the house style, calls to what is missing, broken links", run: () => showWorkspacePanel("health") },
	{ id: "agent", label: "View: Show Agent", names: ["Chat: Open Chat"], opens: true, run: () => showWorkspacePanel("agent") },
	{ id: "problems", label: "View: Show Problems", names: ["View: Toggle Problems", "Problems: Focus on Problems View"], run: () => goToBelow("problems") },
	{ id: "output", label: "View: Show Output", names: ["View: Toggle Output", "Output: Focus on Output View"], run: () => goToBelow("output") },
	{ id: "debug-console", label: "View: Show Debug Console", detail: "REPL, Data Source Result Grid, SQL Trace and DB Diff", names: ["Debug: Focus on Debug Console View"], opens: true, run: () => goToBelow("debug") },
	{ id: "debug-run", label: "Debug: Run / Debug current file", detail: "Run the active SSL script, Data Source (.ds), or SQL file", names: ["Debug: Start Debugging", "Debug: Start Without Debugging"], run: () => {
		if (!snapshot(state).workspace) return notify("Open a folder first.");
		return Promise.all([import("./editor/debugMarks"), import("./debug/store")]).then(([marks, m]) => {
			marks.flushActiveDebugMarks();
			return m.runActiveFileInDebugger();
		});
	} },
	{ id: "debug-toggle-breakpoint", label: "Debug: Toggle breakpoint", detail: "Toggle a breakpoint on the current editor line", run: () => {
		const cur = snapshot(state);
		const p = activePathNow();
		const line = cur.cursor.line;
		if (cur.centerView !== "editors" || !p || line < 1) return;
		return Promise.all([import("./editor/debugMarks"), import("./debug/store")]).then(([marks, m]) => {
			marks.flushActiveDebugMarks();
			if (!m.isDebuggableFile(p)) return notify("Breakpoints are supported in SSL scripts, Data Sources (.ds), and SQL files.");
			return m.toggleBreakpoint(p, line);
		});
	} },
	{ id: "debug-conditional-breakpoint", label: "Debug: Add Conditional Breakpoint…", detail: "Add or edit a breakpoint condition on the current editor line", run: () => {
		const cur = snapshot(state);
		const p = activePathNow();
		const line = cur.cursor.line;
		if (cur.centerView !== "editors" || !p || line < 1) return;
		return Promise.all([import("./editor/debugMarks"), import("./debug/store")]).then(([marks, m]) => {
			marks.flushActiveDebugMarks();
			if (!m.isDebuggableFile(p)) return notify("Breakpoints are supported in SSL scripts, Data Sources (.ds), and SQL files.");
			return m.editBreakpointDetails(p, line, "condition");
		});
	} },
	{ id: "debug-logpoint", label: "Debug: Add Logpoint…", detail: "Add or edit a logpoint message on the current editor line", run: () => {
		const cur = snapshot(state);
		const p = activePathNow();
		const line = cur.cursor.line;
		if (cur.centerView !== "editors" || !p || line < 1) return;
		return Promise.all([import("./editor/debugMarks"), import("./debug/store")]).then(([marks, m]) => {
			marks.flushActiveDebugMarks();
			if (!m.isDebuggableFile(p)) return notify("Breakpoints are supported in SSL scripts, Data Sources (.ds), and SQL files.");
			return m.editBreakpointDetails(p, line, "logMessage");
		});
	} },
	{ id: "debug-clear-breakpoints", label: "Debug: Remove All Breakpoints", detail: "Remove every breakpoint saved in this workspace", run: () => {
		if (!snapshot(state).workspace) return notify("Open a folder first.");
		return import("./debug/store").then((m) => m.confirmClearAllBreakpoints());
	} },
	{ id: "debug-settings", label: "Debug: Open Debugger Settings…", detail: "Configure STARLIMS Dev Bridge, default backend, and offline DAP adapter", run: () => openSettings("debug") },
	{ id: "debug-continue", label: "Debug: Continue", detail: "Resume a paused debug session or jump to next trace breakpoint", run: () => import("./debug/store").then((m) => m.continueDebug()) },
	{ id: "debug-step-over", label: "Debug: Step Over", detail: "Step to the next statement", run: () => import("./debug/store").then((m) => m.stepOverDebug()) },
	{ id: "debug-step-into", label: "Debug: Step Into", detail: "Step into a procedure, method, or data source call", run: () => import("./debug/store").then((m) => m.stepIntoDebug()) },
	{ id: "debug-step-out", label: "Debug: Step Out", detail: "Step out of the current frame", run: () => import("./debug/store").then((m) => m.stepOutDebug()) },
	{ id: "debug-step-back", label: "Debug: Step Back", detail: "Step backward in Trace Replay or a capable DAP session", run: () => import("./debug/store").then((m) => m.stepBackDebug()) },
	{ id: "debug-pause", label: "Debug: Pause", detail: "Pause a running DAP session", run: () => import("./debug/store").then((m) => m.pauseDebug()) },
	{ id: "debug-stop", label: "Debug: Stop", detail: "Stop the active debug session", names: ["Debug: Stop Debugging"], run: () => import("./debug/store").then((m) => m.stopDebug()) },
	{ id: "terminal", label: "View: Toggle Terminal", detail: "Open the terminal in the bottom panel or go to it, and hide it from there", opens: true, run: toggleTerminal },
	{ id: "terminal-new", label: "Terminal: Create New Terminal", detail: "Spawn a new interactive shell session in the workspace folder", opens: true, run: () => {
		if (!snapshot(state).workspace) return notify("Open a folder first.");
		return import("./panels/Terminal").then((t) => {
			// Start spawn before mounting `<Terminal />` so mount auto-spawn sees the pending creation and never double-spawns (B6).
			const pending = t.createTerminal();
			showBottom("terminal");
			return pending;
		});
	} },
	{ id: "terminal-clear", label: "Terminal: Clear", detail: "Clear the active terminal screen and scrollback", run: () => {
		if (!snapshot(state).workspace) return notify("Open a folder first.");
		return import("./panels/Terminal").then((t) => t.clearActiveTerminal());
	} },
	{ id: "terminal-kill", label: "Terminal: Kill the Active Terminal Instance", detail: "Terminate the active shell session", run: () => {
		if (!snapshot(state).workspace) return notify("Open a folder first.");
		return import("./panels/Terminal").then((t) => t.killActiveTerminal());
	} },
	{ id: "terminal-find", label: "Terminal: Find", detail: "Search inside the active terminal output", names: ["Terminal: Focus Find"], opens: true, run: () => {
		if (!snapshot(state).workspace) return notify("Open a folder first.");
		requestTerminalFind();
		showBottom("terminal", { focus: false });
		return import("./panels/Terminal").then((t) => t.openTerminalFind());
	} },
	{ id: "graph", label: "View: Show Call graph", detail: "Again to go back to the editors", run: () => {
		if (!snapshot(state).workspace) return notify("Open a folder first.");
		setState((s) => { s.centerView = s.centerView === "graph" ? "editors" : "graph"; });
		// The keyboard goes along: what had it is not on screen any more.
		queueMicrotask(() => focusEditor());
	} },
	{ id: "projects", label: "View: Show Projects", detail: "Switch to another recent folder, or go back to the editors", run: () => snapshot(state).workspace && setState((s) => { s.centerView = s.centerView === "welcome" ? "editors" : "welcome"; }) },
	{ id: "toggle-sidebar", label: "View: Toggle Primary Side Bar Visibility", names: ["Toggle side bar"], run: () => toggleSideOf("left") },
	{ id: "toggle-panel", label: "View: Toggle Panel Visibility", names: ["Toggle bottom panel"], run: () => toggle("bottom") },
	{ id: "toggle-panel-maximize", label: "View: Toggle Maximized Panel", detail: "Expand the bottom panel to fill the center pane, or restore its size", run: toggleMaximizeBottom },
	{ id: "toggle-right-panel", label: "View: Toggle Secondary Side Bar Visibility", detail: "The panel docked on the right: the Agent, unless another was moved there", names: ["Toggle right panel"], run: () => toggleSideOf("right") },
	{ id: "reset-layout", label: "Reset the layout", detail: "Every panel back on its own side and at its first size", names: ["View: Reset View Locations"], run: resetLayout },
	{ id: "menu-bar", label: "Focus the menu bar", detail: "Then the arrow keys. Alt and a menu's first letter opens that menu", names: ["Focus Application Menu"], run: () => void (openMenu() || notify(MENU_HIDDEN)) },
	{ id: "toggle-menu-bar", label: "View: Toggle Menu Bar", detail: "File, Edit, Selection, View, Go, Run and Help across the top of the window", run: () => toggleMenuBar() },
	{ id: "move-panel", label: "Move left panel to the right", detail: "The one that is open", run: () => moveActiveSidePanel("left") },
	{ id: "move-panel-back", label: "Move right panel to the left", detail: "The one that is open", run: () => moveActiveSidePanel("right") },
	// The agent
	{ id: "agent-ask", label: "Ask the agent…", detail: "About the selection, or the procedure the cursor is in", run: () => askCommand() },
	{ id: "attach-file-to-agent", label: "Agent: Attach active file to Agent", detail: "Attach the open workspace file to the next Agent turn context", names: ["Chat: Add File to Chat"], opens: true, run: () => { const p = activePathNow(); if (!p) return notify("Open a file first."); void agentPiece.load().then((a) => a.attachFileToAgent(p), agentNotRead); } },
	{ id: "show-in-explorer", label: "File: Reveal Active File in Explorer View", detail: "Highlight and scroll to the open file in the Explorer tree", names: ["Explorer: Reveal active file in Explorer"], run: () => { const p = activePathNow(); if (!p) return notify("Open a file first."); showInExplorer(p); } },
	{ id: "tidy", label: "Tidy file with the agent", opens: true, run: () => (!snapshot(state).workspace ? notify("Open a folder first.") : (startTidy(), showPanel("agent"))) },
	// The IDE
	{ id: "style-profile", label: "Edit style profile…", detail: "How the language server formats and checks", run: () => openStyleProfile() },
	{ id: "lsp-restart", label: "Restart language server", run: () => (!snapshot(state).workspace ? notify("Open a folder first.") : restartLsp()) },
	{ id: "zoom-in", label: "View: Zoom In", detail: "A larger interface", run: () => zoom(1) },
	{ id: "zoom-out", label: "View: Zoom Out", detail: "A smaller interface", run: () => zoom(-1) },
	{ id: "zoom-reset", label: "View: Reset Zoom", run: () => zoom(0) },
	{ id: "settings", label: "Preferences: Open Settings (UI)", names: ["Open settings…", "Preferences: Open User Settings", "Preferences: Open Workspace Settings"], opens: true, run: () => openSettings() },
	{ id: "settings-json", label: "Preferences: Open Settings (JSON)", detail: "Edit raw User or Workspace settings.json", names: ["Preferences: Open User Settings (JSON)", "Preferences: Open Workspace Settings (JSON)"], opens: true, run: () => openSettings("__json__") },
	{ id: "agent-customizations", label: "Agent: Configure Customizations", detail: "Manage Instructions, Skills, Custom Agents, Prompts, and MCP Servers", opens: true, run: () => openCustomizations() },
	{ id: "agent-mcp", label: "Agent: Manage MCP Servers", detail: "Configure and trust local stdio or remote MCP servers", names: ["MCP: List Servers"], opens: true, run: () => openCustomizations("mcp") },
	{ id: "color-theme", label: "Preferences: Color Theme…", detail: "Choose light, dark or another theme for the window and the code", run: () => chooseThemeCommand() },
	{ id: "keyboard-shortcuts", label: "Preferences: Open Keyboard Shortcuts", detail: "Every command's keys, to look up and to change", names: ["Show keyboard shortcuts…"], opens: true, run: () => openSettings("keyboard") },
	{ id: "about", label: "About SSL Studio", detail: "Its version, and the language server's and the agent's", names: ["Help: About"], run: about },
];

/** Moves the currently visible side panel on `side` to the opposite side, matching narrow-hosted & crowding guards in MenuBar. */
export function moveActiveSidePanel(side: "left" | "right"): boolean {
	const cur = snapshot(state);
	if (!cur.workspace) return false;
	const hosted = narrowPanels() ? narrowHosted() : null;
	if (side === "left") {
		if (!cur.settings.layout.left || crowdedOut("left")) return false;
		if (hosted && sideOf(hosted) === "right") return false;
		movePanel(cur.leftView);
		return true;
	}
	if (hosted && sideOf(hosted) === "right") {
		if (!cur.settings.layout.left || crowdedOut("left")) return false;
		movePanel(hosted);
		return true;
	}
	if (narrowPanels() || !cur.settings.layout.right || crowdedOut("right")) return false;
	movePanel(cur.rightView);
	return true;
}

/** The commands run from the command list this session, newest first (ten are kept). */
/** What the palette calls one of the text editor's commands, so that it is not taken for one of the app's. */
export const EDITOR_PREFIX = "editor:";

/**
 * The editor's commands that the app has a command of its own for, or that are this list: they would be in it twice.
 * The editor's theme switch is not for an app with themes of its own.
 */
const NOT_LISTED_FROM_THE_EDITOR = new Set([
	"editor.action.quickCommand",
	"editor.action.gotoLine",
	"editor.action.quickOutline",
	"editor.action.formatDocument",
	"editor.action.fixAll",
	"editor.action.toggleHighContrast",
	"editor.action.inspectTokens",
]);

/**
 * The open text editor's commands, for the command list beside the app's own (ADR 0044): what VS Code lists in its
 * one palette, and what F1 opened in a list of its own here, which Ctrl+Shift+P did not have. Named as Settings and
 * the menus name them, with the keys they have now. Empty with no text editor open.
 */
export function editorCommands(): Command[] {
	const live = activeLiveEditor();
	const editor = live ? null : activeEditor();
	const own = new Set(commands.map((c) => c.label.toLowerCase()));
	const entry = (id: string, label: string, run: () => void): Command | null => {
		if (NOT_LISTED_FROM_THE_EDITOR.has(id)) return null;
		const name = isEditorCommand(id) ? editorCommandLabel(id) : sentenceCase(label);
		if (!name || own.has(name.toLowerCase())) return null;
		return { id: EDITOR_PREFIX + id, label: name, run };
	};
	if (live) return LIVE_EDITOR_COMMANDS.map((id) => entry(id, editorCommandLabel(id), () => void live.runAction(id))).filter((c): c is Command => Boolean(c));
	if (!editor) return [];
	return editor
		.getSupportedActions()
		.filter((action) => action.label && action.isSupported())
		.map((action) =>
			entry(action.id, action.label, () => {
				editor.focus();
				void action.run();
			}),
		)
		.filter((c): c is Command => Boolean(c));
}

/** One of the editor's commands' keys as the palette shows them: as Settings has them, or as the editor has them. */
function editorKeysShown(id: string): string {
	if (isEditorCommand(id)) return editorKeysOf(id, { map: keymap(), chosen: state.settings.keys ?? {} }).map(displayEditorKey).join(", ");
	const service = (activeEditor() as unknown as { _standaloneKeybindingService?: { lookupKeybinding(id: string): { getLabel(): string | null } | undefined } } | null)?._standaloneKeybindingService;
	try {
		return editorKeyLeft(service?.lookupKeybinding(id)?.getLabel(), keymap());
	} catch {
		return "";
	}
}

let recent: string[] = [];
export const recentCommands = () => recent;

/** Formats the single fenced code block enclosing the cursor in a Markdown document (Live or Source). */
async function formatActiveCodeBlock() {
	const path = activePath();
	const doc = activeDoc();
	if (!path || !doc || doc.binary || doc.model.getLanguageId() !== "markdown") {
		return notify("Place the cursor inside a fenced code block in a Markdown document.");
	}
	if (isPathReadOnly(path)) return notify("Cannot format a file inside a read-only workspace folder.", "error");
	const live = activeLiveEditor();
	const line = live ? live.getPosition().lineNumber : (activeEditor()?.getPosition()?.lineNumber ?? 1);
	const outcome = await formatFenceInModel(doc.model, line);
	if (outcome === "none") notify("Place the cursor inside a fenced code block to format it.");
	else if (outcome === "unchanged") notify("Code block is already formatted.");
}

/** Formats the active document via starlims-lsp (for SSL) or the non-SSL Prettier/SQL formatter. */
/** Formats some lines of a text (from 0, both ends included) as a format of all of it leaves them. The cursor stays with its text, and nothing is selected for it. */
async function formatLines(model: monaco.editor.ITextModel, ranges: [number, number][]): Promise<void> {
	const version = model.getVersionId();
	let edits: monaco.editor.IIdentifiedSingleEditOperation[];
	if (model.getLanguageId() === "ssl") edits = (await session.formatRangesAsDocument(model, ranges, model.getOptions())) ?? (await session.formatRanges(model, ranges, model.getOptions(), true));
	else edits = await (await import("./editor/languages")).provideNonSslRangeFormattingEdits(model, ranges, model.getOptions());
	if (edits.length && !model.isDisposed() && model.getVersionId() === version) applyAsOneStep(model, edits, "format-modified");
}

/** The lines that differ from what git has of the file, formatted alone: a file that came from elsewhere keeps its own look, and the change stays small. */
async function formatModifiedLines() {
	const path = activePath();
	const doc = activeDoc();
	const editor = activeEditor();
	if (!path || !doc || doc.binary || !editor || editor.getModel() !== doc.model) return notify("Open a script or another text file to format its modified lines.");
	if (isPathReadOnly(path)) return notify("Cannot format a file inside a read-only workspace folder.", "error");
	const base = await backend.gitBase(path, "index").catch(() => null);
	if (doc.model.isDisposed() || editor.getModel() !== doc.model) return;
	if (base === null) return notify(`Git has nothing of ${displayName(path)} yet, so all of it is new: use “Format document”.`);
	const changed = lineChanges(base.split(/\r?\n/), doc.model.getLinesContent()).filter((each) => each.kind !== "removed");
	if (!changed.length) return notify(`No line of ${displayName(path)} is modified.`);
	const before = doc.model.getAlternativeVersionId();
	const ranges = changed.map(({ line, endLine }): [number, number] => [line - 1, endLine - 1]);
	try {
		await saidIfSilent(formatLines(doc.model, ranges), `${displayName(path)} is not formatted yet`);
	} catch (e: any) {
		return notify(`Could not format ${displayName(path)}: ${String(e?.message ?? e).trim() || "the language server did not answer"}`, "error");
	}
	if (doc.model.isDisposed()) return;
	if (doc.model.getAlternativeVersionId() === before) notify(`The modified lines of ${displayName(path)} are already formatted.`);
}

async function formatActiveDocument() {
	const path = activePath();
	const doc = activeDoc();
	if (!path || !doc || doc.binary) return notify("Open a text file to format.");
	if (isPathReadOnly(path)) return notify("Cannot format a file inside a read-only workspace folder.", "error");
	if (isPlanPath(path)) return notify("Plan files keep their own layout.");
	const languageId = doc.model.getLanguageId();
	if (languageId === "ssl") {
		if (state.lsp.state !== "running") {
			return notifyServerDown("format SSL files");
		}
		const editor = activeEditor();
		if (!editor) return;
		const before = doc.model.getAlternativeVersionId();
		await saidIfSilent(editor.getAction("editor.action.formatDocument")?.run(), `${displayName(path)} is not formatted yet`);
		if (doc.model.isDisposed() || doc.model.getAlternativeVersionId() !== before) return;
		// Nothing changed: said, as it is for the other languages, and with the reason where the server gave one.
		const failed = sslFormatFailure(doc.model);
		if (failed) return notify(`Could not format ${displayName(path)}: ${failed}`, "error");
		const errors = monaco.editor.getModelMarkers({ resource: doc.model.uri }).some((marker) => marker.severity === monaco.MarkerSeverity.Error);
		notify(errors ? `${displayName(path)} was not changed. It has errors, which can keep the language server from formatting it.` : `${displayName(path)} is already formatted.`);
		return;
	}
	if (!canFormatNonSsl(languageId, path)) {
		return notify(`No formatter is configured for ${languageName(languageId)} files.`);
	}
	if (activeLiveEditor()) {
		const outcome = await formatNonSslModel(doc.model);
		if (outcome === "unchanged") notify(`${displayName(path)} is already formatted.`);
		return;
	}
	const editor = activeEditor();
	if (!editor) return;
	const before = doc.model.getAlternativeVersionId();
	await editor.getAction("editor.action.formatDocument")?.run();
	if (doc.model.isDisposed()) return;
	if (doc.model.getAlternativeVersionId() === before && !hadRecentFormatError(doc.model)) {
		notify(`${displayName(path)} is already formatted.`);
	}
}

/** How long a command waits for the language server before it says that nothing has come, in milliseconds. */
export const commandWait = { ms: 3000 };

/**
 * Waits for what a command asked of the language server, and says so when the server has gone silent: the command
 * did nothing, and nothing told why. The notice goes when the server answers.
 */
async function saidIfSilent<T>(asked: T | Promise<T>, yet: string): Promise<T> {
	const timer = setTimeout(() => {
		session.unanswered();
		if (session.answering) return;
		const text = `The language server is not answering: ${yet}.`;
		notify(text, "error", { label: "Restart", run: () => void restartLsp() }, () => (lspAnswering() ? null : text));
	}, commandWait.ms);
	try {
		return await asked;
	} finally {
		clearTimeout(timer);
	}
}

/** Applies all non-overlapping preferred `source.fixAll` edits from starlims-lsp to the active SSL file as one undoable edit. */
export async function fixAllActiveSslDocument() {
	const path = activePath();
	const doc = activeDoc();
	if (!path || !doc || doc.binary) return notify("Open an SSL file to fix.");
	if (isPathReadOnly(path)) return notify("Cannot edit a file inside a read-only workspace folder.", "error");
	if (doc.model.getLanguageId() !== "ssl") return notify("SSL: Fix All applies only to SSL files.");
	if (state.lsp.state !== "running") {
		return notifyServerDown("run SSL Quick Fixes");
	}
	const model = doc.model;
	const version = model.getVersionId();
	const startWsEpoch = workspaceResetEpoch();
	let res: { edits: { range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }[]; fixedCount: number; cancelled?: boolean };
	try {
		res = await saidIfSilent(session.fixAllEdits(model), `nothing in ${displayName(path)} is fixed yet`);
	} catch (err: any) {
		const msg = String(err?.message ?? err).trim();
		return notify(`Could not run SSL Fix All: ${msg || "the language server did not answer"}`, "error");
	}
	if (res.cancelled || workspaceResetEpoch() !== startWsEpoch || model.isDisposed() || model.getVersionId() !== version) return;
	if (state.lsp.state !== "running") return;
	if (isPathReadOnly(path)) return notify("Cannot edit a file inside a read-only workspace folder.", "error");
	/** Still the text that was asked about, in the workspace it was asked in. */
	const unchanged = () => workspaceResetEpoch() === startWsEpoch && !model.isDisposed() && model.getVersionId() === version;
	const current = model.getValue();
	let next = applyTextEdits(current, res.edits);
	if (next === current) {
		const left = await problemsLeft(current, path);
		if (unchanged()) notify(`No auto-fixable SSL issues found in ${displayName(path)}.${left}`);
		return;
	}
	let count = Math.max(1, res.fixedCount);
	// What the first fixes left or brought out. They are made in a copy, so that one undo takes back all of it.
	const rest = await session.scratchFixAll(next, path).catch(() => null);
	if (!unchanged() || state.lsp.state !== "running") return;
	if (rest) {
		next = rest.text;
		count += rest.fixedCount;
	}
	if (!applyText(path, next)) {
		return notify(`Could not apply SSL fixes to ${displayName(path)}.`, "error");
	}
	notify(`Fixed ${count} auto-fixable SSL ${count === 1 ? "issue" : "issues"} in ${displayName(path)}.${await problemsLeft(next, path)}`);
}

/** The server gives no more problems of a file than this. */
const PROBLEMS_GIVEN = 100;

/** What Fix All ends on: how many problems of the text are for the developer. Nothing where that cannot be known. */
async function problemsLeft(text: string, path: string): Promise<string> {
	const found = await session.analyze(text, path).catch(() => null);
	if (!found || found.timedOut) return "";
	const count = found.diagnostics.length;
	if (!count) return " No problems are left.";
	return count === 1 ? " 1 problem is left to fix by hand." : ` ${count}${count >= PROBLEMS_GIVEN ? " or more" : ""} problems are left to fix by hand.`;
}

/** Runs a command by id. `remember` puts it among the recently used, for the command list. */
/** Why a command for the open text cannot run now: the call graph, a page or a review stands before it, and nobody would see what it does. */
function whyBehind(id: string): string {
	const cur = snapshot(state);
	const behind = ON_THE_TEXT.has(id) && cur.workspace && (cur.centerView !== "editors" || review()) ? activePathNow() : null;
	return behind ? `${displayName(behind)} is not in front. Go to it first.` : "";
}

export function runCommand(id: string, options: { remember?: boolean } = {}) {
	const command = commands.find((c) => c.id === id) ?? (id.startsWith(EDITOR_PREFIX) ? editorCommands().find((c) => c.id === id) : undefined);
	if (!command) return;
	const why = whyNotFromABox(id) || whyBehind(id);
	if (why) return notify(why);
	if (options.remember) recent = noteUsed(recent, id);
	if (command.opens || command.label.endsWith("…")) void keysWaitForOpened(command.run);
	else command.run();
}

const agentNotRead = (why: unknown) => notify(`The agent's panel could not be read: ${why instanceof Error ? why.message : String(why)}`, "error");

/** What opens a part of the window that comes after the first page: asked for before it is here, it opens as it comes. */
function openedLater<T>() {
	let asked: { what?: T } | null = null;
	let opener = (what?: T): void => void (asked = { what });
	return {
		open: (what?: T) => opener(what),
		is(open: (what?: T) => void) {
			opener = open;
			const before = asked;
			asked = null;
			// Not while the part is being drawn: opening it writes to what is drawn from.
			if (before) queueMicrotask(() => open(before.what));
		},
	};
}

const settingsPart = openedLater<string>();
export const onOpenSettings = (open: (query?: string) => void) => settingsPart.is(open);
/** Opens Settings; with `query`, showing only what matches it ("keyboard" for the shortcuts). */
export const openSettings = (query?: string) => settingsPart.open(query);

export type CustomizationsTab = "instructions" | "skills" | "agents" | "prompts" | "mcp";
const customizationsPart = openedLater<CustomizationsTab>();
export const onOpenCustomizations = (open: (tab?: CustomizationsTab) => void) => customizationsPart.is(open);
/** Opens the Agent Customizations hub (Instructions, Skills, Custom Agents, Prompts, MCP Servers). */
export const openCustomizations = (tab?: CustomizationsTab) => customizationsPart.open(tab);

const MENU_HIDDEN = "The menu bar is hidden. “Toggle Menu Bar” in the command list brings it back.";
let menuOpener: ((index?: number) => void) | null = null;
/** The menu bar says how it is given the keyboard; null when it is taken off the window. */
export const onOpenMenu = (open: ((index?: number) => void) | null) => (menuOpener = open);
/** Gives the menu bar the keyboard, or opens one of its menus. False when the bar is hidden. */
export function openMenu(index?: number): boolean {
	menuOpener?.(index);
	return menuOpener !== null;
}

/** A lone Alt on Windows: to the menu bar and back. Not from a question or a list that is open, whose keys come first. */
export function menuBarByAlt(): void {
	if (modalOpen() || document.querySelector(".row-menu")) return;
	openMenu();
}

async function toggleMenuBar() {
	const hide = state.settings.menuBar !== false;
	const done = await switchSetting("menuBar", !hide, (settings) => settings.menuBar !== false);
	// What was hidden says how it is brought back: the menu that hid it is gone with it.
	if (hide && done) notify(MENU_HIDDEN);
}

/** Cards go from region to region in the Blocks view, which has the chosen ones. */
function moveToRegion() {
	const blocks = activeBlocksView();
	if (blocks?.moveToRegion) blocks.moveToRegion();
	else notify("Procedures are moved from region to region in the Blocks view of a script. Open it and choose them there.");
}

/** Puts the selected lines inside a new comment region (a frame in blocks mode). */
async function wrapInRegion() {
	const doc = activeDoc();
	const editor = activeEditor();
	const model = editor?.getModel();
	const selection = editor?.getSelection();
	if (!doc || doc.binary || !editor || !editor.getDomNode()?.offsetParent || !model || !selection) return;
	if (isPathReadOnly(doc.path)) {
		notify("Cannot edit a file inside a read-only workspace folder.", "error");
		return;
	}
	const name = await ask("Name of the new region");
	if (!name) return;
	if (model.isDisposed() || editor.getModel() !== model) return;
	if (isPathReadOnly(doc.path)) {
		notify("Cannot edit a file inside a read-only workspace folder.", "error");
		return;
	}
	const start = selection.startLineNumber;
	const end = selection.endColumn === 1 && selection.endLineNumber > start ? selection.endLineNumber - 1 : selection.endLineNumber;
	const eol = model.getEOL();
	model.pushStackElement();
	model.pushEditOperations(
		[],
		[
			{ range: new monaco.Range(start, 1, start, 1), text: `/* region ${name};${eol}${eol}` },
			{ range: new monaco.Range(end, model.getLineMaxColumn(end), end, model.getLineMaxColumn(end)), text: `${eol}${eol}/* endregion;` },
		],
		() => null,
	);
	model.pushStackElement();
	editor.focus();
}

/** Blocks for a script; for a plan toggles Chart/Text, for Markdown toggles Live/Read, for a table toggles Table/Text. */
function toggleVisual() {
	const cur = snapshot(state);
	const path = cur.groups[cur.activeGroup]?.active ?? null;
	if (!cur.workspace || !path) return;
	const g = cur.activeGroup;
	if (isPlanPath(path)) {
		setPlanMode(path, untrack(() => planMode(path, g)) === "chart" ? "text" : "chart", g);
	} else if (isMarkdown(path)) {
		toggleMarkdownMode();
	} else if (isTable(path)) {
		setTableTextMode(path, !untrack(() => tableTextMode(path, g)), g);
	} else {
		setEditorMode(g, untrack(() => editorMode(path, g)) === "blocks" ? "text" : "blocks");
	}
	// The keyboard was in the view that is gone now.
	queueMicrotask(focusEditor);
}

async function openProjectSettings() {
	if (!state.project) return notify("Open a folder first.");
	if (!state.project.configured) return setUpProject();
	await openFile(state.project.path);
}

const WIN32_RESERVED_PLAN_STEM_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:[. ]|$)/i;

/**
 * Sanitizes a plan filename stem across Linux, macOS, and Windows: strips control
 * chars and `.plan.json`, replaces path/illegal delimiters, rejects `.git`/dot-only
 * stems, strips leading/trailing dots & spaces, and neutralizes Win32 reserved device names (`C3-1`).
 */
export function sanitizePlanStem(raw: string): string {
	const stripped = raw.replace(/[\x00-\x1f\x7f]/g, "").trim().replace(/\.plan\.json$/i, "");
	if (!stripped) return "";
	if (stripped.split(/[\\/]+/).some((seg) => hasDotGitSegment(seg))) return "";
	let stem = stripped.replace(/[\\/:*?"<>|]+/g, "-").replace(/^[.\s]+|[.\s]+$/g, "");
	if (!stem || /^\.+$/.test(stem) || hasDotGitSegment(stem)) return "";
	if (WIN32_RESERVED_PLAN_STEM_RE.test(stem)) stem = `_${stem}`;
	return stem;
}

/** A new plan in the project's plans folder (`design/` by default), opened as its chart (ADR 0005). */
export async function newPlanCommand() {
	if (!state.workspace) return notify("Open a folder first.");
	const startRoot = state.workspace.root;
	const startWs = workspaceKey();
	const startEpoch = workspaceResetEpoch();
	const planDir = folderParts(state.project?.plans ?? "design");
	if (planDir.some((seg) => seg === ".." || hasDotGitSegment(seg))) {
		return notify("The configured plans folder is not allowed.", "error");
	}
	const planDirPath = joinPath(startRoot, ...planDir);
	if (isPrimaryReadOnly() || isPathReadOnly(planDirPath)) {
		const folder = readOnlyFolderForPath(planDirPath) ?? readOnlyFolderForPath(startRoot);
		return notify(`“${folder?.name ?? "The plans folder"}” is marked read-only. Unlock it to create a plan.`, "error");
	}
	const elsewhere = () => state.workspace?.root !== startRoot || workspaceKey() !== startWs || workspaceResetEpoch() !== startEpoch;
	const picked = await browsePath({
		title: "New plan",
		mode: "save",
		verb: "Create",
		dir: planDirPath,
		endings: [".plan.json"],
		// Plans are the first folder's: another one is not offered.
		within: foldersToBrowse().filter((folder) => canonical(folder.path) === canonical(startRoot)),
		existing: "refuse",
		problem: (at) => (isPathReadOnly(at) ? READ_ONLY_HERE : ""),
	});
	if (!picked || elsewhere()) return;
	const name = baseName(picked.path).replace(/\.plan\.json$/i, "").trim();
	const safeStem = sanitizePlanStem(name);
	if (!safeStem) return notify("Enter a valid plan name.", "error");
	const path = canonical(joinPath(dirName(picked.path), `${safeStem}.plan.json`));
	if (!isInside(startRoot, path) || hasDotGitSegment(relativeTo(startRoot, path))) {
		return notify("Enter a valid plan name.", "error");
	}
	if (isPathReadOnly(path)) {
		const folder = readOnlyFolderForPath(path);
		return notify(`“${folder?.name ?? "This folder"}” is marked read-only. Unlock it to create a plan.`, "error");
	}
	if (await heldFromBefore(path)) return;
	if (elsewhere()) return;
	const exists = await fileExists(path);
	if (elsewhere()) return;
	if (!exists) {
		if (isPathReadOnly(path)) {
			const folder = readOnlyFolderForPath(path);
			return notify(`“${folder?.name ?? "This folder"}” is marked read-only. Unlock it to create a plan.`, "error");
		}
		// A plan started from a ticket, or from a document that is for one, is for that ticket.
		const ticket = ticketAtHand();
		try {
			await backend.write(path, printPlan(ticket ? { ...newPlan(name), ticket } : newPlan(name)));
		} catch (e: any) {
			if (elsewhere()) return;
			return notify(String(e?.message ?? e), "error");
		}
		if (elsewhere()) return;
		setState((s) => { s.treeVersion += 1; });
	}
	await openFile(path);
}

/** The selection, else the procedure at the cursor, else the file: formatted, then copied. */
async function copyForDesigner() {
	const doc = activeDoc();
	const editor = activeEditor();
	const model = editor?.getModel();
	if (!doc || doc.binary || !editor || !editor.getDomNode()?.offsetParent || !model) return;
	const selection = editor.getSelection();
	let text: string;
	let what: string;
	if (selection && !selection.isEmpty()) {
		text = model.getValueInRange(selection);
		what = "selection";
	} else {
		const pos = editor.getPosition();
		const path = pos ? symbolPath(symbols(), pos.lineNumber) : [];
		const proc = [...path].reverse().find((s) => s.kind === monaco.languages.SymbolKind.Function || s.kind === monaco.languages.SymbolKind.Method);
		text = proc ? model.getValueInRange(new monaco.Range(proc.range.startLineNumber, 1, proc.range.endLineNumber, model.getLineMaxColumn(proc.range.endLineNumber))) : model.getValue();
		what = proc ? `procedure ${proc.name}` : "file";
	}
	let formatted = false;
	const isSslModel = model.getLanguageId() === "ssl";
	const lspRunning = snapshot(state).lsp.state === "running";
	if (isSslModel && lspRunning) {
		const options = model.getOptions();
		const folderRoot = !isUntitled(doc.path) ? folderForPath(doc.path, snapshot(state).workspace)?.path : undefined;
		try {
			text = await session.formatText(text, { tabSize: options.tabSize, insertSpaces: options.insertSpaces }, doc.path, folderRoot);
			formatted = true;
		} catch {
			// Fall back to copying unformatted SSL text so Designer workflow is not blocked, with an honest notice (C3-12).
		}
	}
	const copied = (await backend.clipboard(text).catch(() => false)) || (await navigator.clipboard?.writeText(text).then(() => true, () => false));
	if (!copied) {
		notify("Could not reach the clipboard.", "error");
		return;
	}
	notify(copiedForDesigner(what, formatted, !isSslModel || lspRunning, isSslModel));
}

/** What a copy for Designer says of itself: whether it is formatted, and if not why. `asked`: the server ran, and was asked. */
export function copiedForDesigner(what: string, formatted: boolean, asked: boolean, isSsl = true): string {
	if (formatted) return `Copied the ${what}, formatted, for Designer.`;
	const why = !isSsl ? "" : asked ? " — formatter did not answer" : lspStarts() ? " — the language server is starting; copy again when it runs" : " — language server is not running";
	return `Copied the ${what} for Designer (unformatted${why}).`;
}

async function upsertMarkdownToc() {
	const path = activePath();
	const doc = activeDoc();
	if (!path || !doc || !isMarkdown(path)) return notify("Open a Markdown document first.");
	if (isPathReadOnly(path)) return notify("Cannot edit a file inside a read-only workspace folder.", "error");
	const startWs = workspaceKey();
	const startEpoch = workspaceResetEpoch();
	const { upsertTocBlock } = await import("../shared/markdownEdit");
	if (workspaceKey() !== startWs || workspaceResetEpoch() !== startEpoch || activePath() !== path || doc.model.isDisposed() || isPathReadOnly(path)) return;
	const before = doc.model.getValue();
	const { text, updated } = upsertTocBlock(before);
	if (!updated) return notify("No H2–H4 headings found (or table of contents is already up to date).");
	const { applyText } = await import("./state");
	if (workspaceKey() !== startWs || workspaceResetEpoch() !== startEpoch || activePath() !== path || doc.model.isDisposed() || isPathReadOnly(path)) return;
	if (!applyText(path, text)) return;
	notify("Updated table of contents.");
}

async function copyCurrentHeadingLink() {
	const path = activePath();
	const doc = activeDoc();
	if (!path || !doc || !isMarkdown(path)) return notify("Open a Markdown document first.");
	const { documentHeadings } = await import("../shared/markdownEdit");
	const headings = documentHeadings(doc.model.getValue());
	if (!headings.length) return notify("This document has no headings.");
	const line = activeLiveEditor()?.getPosition().lineNumber ?? activeEditor()?.getPosition()?.lineNumber ?? state.cursor.line;
	const hit = [...headings].reverse().find((h) => h.line <= line) ?? headings[0]!;
	const wikiLink = headingWikiLinkForDoc(path, hit.text, docs(), state.workspace?.root, canonical);
	await copyText(wikiLink, `Copied ${wikiLink}.`);
}

/** Searches the project's docs folder for the selected text, symbol at cursor, or current file stem. */
async function findReferencesInDocs() {
	const path = activePath();
	let query = "";
	const live = activeLiveEditor();
	if (live) {
		const selected = live.getSelectedText().trim();
		if (selected) {
			query = selected;
		} else {
			const model = activeDoc()?.model;
			if (model) query = model.getWordAtPosition(live.getPosition())?.word ?? "";
		}
	} else {
		const editor = activeEditor();
		const model = editor?.getModel();
		const sel = editor?.getSelection();
		if (model && sel && !sel.isEmpty()) {
			query = model.getValueInRange(sel).trim();
		} else if (model && editor?.getPosition()) {
			query = model.getWordAtPosition(editor.getPosition()!)?.word ?? "";
		}
	}
	if (!query && path) {
		query = baseName(path).replace(/\.[^.]+$/, "");
	}
	if (!query) return notify("Open a file or select a symbol to search in Docs.");
	const startEpoch = workspaceResetEpoch();
	const startWs = workspaceKey(snapshot(state).workspace);
	const { docsFolderGlob, searchFor } = await import("./panels/Search");
	const ws = snapshot(state).workspace;
	if (!ws || workspaceResetEpoch() !== startEpoch || workspaceKey(ws) !== startWs) return;
	searchFor(query, { include: docsFolderGlob() });
}

/** Copies a Markdown code citation `[file#L10-L25](path#L10-L25)` (and optional fenced code excerpt) relative to the last active Markdown doc or workspace root. */
async function copyCodeCitation(withExcerpt: boolean) {
	const path = activePath();
	const doc = activeDoc();
	if (!path || !doc || doc.binary) return notify("Open a text file first to copy a Markdown code citation.");
	let fromLine = 1;
	let toLine = 1;
	const live = activeLiveEditor();
	if (live) {
		const sel = live.getSelection();
		if (!sel.isEmpty()) {
			fromLine = sel.startLineNumber;
			toLine = sel.endColumn === 1 && sel.endLineNumber > fromLine ? sel.endLineNumber - 1 : sel.endLineNumber;
		} else {
			fromLine = live.getPosition().lineNumber;
			toLine = fromLine;
		}
	} else {
		const editor = activeEditor();
		const sel = editor?.getSelection();
		if (sel && !sel.isEmpty()) {
			fromLine = sel.startLineNumber;
			toLine = sel.endColumn === 1 && sel.endLineNumber > fromLine ? sel.endLineNumber - 1 : sel.endLineNumber;
		} else {
			fromLine = editor?.getPosition()?.lineNumber ?? state.cursor.line ?? 1;
			toLine = fromLine;
		}
	}

	const wsRoot = state.workspace?.root;
	const rawOtherMd = state.groups.find((g, idx) => idx !== state.activeGroup && g.active && isMarkdown(g.active))?.active ?? null;
	const otherMd = rawOtherMd && !isUntitled(rawOtherMd) && ((!wsRoot || isInside(wsRoot, rawOtherMd)) || isInsideWorkspace(rawOtherMd)) ? rawOtherMd : null;
	const lastMd = lastActiveMarkdownPath();
	const validLastMd = lastMd && !isUntitled(lastMd) && lastMd !== path && ((!wsRoot || isInside(wsRoot, lastMd)) || isInsideWorkspace(lastMd)) ? lastMd : null;
	const mdBase = otherMd ?? validLastMd;
	let relHref: string;
	if (mdBase) {
		relHref = relativePath(dirName(mdBase), path).split("\\").join("/");
	} else if (wsRoot) {
		const rel = isInside(wsRoot, path) ? relativeTo(wsRoot, path) : relativeInWorkspace(path);
		relHref = `/${rel.split("\\").join("/")}`;
	} else {
		relHref = baseName(path);
	}
	const lineRef = fromLine === toLine ? `#L${fromLine}` : `#L${fromLine}-L${toLine}`;
	const labelPath = wsRoot ? (isInside(wsRoot, path) ? relativeTo(wsRoot, path) : relativeInWorkspace(path)) : baseName(path);
	const label = `${labelPath.split("\\").join("/")}${lineRef}`;
	const citation = `[${label}](${linkWritten(relHref)}${lineRef})`;

	if (!withExcerpt) {
		await copyText(citation, `Copied citation ${label}.`);
		return;
	}
	const model = doc.model;
	const clampedFrom = Math.max(1, Math.min(fromLine, model.getLineCount()));
	const clampedTo = Math.max(clampedFrom, Math.min(toLine, model.getLineCount()));
	const excerpt = model.getValueInRange({
		startLineNumber: clampedFrom,
		startColumn: 1,
		endLineNumber: clampedTo,
		endColumn: model.getLineMaxColumn(clampedTo),
	});
	const lang = model.getLanguageId();
	const fenceLang = lang === "plaintext" ? "" : lang;
	let maxTicks = 2;
	for (const m of excerpt.matchAll(/`+/g)) {
		if (m[0].length > maxTicks) maxTicks = m[0].length;
	}
	const fence = "`".repeat(maxTicks + 1);
	await copyText(`${citation}\n\n${fence}${fenceLang}\n${excerpt}\n${fence}\n`, `Copied citation and excerpt for ${label}.`);
}

async function askCommand() {
	const startWs = snapshot(state).workspace;
	if (!startWs) return notify("Open a folder first.");
	const startKey = workspaceKey(startWs);
	const startReset = workspaceResetEpoch();
	const stillSame = () => {
		if (workspaceResetEpoch() !== startReset) return false;
		const curWs = snapshot(state).workspace;
		if (!curWs) return false;
		if (startKey && workspaceKey(curWs) === startKey) return true;
		return canonical(curWs.root) === canonical(startWs.root);
	};
	const { askAbout, codeForQuestion, codeSaid, currentAgentContext } = await agentPiece.load();
	const code = await codeForQuestion();
	if (!stillSame()) return;
	const question = await ask(code ? `Ask the agent about ${codeSaid(code, activePath())}` : `Ask the agent. ${codeSaid(null, null)}.`);
	if (!question || !stillSame()) return;
	showPanel("agent");
	const ctx = currentAgentContext();
	await askAbout(question, true, ctx.includeWork, { ticket: ctx.ticket, workOptions: ctx.workOptions });
}

async function addWorkspaceFolderCommand() {
	if (!snapshot(state).workspace) return notify("Open a folder first.");
	await addWorkspaceFolder();
}

async function saveWorkspaceAsCommand() {
	if (!snapshot(state).workspace) return notify("Open a folder first.");
	await saveWorkspaceAs();
}

async function togglePrimaryReadOnlyCommand() {
	const pf = primaryFolder();
	if (!pf) return notify("Open a folder first.");
	const blocker = readOnlyFolderForPath(pf.path);
	if (blocker) await setFolderReadOnly(blocker.path, false);
	else await setFolderReadOnly(pf.path, true);
}

export async function removeWorkspaceFolderCommand() {
	const startWs = snapshot(state).workspace;
	const startEpoch = workspaceResetEpoch();
	const startKey = workspaceKey(startWs);
	const folders = workspaceFolders(startWs);
	if (folders.length <= 1) return notify("A workspace must keep at least one folder. Use Close Workspace to close it.");
	const picked = await quickPick<string>({
		title: "Remove Folder from Workspace",
		placeholder: "Choose a folder to remove (files on disk are untouched)…",
		items: folders.map((f) => {
			const effRo = isPathReadOnly(f.path, startWs);
			return {
				label: f.name,
				description: [f.primary ? "Primary" : "", effRo ? "Read-only" : ""].filter(Boolean).join(" · ") || undefined,
				detail: f.path,
				icon: effRo ? "lock" : "folder",
				value: f.path,
			};
		}),
	});
	if (!picked) return;
	const liveWs = snapshot(state).workspace;
	if (
		workspaceResetEpoch() !== startEpoch ||
		workspaceKey(liveWs) !== startKey ||
		!workspaceFolders(liveWs).some((f) => canonical(f.path) === canonical(picked))
	) {
		return;
	}
	await removeWorkspaceFolder(picked);
}

export async function manageWorkspaceFoldersCommand() {
	const startWs = snapshot(state).workspace;
	const startEpoch = workspaceResetEpoch();
	const startKey = workspaceKey(startWs);
	const folders = workspaceFolders(startWs);
	if (!folders.length) return notify("Open a folder first.");
	const picked = await quickPick<string>({
		title: "Manage Workspace Folders",
		placeholder: "Choose a workspace folder to configure, or add a folder…",
		items: [
			...folders.map((f, idx) => {
				const effRo = isPathReadOnly(f.path, startWs);
				return {
					label: f.name,
					description: [f.primary ? "Primary" : "", effRo ? "Read-only" : "Writable", `#${idx + 1}`].filter(Boolean).join(" · "),
					detail: f.path,
					icon: effRo ? ("lock" as const) : ("folder" as const),
					value: f.path,
				};
			}),
			{
				label: "Add Folder to Workspace…",
				description: "Attach another folder alongside the open ones",
				icon: "add" as const,
				value: "__add__",
				further: true as const,
			},
		],
	});
	if (!picked) return;
	const midWs = snapshot(state).workspace;
	if (workspaceResetEpoch() !== startEpoch || workspaceKey(midWs) !== startKey) return;
	if (picked === "__add__") {
		await addWorkspaceFolderCommand();
		return;
	}
	const midFolders = workspaceFolders(midWs);
	const idx = midFolders.findIndex((f) => canonical(f.path) === canonical(picked));
	const folder = idx >= 0 ? midFolders[idx] : undefined;
	if (!folder) return;
	const actionFoldersSig = midFolders.map((f) => canonical(f.path)).join("\0");
	const blocker = !folder.readOnly ? readOnlyFolderForPath(folder.path, midWs) : null;
	const actions: QuickPickOption<string>[] = [];
	if (!folder.primary) {
		actions.push({
			label: "Set as Primary Folder",
			description: "Owns Docs, project.toml, terminal cwd, and workspace defaults",
			icon: "home",
			value: "primary",
		});
	}
	actions.push({
		label: folder.readOnly ? "Make Writable" : blocker ? `Unlock “${blocker.name}”` : "Mark as Read-Only",
		description: folder.readOnly
			? "Allow edits, saves, and file/git mutations in this folder"
			: blocker
				? `Enclosing folder “${blocker.name}” is read-only — unlock it to allow edits`
				: "Block edits, saves, and file/git mutations in this folder",
		icon: folder.readOnly || blocker ? "unlock" : "lock",
		value: "readonly",
	});
	actions.push({
		label: "Rename Label…",
		description: `Currently “${folder.name}” (does not rename on disk)`,
		icon: "edit",
		value: "rename",
	});
	if (idx > 0) {
		actions.push({ label: "Move Folder Up", icon: "arrow-up", value: "up" });
	}
	if (idx < midFolders.length - 1) {
		actions.push({ label: "Move Folder Down", icon: "arrow-down", value: "down" });
	}
	if (midFolders.length > 1) {
		actions.push({
			label: "Remove Folder from Workspace",
			description: "Files on disk remain untouched",
			icon: "remove",
			value: "remove",
		});
	}
	const action = await quickPick<string>({
		title: `Folder: ${folder.name}`,
		placeholder: `Choose an action for ${folder.name}…`,
		items: actions,
	});
	if (!action) return;
	const liveWs = snapshot(state).workspace;
	if (workspaceResetEpoch() !== startEpoch || workspaceKey(liveWs) !== startKey) return;
	const liveFolders = workspaceFolders(liveWs);
	const liveIdx = liveFolders.findIndex((f) => canonical(f.path) === canonical(folder.path));
	const liveFolder = liveIdx >= 0 ? liveFolders[liveIdx] : undefined;
	if (!liveFolder) return;
	if (action === "primary") await setPrimaryFolder(liveFolder.path);
	else if (action === "readonly") {
		if (liveFolder.readOnly) await setFolderReadOnly(liveFolder.path, false);
		else {
			const liveBlocker = readOnlyFolderForPath(liveFolder.path, liveWs);
			if (liveBlocker) await setFolderReadOnly(liveBlocker.path, false);
			else await setFolderReadOnly(liveFolder.path, true);
		}
	} else if (action === "rename") {
		const next = (await ask("Folder label in workspace", liveFolder.name))?.trim();
		const afterAskWs = snapshot(state).workspace;
		if (
			workspaceResetEpoch() !== startEpoch ||
			workspaceKey(afterAskWs) !== startKey ||
			!workspaceFolders(afterAskWs).some((f) => canonical(f.path) === canonical(liveFolder.path))
		) {
			return;
		}
		if (next && next !== liveFolder.name) await renameWorkspaceFolder(liveFolder.path, next);
	} else if (action === "up" || action === "down") {
		const liveSig = liveFolders.map((f) => canonical(f.path)).join("\0");
		if (liveSig !== actionFoldersSig) return;
		const swap = action === "up" ? liveIdx - 1 : liveIdx + 1;
		if (swap < 0 || swap >= liveFolders.length) return;
		const nextOrder = liveFolders.map((f) => f.path);
		[nextOrder[liveIdx], nextOrder[swap]] = [nextOrder[swap]!, nextOrder[liveIdx]!];
		await reorderWorkspaceFolders(nextOrder);
	} else if (action === "remove") {
		await removeWorkspaceFolder(liveFolder.path);
	}
}

export async function openRecentCommand(pick: typeof quickPick = quickPick) {
	const startEpoch = workspaceResetEpoch();
	const folders = await refreshRecentFolders();
	if (workspaceResetEpoch() !== startEpoch) return;
	const cur = snapshot(state);
	const ws = cur.workspace;
	const root = ws?.root ?? null;
	const files = root ? recentFiles() : [];
	if (!folders.length && !files.length) {
		notify("No recently opened folders or files.");
		return;
	}
	const currentCanon = root ? canonical(root) : null;
	const wsFileCanon = ws?.workspaceFile ? canonical(ws.workspaceFile) : null;
	const options: QuickPickOption<{ kind: "folder" | "workspace" | "file"; path: string }>[] = [];
	for (const folder of folders) {
		const isWs = isWorkspaceFilePath(folder);
		const folderCanon = canonical(folder);
		const isCurrent = isWs
			? Boolean(wsFileCanon && folderCanon === wsFileCanon)
			: Boolean(!wsFileCanon && currentCanon && folderCanon === currentCanon && (ws?.folders?.length ?? 1) <= 1);
		const fmt = formatRecentFolderItem(folder);
		options.push({
			label: fmt.label,
			description: isCurrent ? (fmt.hint ? `Open now · ${fmt.hint}` : "Open now") : fmt.hint || undefined,
			detail: folder,
			icon: isWs ? "layers" : "folder",
			value: { kind: isWs ? "workspace" : "folder", path: folder },
		});
	}
	for (const file of files) {
		const fmt = formatRecentFileItem(file, root);
		const relWs = ws ? relativeInWorkspace(file, ws) : file;
		const wsHint = relWs && relWs.includes("/") ? relWs.slice(0, relWs.lastIndexOf("/")) : fmt.hint;
		options.push({
			label: fmt.label,
			description: wsHint || undefined,
			detail: relWs,
			icon: "file",
			value: { kind: "file", path: file },
		});
	}
	const picked = await pick({
		title: "Open Recent",
		placeholder: "Type to filter recent workspaces, folders, and files…",
		items: options,
	});
	if (!picked || workspaceResetEpoch() !== startEpoch) return;
	if (picked.kind === "workspace") {
		if (wsFileCanon && canonical(picked.path) === wsFileCanon) {
			setState((s) => {
				s.centerView = "editors";
			});
		} else {
			await openWorkspaceFile(picked.path);
		}
		return;
	}
	if (picked.kind === "folder") {
		if (!wsFileCanon && currentCanon && canonical(picked.path) === currentCanon && (ws?.folders?.length ?? 1) <= 1) {
			setState((s) => {
				s.centerView = "editors";
			});
		} else {
			await openFolder(picked.path);
		}
		return;
	}
	await openFile(picked.path, { keep: true });
}

async function clearRecentCommand() {
	const startEpoch = workspaceResetEpoch();
	const folders = await refreshRecentFolders();
	if (workspaceResetEpoch() !== startEpoch) return;
	const files = recentFiles();
	if (!folders.length && !files.length && !hasClosedTabs()) {
		notify("No recently opened items to clear.");
		return;
	}
	const CLEAR = "Clear Recently Opened";
	const picked = await choose("Clear all recently opened folders and files?", [CLEAR], { danger: CLEAR });
	if (picked !== CLEAR || workspaceResetEpoch() !== startEpoch) return;
	try {
		await clearRecentHistory();
		notify("Cleared recently opened history.");
	} catch (e: any) {
		notify(`Could not clear recent history: ${String(e?.message ?? e)}`, "error");
	}
}

async function generateErDiagramCommand() {
	const wsRoot = state.workspace?.root;
	const startWs = workspaceKey();
	const startEpoch = workspaceResetEpoch();
	if (!wsRoot) return notify("Open a folder first.");
	const elsewhere = () => state.workspace?.root !== wsRoot || workspaceKey() !== startWs || workspaceResetEpoch() !== startEpoch;
	const active = activePath();
	const activeIsSql = Boolean(active && /\.(sql|ddl)$/i.test(active));
	const schemaSqlPaths = docs()
		.filter((d) => d.exists && d.group === "schema" && /\.(sql|ddl)$/i.test(d.name))
		.map((d) => d.path);
	const allWorkspaceSql = schemaSqlPaths.length
		? schemaSqlPaths
		: (await backend.files().catch(() => [])).filter((p) => /\.(sql|ddl)$/i.test(p));
	if (elsewhere()) return;

	let sourcePaths: string[] = [];
	if (activeIsSql && active) {
		const others = allWorkspaceSql.filter((p) => canonical(p) !== canonical(active));
		if (others.length) {
			const ACTIVE_ONLY = `Active file only (${baseName(active)})`;
			const ALL_SQL = `All workspace SQL files (${others.length + 1})`;
			const scope = await choose("Generate Mermaid ER diagram from:", [ACTIVE_ONLY, ALL_SQL]);
			if (!scope || elsewhere()) return;
			sourcePaths = scope === ACTIVE_ONLY ? [active] : [active, ...others];
		} else {
			sourcePaths = [active];
		}
	} else {
		sourcePaths = allWorkspaceSql;
	}
	if (!sourcePaths.length) return notify("No .sql or .ddl files were found in this workspace.");

	// Sort deterministically (`numeric: true`) and concatenate all DDL before parsing so
	// `ALTER TABLE` / `ADD CONSTRAINT ... FOREIGN KEY` migrations in `02_alters.sql` / `03_fks.sql` apply cleanly.
	const orderedPaths = [...new Map(sourcePaths.map((p) => [canonical(p), p])).values()].sort((a, b) =>
		relativeTo(wsRoot, a).localeCompare(relativeTo(wsRoot, b), undefined, { numeric: true, sensitivity: "base" }),
	);
	const sqlChunks: string[] = [];
	// The files that are there and could not be read (too large to open, or not text). They were taken for empty
	// files, and the diagram was drawn without their tables as if it were whole.
	const unread: UnreadFile[] = [];
	for (const p of orderedPaths) {
		const open = documents.get(canonical(p));
		const rel = relativeTo(wsRoot, p);
		const got = open ? { text: open.model.getValue() } : await textOrWhy(() => backend.read(p), rel, wsRoot);
		if (elsewhere()) return;
		if ("why" in got) unread.push({ file: rel, why: got.why });
		else if (got.text.trim()) sqlChunks.push(got.text.trimEnd());
	}
	const unreadSaid = unread.length ? `${unreadFilesSaid(unread)} ` : "";
	const unreadKind = unread.length ? "error" : "info";
	if (!sqlChunks.length) return notify(`${unreadSaid}No readable SQL content was found in the selected files.`, unreadKind);

	const parsedTables = parseCreateTables(sqlChunks.join("\n;\n"), { includeStandaloneAlter: true });
	// Deduplicate by table name while keeping the most complete/latest definition if a table was re-created across files.
	const mergedByName = new Map<string, SqlTableDef>();
	for (const tbl of parsedTables) {
		const key = tbl.tableName.toLowerCase();
		const prev = mergedByName.get(key);
		if (!prev) {
			mergedByName.set(key, tbl);
		} else {
			const cols = [...prev.columns];
			for (const col of tbl.columns) {
				const idx = cols.findIndex((c) => c.name.toLowerCase() === col.name.toLowerCase());
				if (idx >= 0) cols[idx] = col;
				else cols.push(col);
			}
			const fks = [...(prev.foreignKeys ?? [])];
			for (const fk of tbl.foreignKeys ?? []) {
				const dup = fks.some(
					(e) =>
						e.column.toLowerCase() === fk.column.toLowerCase() &&
						e.refTable.toLowerCase() === fk.refTable.toLowerCase() &&
						(e.refColumn ?? "").toLowerCase() === (fk.refColumn ?? "").toLowerCase(),
				);
				if (!dup) fks.push(fk);
			}
			mergedByName.set(key, { tableName: tbl.tableName, columns: cols, ...(fks.length ? { foreignKeys: fks } : {}) });
		}
	}
	const tables = [...mergedByName.values()];
	if (!tables.length) return notify(`${unreadSaid}No CREATE TABLE definitions were found in the SQL files${unread.length ? " that could be read" : ""}.`, unreadKind);
	// Said before the diagram is offered, and it stays until it is dismissed: what is copied or saved next is not
	// the whole schema.
	if (unread.length) notify(`${unreadSaid}The diagram is drawn without ${unread.length === 1 ? "that file" : "those files"}.`, "error");

	const diagram = generateMermaidErDiagram(tables);
	const canInsert = Boolean(active && isMarkdown(active) && !isPathReadOnly(active) && (activeLiveEditor() || activeEditor()?.getDomNode()?.offsetParent));
	const picked = await quickPick<"copy" | "insert" | "save">({
		title: `Mermaid ER diagram (${tables.length} ${tables.length === 1 ? "table" : "tables"})`,
		placeholder: "Choose what to do with the generated diagram…",
		items: [
			{ label: "Copy to clipboard", value: "copy", detail: "Copy fenced ```mermaid erDiagram block", icon: "copy" },
			...(canInsert
				? [{ label: "Insert at cursor", value: "insert" as const, detail: `Insert into ${displayName(active!)}`, icon: "edit" as const }]
				: []),
			{
				label: "Save to schema/database/ER-Diagram.md",
				value: "save",
				detail: "Updates existing erDiagram fence without overwriting hand-written notes",
				icon: "database",
			},
		],
	});
	if (!picked || elsewhere()) return;
	if (picked === "copy") {
		await copyText(diagram, `Copied Mermaid ER diagram (${tables.length} ${tables.length === 1 ? "table" : "tables"}).`);
		return;
	}
	if (picked === "insert") {
		const curActive = activePath();
		if (!active || !curActive || canonical(curActive) !== canonical(active)) {
			notify("The target document is no longer active; nothing was inserted.");
			return;
		}
		if (isPathReadOnly(active)) {
			notify("Cannot edit a file inside a read-only workspace folder.", "error");
			return;
		}
		const live = activeLiveEditor();
		if (live) {
			if (live.insertText(`${diagram}\n`, undefined, { asBlock: true })) notify("Inserted Mermaid ER diagram.");
			return;
		}
		const editor = activeEditor();
		const model = editor?.getModel();
		const sel = editor?.getSelection();
		if (editor && model && sel) {
			model.pushStackElement();
			model.pushEditOperations([], [{ range: sel, text: `${diagram}\n` }], () => null);
			model.pushStackElement();
			editor.focus();
			notify("Inserted Mermaid ER diagram.");
		}
		return;
	}
	const schemaParts = folderParts(state.project?.schema ?? "schema");
	const dest = joinPath(wsRoot, ...schemaParts, "database", "ER-Diagram.md");
	if (isPrimaryReadOnly() || isPathReadOnly(dest)) {
		notify("Cannot save the ER diagram inside a read-only workspace folder.", "error");
		return;
	}
	const destKey = canonical(dest);
	const openDest = documents.get(destKey);
	let existing: string | null = null;
	if (openDest) {
		existing = openDest.model.getValue();
	} else {
		const destRel = relativeTo(wsRoot, dest);
		const got = await textOrWhy(() => backend.read(dest), destRel, wsRoot);
		if (elsewhere()) return;
		if ("text" in got) existing = got.text;
		// A file that is there and could not be read (a text too large to open) was taken for no file: the diagram
		// was written over the whole of it, with nothing asked and nothing kept of what it held.
		else {
			const existsNow = await fileExists(dest);
			if (elsewhere()) return;
			if (existsNow) return notify(`${unreadFilesSaid([{ file: destRel, why: got.why }])} The diagram was not saved: nothing was written.`, "error");
		}
	}
	if (elsewhere()) return;

	let nextText = `# Database ER Diagram\n\n${diagram}\n`;
	let modeNote = "Saved Mermaid ER diagram to";
	if (existing !== null) {
		const merged = replaceErDiagramBlock(existing, diagram);
		if (merged.replaced) {
			nextText = merged.text;
			modeNote = "Updated Mermaid ER diagram in";
		} else {
			const APPEND = "Append ER diagram";
			const REPLACE = "Replace entire file";
			const answer = await choose(
				`${relativeTo(wsRoot, dest)} already exists without a Mermaid erDiagram block. How should it be updated?`,
				[APPEND, REPLACE],
				{ danger: REPLACE },
			);
			if (!answer || elsewhere()) return;
			if (answer === APPEND) {
				const eol = existing.includes("\r\n") ? "\r\n" : "\n";
				const normDiagram = diagram.replace(/\r?\n/g, eol);
				const sep = existing.endsWith("\n") ? eol : `${eol}${eol}`;
				nextText = `${existing}${sep}${normDiagram}${eol}`;
				modeNote = "Appended Mermaid ER diagram to";
			} else {
				modeNote = "Replaced Mermaid ER diagram in";
			}
		}
	}

	if (isPathReadOnly(dest)) {
		notify("Cannot save the ER diagram inside a read-only workspace folder.", "error");
		return;
	}

	try {
		if (openDest && documents.get(destKey) === openDest && !openDest.model.isDisposed()) {
			if (openDest.binary) {
				notify(`Cannot overwrite open binary file “${relativeTo(wsRoot, dest)}”.`, "error");
				return;
			}
			const wasClean = !state.dirty[destKey];
			if (!applyText(destKey, nextText)) return;
			if (wasClean && !(await save(destKey, { format: false }))) return;
		} else {
			if (existing !== null) await backend.historyKeep(dest).catch(() => {});
			if (elsewhere()) return;
			await backend.write(dest, nextText);
			if (elsewhere()) return;
			historyChanged.fire(destKey);
		}
	} catch (e: any) {
		if (elsewhere()) return;
		return notify(String(e?.message ?? e), "error");
	}
	if (elsewhere()) return;
	setState((s) => { s.treeVersion += 1; });
	await openFile(dest);
	if (elsewhere()) return;
	notify(`${modeNote} ${relativeTo(wsRoot, dest)}.`);
}

function sameCmdWorkspace(startRoot: string | undefined, startWsKey: string | null, startEpoch: number): boolean {
	return (
		state.workspace?.root === startRoot &&
		workspaceKey(state.workspace) === startWsKey &&
		workspaceResetEpoch() === startEpoch
	);
}

async function renameTagCommand() {
	if (!state.workspace) return notify("Open a folder first.");
	if (isPrimaryReadOnly()) return notify("The Primary workspace folder is read-only. Unlock it to rename tags.", "error");
	const startRoot = state.workspace.root;
	const startWsKey = workspaceKey(state.workspace);
	const startEpoch = workspaceResetEpoch();
	const buckets = workspaceTags(docs());
	if (!buckets.length) {
		const typed = (await ask("Tag to rename across workspace (without #)"))?.trim();
		if (typed && sameCmdWorkspace(startRoot, startWsKey, startEpoch)) await renameTagAcrossWorkspace(typed);
		return;
	}
	const picked = await quickPick<string>({
		title: "Rename tag across workspace",
		placeholder: "Filter tags…",
		items: buckets.map((b) => ({
			label: `#${b.tag}`,
			value: b.tag,
			detail: `${b.count} ${b.count === 1 ? "doc" : "docs"}`,
			icon: "tag",
		})),
	});
	if (!picked || !sameCmdWorkspace(startRoot, startWsKey, startEpoch)) return;
	await renameTagAcrossWorkspace(picked);
}

async function promoteQuestionCommand() {
	if (!state.workspace) return notify("Open a folder first.");
	if (isPrimaryReadOnly()) return notify("The Primary workspace folder is read-only. Unlock it to promote a question.", "error");
	const startRoot = state.workspace.root;
	const startWsKey = workspaceKey(state.workspace);
	const startEpoch = workspaceResetEpoch();
	const decisionsDir = decisionsFolder();
	if (isPathReadOnly(decisionsDir)) {
		return notify("The decisions folder is read-only. Unlock it to promote a question.", "error");
	}
	const p = activePath();
	const allDocs = docs();
	const activeListed = p ? allDocs.find((d) => d.exists && canonical(d.path) === canonical(p)) : undefined;
	if (activeListed?.group === "knowledge" && activeListed.kind === "questions") {
		if (isPathReadOnly(activeListed.path)) {
			return notify("Cannot promote a question inside a read-only workspace folder.", "error");
		}
		await promoteQuestionToDecision(activeListed.path);
		return;
	}
	const questions = allDocs
		.filter((d) => d.exists && !isCatalog(d) && d.group === "knowledge" && d.kind === "questions" && !isPathReadOnly(d.path))
		.sort((a, b) => Number(toneOf(b.status) === "done") - Number(toneOf(a.status) === "done") || byName(a.name, b.name));
	if (!questions.length) return notify("No writable question documents exist in this project yet.");
	const chosen = await quickPick<DocFile>({
		title: "Promote question to decision (ADR)",
		placeholder: "Filter questions…",
		items: questions.map((q) => ({
			label: q.title || q.name,
			value: q,
			detail: relativeTo(startRoot, q.path),
			badge: q.status ? { text: q.status, tone: toneOf(q.status) } : undefined,
			icon: "question",
		})),
	});
	if (!chosen || !sameCmdWorkspace(startRoot, startWsKey, startEpoch)) return;
	await promoteQuestionToDecision(chosen.path);
}

async function linkDocToTicketCommand() {
	const p = activePath();
	if (!p) return notify("Open a document first.");
	const listed = docs().find((d) => d.exists && canonical(d.path) === canonical(p));
	if (listed?.group === "tickets" && listed.ticket) {
		await linkDocumentToTicket(listed.path, listed.ticket);
		return;
	}
	if (isMarkdown(p)) {
		await linkNonTicketToTicket(p);
		return;
	}
	notify("Open a Markdown document or ticket to link it.");
}

async function archiveActiveTicketCommand() {
	if (!state.workspace) return notify("Open a folder first.");
	if (isPrimaryReadOnly()) return notify("The Primary workspace folder is read-only. Unlock it to archive a ticket.", "error");
	const startRoot = state.workspace.root;
	const startWsKey = workspaceKey(state.workspace);
	const startEpoch = workspaceResetEpoch();
	const archiveDir = joinPath(startRoot, ...folderParts(state.project?.docs ?? "docs"), "tickets", "archive");
	if (isPathReadOnly(archiveDir)) {
		return notify("The tickets archive folder is read-only. Unlock it to archive a ticket.", "error");
	}
	const allDocs = docs();
	const p = activePath();
	const openTicket = p
		? allDocs.find((d) => d.exists && d.group === "tickets" && !isCatalog(d) && canonical(d.path) === canonical(p) && !isArchivedTicket(d))
		: undefined;
	if (openTicket) {
		await archiveTicket(openTicket);
		return;
	}
	const key = ticketAtHand();
	const activeTicket = key
		? allDocs.find((d) => d.exists && d.group === "tickets" && !isCatalog(d) && d.ticket?.toLowerCase() === key.toLowerCase() && !isArchivedTicket(d))
		: undefined;
	if (activeTicket) {
		await archiveTicket(activeTicket);
		return;
	}
	const candidates = allDocs.filter(
		(d) =>
			d.exists &&
			d.group === "tickets" &&
			!isCatalog(d) &&
			d.ticket &&
			!isArchivedTicket(d) &&
			!isPathReadOnly(d.path) &&
			(!d.ticketFolder || !isPathReadOnly(d.ticketFolder)),
	);
	if (!candidates.length) return notify("No writable active tickets found to archive.");
	const chosen = await quickPick<DocFile>({
		title: "Archive ticket",
		placeholder: "Filter active tickets…",
		items: candidates.map((t) => ({
			label: `${t.ticket}: ${t.title || t.name}`,
			value: t,
			detail: t.name,
			badge: t.status ? { text: t.status, tone: toneOf(t.status) } : undefined,
			icon: "checklist",
		})),
	});
	if (!chosen || !sameCmdWorkspace(startRoot, startWsKey, startEpoch)) return;
	await archiveTicket(chosen);
}

async function unarchiveTicketCommand() {
	if (!state.workspace) return notify("Open a folder first.");
	if (isPrimaryReadOnly()) return notify("The Primary workspace folder is read-only. Unlock it to unarchive a ticket.", "error");
	const startRoot = state.workspace.root;
	const startWsKey = workspaceKey(state.workspace);
	const startEpoch = workspaceResetEpoch();
	const ticketsDir = joinPath(startRoot, ...folderParts(state.project?.docs ?? "docs"), "tickets");
	if (isPathReadOnly(ticketsDir)) {
		return notify("The tickets folder is read-only. Unlock it to unarchive a ticket.", "error");
	}
	const allDocs = docs();
	const p = activePath();
	const openArchived = p
		? allDocs.find((d) => d.exists && d.group === "tickets" && !isCatalog(d) && canonical(d.path) === canonical(p) && isArchivedTicket(d))
		: undefined;
	if (openArchived) {
		await unarchiveTicket(openArchived);
		return;
	}
	const archived = allDocs.filter(
		(d) =>
			d.exists &&
			d.group === "tickets" &&
			!isCatalog(d) &&
			isArchivedTicket(d) &&
			!isPathReadOnly(d.path) &&
			(!d.ticketFolder || !isPathReadOnly(d.ticketFolder)),
	);
	if (!archived.length) return notify("No writable archived tickets were found in tickets/archive/.");
	const chosen = await quickPick<DocFile>({
		title: "Unarchive ticket",
		placeholder: "Filter archived tickets…",
		items: archived.map((t) => ({
			label: `${t.ticket || t.name}${t.title ? `: ${t.title}` : ""}`,
			value: t,
			detail: relativeTo(startRoot, t.path),
			badge: t.status ? { text: t.status, tone: toneOf(t.status) } : undefined,
			icon: "checklist",
		})),
	});
	if (!chosen || !sameCmdWorkspace(startRoot, startWsKey, startEpoch)) return;
	await unarchiveTicket(chosen);
}

async function setDocStatusCommand() {
	const p = activePath();
	if (!p || !isMarkdown(p)) return notify("Open a Markdown document first.");
	if (isPathReadOnly(p)) return notify("This document is in a read-only workspace folder. Unlock it to change status.", "error");
	const startRoot = state.workspace?.root;
	const startWsKey = workspaceKey(state.workspace);
	const startEpoch = workspaceResetEpoch();
	const listed = docs().find((d) => d.exists && canonical(d.path) === canonical(p));
	const choices = statusesFor(listed);
	const CUSTOM = "__custom__";
	let typed = "";
	const picked = await quickPick<string>({
		title: `Change status for ${listed?.title || displayName(p)}`,
		placeholder: "Select or search status…",
		items: [
			...choices.map((s) => ({
				label: s,
				value: s,
				checked: Boolean(listed?.status && listed.status.toLowerCase() === s.toLowerCase()),
				badge: { text: s, tone: toneOf(s) },
			})),
			{ label: "Custom status…", value: CUSTOM, icon: "edit", divide: true, further: (words) => void (typed = words) },
		],
	});
	if (!picked || !sameCmdWorkspace(startRoot, startWsKey, startEpoch) || isPathReadOnly(p)) return;
	const nextStatus = picked === CUSTOM ? (await ask("New status", typed))?.trim() : picked;
	if (!nextStatus || !sameCmdWorkspace(startRoot, startWsKey, startEpoch) || isPathReadOnly(p)) return;
	await setStatus(p, nextStatus);
}

async function createOrAddTicketFolderCommand() {
	if (!state.workspace) return notify("Open a folder first.");
	if (isPrimaryReadOnly()) return notify("The Primary workspace folder is read-only. Unlock it to modify ticket folders.", "error");
	const startRoot = state.workspace.root;
	const startWsKey = workspaceKey(state.workspace);
	const startEpoch = workspaceResetEpoch();
	const allDocs = docs();
	const p = activePath();
	let target = p
		? allDocs.find((d) => d.exists && d.group === "tickets" && !isCatalog(d) && canonical(d.path) === canonical(p))
		: undefined;
	if (!target) {
		const key = ticketAtHand();
		if (key) {
			target = allDocs.find((d) => d.exists && d.group === "tickets" && !isCatalog(d) && d.ticket?.toLowerCase() === key.toLowerCase());
		}
	}
	if (!target) {
		const tickets = allDocs.filter(
			(d) =>
				d.exists &&
				d.group === "tickets" &&
				!isCatalog(d) &&
				d.ticket &&
				!isArchivedTicket(d) &&
				!isPathReadOnly(d.path) &&
				(!d.ticketFolder || !isPathReadOnly(d.ticketFolder)),
		);
		if (!tickets.length) return notify("No writable tickets exist in this project yet.");
		target =
			(await quickPick<DocFile>({
				title: "Ticket folder: choose ticket",
				placeholder: "Filter active tickets…",
				items: tickets.map((t) => ({
					label: `${t.ticket}: ${t.title || t.name}`,
					value: t,
					detail: t.ticketFolder ? "Add file to folder" : "Create folder",
					badge: t.status ? { text: t.status, tone: toneOf(t.status) } : undefined,
					icon: "folder",
				})),
			})) ?? undefined;
	}
	if (!target || !sameCmdWorkspace(startRoot, startWsKey, startEpoch)) return;
	if (target.ticketFolder) {
		await newTicketFile(target.ticketFolder, target.ticket || baseName(target.path));
		return;
	}
	const made = await createTicketFolder(target.path);
	if (made && sameCmdWorkspace(startRoot, startWsKey, startEpoch)) {
		const ADD_FILE = "Add companion file now…";
		const answer = await choose(`Created ticket folder for ${target.ticket || baseName(target.path)}.`, [ADD_FILE]);
		if (answer === ADD_FILE && sameCmdWorkspace(startRoot, startWsKey, startEpoch)) await newTicketFile(made, target.ticket || baseName(target.path));
	}
}

async function openGoverningDocCommand() {
	const p = activePath();
	if (!p) return notify("Open a file first.");
	const startRoot = state.workspace?.root;
	const startWsKey = workspaceKey(state.workspace);
	const startEpoch = workspaceResetEpoch();
	const incoming = await linksTo(p).catch(() => []);
	if (!sameCmdWorkspace(startRoot, startWsKey, startEpoch)) return;
	const gov = docsGoverningFile(docs(), p, startRoot, incoming);
	if (!gov.length) return notify("No governing documents are linked to this file yet.");
	if (gov.length === 1) {
		const only = gov[0]!;
		await openFile(only.file.path, only.line ? { reveal: { line: only.line } } : {});
		return;
	}
	const chosen = await quickPick<(typeof gov)[number]>({
		title: `Governing documents for ${displayName(p)}`,
		placeholder: "Filter governing docs…",
		items: gov.map((entry) => {
			const d = entry.file;
			const title =
				d.group === "registries"
					? registryTitle(d.name)
					: d.ticket && d.title && !d.title.startsWith(d.ticket)
						? `${d.ticket}: ${d.title}`
						: d.title || d.heading || d.name;
			const kind = d.group === "knowledge" && d.kind ? d.kind : d.group;
			return {
				label: title,
				value: entry,
				detail: `${kind} · ${entry.reason}`,
				badge: d.status ? { text: d.status, tone: toneOf(d.status) } : undefined,
				file: d.name,
			};
		}),
	});
	if (!chosen || !sameCmdWorkspace(startRoot, startWsKey, startEpoch)) return;
	await openFile(chosen.file.path, chosen.line ? { reveal: { line: chosen.line } } : {});
}

type R6ProjectDocsApi = {
	recordDocApproval?: (targetPath?: string) => Promise<unknown>;
	generateTestExecutionProtocol?: (ticketPath?: string) => Promise<unknown>;
	openReleaseReadiness?: () => Promise<unknown>;
	cloneTicket?: (targetPath?: string) => Promise<unknown>;
	splitTicketSubticket?: (targetPath?: string) => Promise<unknown>;
};

async function runProjectDocAction(name: keyof R6ProjectDocsApi) {
	const startRoot = state.workspace?.root;
	const startWsKey = workspaceKey(state.workspace);
	const startEpoch = workspaceResetEpoch();
	const mod = (await import("./projectDocs")) as unknown as R6ProjectDocsApi;
	if (!sameCmdWorkspace(startRoot, startWsKey, startEpoch)) return;
	const fn = mod[name];
	if (typeof fn !== "function") {
		notify(`Action "${name}" is not available in this build.`, "error");
		return;
	}
	await fn();
}

/** Extracts fenced Mermaid flowchart blocks from Markdown text with 1-based start/end lines. */
function findMermaidBlocks(markdown: string): { code: string; startLine: number; /** The line its code begins on. */ firstLine: number; endLine: number }[] {
	return codeBlocks(markdown).flatMap((block) => {
		const code = block.code.join("\n").trim();
		if (!block.closed || !code || (block.lang !== "mermaid" && block.lang !== "mmd")) return [];
		return [{ code, startLine: block.first + 1, firstLine: block.first + 2 + block.code.findIndex((line) => line.trim() !== ""), endLine: block.last + 1 }];
	});
}

/** The line that the flowchart in a text begins with, by which it is known in a list, or null where the parser finds none. */
type FlowchartBegins = (source: string) => string | null;
const flowchartsIn = (markdown: string, begins: FlowchartBegins) =>
	findMermaidBlocks(markdown).flatMap((block) => {
		const start = begins(block.code);
		return start === null ? [] : [{ ...block, start }];
	});

/** One row of the list "Import Mermaid flowchart as Plan…" opens: where the flowchart is taken from. */
export type FlowchartPick =
	| { from: "text"; source: string; name: string; /** The line of the document it begins on. */ firstLine: number }
	| { from: "clipboard" }
	| { from: "file" }
	/** A place that was looked in and holds no flowchart: picking it says so. */
	| { from: "nothing"; why: string };

/**
 * What the command has at hand before it asks: the open document, and the clipboard's text. For the clipboard,
 * null is a read that was refused and undefined one that has no answer yet (`answeredSoon`).
 */
export type FlowchartSources = {
	document?: { name: string; text: string; selection: string; selectionLine?: number; cursorLine: number };
	clipboard: string | null | undefined;
};

/**
 * The rows of that list. The flowchart used to be asked for in the one-line prompt, with the clipboard's text or
 * an example as its value: a one-line box drops the line breaks, the parser wants `flowchart TD` on a line of its
 * own, and so nothing typed or pasted there was ever imported. A flowchart has several lines and is not typed into
 * a prompt: it is taken from where it already is. The places that hold one come first, the one the cursor is in
 * before the others; the open document and the clipboard are listed when they hold none too, and say so, so that
 * it is plain why they are not the answer; a file of the workspace can always be chosen.
 */
export function flowchartSourceRows(at: FlowchartSources, begins: FlowchartBegins): QuickPickOption<FlowchartPick>[] {
	const found: QuickPickOption<FlowchartPick>[] = [];
	const without: QuickPickOption<FlowchartPick>[] = [];
	const doc = at.document;
	if (doc) {
		const name = doc.name.replace(/\.[^.]+$/, "") || doc.name;
		const selected = doc.selection.trim() ? begins(doc.selection) : null;
		if (selected !== null) found.push({ label: `Selected text in ${doc.name}`, value: { from: "text", source: doc.selection, name, firstLine: doc.selectionLine ?? 1 }, detail: selected, icon: "edit" });
		if (isMarkdown(doc.name)) {
			const blocks = flowchartsIn(doc.text, begins);
			const atCursor = (b: { startLine: number; endLine: number }) => doc.cursorLine >= b.startLine && doc.cursorLine <= b.endLine;
			for (const b of [...blocks.filter(atCursor), ...blocks.filter((b) => !atCursor(b))])
				found.push({ label: `Flowchart in ${doc.name}, lines ${b.startLine}–${b.endLine}`, value: { from: "text", source: b.code, name, firstLine: b.firstLine }, detail: b.start, icon: "graph" });
			if (!blocks.length) without.push({ label: doc.name, value: { from: "nothing", why: `${doc.name} holds no Mermaid flowchart block.` }, description: "Holds no Mermaid flowchart block", icon: "file" });
		} else if (/\.(mmd|mermaid)$/i.test(doc.name)) {
			const whole = begins(doc.text);
			if (whole !== null) found.push({ label: `The whole of ${doc.name}`, value: { from: "text", source: doc.text, name, firstLine: 1 }, detail: whole, icon: "graph" });
			else without.push({ label: doc.name, value: { from: "nothing", why: `${doc.name} holds no Mermaid flowchart.` }, description: "Holds no flowchart", icon: "file" });
		}
	}
	const copied = at.clipboard ? begins(at.clipboard) : null;
	if (at.clipboard === undefined) without.push({ label: "Clipboard", value: { from: "clipboard" }, description: "Not read yet: waiting for permission", icon: "copy" });
	else if (at.clipboard === null) without.push({ label: "Clipboard", value: { from: "clipboard" }, description: "This window was not allowed to read the clipboard", icon: "copy" });
	else if (copied !== null) found.push({ label: "Clipboard", value: { from: "clipboard" }, detail: copied, icon: "copy" });
	else without.push({ label: "Clipboard", value: { from: "clipboard" }, description: "The clipboard holds no flowchart", icon: "copy" });
	return [...found, ...without, { label: "Choose a file…", value: { from: "file" }, detail: "A .mmd or .md file of the workspace", icon: "folder", divide: true, further: true }];
}

/** The clipboard's text, or null when this window may not read it: a web view can refuse, or have no way to. */
function clipboardText(): Promise<string | null> {
	try {
		const reading = navigator.clipboard?.readText?.();
		return reading ? reading.then((text) => (typeof text === "string" ? text : null), () => null) : Promise.resolve(null);
	} catch {
		return Promise.resolve(null);
	}
}

/**
 * The answer to a read of the clipboard, or undefined when there is none yet. A web view that asks the user before
 * it lets a page read the clipboard holds the read open until they answer: the list of places is not kept back
 * behind that question, and a command that waited on it did nothing that could be seen.
 */
const answeredSoon = (reading: Promise<string | null>) => Promise.race([reading, new Promise<undefined>((done) => setTimeout(() => done(undefined), 400))]);

const CLIPBOARD_REFUSED = "This window was not allowed to read the clipboard. Select the flowchart in an editor, or save it as a .mmd file, and import it from there.";
const CLIPBOARD_WAITING = "The clipboard was not read: this window is still waiting to be allowed to read it. Allow it and run the command again, or import the flowchart from a file.";

export async function importMermaidPlanCommand() {
	const wsRoot = state.workspace?.root;
	if (!wsRoot) return notify("Open a folder first.");
	const startWs = workspaceKey();
	const startEpoch = workspaceResetEpoch();
	const initPlanDir = joinPath(wsRoot, ...folderParts(state.project?.plans ?? "design"));
	if (isPrimaryReadOnly() || isPathReadOnly(initPlanDir)) {
		const folder = readOnlyFolderForPath(initPlanDir) ?? readOnlyFolderForPath(wsRoot);
		return notify(`“${folder?.name ?? "The plans folder"}” is marked read-only. Unlock it to import a plan.`, "error");
	}
	const elsewhere = () => state.workspace?.root !== wsRoot || workspaceKey() !== startWs || workspaceResetEpoch() !== startEpoch;
	// Asked for before anything else, while the key or the click that ran the command still counts as the user's:
	// a web view may refuse a read of the clipboard that comes later.
	const clipboardRead = clipboardText();

	const assist = (await import("./plan/assist")) as unknown as {
		mermaidToPlan?: (source: string, title?: string) => Plan | { plan: Plan; warnings?: string[] } | null;
	};
	if (typeof assist.mermaidToPlan !== "function") {
		notify("Mermaid flowchart import is not available in this build.", "error");
		return;
	}
	const planOf = (source: string, title?: string): Plan | null => {
		const converted = assist.mermaidToPlan!(source, title);
		const wrappedPlan =
			converted && typeof converted === "object" && "plan" in converted && (converted as { plan?: unknown }).plan
				? ((converted as { plan: Plan }).plan)
				: null;
		const plan: Plan | null =
			wrappedPlan && Array.isArray(wrappedPlan.nodes)
				? wrappedPlan
				: converted && typeof converted === "object" && "nodes" in converted && Array.isArray((converted as Plan).nodes)
					? (converted as Plan)
					: null;
		return plan && Array.isArray(plan.nodes) && plan.nodes.length ? plan : null;
	};
	const { readMermaid, unreadLinesSaid } = await import("./plan/assist");
	const begins: FlowchartBegins = (source) => readMermaid(source)?.begins.slice(0, 48) ?? null;
	const holds = (source: string) => begins(source) !== null;

	const p = activePath();
	const doc = activeDoc();
	const live = activeLiveEditor();
	const editor = activeEditor();
	let selection = "";
	let selectionLine = 1;
	if (p && doc && !doc.binary && !doc.model.isDisposed()) {
		if (live && live.path === p) (selection = live.getSelectedText()), (selectionLine = live.getSelection().startLineNumber);
		else if (editor && editor.getModel() === doc.model) {
			const range = editor.getSelection();
			if (range && !range.isEmpty()) (selection = doc.model.getValueInRange(range)), (selectionLine = range.startLineNumber);
		}
	}
	const cursorLine = live?.getPosition().lineNumber ?? editor?.getPosition()?.lineNumber ?? state.cursor.line ?? 1;
	const clipboard = await answeredSoon(clipboardRead);
	if (elsewhere()) return;

	const rows = flowchartSourceRows({ ...(p && doc && !doc.binary && !doc.model.isDisposed() ? { document: { name: displayName(p), text: doc.model.getValue(), selection, selectionLine, cursorLine } } : {}), clipboard }, begins);
	const anyHolds = rows.some((row) => row.value.from === "text" || (row.value.from === "clipboard" && !row.description));
	const picked = await quickPick<FlowchartPick>({
		title: "Import Mermaid flowchart as Plan",
		placeholder: anyHolds ? "Choose where the flowchart is…" : "No flowchart open or copied: choose a file…",
		items: rows,
	});
	if (!picked || elsewhere()) return;

	let mermaidSource = "";
	let firstLine = 1;
	let defaultTitle = "Imported Plan";
	if (picked.from === "nothing") return notify(picked.why);
	if (picked.from === "text") {
		mermaidSource = picked.source;
		firstLine = picked.firstLine;
		defaultTitle = picked.name;
	} else if (picked.from === "clipboard") {
		// Read again when the first read gave nothing to import: picking the row is the user's own act, which a web
		// view that refused the first read may allow, and the clipboard may have been filled since. A text that
		// was read is not given up for a second read that is refused or unanswered.
		let text = clipboard;
		if (typeof text !== "string" || !holds(text)) {
			const again = await answeredSoon(clipboardText());
			if (typeof again === "string" || typeof text !== "string") text = again;
		}
		if (elsewhere()) return;
		if (text === undefined) return notify(CLIPBOARD_WAITING);
		if (text === null) return notify(CLIPBOARD_REFUSED);
		if (!holds(text)) return notify("The clipboard holds no Mermaid flowchart.");
		mermaidSource = text;
	} else {
		const mermaidFiles = (await backend.files().catch(() => [] as string[])).filter((f) => /\.(mmd|mermaid)$/i.test(f) && isInsideWorkspace(f));
		if (elsewhere()) return;
		const chosen = await browseWorkspaceFile({
			title: "Import Mermaid flowchart from a .mmd or .md file",
			root: wsRoot,
			...(p && !isUntitled(p) && isInside(wsRoot, p) ? { initialDir: dirName(p) } : {}),
			pinned: mermaidFiles.slice(0, 8).map((f) => ({ path: f, rel: relativeInWorkspace(f).replace(/\\/g, "/") })),
			pinnedLabel: "Mermaid",
		});
		if (!chosen || elsewhere()) return;
		const rel = relativeInWorkspace(chosen.path).replace(/\\/g, "/");
		const open = documents.get(canonical(chosen.path));
		const got = open && !open.binary && !open.model.isDisposed() ? { text: open.model.getValue() } : await textOrWhy(() => backend.read(chosen.path), rel, wsRoot);
		if (elsewhere()) return;
		if ("why" in got) return notify(unreadFilesSaid([{ file: rel, why: got.why }]), "error");
		if (isMarkdown(chosen.path)) {
			const blocks = flowchartsIn(got.text, begins);
			if (!blocks.length) return notify(`${rel} holds no Mermaid flowchart block.`);
			let block: (typeof blocks)[number] | null = blocks[0]!;
			if (blocks.length > 1) {
				block = await quickPick({
					title: `Import Mermaid flowchart from ${baseName(chosen.path)}`,
					placeholder: "Choose a flowchart…",
					items: blocks.map((b) => ({ label: `Flowchart at lines ${b.startLine}–${b.endLine}`, value: b, detail: b.start, icon: "graph" as const })),
				});
				if (!block || elsewhere()) return;
			}
			mermaidSource = block.code;
			firstLine = block.firstLine;
		} else {
			if (!holds(got.text)) return notify(`${rel} holds no Mermaid flowchart.`);
			mermaidSource = got.text;
		}
		defaultTitle = baseName(chosen.path).replace(/\.[^.]+$/, "") || defaultTitle;
	}

	const title = (await ask("Name of the imported plan", defaultTitle))?.trim();
	if (!title || elsewhere()) return;
	const plan = planOf(mermaidSource, title);
	if (!plan) return notify("Could not parse a Mermaid flowchart from that source.", "error");
	const ticket = ticketAtHand();
	const finalPlan: Plan = ticket && !plan.ticket ? { ...plan, ticket } : plan;

	const planDir = folderParts(state.project?.plans ?? "design");
	if (planDir.some((seg) => seg === ".." || hasDotGitSegment(seg))) {
		return notify("The configured plans folder is not allowed.", "error");
	}
	const safeStem = sanitizePlanStem(title) || "imported-plan";
	const dest = joinPath(wsRoot, ...planDir, `${safeStem}.plan.json`);
	if (!isInside(wsRoot, dest) || hasDotGitSegment(relativeTo(wsRoot, dest))) {
		return notify("The imported plan path is not allowed.", "error");
	}
	if (isPathReadOnly(dest)) {
		const folder = readOnlyFolderForPath(dest);
		return notify(`“${folder?.name ?? "This folder"}” is marked read-only. Unlock it to import a plan.`, "error");
	}
	const destKey = canonical(dest);
	const destRel = relativeTo(wsRoot, dest);
	const openNow = () => {
		const open = documents.get(destKey);
		return open && !open.model.isDisposed() ? open : undefined;
	};
	// A plan of that name that is open counts as there, on disk or not; and one with changes not yet saved is asked
	// about as that. The file used to be written under its tab: the tab kept the old plan with its unsaved changes,
	// the disk held the new one, and the next save put the one over the other.
	const unsaved = Boolean(openNow() && state.dirty[destKey]);
	const exists = Boolean(openNow()) || (await fileExists(dest));
	if (elsewhere()) return;
	if (exists) {
		const OVERWRITE = "Overwrite existing plan";
		const answer = await choose(unsaved ? `${destRel} is open with unsaved changes. Overwrite it with the imported plan?` : `${destRel} already exists. Overwrite it?`, [OVERWRITE], { danger: OVERWRITE });
		if (answer !== OVERWRITE || elsewhere()) return;
	}
	if (isPathReadOnly(dest)) {
		const folder = readOnlyFolderForPath(dest);
		return notify(`“${folder?.name ?? "This folder"}” is marked read-only. Unlock it to import a plan.`, "error");
	}
	const text = printPlan(finalPlan);
	// An open plan is given the import as one edit of its document, and saved when it had nothing unsaved before.
	// One that had is left unsaved, as it was: the file on disk is not touched until the user saves.
	let saved = true;
	try {
		const open = openNow();
		if (open) {
			if (open.binary) throw new Error(`${destRel} is open as a binary file and cannot be overwritten.`);
			const wasClean = !state.dirty[destKey];
			if (!applyText(destKey, text)) throw new Error(`${destRel} could not be updated because its editor was closed.`);
			saved = wasClean ? await save(destKey, { format: false }) : false;
		} else {
			if (exists) await backend.historyKeep(dest).catch(() => {});
			if (elsewhere()) return;
			if (isPathReadOnly(dest)) throw new Error(`${destRel} is in a read-only workspace folder.`);
			await backend.write(dest, text);
			if (elsewhere()) return;
			historyChanged.fire(destKey);
		}
	} catch (e: any) {
		if (elsewhere()) return;
		return notify(`The plan was not imported: ${String(e?.message ?? e)}`, "error");
	}
	if (elsewhere()) return;
	setState((s) => { s.treeVersion += 1; });
	await openFile(dest, { keep: true });
	if (elsewhere()) return;
	const unread = (readMermaid(mermaidSource)?.unread ?? []).map((each) => ({ ...each, line: each.line + firstLine - 1 }));
	notify(`Imported Mermaid flowchart to ${destRel} (${finalPlan.nodes.length} nodes).${unreadLinesSaid(unread)}${saved ? "" : " It is open with the plan in it, and not saved yet."}`);
	logLines(unread.map((each) => `Line ${each.line}: ${each.text}`), "studio", "warn");
}

async function gitBlameLineCommand() {
	const root = state.workspace?.root;
	const p = activePath();
	if (!root || !p || !isInsideWorkspace(p)) return notify("Open a workspace file first.");
	const { gitStatus, projectLeft, repoForPath } = await import("./git");
	const isStale = projectLeft();
	const line = activeLiveEditor()?.getPosition().lineNumber ?? activeEditor()?.getPosition()?.lineNumber ?? state.cursor.line ?? 1;
	const isDirty = Boolean(state.dirty[canonical(p)]);
	const from = folderForPath(p)?.path;
	const blame = await backend.gitBlameLine(p, line, from).catch(() => null);
	if (isStale()) return;
	if (!blame) {
		const { countDiskLines } = await import("../shared/gitStatus");
		if (isStale()) return;
		const owner = repoForPath(p);
		const inRepo = Boolean(owner ? owner.status : gitStatus());
		if (inRepo) {
			const disk = await backend.read(p).catch(() => null);
			if (isStale()) return;
			const diskLines = disk && !disk.binary ? countDiskLines(disk.text) : 0;
			const tracked = (await backend.gitBase(p, "head", from).catch(() => null)) !== null || (await backend.gitBase(p, "index", from).catch(() => null)) !== null;
			if (isStale()) return;
			if (tracked && diskLines > 0 && line > diskLines) {
				return notify(`Line ${line} of ${baseName(p)} is past the end of the saved file on disk (${diskLines} ${diskLines === 1 ? "line" : "lines"}). Save your changes first.`);
			}
		}
		return notify(`No Git blame info for ${baseName(p)}:${line} (outside Git or untracked file).`);
	}
	if (/^0+$/.test(blame.sha)) {
		return notify(`Line ${line} of ${baseName(p)} has uncommitted local changes.${isDirty ? " (File also has unsaved editor edits.)" : ""}`);
	}
	const ticketMatch = blame.ticket || /\b([A-Za-z][A-Za-z0-9]{1,15}-\d+)\b/.exec(blame.summary)?.[1];
	const ticketDoc = ticketMatch
		? docs().find((d) => d.exists && d.group === "tickets" && d.ticket?.toLowerCase() === ticketMatch.toLowerCase())
		: undefined;
	const dirtySuffix = isDirty ? " · unsaved edits (showing saved disk line)" : "";
	const action = await quickPick<"diff" | "ticket" | "copy">({
		title: `${baseName(p)}:${line} · ${blame.shortSha} (${blame.author}, ${blame.date})${dirtySuffix}`,
		placeholder: blame.summary || "Choose an action for this commit…",
		items: [
			{
				label: `Open commit diff in Review (${blame.shortSha})`,
				value: "diff",
				detail: blame.summary,
				icon: "split-horizontal",
			},
			...(ticketMatch
				? [
						{
							label: `Open ticket ${ticketMatch}`,
							value: "ticket" as const,
							detail: ticketDoc?.title || "Search workspace for ticket",
							icon: "checklist" as const,
						},
					]
				: []),
			{
				label: `Copy commit SHA (${blame.shortSha})`,
				value: "copy",
				detail: blame.sha,
				icon: "copy",
			},
		],
	});
	if (!action || isStale()) return;
	if (action === "copy") {
		await copyText(blame.sha, `Copied commit ${blame.shortSha}.`);
		return;
	}
	if (action === "ticket" && ticketMatch) {
		if (ticketDoc) {
			await openFile(ticketDoc.path, { keep: true });
		} else {
			const { searchFor } = await import("./panels/Search");
			if (isStale()) return;
			searchFor(ticketMatch);
		}
		return;
	}
	if (action === "diff") {
		try {
			const { before, after } = await backend.gitCommitFile(p, blame.sha, blame.filename, undefined, from);
			if (isStale()) return;
			if (before === null && after === null) {
				return notify(`Could not read text diff for ${baseName(p)} at ${blame.shortSha}.`, "error");
			}
			const [{ openComparison }, { languageFor }] = await Promise.all([import("./editor/Review"), import("./editor/languages")]);
			if (isStale()) return;
			await openComparison({
				title: `${blame.shortSha}: ${baseName(p)}`,
				path: p,
				before: before ?? "",
				after: after ?? "",
				beforeLabel: before === null ? "(not in parent)" : `${blame.shortSha}~1`,
				afterLabel: after === null ? "(deleted)" : blame.shortSha,
				language: languageFor(p),
				effect: `${blame.shortSha} (${blame.author}, ${blame.date}) — ${blame.summary}. Nothing here changes the file.`,
			});
		} catch (e: any) {
			if (isStale()) return;
			notify(`Could not open commit diff: ${String(e?.message ?? e)}`, "error");
		}
	}
}

async function isGitRepoReadOnlyNow(repoRoot?: string): Promise<boolean> {
	const { gitRepos } = await import("./git");
	const targetRoot = repoRoot ?? snapshot(state).workspace?.root;
	if (!targetRoot) return true;
	const targetCanon = canonical(targetRoot);
	const hit = (gitRepos() ?? []).find(
		(r) => canonical(r.root) === targetCanon || Boolean(r.folderRoots?.some((fr) => canonical(fr) === targetCanon)),
	);
	return Boolean(
		hit?.readOnly ||
		isPathReadOnly(targetRoot) ||
		hit?.folderRoots?.some((fr) => isPathReadOnly(fr)),
	);
}

/** What a git command is about: whether a repository has it, and what is said when none has. */
type GitConcern = { has: (status: GitStatus, root: string) => boolean; none: string };
const STAGED_FILES: GitConcern = { has: (status) => stagedOf(status).length > 0, none: "Nothing is staged." };
const STASHES: GitConcern = { has: (status) => Boolean(status.stashes), none: "Nothing is stashed." };
/** Text that is not saved yet is a change as well: before the stash it is asked whether to save it. */
const unsavedIn = (root: string) => [...documents.keys()].filter((path) => state.dirty[path] && isInside(root, path));
const STASHES_OR_CHANGES: GitConcern = { has: (status, root) => Boolean(status.stashes || status.files.length || unsavedIn(root).length), none: "Nothing has changed, and nothing is stashed." };

async function resolveGitCommandRepo(
	actionLabel: string,
	explicitRepoRoot?: string,
	allowReadOnly = false,
	/** Repositories that do not have it are not offered, and one alone that has it is not asked for. */
	concern?: GitConcern,
): Promise<{ root: string; name?: string; readOnly?: boolean } | null> {
	if (!state.workspace) {
		notify("Open a folder first.");
		return null;
	}
	const { knowsRepos, openRepos, projectLeft, refreshGit, repoForPath } = await import("./git");
	const { branchLabel } = await import("../shared/gitStatus");
	const isStale = projectLeft();
	// Git says a while after a folder was opened which repositories there are. Until then the first one looked like the only one.
	if (!explicitRepoRoot && !knowsRepos()) {
		await refreshGit();
		if (isStale()) return null;
	}
	let allRepos = openRepos();
	const locked = (r: (typeof allRepos)[number]) => Boolean(r.readOnly || isPathReadOnly(r.root) || r.folderRoots?.some((fr) => isPathReadOnly(fr)));
	const all = () => allRepos.filter((r) => r.status !== null);
	// One where it cannot be done is not offered.
	const open = () => (allowReadOnly ? all() : all().filter((r) => !locked(r)));
	const meant = (among = open()) => among.filter((r) => concern!.has(r.status!, r.root));
	if (concern && !explicitRepoRoot && open().length && !meant().length) {
		// Something may have been staged or put aside in a terminal a moment ago.
		await refreshGit();
		if (isStale()) return null;
		allRepos = openRepos();
		if (!meant().length) {
			if (meant(all()).length) notify(`Cannot ${actionLabel.toLowerCase()} in a read-only workspace folder.`, "error");
			else notify(concern.none);
			return null;
		}
	}
	const withGit = concern && meant().length ? meant() : open().length ? open() : all().slice(0, 1);

	if (explicitRepoRoot) {
		const explicitCanon = canonical(explicitRepoRoot);
		const hit = allRepos.find(
			(r) => canonical(r.root) === explicitCanon || Boolean(r.folderRoots?.some((fr) => canonical(fr) === explicitCanon)),
		);
		const readOnly = Boolean(
			hit?.readOnly ||
			isPathReadOnly(explicitRepoRoot) ||
			hit?.folderRoots?.some((fr) => isPathReadOnly(fr)),
		);
		if (!allowReadOnly && readOnly) {
			notify(`Cannot ${actionLabel.toLowerCase()} in a read-only workspace folder.`, "error");
			return null;
		}
		return { root: hit?.root ?? explicitRepoRoot, name: hit?.name, readOnly };
	}

	if (withGit.length > 1) {
		// The one that was chosen in Source control stands first, and else the one of the file in front.
		const { chosenGitRepo } = await import("./panels/Git");
		const active = chosenGitRepo() ?? repoForPath(activePath());
		const ordered = [...withGit].sort((a, b) => {
			if (active && canonical(a.root) === canonical(active.root)) return -1;
			if (active && canonical(b.root) === canonical(active.root)) return 1;
			return 0;
		});
		const chosen = await quickPick<string>({
			title: `Select repository — ${actionLabel}`,
			placeholder: "Choose a Git repository…",
			items: ordered.map((r) => ({
				label: r.name,
				value: r.root,
				icon: locked(r) ? "lock" : "repo",
				description: r.status ? branchLabel(r.status) : undefined,
				detail: locked(r) ? "Read-only folder" : r.root,
			})),
		});
		if (!chosen || isStale()) return null;
		keysWaitOn();
		const hit = ordered.find((r) => canonical(r.root) === canonical(chosen));
		return { root: chosen, name: hit?.name, readOnly: Boolean(hit && locked(hit)) };
	}

	const sole = withGit[0];
	if (sole) {
		const readOnly = locked(sole);
		if (!allowReadOnly && readOnly) {
			notify(`Cannot ${actionLabel.toLowerCase()} in a read-only workspace folder.`, "error");
			return null;
		}
		return { root: sole.root, name: sole.name, readOnly };
	}
	const rootReadOnly = isPathReadOnly(state.workspace.root);
	if (!allowReadOnly && rootReadOnly) {
		notify(`Cannot ${actionLabel.toLowerCase()} in a read-only workspace folder.`, "error");
		return null;
	}
	return { root: state.workspace.root, readOnly: rootReadOnly };
}

/**
 * Confirms what to do with open dirty files in the target repository before switching branches or mutating stash (Q1, ADR 0009).
 * Returns false if the user cancels, if the workspace switches mid-dialog, or if saving a dirty file fails. What is
 * in a locked folder cannot be saved, so that is not offered: it stays in the editor as it is typed.
 */
async function confirmDirtyFilesForGitAction(actionDescription: string, repoRoot: string | undefined, isStale: () => boolean, only?: readonly string[]): Promise<boolean> {
	const { repoRootsFor } = await import("./git");
	if (isStale()) return false;
	const roots = repoRootsFor(repoRoot);
	if (!roots.length) return true;
	const meant = only && new Set(only.map(canonical));
	const dirtyPaths = [...documents.keys()].filter((p) => state.dirty[p] && roots.some((r) => isInside(r, p)) && (!meant || meant.has(canonical(p))));
	if (!dirtyPaths.length) return true;
	const shown = dirtyPaths.slice(0, 4).map((p) => baseName(p)).join(", ");
	const extra = dirtyPaths.length > 4 ? ` and ${dirtyPaths.length - 4} more` : "";
	const SAVE_AND_GO = "Save all & continue";
	const CONTINUE = "Continue without saving";
	const free = dirtyPaths.filter((p) => !isPathReadOnly(p));
	const answer = await choose(
		`${dirtyPaths.length === 1 ? `${shown} has` : `${shown}${extra} have`} unsaved changes before ${actionDescription}. ${free.length ? "Save first?" : "They cannot be saved in a read-only folder, and stay in the editor."}`,
		free.length ? [SAVE_AND_GO, CONTINUE] : [CONTINUE],
	);
	if (isStale()) return false;
	if (answer === SAVE_AND_GO) {
		for (const dp of free) {
			if (isStale()) return false;
			if (!(await save(dp))) return false;
			if (isStale()) return false;
		}
		return true;
	}
	return answer === CONTINUE;
}

const NEW_BRANCH = "create new branch";
const MERGE_BRANCH = "merge a branch";
const AT_COMMIT = "a tag or a commit";
const THERE = "on a remote ";

/** What every step answers: whether it was done, and what git says of it. */
type GitAnswer = { ok: boolean; message: string; conflict?: boolean; staged?: unknown };
/**
 * Has git do one step for a command (`gitCommandAt`), and tells what came of it in one way for all of them: the open files
 * are read again where it has changed any, then it is said, with several repositories of which, and then the lists are read
 * again. Gives what git answered; undefined where nothing goes on any more, and where `asks` finds a question in the answer
 * only that, for work that still goes on. `changed` says whether files may have changed, `loud` is a notice also where it went well, and `otherwise` is
 * said where git says nothing.
 */
async function doneByGit<T extends GitAnswer>(
	git: { root: string | undefined; isStale: () => boolean },
	step: () => Promise<T>,
	{ changed = (res) => Boolean(res.ok || res.conflict || res.staged), asks = () => false, loud = false, otherwise }: { changed?: (res: T) => boolean; asks?: (res: T) => boolean; loud?: boolean; otherwise?: (ok: boolean) => string } = {},
): Promise<T | undefined> {
	const { changingFiles, projectLeft, refreshGit } = await import("./git");
	const left = projectLeft();
	const res = await changingFiles(git.root, git.isStale, () => step().catch((e) => gitFailed(e) as T), changed);
	if (!res) return;
	if (asks(res)) return git.isStale() ? undefined : res;
	const said = (await saidOf(git))(res.message || (otherwise?.(res.ok) ?? ""));
	if (loud) notify(said, res.ok || res.conflict ? "info" : "error");
	else mentionDone(res.ok, said);
	await refreshGit();
	return left() ? undefined : res;
}
/** For a step that changes no file: a tag is a name. */
const noFile = () => false;

/** A place in the history as git is asked for it, and as people name it. */
export type GitPlace = { ref: string; name: string };

/**
 * The branches of the remotes, as last fetched, that have something for whoever is asked: those there is none of here,
 * and those that have gone on since the one of here. By their whole names, as git is asked for them.
 */
function remoteBranches(info: GitBranchesResult): QuickPickOption<GitPlace>[] {
	// Several may follow the same one. It is there once, beside the one that goes by its name.
	const ofItsName = info.further.filter((each) => each.name.endsWith(`/${each.of}`));
	const further = [...new Map([...info.further, ...ofItsName].map((each) => [each.name, { name: each.name, description: `${each.behind} ${each.behind === 1 ? "commit" : "commits"} that ${each.of} here does not have` }])).values()];
	const only = info.remote.map((branch) => ({ name: `${branch.remote}/${branch.name}`, description: branch.lastSubject }));
	return [...further, ...only].map(({ name, description }, at) => ({ label: name, value: { ref: `refs/remotes/${name}`, name }, icon: "cloud" as const, detail: "as last fetched", description, divide: at === 0 }));
}

/** The tags, the other branches and the last commits, for a question about one place in the history. */
async function gitPlaces(root: string | undefined, withLast: boolean): Promise<QuickPickOption<GitPlace>[]> {
	const [tags, branches, recent] = await Promise.all([backend.gitTags(root).catch(() => []), backend.gitBranches(root).catch(() => null), backend.gitRecentLog(200, root, true).catch(() => [])]);
	return [
		...tags.map((tag) => ({ label: tag.name, value: { ref: `refs/tags/${tag.name}`, name: tag.name }, icon: "tag" as const, description: dayOf(tag.time) })),
		...(branches?.branches ?? []).filter((branch) => !branch.current).map((branch, at) => ({ label: branch.name, value: { ref: `refs/heads/${branch.name}`, name: branch.name }, icon: "git-branch" as const, description: branch.lastSubject, divide: at === 0 && tags.length > 0 })),
		...(branches ? remoteBranches(branches) : []),
		...recent.slice(withLast ? 0 : 1).map((commit, at) => ({ ...commitPlace(commit), divide: at === 0 })),
	];
}

const dayOf = (time: number) => localDay(new Date(time));
const commitPlace = (commit: GitGraphCommit): QuickPickOption<GitPlace> => ({ label: commit.subject, value: { ref: commit.sha, name: commit.shortSha }, icon: "git-commit", description: `${commit.shortSha} · ${dayOf(commit.time)}`, keywords: commit.sha });
/** The commit whose number is typed in such a list, where it is an older one than those listed or on another branch. */
const placeByNumber = (root: string | undefined) => async (typed: string) => (/^[0-9a-f]{4,40}$/i.test(typed) ? [await backend.gitCommitAt(typed, root)].flatMap((commit) => (commit ? [commitPlace(commit)] : [])) : []);

/** A name typed as words is meant with hyphens: git takes no space in it. */
const asRefName = (typed: string) => typed.trim().replace(/\s+/g, "-");

/** The branches beside the one that is checked out, by the name git takes: those of here, then what the remotes have more. */
const otherBranches = (info: GitBranchesResult, icon: "git-branch" | "git-merge"): QuickPickOption<GitPlace>[] => [
	...info.branches.filter((branch) => !branch.current).map((branch) => ({ label: branch.name, value: { ref: branch.name, name: branch.name }, icon, description: branch.lastSubject })),
	// What the one that is checked out follows is pulled. Where it follows none, this is the way to what the remote has of it.
	...remoteBranches({ ...info, further: info.further.filter((each) => each.of !== info.current || !info.branches.find((branch) => branch.current)?.upstream) }),
];

export const gitReviewBranchForRepo = (explicitRepoRoot?: string) => keysWaitForList(() => reviewOneBranch(explicitRepoRoot));

/** Shows in Source control all that a branch brings, against the main one: how a colleague's work is read before it is merged. */
async function reviewOneBranch(explicitRepoRoot?: string) {
	const target = await gitCommandAt("Review Branch", explicitRepoRoot, undefined, true);
	if (!target) return;
	const { isStale } = target;
	const { root } = target;
	const info = await backend.gitBranches(root).catch(() => null);
	if (isStale()) return;
	if (!info) return notify("This folder is not in a Git repository.");
	const others = otherBranches(info, "git-branch").filter(({ label }) => !/^(?:main|master)$/.test(label));
	if (!others.length) return notify("There is no other branch to look at.");
	const place = await quickPick<GitPlace>({ title: `${target.name ? `${target.name} — ` : ""}Review a branch`, placeholder: "Which branch?", items: others });
	if (!place || isStale()) return;
	const own = await backend.gitOwnChanges(root, place.ref).catch((e: any) => String(e?.message ?? e));
	if (isStale()) return;
	if (typeof own === "string") return notify(own, "error");
	if (!own) return notify(`There is no branch ${place.name} here any more.`);
	if (!own.commits) return notify(`${place.name} brings nothing that ${own.base} does not have.`);
	const { reviewBranch } = await import("./panels/Git");
	// Not to the panel's first row: that is one of some repository, and the graph would be that one's. The branch's row gets it.
	showPanel("git", true);
	reviewBranch(root, place.ref);
}

/** Staging all and committing happen in Source control, where what goes in is seen: these are its buttons, for the keyboard. */
export async function gitPanelCommand(step: "commit" | "stage-all" | "unstage-all") {
	const target = await gitCommandAt({ commit: "Commit", "stage-all": "Stage All Changes", "unstage-all": "Unstage All Changes" }[step], undefined, step === "unstage-all" ? STAGED_FILES : undefined);
	if (!target) return;
	showWorkspacePanel("git");
	await (await import("./panels/Git")).askOfPanel(step, target.root, target.isStale);
}

/** Why a command stops, before the name of the folder that was taken out of the project meanwhile. */
const NOTHING_DONE = "Nothing was done";
/**
 * What every command of git's begins with, once: which repository it is for, and `isStale`, which says after each question
 * whether the command stops there: the project was left, or the repository was taken out of it, which is said (`workIn`).
 * `not` begins what is said then. `left` is for what git has done by then: only in another project nothing is said of it.
 */
async function gitCommandAt(label: string, explicitRepoRoot?: string, concern?: GitConcern, allowReadOnly = false, not = NOTHING_DONE) {
	const { projectLeft, workIn } = await import("./git");
	const left = projectLeft();
	const target = await resolveGitCommandRepo(label, explicitRepoRoot, allowReadOnly, concern);
	if (!target || left()) return null;
	const isStale = workIn(target.root, not);
	return isStale() ? null : { ...target, title: (text: string) => `${target.name ? `${target.name} — ` : ""}${text}`, isStale, left };
}

/** With several repositories open it is said of which: "Nothing to pull" for one was read as said of another. */
async function saidOf({ root }: { root?: string }): Promise<(message: string) => string> {
	const { openRepos, repoAt } = await import("./git");
	const name = openRepos().length > 1 ? repoAt(root)?.name : undefined;
	return (message) => (name ? `${name}: ${message}` : message);
}

/**
 * Whether git may change the files of a folder that is marked read-only: to what others have made, never to anything of
 * one's own (ADR 0117). It is asked each time. True without a question where the folder is not locked.
 */
async function mayChangeLocked(target: { root?: string; name?: string }, what: string, yes: string): Promise<"open" | "locked" | null> {
	if (!(await isGitRepoReadOnlyNow(target.root))) return "open";
	const name = target.name ?? (target.root ? baseName(target.root) : "This folder");
	return (await choose(`“${name}” is marked read-only. ${what}? The folder stays locked, and nothing of yours is written to it.`, [yes])) === yes ? "locked" : null;
}

const gitFailed = (e: any) => ({ ok: false, message: String(e?.message ?? e) });

export const gitCreateTagForRepo = (explicitRepoRoot?: string, at?: GitPlace) => keysWaitForList(() => createTag(explicitRepoRoot, at));

/** Names a commit, the last one unless another is given. With a remote, the notice offers to send the tag: a push of the branch leaves it here. */
async function createTag(explicitRepoRoot?: string, at?: GitPlace) {
	const git = await gitCommandAt("Create Tag", explicitRepoRoot);
	if (!git) return;
	const typed = await ask(at ? `Name of the new tag at ${at.name}` : "Name of the new tag, at the last commit", "");
	if (!typed?.trim() || git.isStale()) return;
	const tag = asRefName(typed);
	// As in VS Code: with words the tag says who made it, when and why; without, it is only a name for the commit.
	const message = await ask(`What does ${tag} stand for? Its message; it may be left empty.`, "");
	if (message === null || git.isStale()) return;
	const res = await backend.gitCreateTag(tag, at?.ref, git.root, message.trim()).catch(gitFailed);
	if (git.left()) return;
	const of = await saidOf(git);
	if (!res.ok) return notify(of(res.message), "error");
	const remotes = await backend.gitRemotes(git.root).catch(() => []);
	if (git.left()) return;
	notify(of(res.message), "info", remotes.length ? { label: "Push tag", run: () => void gitPushTagForRepo(git.root, tag) } : undefined);
	await (await import("./git")).refreshGit();
}

async function pickTag(git: { root: string; title: (text: string) => string; isStale: () => boolean }, what: string): Promise<string | null | undefined> {
	const tags = await backend.gitTags(git.root).catch(() => []);
	if (git.isStale()) return;
	if (!tags.length) return void notify("There is no tag here yet.");
	return quickPick<string>({ title: git.title(what), placeholder: "Which tag?", items: tags.map((tag) => ({ label: tag.name, value: tag.name, icon: "tag" as const, description: localDay(new Date(tag.time)) })) });
}

export async function gitDeleteTagForRepo(explicitRepoRoot?: string) {
	const git = await gitCommandAt("Delete Tag", explicitRepoRoot);
	if (!git) return;
	const tag = await pickTag(git, "Delete a tag");
	if (!tag || git.isStale()) return;
	const DELETE = "Delete tag";
	if ((await choose(`Delete the tag ${tag}? Its commit stays. A remote that has the tag keeps it.`, [DELETE], { danger: DELETE })) !== DELETE || git.isStale()) return;
	await doneByGit(git, () => backend.gitDeleteTag(tag, git.root), { changed: noFile, loud: true });
}

export async function gitPushTagForRepo(explicitRepoRoot?: string, named?: string) {
	const git = await gitCommandAt("Push Tag", explicitRepoRoot);
	if (!git) return;
	const tag = named ?? (await pickTag(git, "Push a tag"));
	if (!tag || git.isStale()) return;
	if (await isGitRepoReadOnlyNow(git.root)) return notify("Cannot push in a read-only workspace folder.", "error");
	let remote: string | undefined;
	for (;;) {
		const res: GitRemoteResult | undefined = await doneByGit(git, () => backend.gitPushTag(tag, remote, git.root), { changed: noFile, asks: (res) => res.stop === "choose" && !remote, loud: true });
		if (res?.stop !== "choose" || remote) return;
		const to = await quickPick<string>({ title: `Push the tag ${tag} to`, placeholder: "Choose a remote…", items: (res.remotes ?? []).map((name) => ({ label: name, value: name, icon: "repo" as const })) });
		if (!to || git.isStale()) return;
		remote = to;
	}
}

/**
 * Brings one commit of another branch over to the one that is checked out: a bug mended in a maintenance branch goes
 * to the next release this way. Only commits whose change is not here yet are offered.
 */
export async function gitCherryPickForRepo(explicitRepoRoot?: string) {
	const git = await gitCommandAt("Cherry-Pick", explicitRepoRoot);
	if (!git) return;
	const info = await backend.gitBranches(git.root).catch(() => null);
	if (git.isStale()) return;
	if (!info) return notify("This folder is not in a Git repository.");
	const here = info.current || "this commit";
	const others = otherBranches(info, "git-branch");
	if (!others.length) return notify("There is no other branch to bring a commit over from.");
	const place = others.length === 1 ? others[0]!.value : await quickPick<GitPlace>({ title: git.title(`Bring a commit over to ${here}`), placeholder: "From which branch?", items: others });
	if (!place || git.isStale()) return;
	const from = place.name;
	const commits = await backend.gitCommitsToPick(place.ref, git.root).catch((e: any) => void notify(`The commits of ${from} are not listed: ${String(e?.message ?? e)}`, "error"));
	if (!commits || git.isStale()) return;
	if (!commits.length) return notify(`${here} has every commit of ${from}.`);
	const sha = await quickPick<string>({
		title: git.title(`Bring a commit of ${from} over to ${here}`),
		placeholder: "Which commit?",
		items: commits.map((commit) => ({ label: commit.subject, value: commit.sha, icon: "git-commit" as const, description: `${commit.shortSha} · ${localDay(new Date(commit.time))} · ${commit.author}${commit.brought ? " · brought over before" : ""}` })),
	});
	if (!sha || git.isStale()) return;
	if (!(await confirmDirtyFilesForGitAction("bringing a commit over", git.root, git.isStale)) || git.isStale()) return;
	const res = await doneByGit(git, () => backend.gitCherryPick(sha, git.root), { loud: true });
	if (res?.conflict) {
		showWorkspacePanel("git");
		await (await import("./git")).openFirstConflict(git.root);
	}
}

/** Takes back what a commit did, one that is chosen unless it is given. The change is staged with its message in the box: nothing is committed before it was looked at. */
export async function gitRevertForRepo(explicitRepoRoot?: string, commit?: string) {
	const git = await gitCommandAt("Revert Commit", explicitRepoRoot);
	if (!git) return;
	let sha = commit;
	if (!sha) {
		const recent = await backend.gitRecentLog(50, git.root, true).catch(() => []);
		if (git.isStale()) return;
		if (!recent.length) return notify("There is no commit here yet to revert.");
		const picked = await quickPick<string>({
			title: git.title("Revert a commit"),
			placeholder: "Which commit?",
			items: recent.map((each) => ({ label: each.subject, value: each.sha, icon: "git-commit" as const, description: `${each.shortSha} · ${localDay(new Date(each.time))} · ${each.author}` })),
		});
		if (!picked || git.isStale()) return;
		sha = picked;
	}
	if (!(await confirmDirtyFilesForGitAction("reverting a commit", git.root, git.isStale)) || git.isStale()) return;
	const res = await doneByGit(git, () => backend.gitRevert(sha!, git.root), { loud: true });
	if (res?.ok || res?.conflict) showWorkspacePanel("git");
	if (res?.conflict) await (await import("./git")).openFirstConflict(git.root);
}

/** Makes a branch at a tag, a branch or a commit that is chosen: the maintenance branch of a release begins at its tag. */
export async function gitCreateBranchFromForRepo(explicitRepoRoot?: string) {
	const git = await gitCommandAt("Create Branch From", explicitRepoRoot);
	if (!git) return;
	const items = await gitPlaces(git.root, true);
	if (git.isStale()) return;
	if (!items.length) return notify("There is no commit here yet to begin a branch at.");
	const from = await quickPick<GitPlace>({ title: git.title("Create a branch from"), placeholder: "Which tag, branch or commit?", items, find: placeByNumber(git.root) });
	if (from && !git.isStale()) await gitCreateBranchForRepo(git.root, from);
}

/**
 * Asks, before another place is gone to, what becomes of commits that were made on no branch: git names them nowhere
 * once the folder has left them. True when it may be gone on: they were on a branch, are now, or are to be left.
 */
async function leavesCommitsAlone(root: string | undefined, known?: GitBranchesResult, locked = false): Promise<boolean> {
	const alone = (known ?? (await backend.gitBranches(root).catch(() => null)))?.alone;
	if (!alone) return true;
	const [MAKE, LEAVE] = ["Create branch…", alone === 1 ? "Leave it" : "Leave them"];
	const answer = await choose(`${alone === 1 ? "One commit made here is" : `${alone} commits made here are`} on no branch. Once you leave ${alone === 1 ? "it, it is" : "them, they are"} listed nowhere.`, locked ? [LEAVE] : [MAKE, LEAVE], { danger: LEAVE });
	return answer === MAKE ? gitCreateBranchForRepo(root) : answer === LEAVE;
}

/** Checks out a tag or a commit by itself, on no branch: to look at what was delivered, or to try something against it. `typed` is what its list looks for when it opens. */
export const gitCheckoutAtForRepo = (explicitRepoRoot?: string, place?: GitPlace, typed = "") =>
	place ? checkoutAt(explicitRepoRoot, place) : keysWaitForList(() => checkoutAt(explicitRepoRoot, undefined, typed));

async function checkoutAt(explicitRepoRoot?: string, place?: GitPlace, typed = "") {
	const git = await gitCommandAt("Switch to a Commit", explicitRepoRoot, undefined, true);
	if (!git) return;
	const items = place ? [] : await gitPlaces(git.root, false);
	if (git.isStale()) return;
	if (!place && !items.length) return notify("There is no other commit here to switch to.");
	const at = place ?? (await quickPick<GitPlace>({ title: git.title("Switch to a tag or commit"), placeholder: "Which tag, branch or commit?", items, value: typed, find: placeByNumber(git.root) }));
	if (!at || git.isStale()) return;
	const may = await mayChangeLocked(git, `Switch it to ${at.name}`, "Switch");
	if (!may || git.isStale() || !(await leavesCommitsAlone(git.root, undefined, may === "locked")) || git.isStale()) return;
	if (!(await confirmDirtyFilesForGitAction(`switching to ${at.name}`, git.root, git.isStale)) || git.isStale()) return;
	await doneByGit(git, () => backend.gitCheckoutAt(at.ref, git.root, may === "locked"));
}

export const gitCreateBranchForRepo = (explicitRepoRoot?: string, at?: GitPlace, name = ""): Promise<boolean> => keysWaitForList(() => createBranch(explicitRepoRoot, at, name));

/**
 * Makes a branch where the folder stands, or at another place, for a name that is typed, and switches to it. What is not
 * committed comes along, as with git itself. True when it is there. `name` is the one that the box begins with.
 */
async function createBranch(explicitRepoRoot?: string, at?: GitPlace, name = ""): Promise<boolean> {
	const target = await gitCommandAt("Create Branch", explicitRepoRoot);
	if (!target) return false;
	const { isStale } = target;
	// Where the folder stands, a new branch takes along what is on none, and no file changes.
	const from = at && at.ref !== (await backend.gitHeadSha(target.root).catch(() => null)) ? at : undefined;
	if (isStale()) return false;
	if (from && (!(await leavesCommitsAlone(target.root)) || isStale())) return false;
	const typed = await ask(from ? `Name of the new branch, from ${from.name}` : "Name of the new branch", asRefName(name) || (ticketAtHand() && !from ? `${ticketAtHand()}-` : ""));
	if (!typed?.trim() || isStale()) return false;
	// The files change with it, as with a switch.
	if (from && (!(await confirmDirtyFilesForGitAction(`switching to "${asRefName(typed)}"`, target.root, isStale)) || isStale())) return false;
	return Boolean((await doneByGit(target, () => backend.gitCreateBranch(asRefName(typed), target.root, from?.ref)))?.ok);
}

export const gitMergeBranchForRepo = (explicitRepoRoot?: string) => keysWaitForList(() => mergeBranch(explicitRepoRoot));

/** Merges a branch that is chosen into the one that is checked out. Files both sides changed are left to settle, and the first of them opens. */
async function mergeBranch(explicitRepoRoot?: string) {
	const target = await gitCommandAt("Merge Branch", explicitRepoRoot);
	if (!target) return;
	const { isStale } = target;
	const info = await backend.gitBranches(target.root).catch(() => null);
	if (isStale()) return;
	if (!info) return notify("This folder is not in a Git repository.");
	const others = otherBranches(info, "git-merge");
	if (!others.length) return notify("There is no other branch to merge.");
	const place = await quickPick<GitPlace>({
		title: `${target.name ? `${target.name} — ` : ""}Merge into ${info.current || "this commit"}`,
		placeholder: "Which branch?",
		items: others,
	});
	if (!place || isStale()) return;
	const picked = place.name;
	if (!(await confirmDirtyFilesForGitAction(`merging "${picked}"`, target.root, isStale)) || isStale()) return;
	const merge = (how?: GitMergeHow) => doneByGit(target, () => backend.gitMerge(place.ref, target.root, how), { asks: (res) => Boolean(res.forward), loud: true });
	let res = await merge();
	if (res?.forward) {
		const here = info.current || "this commit";
		const COMMIT = "With a merge commit";
		const FORWARD = `Move ${here} on to it`;
		// Taking in what is new on main is no event of its own. A finished branch is one.
		const answer = await choose(`${here} has nothing that ${picked} does not have. Merge it with a commit of its own, which shows that it was a branch, or just move ${here} on?`, /(?:^|\/)(?:main|master)$/.test(picked) ? [FORWARD, COMMIT] : [COMMIT, FORWARD]);
		if (!answer) return;
		res = await merge(answer === COMMIT ? "commit" : "forward");
	}
	if (res?.staged || res?.conflict) showWorkspacePanel("git");
	if (res?.conflict) await (await import("./git")).openFirstConflict(target.root);
}

/**
 * Lists the files that changed since a tag, a branch or a commit, with the tickets their commits name, in a table that
 * is saved where the user says (ADR 0087).
 */
export async function gitFilesSinceCommand(explicitRepoRoot?: string, place?: GitPlace) {
	const [{ repoStatusFor }, { filesCsv, filesWithTickets, ticketsNamed }, { createFileWithText, docs }] = await Promise.all([import("./git"), import("../shared/filesSince"), import("./project")]);
	const target = await gitCommandAt("List the Files Changed", explicitRepoRoot, undefined, true, "The files are not listed");
	if (!target) return;
	const { isStale } = target;
	// The last commit itself has nothing after it.
	const items = place ? [] : await gitPlaces(target.root, false);
	if (isStale()) return;
	if (!place && !items.length) return notify("There is no commit here yet to compare with.");
	const picked = place ?? (await quickPick<GitPlace>({ title: `${target.name ? `${target.name} — ` : ""}Files changed since`, placeholder: "Which tag, branch or commit?", items, find: placeByNumber(target.root) }));
	if (!picked || isStale()) return;
	const since = await backend.gitFilesSince(picked.ref, target.root).catch((e: any) => void notify(`The files are not listed: ${String(e?.message ?? e)}`, "error"));
	if (!since || isStale()) return;
	if (!since.files.length) return notify(`No file has changed since ${picked.name}.`);
	const known = docs().flatMap((doc) => (doc.ticket ? [doc.ticket] : []));
	let files = filesWithTickets(since, known);
	const ends = files.filter((file) => file.endsOnly).length;
	if (ends) {
		const OUT = "Leave out";
		const MARK = "Keep and mark";
		const what = ends === files.length ? "All of them differ" : ends === 1 ? "One of them differs" : `${ends} of them differ`;
		const answer = await choose(`${files.length} ${files.length === 1 ? "file has" : "files have"} changed since ${picked.name}. ${what} only in line ends or blanks at line ends.`, [OUT, MARK]);
		if (!answer || isStale()) return;
		if (answer === OUT) files = files.filter((file) => !file.endsOnly);
		if (!files.length) return;
	}
	let where = `changed-since-${picked.name.replace(/[^\w.-]+/g, "-")}.csv`;
	let folder = target.root;
	let path: string;
	for (;;) {
		const to = await browsePath({ title: "Save the list of files", mode: "save", dir: folder, name: where, endings: [".csv", ".tsv"], within: foldersToBrowse(), existing: "refuse", problem: (at) => (isPathReadOnly(at) ? READ_ONLY_HERE : "") });
		if (!to || isStale()) return;
		path = canonical(to.path);
		[folder, where] = [dirName(path), baseName(path)];
		try {
			if (await createFileWithText(path, filesCsv(files))) break;
			if (isStale()) return;
			notify(`${where} was not written: its folder is read-only.`, "error");
		} catch (e: any) {
			if (isStale()) return;
			notify(`${where} was not written: ${String(e?.message ?? e)}`, "error");
		}
	}
	setState((s) => {
		s.treeVersion += 1;
	});
	await openFile(path, { keep: true });
	if (target.left()) return;
	const listed = new Set(files.map((file) => file.path));
	const commits = since.commits.filter((commit) => commit.files.some((file) => file.inWorkspace !== false && listed.has(file.path)));
	const unnamed = commits.filter((commit) => !ticketsNamed(commit.subject, known).length).length;
	const open = repoStatusFor(target.root)?.files.filter((file) => canonical(file.path) !== path).length ?? 0;
	notify(
		[
			`${files.length} ${files.length === 1 ? "file" : "files"} changed since ${picked.name}, in ${commits.length} ${commits.length === 1 ? "commit" : "commits"}.`,
			unnamed ? `${unnamed} ${unnamed === 1 ? "commit names" : "commits name"} no ticket: the Note column says which.` : "",
			since.notHere ? `${picked.name} has ${since.notHere} ${since.notHere === 1 ? "commit" : "commits"} that ${since.notHere === 1 ? "is" : "are"} not here: what they changed is not in the list.` : "",
			open ? "Changes that are not committed yet are not in it." : "",
		]
			.filter(Boolean)
			.join(" "),
	);
}

export async function gitAbortMergeForRepo(explicitRepoRoot?: string) {
	const target = await gitCommandAt("Abort Merge", explicitRepoRoot);
	if (!target) return;
	const { isStale } = target;
	const { repoStatusFor } = await import("./git");
	const status = repoStatusFor(target.root);
	const what = status?.step ?? "merge";
	const rest = status?.toCome ? ` ${status.toCome === 1 ? "The commit" : `The ${status.toCome} commits`} still to come ${status.toCome === 1 ? "is" : "are"} left out, and those before stay.` : "";
	const goes = status?.between ? "" : " What was settled or changed in its files since is lost, and they are as they were before it. Changes in other files stay.";
	const ABORT = `Give up the ${what}`;
	if ((await choose(`Give up the ${what} that is under way?${goes}${rest}`, [ABORT], { danger: ABORT })) !== ABORT || isStale()) return;
	await doneByGit(target, () => backend.gitMergeAbort(target.root), { loud: true });
}

async function stagePartCommand(unstage: boolean) {
	const at = activeEditor()?.getSelection();
	const { stageSelection } = await import("./git");
	// Up to the start of a line is without that line.
	await stageSelection(unstage, at ? { first: at.startLineNumber, last: !at.isEmpty() && at.endColumn === 1 ? at.endLineNumber - 1 : at.endLineNumber, empty: at.isEmpty() } : null);
}

/** The change that was gone to last, and the line one came to by that: a table has no row for the line below its last. */
let wentToChange: { path: string; start: number; came: number } | null = null;

async function goToChangeCommand(back = false) {
	const step = changeStep();
	if (step) return step(back);
	const path = activePath();
	const model = path ? documents.get(path)?.model : undefined;
	if (!path || !model || model.isDisposed() || isUntitled(path)) return notify("There is no comparison and no file of git's in front.");
	const { lineChanges } = await import("../shared/lineDiff");
	const { conflictFrom } = await import("../shared/conflicts");
	const base = await backend.gitBase(path, "index").catch(() => null);
	if (activePath() !== path || model.isDisposed()) return;
	if (base === null) return notify("git has nothing of this file yet: all of it is new.");
	const starts = lineChanges(base.split(/\r?\n/), model.getLinesContent()).map((change) => ({ start: Math.max(change.line, 1) }));
	// A table and a document that is only read do not move the editor's cursor: they say themselves where they are.
	const lineNow = () => placesShown().find((each) => each.group === state.activeGroup && canonical(each.path) === canonical(path))?.place.line ?? snapshot(state).cursor.line;
	const line = lineNow();
	const to = conflictFrom(starts, wentToChange?.path === path && wentToChange.came === line ? wentToChange.start : line, back);
	if (!to) return notify("Nothing in this file differs from what git has.");
	const reveal = { line: to.start, column: 1 };
	if (!revealInFront(path, reveal)) await openFile(path, { reveal });
	await new Promise((next) => setTimeout(next));
	wentToChange = { path, start: to.start, came: lineNow() };
}

async function goToConflictCommand(back = false) {
	const editor = activeEditor();
	const { goToConflict } = await import("./editor/conflictMarks");
	if (!editor || !goToConflict(editor, back)) notify("There is no conflict in this file.");
}

async function acceptAllCommand(side: Side) {
	const path = activePath();
	const { hasConflictMarks } = await import("../shared/gitStatus");
	const model = path ? documents.get(path)?.model : undefined;
	if (!path || !model || model.isDisposed() || !hasConflictMarks(model.getValue())) return notify("There is no conflict in this file.");
	await (await import("./git")).takeEverywhere(path, side);
}

/**
 * What the box for a stash's message begins with: the ticket that is offered for a commit of the changes that go into it.
 * The tickets are the project's, so in another repository there is none.
 */
const ticketOfChanges = async (repoRoot: string | undefined, goes: (file: GitFile) => boolean, more = "") => {
	const { repoAt, repoStatusFor } = await import("./git");
	if (repoAt(repoRoot) !== repoAt()) return "";
	const status = repoStatusFor(repoRoot);
	const [first] = (await import("./ticketInWork")).ticketsAtWork(status && { ...status, files: status.files.filter(goes) });
	return first ? `${first.key}: ${more}` : "";
};

/** Stashes chosen files, those git does not follow yet among them. */
export async function gitStashFiles(paths: string[], repoRoot?: string) {
	const isStale = (await import("./git")).workIn(repoRoot, NOTHING_DONE);
	const said = paths.length === 1 ? baseName(paths[0]!) : `${paths.length} files`;
	const chosen = new Set(paths.map((path) => canonical(path)));
	const msg = await ask(`Stash ${said}. What is it? (optional)`, await ticketOfChanges(repoRoot, (file) => chosen.has(canonical(file.path))));
	if (msg === null || isStale()) return;
	if (!(await confirmDirtyFilesForGitAction("stashing", repoRoot, isStale, paths)) || isStale()) return;
	await doneByGit({ root: repoRoot, isStale }, () => backend.gitStash("push", stashMessage(msg), repoRoot, { paths, untracked: true }));
}

/** What a stash is called, when something was said: a ticket's key that was left standing as it was put there is that alone. */
const stashMessage = (said: string) => said.trim().replace(/:$/, "") || undefined;

/** The list opens once git has named the branches: the letters of one that are typed before are for the list (ADR 0130). */
export const gitSwitchBranchForRepo = (explicitRepoRoot?: string) => keysWaitForList(() => switchBranch(explicitRepoRoot));

async function switchBranch(explicitRepoRoot?: string) {
	const target = await gitCommandAt("Switch Branch", explicitRepoRoot, undefined, true);
	if (!target) return;
	const { isStale } = target;
	const lockedNow = await isGitRepoReadOnlyNow(target.root);
	const [info, tags] = await Promise.all([backend.gitBranches(target.root).catch(() => null), backend.gitTags(target.root).catch(() => [])]);
	if (isStale()) return;
	if (!info) return notify("This folder is not in a Git repository.");
	const prefix = target.name ? `${target.name} — ` : "";
	const elsewhere = info.remote;
	/** A commit's number, or a tag's name as far as it is typed: a new branch is seldom to be called like a tag. */
	const isElsewhere = (words: string) => /^[0-9a-f]{7,40}$/i.test(words) || tags.some(({ name }) => name.toLowerCase().startsWith(words.toLowerCase()));
	// What was typed for the line that leads on: a commit's number, or the name that no branch has.
	let typed = "";
	const further = (words: string) => void (typed = words);
	const answer = await quickPick<string>({
		title: `${prefix}Switch Git branch (current: ${info.current || "detached"})`,
		placeholder: "Which branch?",
		items: [
			...info.branches.map((b) => ({
				label: b.name,
				value: b.name,
				checked: b.current,
				icon: "git-branch" as const,
				detail: b.upstream ? `tracks ${b.upstream}` : undefined,
				description: b.lastSubject,
			})),
			// Only on a remote, as last fetched. Going to one makes it here.
			...elsewhere.map((b, at) => ({
				label: `${b.remote}/${b.name}`,
				value: `${THERE}${at}`,
				icon: "cloud" as const,
				divide: at === 0,
				detail: "not here yet",
				description: b.lastSubject,
			})),
			// A branch's name has no space in it, so none of these can be one.
			...(lockedNow ? [] : [{ label: "Create new branch…", value: NEW_BRANCH, icon: "add" as const, divide: true, detail: "From where the folder stands now", further }]),
			{ label: "Switch to a tag or commit…", value: AT_COMMIT, icon: "git-commit" as const, detail: "On no branch", divide: lockedNow, further, meant: isElsewhere },
			...(!lockedNow && otherBranches(info, "git-merge").length ? [{ label: `Merge a branch into ${info.current || "this commit"}…`, value: MERGE_BRANCH, icon: "git-merge" as const }] : []),
		],
	});
	if (!answer || isStale()) return;
	if (answer === NEW_BRANCH) return gitCreateBranchForRepo(target.root, undefined, typed);
	if (answer === MERGE_BRANCH) return gitMergeBranchForRepo(target.root);
	if (answer === AT_COMMIT) return gitCheckoutAtForRepo(target.root, undefined, typed);
	const there = answer.startsWith(THERE) ? elsewhere[Number(answer.slice(THERE.length))] : undefined;
	const picked = there?.name ?? answer;
	// A new repository is on a branch that has no commit: the one of that name on the remote can still be gone to.
	if (!there && picked === info.current) return notify(`Already on branch ${picked}.`);
	// Before anything is saved for it: who does not want the locked folder switched has nothing to save either.
	const may = isStale() ? null : await mayChangeLocked(target, `Switch it to ${picked}`, "Switch");
	if (!may || isStale() || !(await leavesCommitsAlone(target.root, info, may === "locked")) || isStale()) return;
	if (!(await confirmDirtyFilesForGitAction(`switching to branch "${picked}"`, target.root, isStale))) return;
	if (isStale()) return;
	await doneByGit(target, () => backend.gitCheckout(picked, target.root, there?.remote, may === "locked"), { otherwise: (ok) => (ok ? `Switched to branch ${picked}.` : `Could not switch to branch ${picked}.`) });
}

async function gitSwitchBranchCommand() {
	await gitSwitchBranchForRepo();
}

/**
 * Fetches, pulls or pushes, and asks where git stops at something only the user can say: whether to publish the
 * branch and to which remote, whether to merge two sides that both went on, whether to pull before pushing.
 */
export async function gitRemoteForRepo(step: RemoteStep, explicitRepoRoot?: string, options: RemoteOptions = {}): Promise<void> {
	const { remoteStep } = await import("./git");
	const target = await gitCommandAt({ fetch: "Fetch", pull: "Pull", push: "Push" }[step], explicitRepoRoot, undefined, step !== "push");
	if (!target) return;
	const { isStale } = target;
	if (step === "pull") {
		const may = await mayChangeLocked(target, "Pull what is new from its remote", "Pull");
		if (!may || isStale()) return;
		if (may === "locked") options = { ...options, locked: true };
	}
	if (step === "pull" && !(await confirmDirtyFilesForGitAction("pulling", target.root, isStale))) return;
	if (isStale()) return;
	if (step === "push" && (await isGitRepoReadOnlyNow(target.root))) return notify("Cannot push in a read-only workspace folder.", "error");
	const of = await saidOf(target);
	if (isStale()) return;
	for (;;) {
		const res = await remoteStep(step, target.root, options, isStale);
		if (!res || (res.stop && isStale())) return;
		if (res.stop === "publish") {
			if ((await choose(`${of(res.message)} ${res.there ? "Push to it, and follow it from now on" : "Push it as a new branch"}?`, ["Publish branch"])) !== "Publish branch") return;
			options = { ...options, publish: true, ...(res.there ? { remote: res.there } : {}) };
		} else if (res.stop === "choose") {
			const remote = await quickPick<string>({ title: "Publish the branch to", placeholder: "Choose a remote…", items: (res.remotes ?? []).map((name) => ({ label: name, value: name, icon: "repo" as const })) });
			if (!remote) return;
			options = { ...options, remote };
		} else if (res.stop === "diverged") {
			if ((await choose(`${of(res.message)} Merge the two?`, ["Merge"])) !== "Merge") return;
			options = { ...options, merge: true };
		} else if (res.stop === "behind") {
			if ((await choose(`${of(res.message)} Pull them first?`, ["Pull"])) !== "Pull" || isStale()) return;
			return gitRemoteForRepo("pull", target.root);
		} else {
			return res.idle || res.unseen ? notify(of(res.message)) : mentionDone(res.ok, of(res.message));
		}
	}
}

/** Changing or undoing the last commit happens in Source control, where its message and what is staged are seen. */
export async function gitLastCommitCommand(step: "amend" | "undo") {
	const target = await gitCommandAt(step === "amend" ? "Amend the last commit" : "Undo the last commit");
	if (!target) return;
	showWorkspacePanel("git");
	const { startAmend, undoLastCommit } = await import("./panels/Git");
	await (step === "amend" ? startAmend(target.root) : undoLastCommit(target.root));
}

export const gitStashForRepo = (explicitRepoRoot?: string) => keysWaitForList(() => stashOrBringBack(explicitRepoRoot));

async function stashOrBringBack(explicitRepoRoot?: string) {
	const target = await gitCommandAt("Git Stash", explicitRepoRoot, STASHES_OR_CHANGES, true);
	if (!target) return;
	const { isStale } = target;
	const targetReadOnly = Boolean(target.readOnly || (await isGitRepoReadOnlyNow(target.root)));
	if (isStale()) return;
	const listed = await backend.gitStash("list", undefined, target.root).catch(() => null);
	if (isStale()) return;
	if (!listed || !listed.ok) {
		return notify(listed?.message || "This folder is not in a Git repository.", "error");
	}
	const entries = listed.entries ?? [];
	const prefix = target.name ? `${target.name} — ` : "";
	const { repoStatusFor } = await import("./git");
	const files = repoStatusFor(target.root)?.files ?? [];
	const fresh = files.filter((f) => f.unstaged === "untracked" && !f.repository);
	const known = files.length - fresh.length;
	const unsaved = target.root ? unsavedIn(target.root) : [];
	const count = (n: number, what: string) => `${n} ${what} ${n === 1 ? "file" : "files"}`;
	const action = await quickPick<"push" | "push-all" | "pop" | "list">({
		title: `${prefix}Git stash`,
		placeholder: "Choose a stash action…",
		items: [
			...(!targetReadOnly
				? [
						// With nothing changed and something stashed there is one thing to do here: to bring it back.
						...(known || unsaved.length || !(fresh.length || entries.length)
							? [{
									label: "Stash changes…",
									value: "push" as const,
									detail: fresh.length ? `${count(known, "changed")}. ${fresh.length === 1 ? `${baseName(fresh[0]!.path)}, which is new, stays` : `${count(fresh.length, "new")} stay`}` : known ? count(known, "changed") : unsaved.length ? `Not saved yet: ${unsaved.length === 1 ? baseName(unsaved[0]!) : count(unsaved.length, "changed")}` : "Nothing has changed",
									icon: "layers" as const,
								}]
							: []),
						...(fresh.length
							? [{
									label: "Stash changes and new files…",
									value: "push-all" as const,
									detail: known ? `${count(known, "changed")}, ${fresh.length} new` : count(fresh.length, "new"),
									icon: "layers" as const,
								}]
							: []),
						...(entries[0]
							? [{ label: "Bring back the latest stash", value: "pop" as const, detail: stashName(entries[0].message), keywords: "pop unstash", icon: "discard" as const }]
							: []),
					]
				: []),
			...(entries.length
				? [{ label: `All stashes (${entries.length})…`, value: "list" as const, detail: targetReadOnly ? "Copy what one says" : "Bring one back, or drop it", keywords: "pop apply unstash", icon: "list-flat" as const }]
				: []),
		],
		empty: "No matching action.",
	});
	if (!action || isStale()) return;
	if (action === "push" || action === "push-all") {
		const defaultMsg = await ticketOfChanges(target.root, (file) => action === "push-all" || file.unstaged !== "untracked", "WIP");
		const msg = await ask("What is it? (optional)", defaultMsg);
		if (msg === null || isStale()) return;
		if (await isGitRepoReadOnlyNow(target.root)) return notify("Cannot stash changes in a read-only workspace folder.", "error");
		if (isStale()) return;
		if (!(await confirmDirtyFilesForGitAction("stashing changes", target.root, isStale))) return;
		if (isStale()) return;
		if (await isGitRepoReadOnlyNow(target.root)) return notify("Cannot stash changes in a read-only workspace folder.", "error");
		return void (await doneByGit(target, () => backend.gitStash("push", stashMessage(msg), target.root, { untracked: action === "push-all" }), { otherwise: (ok) => (ok ? "Stashed working changes." : "Could not stash changes.") }));
	}
	if (action === "pop") return gitStashStep("pop", entries[0]!, target.root);
	if (!entries.length) {
		notify("No local Git stashes exist.");
		return;
	}
	const pickedRef = await quickPick<string>({
		title: `${prefix}Stashes (${entries.length})`,
		placeholder: "Select a stash entry to apply, pop, drop, or copy…",
		items: entries.map((e) => ({
			label: stashName(e.message),
			value: e.ref,
			description: e.ref,
			icon: "layers",
		})),
	});
	if (!pickedRef || isStale()) return;
	const roForFollowup = targetReadOnly || (await isGitRepoReadOnlyNow(target.root));
	if (isStale()) return;
	const entry = entries.find((e) => e.ref === pickedRef);
	if (entry) await gitStashChoose(entry, target.root, roForFollowup, { prefix });
}

type StashEntry = NonNullable<GitStashResult["entries"]>[number];

/** Asks what to do with one stash, and does it: from the list of them, and from its row in Source control, there in a menu at the row. */
export async function gitStashChoose(entry: StashEntry, repoRoot: string | undefined, readOnly: boolean, { prefix = "", at }: { prefix?: string; at?: { x: number; y: number } } = {}): Promise<void> {
	const isStale = (await import("./git")).workIn(repoRoot, NOTHING_DONE);
	const { ref } = entry;
	const summary = `${ref}: ${entry.message}`;
	const inMenu = () => [...(readOnly ? [] : [{ label: "Apply", value: "apply" }, { label: "Pop", value: "pop" }, { label: "Drop…", value: "drop" }, "separator" as const]), { label: "Copy stash summary", value: "copy" }];
	const step = at ? ((await (await import("./panels/RowMenu")).chooseFromMenu(stashName(entry.message), inMenu(), at)) as "apply" | "pop" | "drop" | "copy" | null) : await quickPick<"apply" | "pop" | "drop" | "copy">({
		title: `${prefix}${stashName(entry.message)}`,
		placeholder: `What to do with this stash (${ref})`,
		items: [
			...(!readOnly
				? [
						{
							label: "Apply",
							value: "apply" as const,
							detail: "Restore this stash into the working tree and keep it in the stash list",
							icon: "layers" as const,
						},
						{
							label: "Pop",
							value: "pop" as const,
							detail: "Restore this stash into the working tree and drop it if clean",
							icon: "discard" as const,
						},
						{
							label: "Drop…",
							value: "drop" as const,
							detail: "Throw this stash away without bringing it back",
							icon: "trash" as const,
						},
					]
				: []),
			{
				label: "Copy stash summary",
				value: "copy" as const,
				detail: readOnly ? `${summary} (read-only folder — apply/pop disabled)` : summary,
				icon: "copy" as const,
			},
		],
	});
	if (!step || isStale()) return;
	if (step === "copy") return void (await copyText(summary, `Copied ${ref}.`));
	await gitStashStep(step, entry, repoRoot);
}

/** Puts one stash back in the files, or throws it away after a question. */
async function gitStashStep(step: "apply" | "pop" | "drop", { ref, message, id }: StashEntry, repoRoot: string | undefined): Promise<void> {
	const { projectLeft, refreshGit, workIn } = await import("./git");
	const left = projectLeft();
	const isStale = workIn(repoRoot, NOTHING_DONE);
	// By its commit as well as its place: the list moves on when something is stashed in a terminal meanwhile.
	const change = (what: "apply" | "pop" | "drop" | "store", said: string) => backend.gitStash(what, said, repoRoot, { id }).catch(gitFailed);
	if (step === "drop") {
		const DROP = "Drop it";
		const answer = await choose(`Drop the stash "${stashName(message)}"? A change that is only in it goes with it.`, [DROP], { danger: DROP });
		if (answer !== DROP || isStale()) return;
		const res = await change("drop", ref);
		if (left()) return;
		const of = await saidOf({ root: repoRoot });
		const undo = { label: "Undo", run: () => void change("store", message).then((back) => (notify(of(back.message), back.ok ? "info" : "error"), refreshGit())) };
		notify(of(res.message), res.ok ? "info" : "error", res.ok ? undo : undefined);
		return refreshGit();
	}
	const READ_ONLY = "Cannot modify the Git stash in a read-only workspace folder.";
	if (await isGitRepoReadOnlyNow(repoRoot)) return notify(READ_ONLY, "error");
	if (isStale()) return;
	if (!(await confirmDirtyFilesForGitAction(`${step === "apply" ? "applying" : "popping"} ${ref}`, repoRoot, isStale))) return;
	if (isStale()) return;
	if (await isGitRepoReadOnlyNow(repoRoot)) return notify(READ_ONLY, "error");
	// Also one that ended in a conflict has changed files.
	await doneByGit({ root: repoRoot, isStale }, () => change(step, ref), { changed: () => true, otherwise: (ok) => (ok ? `${step === "apply" ? "Applied" : "Popped"} ${ref}.` : `Could not ${step} ${ref}.`) });
}

/** Brings back what was put aside last. Of several repositories only those that have a stash are asked about. */
async function gitPopLatestCommand() {
	const git = await gitCommandAt("Pop Latest Stash", undefined, STASHES);
	if (!git) return;
	const listed = await backend.gitStash("list", undefined, git.root).catch((e: any): GitStashResult => gitFailed(e));
	if (git.isStale()) return;
	if (!listed.ok) return notify(listed.message, "error");
	const last = listed.entries?.[0];
	if (!last) return notify("Nothing is stashed here.");
	await gitStashStep("pop", last, git.root);
}

async function gitStashCommand() {
	await gitStashForRepo();
}

export { defaultKeysForPlatform };

export const DEFAULT_KEYS: Record<string, string> = defaultKeysForPlatform(isMacPlatform());

/** The default shortcuts with the user's overrides ("" unbinds). */
export function keymap(): Record<string, string> {
	return effectiveKeys(defaultKeysForPlatform(isMacPlatform()), state.settings.keys ?? {});
}

/** A command's shortcuts as Settings lists them: "Ctrl+Shift+P" (or "Cmd+Shift+P" on macOS per C3-Q1 Option A), several joined by ", ". */
export const allKeysFor = (id: string) => {
	const mac = isMacPlatform();
	return keysOf(id, keymap())
		.map((k) => displayKeyForPlatform(k, mac))
		.join(", ");
};

/**
 * Whether a shell key does something else while text is edited: the code editor's own (Ctrl+J joins lines), and
 * with a document in front the Markdown editor's (Ctrl+B is bold).
 */
function textHasKey(key: string): boolean {
	const shell = { map: keymap(), chosen: state.settings.keys ?? {} };
	if (editorTakesKey([key], shell)) return true;
	if (state.centerView !== "editors" || !isMarkdown(activePath())) return false;
	return Object.hasOwn(markdownKeysNow(), key) || liveTakesKey([key], shell);
}

/**
 * A command's shortcuts as a button, a menu or a list teaches them: without the keys that edit the text when they
 * are pressed in it (ADR 0064). Settings shows those too.
 */
export const keysFor = (id: string) => {
	const mac = isMacPlatform();
	return keysOf(id, keymap())
		.filter((k) => !textHasKey(k))
		.map((k) => displayKeyForPlatform(k, mac))
		.join(", ");
};

/**
 * The keys to show beside a command in a list of commands to run: its shortcuts, and for one of Markdown's
 * commands the keys it has while a document is edited (ADR 0041), which are the ones a writer presses.
 */
export const keysShownFor = (id: string) => {
	if (id.startsWith(EDITOR_PREFIX)) return editorKeysShown(id.slice(EDITOR_PREFIX.length));
	const mac = isMacPlatform();
	return [...new Set([...keysOf(id, keymap()).filter((k) => !textHasKey(k)), ...keysOf(id, markdownKeysNow())])]
		.map((k) => displayKeyForPlatform(k, mac))
		.join(", ");
};

/** Resolves a keydown press against `map`, preserving macOS Cmd+- as Zoom Out independently of Go Back overrides. */
export function resolveCommandKey(
	e: KeyPress,
	map: Record<string, string>,
	mac = isMacPlatform(),
	overrides: Record<string, string> = {},
): { id: string | undefined; pressed: string[] } {
	const pressed = keyNamesForPlatform(e, mac);
	let id = pressed.map((name) => (Object.hasOwn(map, name) ? map[name] : undefined)).find(Boolean);
	if (mac && e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && (e.key === "-" || e.code === "Minus")) {
		const cmdMinusUnbound = Object.entries(overrides).some(([k, v]) => k.toLowerCase() === "cmd+-" && v === "");
		if (!cmdMinusUnbound && (id === undefined || id === "go-back")) {
			id = "zoom-out";
		}
	}
	return { id, pressed };
}

/** True when a local editor textarea owns Ctrl+S (`Settings (JSON)` or `CustomizationsView` inline drawer; REQ-06, REQ-17, N-4). */
export function shouldLetLocalTextareaHandleSave(id: string | undefined, targetEl: { closest?: (sel: string) => unknown } | null | undefined): boolean {
	return id === "save" && Boolean(targetEl?.closest?.(".settings-json-editor, .cust-drawer-editor"));
}

/** A text area within the code editor that is not the one its text is typed into. */
const NOT_THE_EDITORS_TEXT = "textarea:not(.inputarea):not(.ime-text-area)";

/** When the code editor was given the first key of one of its two-key shortcuts, while it waits for the second. */
let editorChordAt = 0;
let stopEnterGuard: (() => void) | null = null;

export function installKeys() {
	setFocusFallback(focusEditor);
	setTypedAhead(
		(at, text) => {
			const editor = monaco.editor.getEditors().find((each) => each.getDomNode()?.contains(at));
			editor?.trigger("keyboard", "type", { text });
			return Boolean(editor);
		},
		(why) => notify(why === "late" ? "That took too long to wait for: what was typed meanwhile was let go of, and is written nowhere." : "What was pasted was let go of before there was a place for it. Paste it again where it is to be."),
	);
	setPaletteKeys((e) => {
		if (e.getModifierState?.("AltGraph")) return null;
		const { id } = resolveCommandKey(e, keymap(), undefined, state.settings.keys ?? {});
		return id === "command-palette" || id === "quick-open" ? () => runCommand(id) : null;
	});
	stopEnterGuard?.();
	stopEnterGuard = typeof window !== "undefined" ? installEditorEnterGuard(window) : null;
	// The code editor's own command list and "go to line" are the app's boxes at the top of the window, on the
	// editor's keys too, as in VS Code (ADR 0044). A command registered again under its id is the one the editor runs.
	monaco.editor.addCommand({ id: "editor.action.quickCommand", run: () => runCommand("command-palette") });
	monaco.editor.addCommand({ id: "editor.action.gotoLine", run: () => runCommand("go-to-line") });
	// The last row of the list of fixes. The list can be of a file that is shown inside another, in a peek.
	monaco.editor.registerCommand(FIX_ALL_IN_FILE, (_accessor, uri?: string) => {
		if (activeDoc()?.model.uri.toString() === uri) runCommand("ssl-fix-all");
		else notify("Open the file itself to fix all of it.");
	});
	installRecentTabs();
	window.addEventListener(
		"keydown",
		(e) => {
			// A modal or floating menu has the keyboard: only its own keys work, and a shortcut
			// being recorded in Settings runs nothing (C3-9).
			// Never intercept IME composition or AltGr character typing.
			const menuOpenNow = anyMenuOpen() || (typeof document !== "undefined" && Boolean(document.querySelector(".menu-pop, .row-menu")));
			if (e.isComposing || e.keyCode === 229 || modalOpen() || menuOpenNow || isModifierKey(e) || e.getModifierState?.("AltGraph")) return;
			const onMac = isMacPlatform();
			const pressed = keyNamesForPlatform(e, onMac);
			const targetEl = e.target instanceof Element ? e.target : document.activeElement;
			// The code editor's text, where its own keys work: not its find box or its rename box, which are within it.
			// The text is typed into one of three elements of the editor's, by its version and by what is going on:
			// while it waits for the second key of a two-key shortcut the keyboard is in its "ime-text-area".
			const inCodeEditor = Boolean(targetEl?.closest(".monaco-editor") && !targetEl.closest(`.find-widget, .rename-box, .rename-input, input, ${NOT_THE_EDITORS_TEXT}`));
			// The second key of one of the code editor's two-key shortcuts is the editor's. The shell reads one key at
			// a time, and took the second for itself where it had a shortcut on it: Ctrl+K Ctrl+0 focused the side
			// panel, and Ctrl+K Ctrl+1 the editor, where the editor folds and unfolds with them.
			const secondOfChord = inCodeEditor && Date.now() - editorChordAt < EDITOR_CHORD_WAIT;
			editorChordAt = 0;
			if (secondOfChord) return;
			// Markdown's own keys, as Settings has them, come before every other key while a document's text is
			// edited, in either editor: Ctrl+B is bold there, and the side bar's key everywhere else (ADR 0041).
			const inMarkdownText = isInMarkdownTextEditor(e.target, activeDoc()?.model.getLanguageId());
			if (inMarkdownText || markdownBoxTakes(targetEl, "")) {
				const markdown = markdownKeysNow();
				const mdCmd = [...pressed, ...keyNamesByLetter(e, onMac)].map((name) => markdown[name]).find(Boolean);
				if (mdCmd && (inMarkdownText || markdownBoxTakes(targetEl, mdCmd))) {
					e.preventDefault();
					e.stopPropagation();
					runMarkdownEdit(mdCmd);
					return;
				}
			}
			const overrides = state.settings.keys ?? {};
			const map = keymap();
			// Context-aware active-debug stepping shortcuts (ADR 0034 & ADR 0055):
			// only intercept F5/F10/F11/Shift+F11 while paused/replaying (and Shift+F5 while active)
			// so normal editing keeps Sublime Text shortcuts (F5/F9 Sort Lines, F10 Menu Bar) untouched,
			// and never block Settings shortcut capture, menus, or explicit user keybinding overrides.
			if (isDebugSessionActive() && !targetEl?.closest(".term-xterm")) {
				const inProtectedSurface =
					snapshot(state).centerView === "settings" ||
					Boolean(targetEl?.closest('[data-view="settings"], .settings-view, .row-menu, .menu-pop, .menubar-menus')) ||
					Boolean(document.querySelector(".menu-pop, .row-menu"));
				if (!inProtectedSurface) {
					const ACTIVE_DEBUG_KEYS: Record<string, string> = isDebugSteppingActive()
						? {
								f5: "debug-continue",
								"shift+f5": "debug-stop",
								f10: "debug-step-over",
								f11: "debug-step-into",
								"shift+f11": "debug-step-out",
							}
						: { "shift+f5": "debug-stop" };
					const activeDebugCmd = pressed.map((k) => ACTIVE_DEBUG_KEYS[k]).find(Boolean);
					// Respect explicit non-empty user overrides across shell, code editor, and Markdown shortcuts
					// (cleared keys `{ "f10": "" }` stay unbound without blocking F10 Step Over).
					const inLiveTextEarly = inMarkdownText && Boolean(targetEl?.closest(".cm-editor"));
					const hasActiveOverride = (rec: Record<string, string> | undefined) =>
						Boolean(rec && Object.entries(rec).some(([k, v]) => Boolean(v) && pressed.includes(k.trim().toLowerCase())));
					const userCustomized =
						Boolean(activeDebugCmd) &&
						(hasActiveOverride(overrides) ||
							Object.values(overrides).includes(activeDebugCmd!) ||
							((inCodeEditor || inLiveTextEarly) && hasActiveOverride(state.settings.editorKeys)) ||
							(inMarkdownText && hasActiveOverride(state.settings.markdownKeys)));
					if (activeDebugCmd && !userCustomized) {
						e.preventDefault();
						e.stopPropagation();
						runCommand(activeDebugCmd);
						return;
					}
				}
			}
			const { id } = resolveCommandKey(e, map, onMac, overrides);
			// While the integrated Terminal holds focus, pass shell control keys (Ctrl+C/D/L/R/W/K/A/E,
			// Alt+B/F, menu-bar Alt+F/E/V, etc.) directly to xterm/PTY except explicit shell-escape commands.
			if (targetEl?.closest(".term-xterm")) {
				if (!shouldTerminalAllowShellCommand(id)) return;
				e.preventDefault();
				e.stopPropagation();
				if (id) runCommand(id);
				return;
			}
			// A key of the code editor's own, as it came or as it was changed in Settings (ADR 0039): the editor runs
			// what is on it. Asked before the menus' Alt letters too, so Alt and a letter can be an editing key.
			const editors = inCodeEditor ? editorTakesKey(pressed, { map, chosen: overrides }) : undefined;
			if (editors) return;
			// The same in the text of a Markdown document's Live editor, which has the code editor's keys for the
			// commands it has too (ADR 0041). A key that is not its key is the shell's, as in the code editor.
			const inLiveText = inMarkdownText && Boolean(targetEl?.closest(".cm-editor"));
			if (inLiveText && liveTakesKey(pressed, { map, chosen: overrides })) return;
			const inTableInput = Boolean(
				targetEl &&
					(targetEl.tagName === "TEXTAREA" ||
						(targetEl.tagName === "INPUT" && !["checkbox", "radio", "button"].includes((targetEl as HTMLInputElement).type))),
			);
			const inTableView = Boolean(targetEl?.closest(".table-view")) && !inTableInput;
			const inTable = Boolean(targetEl?.closest(".cm-md-table-wrap, .table-view"));
			// Within the Live editor but not in its text (a table's cell, a callout's box): the editing keys stand aside.
			const inLiveMarkdown = Boolean(targetEl?.closest(".cm-editor") && !targetEl.closest(".cm-md-read")) && !inLiveText;
			// Where the editor's keys could not be read, its editing keys are known by the list of them alone.
			if (shouldLetEditorHandleKey({ id, pressed, inTable, inTableView, inLiveMarkdown, inCodeEditor: inCodeEditor && editors === undefined, mac: onMac })) return;
			// The first key of a two-key shortcut, where it is the editor's to take (no command of the shell's is on
			// it, and it is not a document's "insert link", which was run above): the next key is the editor's too.
			if (!id && inCodeEditor && startsEditorChord(pressed, onMac)) editorChordAt = Date.now();
			if (id === "toggle-markdown-mode" && !isMarkdown(activePath())) return;
			// Ctrl+S inside Settings (JSON) or the Agent Customizations inline drawer saves that draft instead of the background code tab (REQ-06, REQ-17; N-4).
			if (shouldLetLocalTextareaHandleSave(id, targetEl)) return;
			// Ctrl+Alt+Enter inside Search or an editor's find box, a document's and a table's too, is Replace All rather than Follow Link.
			if (id === "open-link" && targetEl?.closest('[data-panel="search"], .monaco-editor .find-widget, .table-find-bar')) return;
			// Alt+C/W/R/P inside Search, Monaco's find widget, or Terminal's find bar toggle match switches
			// without letting MenuBar's Alt+R open the Run menu (ADR 0034, C3-8).
			if (!id && shouldLetSearchHandleAltKey(e, Boolean(targetEl?.closest('[data-panel="search"], .monaco-editor .find-widget, .term-find-bar')))) return;
			// Alt and a menu's first letter opens that menu, where no shortcut has the key. Not with Ctrl or Shift, and not
			// where Alt and a letter types a character: the key is then that character, not the letter.
			const menu = !id && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.length === 1 ? menuForLetter(e.key) : -1;
			if (!id && (menu < 0 || !openMenu(menu))) return;
			e.preventDefault();
			e.stopPropagation();
			if (id) runCommand(id);
		},
		true,
	);
}
