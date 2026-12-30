// App state: the workspace, open documents, editor groups and panels.
// Documents are Monaco models; the text in them is the source of truth
// (ADR 0002).
import { OS } from "../shared/osWords";
import { createSignal, createStore, flush, onFlush, reconcile, snapshot, untrack } from "solid-js";
import { DEFAULT_SETTINGS, type FolderMoved, type Info, type KeptText, type LspState, type Project, type Settings, type SettingsPatch, type SettingsScope, type ThemeFile, type Workspace, type WorkspaceFolder } from "../shared/protocol";
import {
	folderForPath as findWorkspaceFolder,
	isInsideAnyRoot,
	isPathInReadOnlyFolder,
	primaryFolderOf,
	readOnlyFolderForPath as findReadOnlyFolder,
	pathInWorkspace as pathInWs, relativeInWorkspace as relativeInWs,
	workspaceFoldersOf,
	workspaceKeyOf,
} from "../shared/workspaceFile";
import { isJsoncPath } from "../shared/jsonCheck";
import {
	MAX_LEGACY_OUTPUT_LINES,
	MAX_OUTPUT_ENTRIES,
	sanitizeOutputChannel,
	sanitizeOutputLevel,
	sanitizeOutputLine,
	splitLogLines,
	type OutputChannelId,
	type OutputChannelSelection,
	type OutputEntry,
	type OutputLevel,
} from "../shared/outputChannels";
import { redactSecrets } from "../shared/redact";
import { backend, inApp, on } from "./backend";
import { removeRecentGroup, resetRecentTabs } from "./recentTabs";
import { monaco } from "./editor/monaco";
import { languageFor, setFormattingHost } from "./editor/languages";
import { defaultExtensionForLanguage } from "../shared/languages";
import { DEFAULT_SQL_DIALECT, fixedSqlDialectFor, isSqlLanguage, sqlDialectInfo, type SqlDialect } from "../shared/format";
import { isDataSourceName } from "../shared/lexicalTokens";
import { sqlBodyStart } from "../shared/sqlDataSource";
import { getPath, SERVER_DEFAULTS } from "../shared/styleProfile";
import { clearUriDiagnostics, diagnostics, session, type Renamed } from "./lsp/session";
import { followRename, showUses } from "./renames";
import { changedRanges, FORMAT_WHOLE_UP_TO, minimalReplace } from "./lsp/edits";
import { browsePath, choose } from "./dialogs";
import { closeComparison, closeReplaceableReview, closeReview, closeReviewOutsideWorkspace, currentReviewSync, openReview, resolveReviewTargetPath } from "./editor/Review";
import { flushCurrentThread, leavingFolder, migrateWorkspaceThreadsKey, refreshAgentModels, resetChatSession, syncWorkspaceThreads } from "./agent/store";
import { flushDebugPersistedState, migrateDebugWorkspaceKey, pruneDebugStateForWorkspace, syncDebugWorkspace } from "./debug/store";
import { reconcileTidyWorkspace, resetTidy } from "./agent/tidy";
import { resetBuildRuns } from "./plan/buildRun";
import { resetAssists } from "./plan/run";
import { carryUndo, dropUndo } from "./editor/carryUndo";
import { clearEditorViewStates } from "./editor/EditorGroup";
import { forgetPath, keepPlaces, placesGoAlong, placesShown } from "./editor/places";
import { invalidateImageCache } from "./editor/imageResolve";
import { keepDraftsOnLeave, leaveDraftsKept } from "./settings/drafts";
import { hasConflictMarks } from "../shared/gitStatus";
import { baseName, dirName, isInside, plainFileError } from "../shared/paths";
import { lineEnds } from "../shared/fileKind";
import { csvDelimiterForPath, isTablePath, tableTextToWrite } from "../shared/csv";
import { isPlanPath } from "./plan/model";
import { recheckPlans, trackPlan } from "./plan/check";
import { trackColumns } from "./columnCheck";
import { trackDoc, trackJson, trackToml, trackXml } from "./docCheck";
import { recall, remember } from "./graph/canvas";
import { packPlaces, packTabs, packViews, placesKey, unpackPlaces, unpackTabs, unpackViews, viewsKey, type FilePlace } from "./editor/sessionTabs";
import { writeAnew } from "./editor/writeAnew";
import { textToSave } from "./editor/undoStops";
import { movedAcross, othersOf, placed, previewed, rightOf, withPin } from "../shared/tabOrder";
import { applyRecentPathDelete, applyRecentPathRename, mergeRecentPath } from "../shared/menuBar";
import {
	MARKDOWN_MODE_KEY,
	PLAN_MODE_KEY,
	TABLE_TEXT_MODE_KEY,
	parseMarkdownViewMode,
	parsePlanViewMode,
	parseTableTextMode,
	resolveMarkdownMode,
	resolvePlanMode,
	resolveTableTextMode,
	shouldUpdateDefaultMode,
	type MarkdownViewMode,
	type PlanViewMode,
} from "../shared/viewModes";

export type { MarkdownViewMode, PlanViewMode };

export type Group = {
	tabs: string[];
	active: string | null;
	mode?: "text" | "blocks";
	/** Per-group Markdown view mode (maintained by file type across all Markdown tabs in the group). */
	mdMode?: MarkdownViewMode;
	/** Per-group Plan view mode (maintained by file type across all Plan tabs in the group). */
	planMode?: PlanViewMode;
	/** Per-group CSV/TSV table text mode (maintained by file type across all tabular tabs in the group). */
	tableText?: boolean;
	/** The tabs that stay: first in the row, and not closed with the others. */
	pinned?: string[];
	/** The tab opened for a look (one click in a list): the next such file takes its place. Shown in italics. */
	preview?: string | null;
};
export type PanelId = "explorer" | "objects" | "palette" | "reference" | "search" | "history" | "health" | "agent" | "docs" | "git" | "debug";
/** @deprecated names kept for readers: both sides hold any panel. */
export type LeftView = PanelId;
export type RightView = PanelId;
export type BottomView = "problems" | "output" | "terminal" | "debug";
export type Message = {
	id: number;
	kind: "info" | "error";
	text: string;
	action?: { label: string; run: () => void };
	/**
	 * What there is to say now, for a notice that is only so for a while: it is read as the state changes, and null
	 * takes the notice away. Without it the notice says what it said when it was given.
	 */
	now?: () => string | null;
};
/** What "Save" was able to do: a caller that goes on to close or discard must check it. */
export type Saved = boolean;

type Doc = {
	path: string;
	model: monaco.editor.ITextModel;
	savedVersion: number;
	savedText: string;
	mtime: number;
	/** What the file's text is written in, as the backend read it. */
	encoding?: string;
	/** The file is not text: a picture, or other bytes. Its model is empty, is never shown and is never saved. */
	binary?: { size: number; image?: string };
	/** Stops any active non-SSL document validator (plan/doc/json/toml/xml) on language switch or dispose. */
	validatorDispose?: () => void;
	/** Of a data source read as SQL: the line (from 0) its SQL starts on (ADR 0038). Not set for one that is SSL. */
	sqlBodyLine?: number;
	/** True once `starlims-lsp` answered `lexicalTokens` for the current document version (distinguishes confirmed SSL `.ds` from offline LSP). */
	sqlBodyChecked?: boolean;
	/** The language mode was chosen by hand. Nothing changes it then but another choice. */
	languageChosen?: boolean;
};

const [state, setStore] = createStore({
	workspace: null as Workspace | null,
	/** The open folder's project settings; null until a folder is open. */
	project: null as Project | null,
	info: null as Info | null,
	lsp: { state: "stopped" } as LspState,
	settings: structuredClone(DEFAULT_SETTINGS) as Settings,
	themes: [] as ThemeFile[],
	groups: [{ tabs: [], active: null }] as Group[],
	activeGroup: 0,
	dirty: {} as Record<string, boolean>,
	/** Files changed on disk while open with unsaved edits, and open files that are gone from the disk. */
	conflicts: {} as Record<string, boolean | "gone">,
	leftView: "explorer" as LeftView,
	bottomView: "problems" as BottomView,
	bottomMaximized: false,
	rightView: "health" as RightView,
	centerView: "editors" as "editors" | "graph" | "welcome" | "settings" | "customizations",
	/** Persisted default Plan view mode (Source | Text | Chart), shared across all Plan documents. */
	planViewMode: parsePlanViewMode(recall(PLAN_MODE_KEY)) as PlanViewMode | null,
	/** Persisted default CSV/TSV view mode (`true` = Text, `false` = Table), shared across all tabular files. */
	tableTextDefault: parseTableTextMode(recall(TABLE_TEXT_MODE_KEY)) as boolean | null,
	/** Persisted default Markdown view mode (Source | Live | Read), shared across all Markdown documents. */
	mdViewMode: parseMarkdownViewMode(recall(MARKDOWN_MODE_KEY)) as MarkdownViewMode | null,
	/** The notices on screen. */
	messages: [] as Message[],
	/** Every notice not cleared yet, on screen or not: what the bell in the status bar opens. */
	notices: [] as Message[],
	noticesOpen: false,
	/** What was said last and is not shown (`mention`), and how often something was. */
	mentioned: "",
	mentions: 0,
	/** The newest notice that was there when that list was last looked at. */
	noticesSeen: 0,
	output: [] as string[],
	outputEntries: [] as OutputEntry[],
	cursor: { line: 1, column: 1 },
	/** Bumped when the tree should reload a folder. */
	treeVersion: 0,
	quickPick: null as null | "files" | "commands" | "symbols" | "outline" | "line",
	/** Counts up when an open file turns out to be text where it was not, or the other way round, or a picture changed on disk: what shows it looks again. */
	kindVersion: 0,
});

const docs = new Map<string, Doc>();
export const documents = docs;

let nextMessage = 1;
/** As VS Code has it (NotificationsToasts): how long a notice is on screen, and how many are kept behind the bell. */
const NOTICE_MS = 10_000;
const MAX_NOTICES = 50;

/** While the pointer is on the notices nothing leaves, nor while the window is not the one in front. */
let noticesHeld = false;
export const holdNotices = (held: boolean) => void (noticesHeld = held);
const noticesSeenNow = () => !noticesHeld && (typeof document === "undefined" || typeof document.hasFocus !== "function" || document.hasFocus());

/**
 * What a notice says apart from its numbers: "Cleared 3 cells" and "Cleared 1 cell" are the same said twice. Names and
 * ticket numbers count, since those are about something else.
 */
export const sayingOf = (text: string) => text.replace(/(?<![\w“"'/\\.#-])\d[\d,]*(?![\w./\\-])(?:( [a-z]+?)e?s?\b)?/g, "#$1");

/**
 * Says something at the window's corner, the way VS Code does: it leaves the screen after a while and is kept
 * behind the bell in the status bar until it is cleared. An error with something to do about it, and a notice of
 * something that is still so (`now`), stay on screen. All of it is written to Output too.
 */
export function notify(text: string, kind: Message["kind"] = "info", action?: Message["action"], now?: Message["now"]) {
	const id = nextMessage++;
	const safe = redactSecrets(text);
	// Output keeps all that was said (ADR 0070); the note says it as a person would, with the path as the project names it.
	let shown = safe;
	if (kind !== "error") log(safe, "studio", "info");
	else {
		log(`error: ${safe}`);
		shown = plainFileError(safe, snapshot(state).workspace?.root);
	}
	const message: Message = { id, kind, text: shown, action, ...(now ? { now } : {}) };
	// Done again, the newer takes the older one's place, as nobody needs both. The bell keeps them all. One with something
	// to press, or that is still so, is not put away by a later one: what it offers is about its own.
	const saying = kind === "info" ? sayingOf(shown) : null;
	const again = (m: Message) => m.text === shown || (saying !== null && m.kind === "info" && !m.action && !m.now && sayingOf(m.text) === saying);
	setState((s) => {
		s.messages = [...s.messages.filter((m) => !again(m)).slice(-4), message];
		s.notices = [...s.notices.filter((m) => m.text !== shown).slice(1 - MAX_NOTICES), message];
	});
	if (!now && !(kind === "error" && action)) leavesInTime(id);
}

/** Takes a notice off the screen once there was time to read it. */
function leavesInTime(id: number) {
	const leave = () => {
		if (noticesSeenNow()) return tuckAway([id]);
		setTimeout(leave, NOTICE_MS / 2);
	};
	setTimeout(leave, NOTICE_MS);
}

/**
 * Says what was done where the window shows it by itself: the files of a commit leave the list, the branch in the status
 * bar has another name, pasted cells are there and chosen. As in VS Code that puts no notice over the work (ADR 0103):
 * Output has it, and it is read aloud.
 */
export function mention(text: string) {
	const safe = redactSecrets(text);
	log(safe, "studio", "info");
	setState((s) => {
		s.mentioned = safe;
		s.mentions += 1;
	});
}

/** What came of something that shows by itself when it is done. Not done, it is a notice, which says why. */
export const mentionDone = (done: boolean, text: string) => (done ? mention(text) : notify(text, "error"));

/** Takes notices off the screen; the bell still has them. */
export const tuckAway = (ids: readonly number[]) =>
	setState((s) => {
		s.messages = s.messages.filter((m) => !ids.includes(m.id));
	});

/** Opens or closes the list of notices. Nothing in it is news after that. */
export const showNotices = (open: boolean) =>
	setState((s) => {
		s.noticesOpen = open;
		s.noticesSeen = nextMessage - 1;
		if (open) s.messages = [];
	});
export const clearNotices = () =>
	setState((s) => {
		s.messages = [];
		s.notices = [];
		s.noticesOpen = false;
	});

/** The notices that are no longer so: to be taken away. Reads the state, for the effect in the shell that does it. */
export const outlived = (): number[] => [...new Set([...state.messages, ...state.notices].filter((m) => m.now && m.now() === null).map((m) => m.id))];

/**
 * A notice that files changed on disk, or are gone: so for as long as one of them is marked as that, and not as the other.
 * That one changed is on its tab and over its text too, and a save asks, so it does not stay over the work.
 */
function notifyMarked(as: "changed" | "gone", paths: readonly string[], text: string) {
	notify(text, "error", undefined, () => (paths.some((path) => state.conflicts[path] === (as === "gone" ? "gone" : true)) ? text : null));
	if (as === "changed") leavesInTime(nextMessage - 1);
}

/** The language server is on its way: it needs a wait, and no restart. */
export const lspStarts = () => state.lsp.state === "starting" || state.lsp.state === "restarting";

/** That the language server is needed `to` do something and does not run, or is on its way: said until it runs. */
export function notifyServerDown(to: string) {
	const text = () => (lspStarts() ? `The language server is starting. When it runs, ask again to ${to}.` : `The language server is not running; restart it to ${to}.`);
	const [first, kind] = untrack(() => [text(), lspStarts() ? "info" : "error"] as const);
	notify(first, kind, undefined, () => (state.lsp.state === "running" ? null : text()));
}

/** The number of the notice just given, for whoever may have to take it back. */
export const saidNow = () => nextMessage - 1;

export const dismiss = (id: number) =>
	setState((s) => {
		s.messages = s.messages.filter((m) => m.id !== id);
		s.notices = s.notices.filter((m) => m.id !== id);
	});

let nextOutputId = 1;
/** Appends a batch of sanitized, redacted, length-bounded Output lines in one reactive store update. */
export function logLines(lines: readonly string[], channel?: OutputChannelId, level?: OutputLevel) {
	if (!lines.length) return;
	const tail = lines.length > MAX_OUTPUT_ENTRIES ? lines.slice(-MAX_OUTPUT_ENTRIES) : lines;
	const time = new Date().toLocaleTimeString();
	const entries: OutputEntry[] = [];
	const legacy: string[] = [];
	for (const raw of tail) {
		const clean = sanitizeOutputLine(raw);
		if (!clean) continue;
		entries.push({
			id: nextOutputId++,
			time,
			channel: sanitizeOutputChannel(channel, clean),
			level: sanitizeOutputLevel(level, clean),
			text: clean,
		});
		legacy.push(`${time}  ${clean}`);
	}
	if (!entries.length) return;
	setState((s) => {
		const nextLegacy = s.output.length + legacy.length > MAX_LEGACY_OUTPUT_LINES ? [...s.output, ...legacy].slice(-MAX_LEGACY_OUTPUT_LINES) : [...s.output, ...legacy];
		const nextEntries = s.outputEntries.length + entries.length > MAX_OUTPUT_ENTRIES ? [...s.outputEntries, ...entries].slice(-MAX_OUTPUT_ENTRIES) : [...s.outputEntries, ...entries];
		s.output = nextLegacy;
		s.outputEntries = nextEntries;
	});
}

export function log(line: string, channel?: OutputChannelId, level?: OutputLevel) {
	logLines([line], channel, level);
}

export function clearOutput(channel: OutputChannelSelection = "all") {
	setState((s) => {
		if (channel === "all") {
			s.output = [];
			s.outputEntries = [];
		} else {
			s.outputEntries = s.outputEntries.filter((e) => e.channel !== channel);
		}
	});
}

/** Asks the editor, or the open side panel, to take the keyboard. */
export const focusRequest = (() => {
	const listeners = new Set<(target: "editor" | "side") => void>();
	return {
		fire: (target: "editor" | "side") => listeners.forEach((l) => l(target)),
		listen: (l: (target: "editor" | "side") => void) => (listeners.add(l), () => listeners.delete(l)),
	};
})();
export const focusEditor = () => focusRequest.fire("editor");
/** Shows a group's scripts as text or as blocks. The keyboard goes along: what is pressed next is for what is seen. */
export function setEditorMode(group: number, mode: "text" | "blocks") {
	const path = snapshot(state).groups[group]?.active;
	if (path) viewChosen(path, group);
	setState((s) => {
		const g = s.groups[group];
		if (g) g.mode = mode;
	});
	queueMicrotask(focusEditor);
}
export const focusSidePanel = () => {
	const cur = snapshot(state);
	if (!cur.workspace) return;
	if (!cur.settings.layout.left) setState((s) => { s.settings.layout.left = true; });
	focusRequest.fire("side");
};

export const activePath = () => state.groups[state.activeGroup]?.active ?? null;
export const activeDoc = () => {
	const path = activePath();
	return path ? docs.get(path) : undefined;
};

// --- Multi-root workspace reactive helpers (ADR 0056) -----------------------------

/** Ordered open folders for `ws` (always non-empty when a workspace is open, with one Primary). */
export const workspaceFolders = (ws: Workspace | null = state.workspace): WorkspaceFolder[] => workspaceFoldersOf(ws);

/** The Primary folder (owns project.toml, Docs, default Terminal cwd, and LSP rootUri). */
export const primaryFolder = (ws: Workspace | null = state.workspace): WorkspaceFolder | null => primaryFolderOf(ws);

/** True when more than one folder is open in the current workspace. */
export const isMultiRootWorkspace = (ws: Workspace | null = state.workspace): boolean => workspaceFoldersOf(ws).length > 1;

/** Stable workspace identity key for tabs, panels, recent files, and debug state persistence. */
export const workspaceKey = (ws: Workspace | null = state.workspace): string | null => workspaceKeyOf(ws);

/** Most specific workspace folder enclosing `path` (handles nested roots via longest match). */
export const folderForPath = (path: string, ws: Workspace | null = state.workspace): WorkspaceFolder | null => findWorkspaceFolder(workspaceFoldersOf(ws), path);

/** True when `path` lies inside any open folder of `ws`. */
export const isInsideWorkspace = (path: string, ws: Workspace | null = state.workspace): boolean => isInsideAnyRoot(workspaceFoldersOf(ws), path);

// Hoisted `var` avoids ESM circular-init TDZ when panels register reset listeners at module load.
var workspaceFullResetListeners: Set<() => void> | undefined;
var wsFullResetEpoch: number | undefined;
let restoreTabsSeq = 0;
let projectLoadSeq = 0;
let loadSettingsSeq = 0;
let folderSettingsCacheSeq = 0;
function getWorkspaceFullResetListeners(): Set<() => void> {
	return (workspaceFullResetListeners ??= new Set());
}

/** Monotonic counter incremented on every full workspace switch/close (never on live multi-root edits). */
export function workspaceResetEpoch(): number {
	return wsFullResetEpoch ?? 0;
}

/** Registers a synchronous cleanup callback run on full workspace switch/close (never on live multi-root edits). */
export function onWorkspaceFullReset(listener: () => void): () => void {
	const set = getWorkspaceFullResetListeners();
	set.add(listener);
	return () => set.delete(listener);
}

function runWorkspaceFullResets() {
	wsFullResetEpoch = (wsFullResetEpoch ?? 0) + 1;
	restoreTabsSeq++;
	projectLoadSeq++;
	loadSettingsSeq++;
	folderSettingsCacheSeq++;
	cancelWatcherTreeRefresh();
	for (const listener of getWorkspaceFullResetListeners()) {
		try {
			listener();
		} catch {
			// Never let a panel reset listener abort workspace teardown.
		}
	}
}

export const isPathReadOnly = (path: string | null | undefined, ws: Workspace | null = state.workspace): boolean =>
	Boolean(path && !isUntitled(path) && isPathInReadOnlyFolder(workspaceFoldersOf(ws), path));

/** Returns the enclosing read-only workspace folder locking `path` (or null when writable). */
export const readOnlyFolderForPath = (path: string | null | undefined, ws: Workspace | null = state.workspace): WorkspaceFolder | null =>
	path && !isUntitled(path) ? findReadOnlyFolder(workspaceFoldersOf(ws), path) : null;

/** True when the Primary workspace folder (or any enclosing ancestor root) is marked read-only. */
export const isPrimaryReadOnly = (ws: Workspace | null = state.workspace): boolean => {
	const pf = primaryFolderOf(ws);
	return Boolean(pf && isPathReadOnly(pf.path, ws));
};

/** True when a folder's `.ssl-studio/settings.json` target is inside any read-only workspace folder (incl. nested RO `.ssl-studio`). */
export const isFolderSettingsReadOnly = (folderRoot: string | null | undefined, ws: Workspace | null = state.workspace): boolean => {
	if (!folderRoot || !ws) return false;
	const sep = folderRoot.includes("\\") && !folderRoot.includes("/") ? "\\" : "/";
	const base = folderRoot.endsWith("/") || folderRoot.endsWith("\\") ? folderRoot.slice(0, -1) : folderRoot;
	return isPathReadOnly(folderRoot, ws) || isPathReadOnly(`${base}${sep}.ssl-studio${sep}settings.json`, ws);
};

/** True when Workspace-scope settings cannot be written (workspace file or untitled Primary `.ssl-studio/settings.json` is read-only). */
export const isWorkspaceSettingsReadOnly = (ws: Workspace | null = state.workspace): boolean => {
	if (!ws) return false;
	if (ws.workspaceFile) return isPathReadOnly(ws.workspaceFile, ws);
	const pf = primaryFolderOf(ws);
	return Boolean(pf && isFolderSettingsReadOnly(pf.path, ws));
};

const localLayoutKey = (key: string) => `layout.local.v1:${canonical(key)}`;

/**
 * Keeps where the panels stand for a project, on this computer. It is one person's: kept in the project's
 * `.ssl-studio/settings.json` it was a change in git each time a panel was opened (ADR 0083).
 */
export function rememberLocalLayout(wsKey: string, layout: Settings["layout"]) {
	remember(localLayoutKey(wsKey), JSON.stringify(layout));
}

/** Where the panels stood in a project when it was last open here, without what does not read. */
export function recallLocalLayout(wsKey: string): Partial<Settings["layout"]> | null {
	const raw = recall(localLayoutKey(wsKey));
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
		const src = parsed as Record<string, unknown>;
		const out: Partial<Settings["layout"]> = {};
		if (typeof src.left === "boolean") out.left = src.left;
		if (typeof src.right === "boolean") out.right = src.right;
		if (typeof src.bottom === "boolean") out.bottom = src.bottom;
		if (typeof src.leftWidth === "number" && Number.isFinite(src.leftWidth) && src.leftWidth > 0) out.leftWidth = src.leftWidth;
		if (typeof src.rightWidth === "number" && Number.isFinite(src.rightWidth) && src.rightWidth > 0) out.rightWidth = src.rightWidth;
		if (typeof src.bottomHeight === "number" && Number.isFinite(src.bottomHeight) && src.bottomHeight > 0) out.bottomHeight = src.bottomHeight;
		if (src.dock && typeof src.dock === "object" && !Array.isArray(src.dock)) {
			const cleanDock: Partial<Record<PanelId, "left" | "right">> = {};
			for (const [k, v] of Object.entries(src.dock as Record<string, unknown>)) {
				if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
				if (v === "left" || v === "right") cleanDock[k as PanelId] = v;
			}
			out.dock = cleanDock;
		}
		return out;
	} catch {
		return null;
	}
}

/** Workspace-relative display path (`<folderName>/<rel>` in multi-root workspaces, `<rel>` in single-root). */
export const relativeInWorkspace = (path: string, ws: Workspace | null = state.workspace): string => relativeInWs(workspaceFoldersOf(ws), path);
/** The other way: the file a path named so stands for. */
export const pathInWorkspace = (rel: string, ws: Workspace | null = state.workspace): string => pathInWs(workspaceFoldersOf(ws), rel);

async function guarded<T>(work: () => Promise<T>): Promise<T | undefined> {
	try {
		return await work();
	} catch (e: any) {
		notify(String(e?.message ?? e), "error");
		return undefined;
	}
}

// --- workspace -------------------------------------------------------------

/** Files with edits that are not on disk (reactive). */
export const unsavedPaths = () => Object.keys(state.dirty).filter((path) => state.dirty[path]);

/** Files with edits that are not on disk (unflushed snapshot, for imperative guards and saves). */
export const snapshotUnsavedPaths = () => {
	const dirty = snapshot(state).dirty;
	return Object.keys(dirty).filter((path) => dirty[path]);
};

/**
 * The file the typed text belongs to (a view that names none is asked for every file, and is at the one in front), and
 * whether somebody is at the box, typed in or not. Without that it is open while it has text.
 */
export type TypedFor = { of?: () => string | null | undefined; open?: () => boolean };
/** The views that keep typed text outside the document, each by how it puts that text in, with how it says whether it has any (where it can). */
const pendingEdits = new Map<() => void, TypedFor & { typed?: () => boolean }>();
const isFor = (each: TypedFor, path?: string) => path === undefined || (each.of?.() ?? path) === path;
/** Whether the backend was last told that such a view may have text now. */
let holdingTold = false;

/**
 * Tells the backend whether a view is there that may hold text still being typed. The desktop window closes on the
 * backend's own count of unsaved files, and what is typed in an open cell is in no file yet: with nothing else
 * unsaved the count was 0, the window closed at once, and the text went with it, unasked. Told that such a view is
 * there, the backend asks the view first (`closeRequested`, below), which puts the text in its document and counts
 * then. With no such view the window closes on the count as before. A view that does not say whether it has text
 * (`typed`) is taken to have some for as long as it is there: asked for nothing, the view answers at once.
 */
function tellHolding() {
	let holding = false;
	for (const { typed } of pendingEdits.values()) {
		try {
			if (!typed || typed()) holding = true;
		} catch {
			holding = true;
		}
		if (holding) break;
	}
	if (holding === holdingTold) return;
	holdingTold = holding;
	void backend.typingChanged(holding).catch(() => undefined);
}

// A view that says whether it has typed text is asked again after what can change the answer: a key, text put in a
// field, a field left. A moment after, when the view has heard of it too.
let holdingAsked = false;
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
	const askAgain = () => {
		if (holdingAsked || ![...pendingEdits.values()].some((each) => each.typed)) return;
		holdingAsked = true;
		setTimeout(() => {
			holdingAsked = false;
			tellHolding();
		}, 0);
	};
	for (const type of ["keydown", "input", "focusout"]) window.addEventListener(type, askAgain, true);
}

/**
 * A view that keeps what is being typed outside the document until it is committed (a table's open cell) says
 * here how to put it in, and with `typed`, where it can, whether it has any such text now, and what file it is for.
 * Returns how to take that back, for when the view goes.
 */
export function holdsPendingEdit(commit: () => void, typed?: () => boolean, what: TypedFor = {}): () => void {
	pendingEdits.set(commit, { ...what, typed });
	tellHolding();
	return () => {
		pendingEdits.delete(commit);
		tellHolding();
	};
}

/**
 * Puts what is still being typed in such a view into its document. Before a save, a close of a tab, and the
 * question about unsaved changes: the document does not have the text until then, so a save wrote the file
 * without it, and a close found nothing unsaved, asked nothing, and dropped it. With a `path`, only what is for that file.
 */
export function commitPendingEdits(path?: string) {
	for (const [commit, each] of [...pendingEdits]) {
		try {
			if (!isFor(each, path)) continue;
			commit();
		} catch (e) {
			log(`what was being typed could not be put in the document: ${e instanceof Error ? e.message : String(e)}`);
		}
	}
	// What was typed is in its document now: a view that says so is no longer one the window waits for.
	tellHolding();
}

/** For how long no box is to be open before somebody is taken to be done: of a table one cell is typed after another. */
const BOX_LEFT = 1000;

/** Whether somebody is at a box for this file: a line, a cell, a property, the words of a step. */
export const boxOpen = (path: string) => [...pendingEdits.values()].some((each) => (each.of ? each.of() : untrack(activePath)) === path && (each.open ?? each.typed)?.());

/**
 * Waits until nobody is at a box for this file any more. Whoever changes an open file unasked, the disk, a merge or the
 * agent, waits for this: a box that was shut under somebody's hands, wherever a word seemed to end, sent the rest of what
 * they typed into a list, another cell or the code. Waits as long as `goesOn` says; false when somebody is still at one then.
 */
export async function boxLeft(path: string, goesOn: () => boolean = () => true): Promise<boolean> {
	for (let last = -Infinity; ; await new Promise((done) => setTimeout(done, 100))) {
		const now = performance.now();
		if (boxOpen(path)) last = now;
		if (now - last >= BOX_LEFT) return true;
		if (!goesOn()) return now !== last;
	}
}

/** What each group shows: its tab, and the view that tab is in. When it changes, the view that was there is taken away. */
const shownIn = (s: typeof state) => `${s.centerView}\n${s.groups.map((g) => [g.active, g.mode, g.mdMode, g.planMode, g.tableText].join("\t")).join("\n")}`;

export { state };

/**
 * Changes the app's state. A change of what a group shows (another tab, another view of the same file, another
 * centre view) puts what is still being typed there into its document: the view is taken away with the
 * change, and the text was only in its field. The step by Ctrl+PageDown did this itself, and every other way of
 * leaving a tab did not: Ctrl+Tab, a click on another tab, Go back, a new file, Table to Text. Each lost the
 * text without a word, and the document was not marked unsaved. It is done here, for every way there is or will
 * be, and before the views are drawn again: the view that held the text is still there to hand it over.
 */
export const setState: typeof setStore = ((change: (s: typeof state) => unknown) => {
	let leaves = false;
	(setStore as (change: (s: typeof state) => unknown) => void)((s) => {
		const before = shownIn(s);
		const result = change(s);
		leaves = shownIn(s) !== before;
		return result;
	});
	if (leaves) commitPendingEdits();
}) as typeof setStore;

/**
 * Before anything that would drop every open document. Says whether to go on:
 * nothing unsaved, everything saved, or the user chose to discard.
 */
export async function settleUnsaved(what: string): Promise<boolean> {
	commitPendingEdits();
	const unsaved = snapshotUnsavedPaths();
	if (!unsaved.length) return true;
	// By the name on its tab: a document with no file yet is "Untitled-1", not the path the app knows it by.
	const names = namesOf(unsaved);
	const answer = await choose(`${unsaved.length === 1 ? "1 file has" : `${unsaved.length} files have`} unsaved changes (${names}). ${what}`, ["Save all", "Discard changes"], { danger: "Discard changes" });
	if (answer === "Save all") return saveAll();
	return answer === "Discard changes";
}

// --- unsaved text, kept while the folder is not open (ADR 0042) ---------------------

/** How long after a change a document's unsaved text is kept, in milliseconds: a second, as VS Code has it. */
export const KEEP_AFTER = 1000;
/**
 * Which text of each document the backend was last given to keep, as the document's version then, with the file
 * as those edits found it: for the open folder. What is asked to be kept is only what has changed since, and what
 * was kept for a document that is no longer unsaved is asked to be forgotten. The version is one document's own:
 * a file closed and opened again is another document, whose versions count from the start again. `language` is
 * the language mode kept with a document that has no file yet: its name says nothing of what it is.
 */
type KeptVersion = { model: monaco.editor.ITextModel; version: number; language?: string };
const keptVersions = new Map<string, KeptVersion>();
/** A document's text as it is now, to put on record as kept: with its language mode where it has no file yet. */
const versionNow = (doc: Doc): KeptVersion => ({
	model: doc.model,
	version: doc.model.getAlternativeVersionId(),
	...(isUntitled(doc.path) ? { language: doc.model.getLanguageId() } : {}),
});
/**
 * Whether the backend has this document as it is now: its text, and for a document that has no file yet its
 * language mode too. A mode chosen anew changes no text, and was lost with the window until it was typed in again.
 */
const isKept = (path: string) => {
	const doc = docs.get(path);
	const was = keptVersions.get(path);
	if (!doc || !was || was.model !== doc.model || was.version !== doc.model.getAlternativeVersionId()) return false;
	return !isUntitled(path) || was.language === doc.model.getLanguageId();
};
const keptBases = new Map<string, { text: string; mtime: number; encoding?: string }>();
/** Counts the folders opened: what a keep learned of one folder is not put on record for the next. */
let keptEpoch = 0;
/** The unsaved text kept for the open folder that no document has taken up yet, by path (restoreTabs). */
const keptPending = new Map<string, KeptText>();
/** The keep that is waiting to be asked for, and when it is due. */
let keepTimer: ReturnType<typeof setTimeout> | undefined;
let keepDue = 0;
/** The keeps asked for, one after another: each reads the documents as they are when its turn comes. */
let keeping: Promise<unknown> = Promise.resolve();

/** No record of anything kept: the folder is another, and what was kept was that folder's. (Exported for the tests.) */
export function forgetKeptRecord() {
	keptEpoch++;
	keptVersions.clear();
	keptBases.clear();
	keptPending.clear();
	clearTimeout(keepTimer);
	keepTimer = undefined;
}

/** What there is to keep and to forget just now, with what the record of it would then be. Null with nothing to do. */
function unsavedToKeep(skip?: (path: string) => boolean) {
	const cur = snapshot(state);
	const root = workspaceKey(cur.workspace);
	if (!root) return null;
	const keep: KeptText[] = [];
	const versions = new Map<string, KeptVersion>();
	const bases = new Map<string, { text: string; mtime: number; encoding?: string }>();
	for (const path of snapshotUnsavedPaths()) {
		const doc = docs.get(path);
		if (!doc || doc.model.isDisposed() || doc.binary || skip?.(path)) continue;
		const base = keptBases.get(path);
		const docEncoding = doc.encoding && doc.encoding !== "utf-8" ? doc.encoding : undefined;
		const sameBase = isUntitled(path) || (base !== undefined && base.mtime === doc.mtime && base.text === doc.savedText && base.encoding === docEncoding);
		if (isKept(path) && sameBase) continue;
		versions.set(path, versionNow(doc));
		const text = doc.model.getValue();
		if (isUntitled(path)) keep.push({ path, text, language: doc.model.getLanguageId() });
		else {
			// The file as these edits found it goes along once: the backend keeps it with the text until it is told another.
			const encodingToSend = docEncoding ?? (base?.encoding ? "utf-8" : undefined);
			bases.set(path, { text: doc.savedText, mtime: doc.mtime, ...(docEncoding ? { encoding: docEncoding } : {}) });
			keep.push(
				sameBase
					? { path, text }
					: { path, text, saved: { text: doc.savedText, mtime: doc.mtime }, ...(encodingToSend ? { encoding: encodingToSend } : {}) },
			);
		}
	}
	const drop = [...keptVersions.keys()].filter((path) => !cur.dirty[path] || !docs.has(path) || skip?.(path));
	return keep.length || drop.length ? { root, keep, drop, versions, bases } : null;
}

/**
 * Has the backend keep the text of every document that is unsaved, as it is now, and forget what it kept for those
 * that no longer are. Answers null when all of it is kept, and else why it is not. `skip` names documents whose
 * text is not to be kept and is forgotten: those the user has just chosen to discard.
 */
export function keepUnsaved(skip?: (path: string) => boolean): Promise<string | null> {
	clearTimeout(keepTimer);
	keepTimer = undefined;
	const run = async (): Promise<string | null> => {
		const todo = unsavedToKeep(skip);
		if (!todo) return null;
		const epoch = keptEpoch;
		try {
			await backend.unsavedKeep(todo.root, todo.keep, todo.drop);
		} catch (e: any) {
			return String(e?.message ?? e);
		}
		if (epoch === keptEpoch) {
			for (const path of todo.drop) {
				keptVersions.delete(path);
				keptBases.delete(path);
			}
			for (const [path, version] of todo.versions) keptVersions.set(path, version);
			for (const [path, base] of todo.bases) keptBases.set(path, base);
		}
		return null;
	};
	const done = keeping.then(run, run);
	keeping = done.catch(() => undefined);
	return done;
}

/**
 * Asks for the unsaved text to be kept a moment from now. A change to a document asks for it within the second,
 * and a further change does not put that off: however long the typing goes on, what a crash can take is the last
 * second of it. `after` 0 is for when other files are unsaved than before (one saved, one discarded): at once.
 */
export function keepUnsavedSoon(after = KEEP_AFTER) {
	const due = Date.now() + after;
	if (keepTimer !== undefined) {
		if (due >= keepDue) return;
		clearTimeout(keepTimer);
	}
	keepDue = due;
	keepTimer = setTimeout(() => {
		keepTimer = undefined;
		void keepUnsaved();
	}, after);
}

/**
 * Another folder stands in the place of one of the project. Unsaved text and the open tabs are kept with the folder itself,
 * wherever a link leads to: the next start looks with the one that is there now. So all is kept once more, whole. After a
 * keep that is under way, which may have been of the folder before. What was kept is still known, to be forgotten when it is saved.
 */
function keepAnew() {
	keeping = keeping.then(() => {
		for (const [path, was] of keptVersions) keptVersions.set(path, { ...was, version: -1 });
		keptBases.clear();
	});
	keepUnsavedSoon(0);
	rememberTabs();
}

/**
 * As the page goes (a reload, a browser tab closed): what is unsaved is sent to be kept, now, without waiting for
 * a keep that is under way, since nothing after this is sure to run. Nothing is asked: the text comes back with
 * the folder (ADR 0042).
 */
export function keepUnsavedOnLeave() {
	commitPendingEdits();
	keepDraftsOnLeave();
	const todo = unsavedToKeep();
	if (todo) void backend.unsavedKeep(todo.root, todo.keep, todo.drop).catch(() => undefined);
}

/**
 * Before the folder is left with every open document in it (the window closing, another folder opened): what is
 * unsaved is kept for when the folder is opened again, and nothing is asked (ADR 0042). Only where it could not
 * be kept is the question of ADR 0009 asked, since going on would then lose it. Says whether to go on.
 */
export async function leaveUnsavedKept(what: string): Promise<boolean> {
	commitPendingEdits();
	if ((await keepUnsaved()) === null) return true;
	if (!(await settleUnsaved(`They could not be kept for next time. ${what}`))) return false;
	// Saved, or given up: what was kept of them before the keeping failed is not to come back as unsaved. Asked
	// for as it can be: where the folder cannot be written, it cannot be cleared either.
	const givenUp = new Set(snapshotUnsavedPaths());
	await keepUnsaved((path) => givenUp.has(path));
	return true;
}

/** The names of a few files, and how many more there are. */
const namesOf = (paths: readonly string[]) => paths.slice(0, 3).map(displayName).join(", ") + (paths.length > 3 ? ` and ${paths.length - 3} more` : "");

let openSeq = 0;

/** How many folders are being opened just now. */
let foldersOpening = 0;
/** How many live workspace mutations (add/remove/options/reorder/saveAs) are in flight locally (suppresses self-echo). */
let liveMutationsInFlight = 0;

export async function openFolder(path?: string) {
	await openWorkspaceVia(path, "folder");
}

/** Opens a `.ssl-workspace` or `.code-workspace` file (or asks with a file dialog when `path` is omitted). */
export async function openWorkspaceFile(path?: string) {
	await openWorkspaceVia(path, "workspace");
}

async function openWorkspaceVia(path: string | undefined, kind: "folder" | "workspace") {
	// Leaving a folder asks nothing: what is unsaved in it is kept, and comes back when it is opened again (ADR 0042).
	if (!(await leaveUnsavedKept(kind === "workspace" ? "Opening another workspace closes them." : "Opening another folder closes them."))) return;
	// What is unsaved here and not kept by now was asked about and is to be dropped, as it stands now (see below).
	const versionOf = (p: string) => docs.get(p)?.model.getAlternativeVersionId();
	const droppedByChoice = new Map(
		snapshotUnsavedPaths()
			.filter((p) => !isKept(p))
			.map((p) => [p, versionOf(p)]),
	);
	const seq = ++openSeq;
	foldersOpening++;
	try {
		await switchFolder(path, seq, droppedByChoice, versionOf, kind);
	} finally {
		foldersOpening--;
	}
}

let infoRefreshSeq = 0;

/** The rest of openFolder / openWorkspaceFile: sends the backend to the target, and makes it the view's. */
async function switchFolder(
	path: string | undefined,
	seq: number,
	droppedByChoice: Map<string, number | undefined>,
	versionOf: (path: string) => number | undefined,
	kind: "folder" | "workspace" = "folder",
) {
	const curBeforeOpen = snapshot(state);
	const prevWs = curBeforeOpen.workspace;
	const prevRoot = prevWs?.root ?? null;
	const prevKey = workspaceKey(prevWs);
	const prevFolders = prevWs ? workspaceFolders(prevWs) : [];
	const prevLspRunning = curBeforeOpen.lsp.state === "running";
	// Clear prior LSP session state before the backend restarts the server for the new folder,
	// so an early `lspState: running` notification cannot re-initialize against the old root.
	session.reset();
	leavingFolder();
	// Persist the outgoing workspace's active Agent thread & debounced debug state while their per-workspace SQLite DBs are still open.
	await flushCurrentThread();
	await flushDebugPersistedState();
	if (seq !== openSeq) return;
	const workspace = await guarded(() => (kind === "workspace" ? backend.openWorkspace(path) : backend.openFolder(path)));
	if (seq !== openSeq) return;
	if (!workspace) {
		leavingFolder(false);
		if (prevRoot) {
			session.setRoot(prevRoot);
			if (prevLspRunning || snapshot(state).lsp.state === "running") {
				// Spawn a fresh language server process: starlims-lsp ignores a second
				// `initialize` on an already-initialized process, so calling
				// `session.start(prevRoot)` directly would deadlock forever.
				void restartLsp();
			}
		}
		return;
	}
	const nextKey = workspaceKey(workspace) ?? workspace.root;
	// Typed in while the folder was being chosen or opened: what is unsaved was kept before these edits were made,
	// and from here every open document is dropped. They are kept as the rest was, for the folder being left, which
	// the backend still takes them for though it is in the new one by now.
	// Not what was asked about above: a file the user chose to discard is dropped, unless it was typed in again.
	commitPendingEdits();
	const dropped = (p: string) => droppedByChoice.has(p) && droppedByChoice.get(p) === versionOf(p);
	const notKept = () => snapshotUnsavedPaths().filter((p) => !dropped(p) && !isKept(p));
	if (prevRoot && notKept().length) {
		await keepUnsaved(dropped);
		if (seq !== openSeq) return;
		// And where they could not be kept: the backend is in the new folder, where the edited files cannot be saved,
		// so it is sent back to the folder they belong to and the open is called off.
		const editedMeanwhile = notKept();
		if (editedMeanwhile.length && canonical(nextKey) !== canonical(prevKey ?? prevRoot)) {
			const back = await guarded(() => (prevWs?.workspaceFile ? backend.openWorkspace(prevWs.workspaceFile) : backend.openFolder(prevRoot)));
			if (seq !== openSeq) return;
			if (back) {
				session.setRoot(prevRoot, prevFolders);
				resetChatSession(false);
				runWorkspaceFullResets();
				syncWorkspaceThreads(canonical(prevKey ?? prevRoot), prevKey ?? prevRoot, true);
				syncDebugWorkspace(canonical(prevKey ?? prevRoot), prevRoot, "rollback", prevKey ?? prevRoot);
				void restartLsp();
				const names = editedMeanwhile.length === 1 ? displayName(editedMeanwhile[0]!) : `${editedMeanwhile.length} files`;
				notify(`${workspace.name || baseName(workspace.root)} was not opened: ${names} changed while it was being opened, and the changes could not be kept. Save or discard them, then open the workspace again.`, "error");
				return;
			}
		}
	}
	await hydrateOpenedWorkspace(workspace, seq, prevKey);
}

/** Hydrates view state, LSP session, settings, project, and tabs after backend activated a fresh workspace. */
async function hydrateOpenedWorkspace(workspace: Workspace, seq: number, prevKey: string | null) {
	const nextKey = workspaceKey(workspace) ?? workspace.root;
	const sameKeyReset = Boolean(prevKey && canonical(nextKey) === canonical(prevKey));
	// Reset plan assist/build epochs BEFORE closeReview() so closing a Stage 5 build review on folder switch
	// cannot fire onReject() and push a ghost rejection prompt into the newly opened workspace.
	resetAssists();
	resetBuildRuns();
	closeReview();
	resetTidy();
	runWorkspaceFullResets();
	folderEffectiveSettings.clear();
	setFolderSettingsVersion((v) => v + 1);
	settingsAsked++;
	settingFailed = false;
	setTabsReadyFlag(false);
	closedTabs.length = 0;
	pendingReveal.clear();
	resetRecentTabs();
	const oldDocs = [...docs.values()];
	docs.clear();
	// What was kept of those documents is the folder's that was left: none of it is on record for this one.
	forgetKeptRecord();
	// The notices go below, and with them the one that a settings file does not read. It was kept on record as said,
	// so the reading for this folder passed it over: opening a folder from the Welcome page, the ordinary start,
	// took the notice away for good while the person's own settings stayed unused. The record goes with the
	// notices, and the reading that follows says again what still stands.
	settingsProblemsSaid = [];
	setState((s) => {
		s.workspace = workspace;
		s.groups = [{ tabs: [], active: null }];
		s.activeGroup = 0;
		s.dirty = {};
		s.conflicts = {};
		s.bottomMaximized = false;
		// What was said about the folder that is gone is no longer news.
		s.messages = [];
		s.notices = [];
		s.quickPick = null;
		s.centerView = "editors";
		s.treeVersion += 1;
		s.project = null;
	});
	// Update threads & debug store AFTER `state.workspace` points at the new workspace so hydration and
	// breakpoint filtering evaluate against the new folder list (never leaking removed roots on same-Primary resets; C3-1).
	if (sameKeyReset) {
		syncWorkspaceThreads(canonical(nextKey), nextKey, true);
		resetChatSession(false);
		syncDebugWorkspace(canonical(nextKey), workspace.root, true, nextKey);
	} else {
		syncWorkspaceThreads(canonical(nextKey), nextKey);
		if (nextKey !== workspace.root) syncDebugWorkspace(canonical(nextKey), workspace.root, false, nextKey);
		else syncDebugWorkspace(canonical(workspace.root), workspace.root);
	}
	loadRecentFilesForWorkspace(nextKey);
	void refreshRecentFolders();
	// Commit cleared groups before disposing old Monaco models so editors detach first.
	flush();
	clearEditorViewStates();
	invalidateImageCache();
	for (const doc of oldDocs) disposeDoc(doc);
	await Promise.all([loadSettings(true), loadProject()]);
	if (seq !== openSeq) return;
	const myInfoSeq = ++infoRefreshSeq;
	const info = await backend.info();
	if (seq !== openSeq) return;
	if (myInfoSeq === infoRefreshSeq) {
		setState((s) => {
			s.info = info;
		});
	}
	const lsp = await backend.lspState();
	if (seq !== openSeq) return;
	setState((s) => {
		reconcile(lsp, null)(s.lsp);
	});
	session.setRoot(workspace.root);
	if (workspace.folders?.length) session.setRoot(workspace.root, workspaceFolders(workspace));
	if (lsp.state === "running") void session.ensureStarted(workspace.root, workspaceFolders(workspace)).catch(() => {});
	log(`opened ${workspace.workspaceFile ?? workspace.root}`);
	await restoreTabs();
}

/** Disposes non-tabbed (`only-read`) models belonging to removed workspace folders and clears orphaned diagnostics outside `nextWs`. */
function pruneRemovedFolderDocs(nextWs: Workspace) {
	const cur = snapshot(state);
	const tabbed = new Set<string>();
	for (const g of cur.groups) {
		for (const t of g.tabs) tabbed.add(t);
	}
	for (const [key, doc] of [...docs.entries()]) {
		if (isUntitled(doc.path) || isInsideWorkspace(doc.path, nextWs)) continue;
		if (tabbed.has(key) || cur.dirty[key]) continue;
		docs.delete(key);
		disposeDoc(doc);
	}
	const openUris = new Set<string>();
	for (const key of tabbed) {
		const d = docs.get(key);
		if (d) openUris.add(d.model.uri.toString());
	}
	for (const uri of Object.keys(snapshot(diagnostics))) {
		if (uri.startsWith("untitled:") || openUris.has(uri)) continue;
		const path = monaco.Uri.parse(uri).fsPath;
		if (!isInsideWorkspace(path, nextWs)) {
			clearUriDiagnostics(uri);
		}
	}
}

/** Prunes `recentFiles` and `closedTabs` entries belonging to removed workspace folders (C3-6). */
function pruneRemovedFolderHistory(nextWs: Workspace) {
	const curRecent = recentFilesSig();
	const nextRecent = curRecent.filter((p) => isInsideWorkspace(p, nextWs));
	if (nextRecent.length !== curRecent.length) {
		setRecentFilesSig(nextRecent);
		const key = workspaceKey(nextWs);
		if (key) persistRecentFiles(key, nextRecent);
	}
	for (let i = closedTabs.length - 1; i >= 0; i--) {
		if (!isInsideWorkspace(closedTabs[i]!, nextWs)) closedTabs.splice(i, 1);
	}
}

/** Applies a live workspace update (add/remove/options/reorder/saveAs) and refreshes affected subsystems. */
async function applyLiveWorkspaceChange(
	nextWs: Workspace,
	opts: { prevPrimary?: string | null; prevKey?: string | null; closedFolder?: string } = {},
) {
	const prevPrimary = opts.prevPrimary ?? snapshot(state).workspace?.root ?? null;
	const prevKey = opts.prevKey ?? workspaceKey(snapshot(state).workspace);
	const nextKey = workspaceKey(nextWs) ?? nextWs.root;
	const primaryChanged = Boolean(prevPrimary && canonical(prevPrimary) !== canonical(nextWs.root));
	const keyChanged = Boolean(prevKey && canonical(prevKey) !== canonical(nextKey));

	setState((s) => {
		s.workspace = nextWs;
		s.treeVersion += 1;
		s.kindVersion += 1;
	});
	reconcileTidyWorkspace(nextWs, primaryChanged);
	session.setRoot(nextWs.root, workspaceFolders(nextWs));

	if (opts.closedFolder) {
		closeReviewOutsideWorkspace(nextWs, prevPrimary);
		// Close any clean open tabs that are no longer inside any remaining workspace folder.
		const cur = snapshot(state);
		for (let gi = cur.groups.length - 1; gi >= 0; gi--) {
			const tabs = [...(cur.groups[gi]?.tabs ?? [])];
			for (const tab of tabs) {
				if (isUntitled(tab) || isInsideWorkspace(tab, nextWs)) continue;
				if (!cur.dirty[tab]) {
					await closeTab(tab, gi, { discard: true, pinned: true });
				}
			}
		}
		pruneRemovedFolderDocs(nextWs);
		pruneRemovedFolderHistory(nextWs);
	}

	// Update workspace debug key BEFORE pruning so saves pass the new workspaceId (never dropped by assertRoot)
	// and live mutations (Save Workspace As, untitled Primary switch/removal) preserve remaining UI debug state.
	if (keyChanged && prevKey) {
		// Migrate persisted tabs, views, and recent files to the new workspace key (e.g. after Save Workspace As).
		rememberTabs();
		rememberViews();
		persistRecentFiles(nextKey, recentFilesSig());
		if (primaryChanged) syncWorkspaceThreads(canonical(nextKey), nextKey);
		else migrateWorkspaceThreadsKey(canonical(nextKey), nextKey);
		if (opts.closedFolder) pruneDebugStateForWorkspace(nextWs, false);
		await migrateDebugWorkspaceKey(canonical(nextKey), nextWs.root, nextKey);
	} else if (primaryChanged) {
		if (opts.closedFolder) pruneDebugStateForWorkspace(nextWs, false);
		await migrateDebugWorkspaceKey(canonical(nextKey), nextWs.root, nextKey);
	} else if (opts.closedFolder) {
		pruneDebugStateForWorkspace(nextWs);
	}
	if (primaryChanged) {
		if (!keyChanged) resetChatSession(false);
		let hadUntitled = false;
		for (const p of [...keptVersions.keys()]) {
			if (isUntitled(p)) {
				keptVersions.delete(p);
				hadUntitled = true;
			}
		}
		if (hadUntitled || snapshotUnsavedPaths().some((p) => isUntitled(p))) keepUnsavedSoon(0);
		await Promise.all([loadProject(), loadSettings()]);
	} else {
		await loadSettings();
	}
	void refreshRecentFolders();
}

const WORKSPACE_ENDINGS = [".ssl-workspace", ".code-workspace"] as const;
export const READ_ONLY_HERE = "This folder is read-only. Choose another one, or unlock it first.";

/** The folder an untitled file was last saved in: the next one mostly goes there too. */
let savedIn: string | null = null;

/** The open folders, as the browse dialog offers them. */
export const foldersToBrowse = (ws: Workspace | null = snapshot(state).workspace): { name: string; path: string }[] => workspaceFolders(ws).map((folder) => ({ name: folder.name, path: folder.path }));

/** Where the next project mostly is: beside the one that is open. The person's own folder when none is. */
const besideWorkspace = (): string => {
	const root = snapshot(state).workspace?.root;
	return root ? dirName(root) : "";
};

/** Opens a folder the person looks up: with the system's dialog in the app, with the app's own in a browser tab. */
export async function openFolderAsked(): Promise<void> {
	if (inApp) return void (await openFolder());
	const picked = await browsePath({ title: "Open a folder", mode: "folder", dir: besideWorkspace() });
	if (picked) await openFolder(picked.path);
}

export async function openWorkspaceFileAsked(): Promise<void> {
	if (inApp) return void (await openWorkspaceFile());
	const file = snapshot(state).workspace?.workspaceFile;
	const picked = await browsePath({ title: "Open a workspace file", mode: "file", dir: file ? dirName(file) : besideWorkspace(), types: WORKSPACE_ENDINGS, kindOfFile: "workspace files" });
	if (picked) await openWorkspaceFile(picked.path);
}

/** Adds a folder to the open workspace (or opens it when no workspace is open). */
export async function addWorkspaceFolder(
	path?: string,
	options?: { readOnly?: boolean; primary?: boolean; name?: string },
): Promise<Workspace | null> {
	const startWs = snapshot(state).workspace;
	const startEpoch = workspaceResetEpoch();
	if (!path && !inApp) {
		const picked = await browsePath({ title: "Add a folder to the workspace", mode: "folder", verb: "Add", dir: besideWorkspace() });
		if (!picked) return null;
		path = picked.path;
	}
	const curWs = snapshot(state).workspace;
	if (workspaceResetEpoch() !== startEpoch || Boolean(curWs) !== Boolean(startWs)) return null;
	if (!curWs && !options) {
		await openFolder(path);
		return snapshot(state).workspace;
	}
	if (!curWs) {
		// Opened fresh workspace from Welcome with explicit options (e.g. readOnly / name):
		// hydrate directly from backend.addWorkspaceFolder's returned workspace without calling openFolder() (C2-D2).
		const seq = ++openSeq;
		foldersOpening++;
		try {
			session.reset();
			await flushCurrentThread();
			await flushDebugPersistedState();
			if (seq !== openSeq || workspaceResetEpoch() !== startEpoch) return null;
			const updated = await guarded(() => backend.addWorkspaceFolder(path, options));
			if (!updated || seq !== openSeq || workspaceResetEpoch() !== startEpoch) return null;
			await hydrateOpenedWorkspace(updated, seq, null);
			return snapshot(state).workspace;
		} finally {
			foldersOpening--;
		}
	}
	const prevPrimary = curWs.root;
	const prevKey = workspaceKey(curWs);
	liveMutationsInFlight++;
	try {
		const updated = await guarded(() => backend.addWorkspaceFolder(path, options));
		if (!updated || workspaceResetEpoch() !== startEpoch) return null;
		await applyLiveWorkspaceChange(updated, { prevPrimary, prevKey });
		const addedFolder = workspaceFolders(updated).at(-1);
		if (addedFolder) mention(`Added “${addedFolder.name}” to workspace.`);
		return updated;
	} finally {
		liveMutationsInFlight--;
	}
}

/** Removes a folder from a multi-root workspace after confirming any unsaved edits inside it. */
export async function removeWorkspaceFolder(folderPath: string): Promise<boolean> {
	const cur = snapshot(state);
	const ws = cur.workspace;
	if (!ws) return false;
	const folders = workspaceFolders(ws);
	if (folders.length <= 1) {
		notify("Cannot remove the only folder in the workspace. Use Close Workspace instead.");
		return false;
	}
	const target = folders.find((f) => canonical(f.path) === canonical(folderPath));
	if (!target) return false;
	commitPendingEdits();
	const startEpoch = workspaceResetEpoch();
	// Check dirty tabs that belong exclusively to the folder being removed.
	const remainingWs: Workspace = { ...ws, folders: folders.filter((f) => f !== target) };
	const dirtyLeaving = snapshotUnsavedPaths().filter(
		(p) => !isUntitled(p) && isInside(target.path, p) && !isInsideWorkspace(p, remainingWs),
	);
	if (dirtyLeaving.length) {
		const choice = await choose(
			`“${target.name}” has ${dirtyLeaving.length === 1 ? "1 unsaved file" : `${dirtyLeaving.length} unsaved files`} (${namesOf(dirtyLeaving)}).`,
			["Save & Remove", "Discard & Remove"],
			{ danger: "Discard & Remove" },
		);
		if (!choice) return false;
		const liveAfterChoice = snapshot(state).workspace;
		if (
			workspaceResetEpoch() !== startEpoch ||
			!liveAfterChoice ||
			!workspaceFolders(liveAfterChoice).some((f) => canonical(f.path) === canonical(target.path))
		) {
			return false;
		}
		if (choice === "Save & Remove") {
			for (const p of dirtyLeaving) {
				if (!(await save(p))) return false;
				if (workspaceResetEpoch() !== startEpoch) return false;
			}
		} else {
			let discardedUntabbed = false;
			for (const p of dirtyLeaving) {
				for (let gi = snapshot(state).groups.length - 1; gi >= 0; gi--) {
					if (snapshot(state).groups[gi]?.tabs.includes(p)) {
						await closeTab(p, gi, { discard: true, pinned: true });
					}
				}
				// Also dispose dirty non-tabbed docs (e.g. closed files edited by cross-file LSP Rename) (C3-8).
				const stray = docs.get(p);
				if (stray) {
					docs.delete(p);
					disposeDoc(stray);
					discardedUntabbed = true;
				}
			}
			if (discardedUntabbed) {
				setState((s) => {
					for (const p of dirtyLeaving) {
						delete s.dirty[p];
						delete s.conflicts[p];
					}
				});
				keepUnsavedSoon(0);
			}
		}
	}
	const liveWsBefore = snapshot(state).workspace;
	if (
		workspaceResetEpoch() !== startEpoch ||
		!liveWsBefore ||
		!workspaceFolders(liveWsBefore).some((f) => canonical(f.path) === canonical(target.path))
	) {
		return false;
	}
	const prevPrimary = liveWsBefore.root;
	const prevKey = workspaceKey(liveWsBefore);
	await Promise.all([flushDebugPersistedState(), flushCurrentThread()]);
	const liveWsAfterFlush = snapshot(state).workspace;
	if (
		workspaceResetEpoch() !== startEpoch ||
		!liveWsAfterFlush ||
		!workspaceFolders(liveWsAfterFlush).some((f) => canonical(f.path) === canonical(target.path))
	) {
		return false;
	}
	liveMutationsInFlight++;
	try {
		const updated = await guarded(() => backend.removeWorkspaceFolder(target.path));
		if (!updated || workspaceResetEpoch() !== startEpoch) return false;
		// Not done, because another window has the folder this needs: the backend has said so (ADR 0072).
		if (workspaceFolders(updated).some((f) => canonical(f.path) === canonical(target.path))) return false;
		await applyLiveWorkspaceChange(updated, { prevPrimary, prevKey, closedFolder: target.path });
		mention(`Removed “${target.name}” from workspace.`);
		return true;
	} finally {
		liveMutationsInFlight--;
	}
}

/** Designates `folderPath` as the Primary workspace folder (owning project.toml, Docs, and LSP rootUri). */
export async function setPrimaryFolder(folderPath: string): Promise<boolean> {
	const ws = snapshot(state).workspace;
	if (!ws) return false;
	const target = workspaceFolders(ws).find((f) => canonical(f.path) === canonical(folderPath));
	if (!target || target.primary) return false;
	const startEpoch = workspaceResetEpoch();
	await Promise.all([flushDebugPersistedState(), flushCurrentThread()]);
	const liveWs = snapshot(state).workspace;
	if (
		workspaceResetEpoch() !== startEpoch ||
		!liveWs ||
		!workspaceFolders(liveWs).some((f) => canonical(f.path) === canonical(target.path))
	) {
		return false;
	}
	const prevPrimary = liveWs.root;
	const prevKey = workspaceKey(liveWs);
	liveMutationsInFlight++;
	try {
		const updated = await guarded(() => backend.setWorkspaceFolderOptions(target.path, { primary: true }));
		if (!updated || workspaceResetEpoch() !== startEpoch) return false;
		if (canonical(updated.root) !== canonical(target.path)) return false; // Another window has it (ADR 0072).
		await applyLiveWorkspaceChange(updated, { prevPrimary, prevKey });
		mention(`“${target.name}” is now the Primary workspace folder.`);
		return true;
	} finally {
		liveMutationsInFlight--;
	}
}

/** Toggles a folder's Read-Only protection (prompting first if locking a folder with unsaved edits). */
export async function setFolderReadOnly(folderPath: string, readOnly: boolean): Promise<boolean> {
	const ws = snapshot(state).workspace;
	if (!ws) return false;
	const target = workspaceFolders(ws).find((f) => canonical(f.path) === canonical(folderPath));
	if (!target || Boolean(target.readOnly) === readOnly) return false;
	const startEpoch = workspaceResetEpoch();
	if (readOnly) {
		commitPendingEdits();
		const dirtyInFolder = snapshotUnsavedPaths().filter(
			(p) => !isUntitled(p) && isInside(target.path, p),
		);
		if (dirtyInFolder.length) {
			const choice = await choose(
				`“${target.name}” has ${dirtyInFolder.length === 1 ? "1 unsaved file" : `${dirtyInFolder.length} unsaved files`} (${namesOf(dirtyInFolder)}).`,
				["Save & Lock", "Discard & Lock"],
				{ danger: "Discard & Lock" },
			);
			if (!choice) return false;
			const liveAfterChoice = snapshot(state).workspace;
			if (
				workspaceResetEpoch() !== startEpoch ||
				!liveAfterChoice ||
				!workspaceFolders(liveAfterChoice).some((f) => canonical(f.path) === canonical(target.path))
			) {
				return false;
			}
			if (choice === "Save & Lock") {
				for (const p of dirtyInFolder) {
					if (!(await save(p))) return false;
					if (workspaceResetEpoch() !== startEpoch) return false;
				}
			} else {
				for (const p of dirtyInFolder) {
					await revert(p);
					if (workspaceResetEpoch() !== startEpoch) return false;
				}
			}
		}
	}
	const liveWs = snapshot(state).workspace;
	if (
		workspaceResetEpoch() !== startEpoch ||
		!liveWs ||
		!workspaceFolders(liveWs).some((f) => canonical(f.path) === canonical(target.path))
	) {
		return false;
	}
	const prevPrimary = liveWs.root;
	const prevKey = workspaceKey(liveWs);
	liveMutationsInFlight++;
	try {
		const updated = await guarded(() => backend.setWorkspaceFolderOptions(target.path, { readOnly }));
		if (!updated || workspaceResetEpoch() !== startEpoch) return false;
		if (Boolean(workspaceFolders(updated).find((f) => canonical(f.path) === canonical(target.path))?.readOnly) !== readOnly) return false; // Another window has it (ADR 0072).
		await applyLiveWorkspaceChange(updated, { prevPrimary, prevKey });
		mention(readOnly ? `“${target.name}” marked read-only.` : `“${target.name}” is now writable.`);
		return true;
	} finally {
		liveMutationsInFlight--;
	}
}

/** Renames a folder's display label in the workspace (does not rename on disk). */
export async function renameWorkspaceFolder(folderPath: string, name: string): Promise<boolean> {
	const ws = snapshot(state).workspace;
	if (!ws) return false;
	const startEpoch = workspaceResetEpoch();
	const prevPrimary = ws.root;
	const prevKey = workspaceKey(ws);
	liveMutationsInFlight++;
	try {
		const updated = await guarded(() => backend.setWorkspaceFolderOptions(folderPath, { name }));
		if (!updated || workspaceResetEpoch() !== startEpoch) return false;
		await applyLiveWorkspaceChange(updated, { prevPrimary, prevKey });
		return true;
	} finally {
		liveMutationsInFlight--;
	}
}

/** Reorders folders in the open workspace. */
export async function reorderWorkspaceFolders(orderedPaths: string[]): Promise<boolean> {
	const ws = snapshot(state).workspace;
	if (!ws) return false;
	const startEpoch = workspaceResetEpoch();
	const prevPrimary = ws.root;
	const prevKey = workspaceKey(ws);
	liveMutationsInFlight++;
	try {
		const updated = await guarded(() => backend.reorderWorkspaceFolders(orderedPaths));
		if (!updated || workspaceResetEpoch() !== startEpoch) return false;
		await applyLiveWorkspaceChange(updated, { prevPrimary, prevKey });
		return true;
	} finally {
		liveMutationsInFlight--;
	}
}

/** Saves the open workspace configuration to a `.ssl-workspace` file. */
export async function saveWorkspaceAs(dir?: string, fileName?: string): Promise<Workspace | null> {
	const cur = snapshot(state);
	const ws = cur.workspace;
	if (!ws) {
		notify("Open a folder first to save a workspace.", "error");
		return null;
	}
	const startEpoch = workspaceResetEpoch();
	let targetDir = dir;
	let targetName = fileName;
	if (!targetDir && !targetName) {
		const primary = primaryFolder(ws);
		const writableDefault = workspaceFolders(ws).find((f) => !isPathReadOnly(f.path, ws)) ?? primary;
		const suggestedStem = ws.workspaceFile
			? baseName(ws.workspaceFile)
			: `${primary?.name ?? ws.name}.ssl-workspace`;
		// In a browser tab nothing is written outside the open folders; in the app the file may stand above them, or beside.
		const anywhere = cur.info?.host === "app";
		const kept = ws.workspaceFile && (anywhere || (isInsideWorkspace(ws.workspaceFile, ws) && !isPathReadOnly(ws.workspaceFile, ws))) ? dirName(ws.workspaceFile) : null;
		const picked = await browsePath({
			title: "Save the workspace file",
			mode: "save",
			dir: kept ?? writableDefault?.path ?? "",
			name: suggestedStem,
			endings: WORKSPACE_ENDINGS,
			...(anywhere ? { places: foldersToBrowse(ws) } : { within: foldersToBrowse(ws) }),
			problem: (path) => (isPathReadOnly(path, snapshot(state).workspace) ? READ_ONLY_HERE : ""),
		});
		if (!picked) return null;
		targetDir = picked.path;
	}
	const liveWsBefore = snapshot(state).workspace;
	if (workspaceResetEpoch() !== startEpoch || !liveWsBefore) return null;
	const prevPrimary = liveWsBefore.root;
	const prevKey = workspaceKey(liveWsBefore);
	await Promise.all([flushDebugPersistedState(), flushCurrentThread()]);
	if (workspaceResetEpoch() !== startEpoch || !snapshot(state).workspace) return null;
	liveMutationsInFlight++;
	try {
		const updated = await guarded(() => backend.saveWorkspaceAs(targetDir, targetName));
		if (!updated || workspaceResetEpoch() !== startEpoch) return null;
		await applyLiveWorkspaceChange(updated, { prevPrimary, prevKey });
		notify(`Saved workspace to ${baseName(updated.workspaceFile ?? updated.name)}.`);
		return updated;
	} finally {
		liveMutationsInFlight--;
	}
}

/** Closes the open workspace and returns to the Welcome screen. */
export async function closeWorkspace(): Promise<boolean> {
	if (!snapshot(state).workspace) return true;
	if (!(await leaveUnsavedKept("Closing the workspace would lose them."))) return false;
	const seq = ++openSeq;
	foldersOpening++;
	try {
		session.reset();
		leavingFolder();
		await flushCurrentThread();
		await flushDebugPersistedState();
		if (seq !== openSeq) return false;
		await guarded(() => backend.closeWorkspace());
		if (seq !== openSeq) return false;
		resetAssists();
		resetBuildRuns();
		closeReview();
		resetTidy();
		runWorkspaceFullResets();
		syncWorkspaceThreads(null);
		syncDebugWorkspace(null, null);
		folderEffectiveSettings.clear();
		setFolderSettingsVersion((v) => v + 1);
		settingsAsked++;
		settingFailed = false;
		setTabsReadyFlag(false);
		closedTabs.length = 0;
		pendingReveal.clear();
		resetRecentTabs();
		const oldDocs = [...docs.values()];
		docs.clear();
		forgetKeptRecord();
		settingsProblemsSaid = [];
		setState((s) => {
			s.workspace = null;
			s.groups = [{ tabs: [], active: null }];
			s.activeGroup = 0;
			s.dirty = {};
			s.conflicts = {};
			s.bottomMaximized = false;
			s.messages = [];
			s.notices = [];
			s.quickPick = null;
			s.centerView = "editors";
			s.treeVersion += 1;
			s.project = null;
		});
		loadRecentFilesForWorkspace(null);
		flush();
		clearEditorViewStates();
		invalidateImageCache();
		for (const doc of oldDocs) disposeDoc(doc);
		await loadSettings(true);
		return true;
	} finally {
		foldersOpening--;
	}
}

/**
 * Opens another window of the app. In the browser there is none to open: a second tab has the same folder, and what is
 * unsaved in the one is kept in the place of what is unsaved in the other (ADR 0072).
 */
export async function openNewWindow(target?: string): Promise<void> {
	if (await guarded(() => backend.newWindow(target))) return;
	if (!inApp) notify("In the browser SSL Studio has one window. The app opens more.");
}

/** Restarts the language server (re-resolving `lspPath`) and refreshes `state.info` so Settings and StatusBar stay current. */
export async function restartLsp(): Promise<void> {
	const seq = openSeq;
	const myInfoSeq = ++infoRefreshSeq;
	await guarded(async () => {
		await backend.lspRestart();
		const next = await backend.info();
		if (myInfoSeq !== infoRefreshSeq) return;
		if (next && seq === openSeq) setState((s) => { s.info = next; });
	});
}

/** Refreshes `state.info` (LSP and opencode availability) after changing tool or server URL settings. */
export async function refreshInfo(): Promise<void> {
	const seq = openSeq;
	const myInfoSeq = ++infoRefreshSeq;
	await guarded(async () => {
		const next = await backend.info();
		if (next && seq === openSeq && myInfoSeq === infoRefreshSeq) setState((s) => { s.info = next; });
	});
}

// --- the tabs a folder was left with ---------------------------------------------

/** False while a folder is being opened: its tabs are not yet the ones to remember. */
const [tabsReady, setTabsReady] = createSignal(false);
let tabsReadyNow = false;
const setTabsReadyFlag = (v: boolean) => {
	tabsReadyNow = v;
	setTabsReady(v);
};
export const isTabsReady = tabsReady;

/** Keeps which files are open in this folder, for the next time it is opened. */
export function rememberTabs() {
	const cur = snapshot(state);
	const key = workspaceKey(cur.workspace);
	if (!key || !tabsReadyNow) return;
	// A document with no file yet has its place among the tabs too: it comes back there if it has text that was
	// kept (ADR 0042), and one left empty has nothing to come back with and is passed over (restoreTabs).
	backend.tabsKeep(key, packTabs(cur.groups, cur.activeGroup)).catch((e) => log(`which files are open could not be kept: ${e instanceof Error ? e.message : String(e)}`));
}

// --- the place each file was left at ------------------------------------------------------

let places: { root: string; at: Map<string, FilePlace> } | null = null;
let placesTimer: ReturnType<typeof setTimeout> | undefined;
const placesOf = (root: string) => (places?.root === root ? places : (places = { root, at: unpackPlaces(recall(placesKey(root))) })).at;

/** A file that both halves of the window show has a place in each, kept beside its own by the number of the half. */
const inHalf = (path: string, group: number) => `${path}\n${group}`;

function writePlaces() {
	clearTimeout(placesTimer);
	placesTimer = undefined;
	if (!places) return;
	const { workspace, groups } = snapshot(state);
	const here = places.root === workspaceKey(workspace);
	// With one half left there is nothing to tell apart any more.
	if (here && tabsReadyNow && groups.length < 2) for (const key of [...places.at.keys()]) if (key.includes("\n")) places.at.delete(key);
	const at = new Map(places.at);
	// The half that moved last is not the one that is left when a half is closed.
	const shown = here ? placesShown() : [];
	for (const { path, group, place } of shown)
		if (shown.some((other) => other.path === path && other.group !== group)) at.set(inHalf(path, group), place);
		else if (at.has(path)) places.at.set(path, place), at.set(path, place);
	remember(placesKey(places.root), packPlaces(at));
}
const writePlacesSoon = () => void (placesTimer ??= setTimeout(writePlaces, 500));

/** Keeps where the cursor and the scroll are in a file, for the next time the folder is opened, and for a view of another kind. */
export function rememberPlace(path: string, place: FilePlace) {
	const root = workspaceKey(snapshot(state).workspace);
	if (!root || !tabsReadyNow) return;
	// Another folder's, still waiting to be written.
	if (places && places.root !== root) writePlaces();
	const at = placesOf(root);
	// Put last: the files used longest ago are the ones let go.
	at.delete(path);
	at.set(path, place);
	writePlacesSoon();
}

/** A file that was closed opens at its top the next time, as it does within a session. */
function forgetPlace(path: string) {
	const root = workspaceKey(snapshot(state).workspace);
	if (!root || !tabsReadyNow) return;
	const at = placesOf(root);
	for (const key of [...at.keys()]) if (key === path || key.startsWith(`${path}\n`)) at.delete(key), writePlacesSoon();
}

/** Where a file was left the last time; nothing for one that was closed since, or never opened. */
export function rememberedPlace(path: string): FilePlace | undefined {
	const root = workspaceKey(snapshot(state).workspace);
	return root ? placesOf(root).get(path) : undefined;
}

/** Where it was left in this half of the window, if both showed it the last time. That counts once, and before where the other half is. */
export function takePlaceInHalf(path: string, group = 0): FilePlace | undefined {
	const root = workspaceKey(snapshot(state).workspace);
	const [at, key] = [root ? placesOf(root) : undefined, inHalf(path, group)];
	const place = at?.get(key);
	at?.delete(key);
	return place;
}

if (typeof window !== "undefined") window.addEventListener?.("pagehide", writePlaces);

/** The side panels there are, and the bottom ones: what a kept choice must be one of. */
const LEFT_VIEWS: readonly PanelId[] = ["explorer", "objects", "palette", "reference", "search", "history", "health", "agent", "docs", "git", "debug"];
const BOTTOM_VIEWS: readonly BottomView[] = ["problems", "output", "terminal", "debug"];

/** Keeps which side panel, bottom panel and right panel are showing in this folder, for the next time it is opened. */
export function rememberViews() {
	const cur = snapshot(state);
	const key = workspaceKey(cur.workspace);
	if (key && tabsReadyNow) remember(viewsKey(key), packViews(cur.leftView, cur.bottomView, cur.rightView));
}

/**
 * Opens again what was open in this folder last time. A file that has gone
 * since, or is no longer inside the folder, is passed over without a word.
 */
const SKIP_TABS_ONCE = "ssl-studio.skipTabsOnce";

/**
 * Reloads the window with no tabs reopened. The way out when a restored tab is what keeps failing: the error card
 * (main.tsx) offers it, since a plain reload would open the same tab and fail the same way.
 */
export function reloadWithoutTabs() {
	try {
		sessionStorage.setItem(SKIP_TABS_ONCE, "1");
	} catch {
		// No session storage: the reload still happens, with the tabs.
	}
	window.location.reload();
	// Still here a moment later: the reload did not happen. The request goes with it, so that a later, ordinary
	// reload reopens the tabs as usual.
	setTimeout(() => {
		try {
			sessionStorage.removeItem(SKIP_TABS_ONCE);
		} catch {
			// Nothing was stored.
		}
	}, 2000);
}

function takeSkipTabsOnce(): boolean {
	try {
		const asked = sessionStorage.getItem(SKIP_TABS_ONCE) === "1";
		sessionStorage.removeItem(SKIP_TABS_ONCE);
		return asked;
	} catch {
		return false;
	}
}

export async function restoreTabs() {
	const seq = ++restoreTabsSeq;
	const startEpoch = workspaceResetEpoch();
	const curStart = snapshot(state);
	const wsStart = curStart.workspace;
	const root = workspaceKey(wsStart);
	const isCurrent = () =>
		seq === restoreTabsSeq &&
		workspaceResetEpoch() === startEpoch &&
		workspaceKey(snapshot(state).workspace) === root;
	// A self-test starts from no tabs remembered, and leaves none behind for the next run. What was unsaved when
	// the folder was left comes back in one too (ADR 0042): the check of the close reads it (selftestClose.ts).
	if (curStart.info?.selftest || curStart.info?.selftestClose) {
		if (root && (await recallUnsaved(root, isCurrent))) await openKeptPending(root, isCurrent);
		return;
	}
	// Asked for once, by the error card: the panels come back, the files do not, and what is remembered below is
	// then the empty set, so the tab that failed is not reopened next time either.
	const skipTabs = takeSkipTabsOnce();
	setTabsReadyFlag(false);
	try {
		// What was unsaved when the folder was left, before any of its files is read: a file that is opened below
		// opens with the text it was left with.
		const wereOpen = root && !skipTabs ? recallTabs(root) : null;
		if (root && !(await recallUnsaved(root, isCurrent))) return;
		const saved = unpackTabs(await wereOpen);
		if (!isCurrent()) return;
		// The panels first: they are there at once, and the files take a moment to read.
		const views = root ? unpackViews(recall(viewsKey(root)), LEFT_VIEWS, BOTTOM_VIEWS) : {};
		if (views.left || views.bottom || views.right) {
			setState((s) => {
				if (views.left) s.leftView = views.left as PanelId;
				if (views.bottom) s.bottomView = views.bottom as BottomView;
				// Where it is no longer docked on the right, the window's layout shows another that is (App.tsx).
				if (views.right) s.rightView = views.right as PanelId;
			});
		}
		if (root && skipTabs && keptPending.size) {
			// The files do not come back this once, and so neither do those with unsaved text: one of them may be
			// the tab that failed. Their text stays kept, and that it is there is said.
			const pending = [...keptPending.keys()];
			const btnEpoch = startEpoch;
			notify(`Unsaved text is kept for ${namesOf(pending)}. It comes back when ${pending.length === 1 ? "the file" : "a file"} is opened.`, "info", {
				label: "Open",
				run: () => void openKeptPending(root, () => workspaceResetEpoch() === btnEpoch && workspaceKey(snapshot(state).workspace) === root),
			});
		}
		if (root && !saved && !skipTabs) await openKeptPending(root, isCurrent);
		if (!root || !saved || !isCurrent()) return;
		const read: string[][] = [];
		for (const group of saved.groups) {
			const tabs: string[] = [];
			read.push(tabs);
			for (const path of group.tabs) {
				if (!isCurrent()) return;
				// A document with no file yet comes back where it was, if it was left with text.
				if (isUntitled(path)) {
					const kept = keptPending.get(path);
					// In the second half it is there already.
					if ((kept && attachUntitledKept(kept)) || docs.has(path)) tabs.push(path);
					continue;
				}
				if (!isInsideWorkspace(path, snapshot(state).workspace)) continue;
				try {
					const loadedDoc = await loadDoc(path, true);
					if (!loadedDoc) {
						if (!isCurrent()) return;
						continue;
					}
					const loaded = loadedDoc.path;
					if (!isCurrent()) {
						letGoIfOnlyRead(loaded);
						return;
					}
					if (!isInsideWorkspace(loaded, snapshot(state).workspace)) {
						letGoIfOnlyRead(loaded);
						continue;
					}
					tabs.push(loaded);
				} catch {
					// Gone, or not readable any more.
				}
			}
		}
		// The folder may have been changed for another while these were read.
		if (!isCurrent()) return;
		// All sides at once, with the one in use: an editor takes the keyboard as it comes up when it is that one. Side by
		// side, one after another, the first had it for good, and what was typed there was not what a save wrote.
		setState((s) => {
			// A tab may have been opened meanwhile: then that is where the person is.
			const opened = Boolean(s.groups[s.activeGroup]?.active);
			const groups = s.groups.map((group) => ({ ...group }));
			for (const [index, group] of saved.groups.entries()) {
				// A file may have gone while the others were read: it is no longer there to have a tab.
				const tabs = read[index]!.filter((path) => docs.has(path));
				while (groups.length <= index) groups.push({ tabs: [], active: null });
				const cur = groups[index]!;
				const pinned = (group.pinned ?? []).map(canonical).filter((path) => tabs.includes(path));
				const last = group.active && tabs.includes(canonical(group.active)) ? canonical(group.active) : (tabs.at(-1) ?? null);
				// The pinned stand first, also before a tab that was opened while these were being read.
				const all = [...new Set([...pinned, ...cur.tabs, ...tabs])];
				groups[index] = { ...cur, tabs: all, active: cur.active ?? last, ...(pinned.length ? { pinned } : {}) };
			}
			// A side none of whose files is there any more goes, but for the only one.
			const used = groups.filter((group) => group.tabs.length);
			const inUse = groups[opened ? s.activeGroup : saved.activeGroup];
			s.groups = used.length ? used : groups.slice(0, 1);
			s.activeGroup = Math.max(0, used.findIndex((group) => group === inUse));
		});
		// Unsaved text of a file that had no tab among those (a crash may have come between the two, and a list of
		// tabs may not read: one may be there without the other) gets a tab of its own.
		await openKeptPending(root, isCurrent);
	} finally {
		if (isCurrent()) {
			if (root && recentFilesSig().length === 0) {
				const cur = snapshot(state);
				const ordered: string[] = [];
				const active = cur.groups[cur.activeGroup]?.active;
				if (active && !isUntitled(active) && isInsideWorkspace(active, cur.workspace)) ordered.push(canonical(active));
				for (const g of cur.groups) {
					for (const tab of g.tabs) {
						if (!isUntitled(tab) && isInsideWorkspace(tab, cur.workspace)) {
							const c = canonical(tab);
							if (!ordered.includes(c)) ordered.push(c);
						}
					}
				}
				if (ordered.length) {
					const seeded = ordered.slice(0, MAX_RECENT_FILES);
					setRecentFilesSig(seeded);
					persistRecentFiles(root, seeded);
				}
			}
			sayKeptRestored();
			setTabsReadyFlag(true);
			rememberTabs();
			rememberViews();
		}
	}
}

/** Which files were open there. Where it cannot be read the folder opens with none, but for those with unsaved text. */
const recallTabs = (root: string) =>
	backend.tabsKept(root).catch((e) => {
		log(`which files were open in ${baseName(root)} could not be read: ${e instanceof Error ? e.message : String(e)}`);
		return null;
	});

/**
 * Asks the backend for the unsaved text it kept for this folder, and puts it where a file that is opened finds it
 * (loadDoc). Says whether the folder is still the open one. Text that cannot be asked for is not lost by that: it
 * stays kept, and the files open as they are on disk.
 */
async function recallUnsaved(root: string, isCurrent: () => boolean = () => workspaceKey(snapshot(state).workspace) === root): Promise<boolean> {
	const epoch = keptEpoch;
	let kept: KeptText[] = [];
	try {
		kept = (await backend.unsavedKept()) ?? [];
	} catch (e) {
		log(`the unsaved text kept for ${baseName(root)} could not be read: ${e instanceof Error ? e.message : String(e)}`);
	}
	const curWs = snapshot(state).workspace;
	if (epoch !== keptEpoch || !isCurrent()) return false;
	for (const each of Array.isArray(kept) ? kept : []) {
		if (!each || typeof each.path !== "string" || typeof each.text !== "string") continue;
		const path = canonical(each.path);
		if (isUntitled(path) || isInsideWorkspace(path, curWs)) keptPending.set(path, { ...each, path });
	}
	return true;
}

/** What came back unsaved from last time with something to say of it: the file changed on disk since, or is gone. */
let keptRestored: { path: string; file: "changed" | "gone" }[] = [];

/** Says it, once for all the files a folder came back with. */
function sayKeptRestored() {
	const of = (file: "changed" | "gone") => keptRestored.filter((each) => each.file === file).map((each) => each.path);
	const changed = of("changed");
	const gone = of("gone");
	keptRestored = [];
	if (changed.length) notifyMarked("changed", changed, `${namesOf(changed)} changed on disk while ${changed.length === 1 ? "its" : "their"} unsaved text was kept. The unsaved text is open: saving will ask which to keep.`);
	if (gone.length) notifyMarked("gone", gone, `${namesOf(gone)} ${gone.length === 1 ? "is" : "are"} no longer on disk. ${gone.length === 1 ? "Its" : "Their"} unsaved text is open: save to put the ${gone.length === 1 ? "file" : "files"} back.`);
}

/** Opens a tab for each unsaved text that no document has taken up yet, in the group at hand. */
async function openKeptPending(root: string, isCurrent: () => boolean = () => workspaceKey(snapshot(state).workspace) === root) {
	for (const kept of [...keptPending.values()]) {
		if (!isCurrent()) return;
		if (keptPending.get(kept.path) !== kept) continue;
		let path: string;
		if (isUntitled(kept.path)) {
			if (!attachUntitledKept(kept)) continue;
			path = kept.path;
		} else {
			if (!isInsideWorkspace(kept.path, snapshot(state).workspace)) continue;
			try {
				const loadedDoc = await loadDoc(kept.path, true);
				if (!loadedDoc) {
					if (!isCurrent()) return;
					continue;
				}
				path = loadedDoc.path;
			} catch {
				continue;
			}
			if (!isCurrent()) return void letGoIfOnlyRead(path);
			if (!isInsideWorkspace(path, snapshot(state).workspace)) {
				letGoIfOnlyRead(path);
				continue;
			}
			// The file has that text by now: nothing of it is unsaved, and it needs no tab for it.
			if (!snapshot(state).dirty[path]) {
				letGoIfOnlyRead(path);
				continue;
			}
		}
		setState((s) => {
			const g = s.groups[s.activeGroup] ?? s.groups[0];
			if (!g || s.groups.some((each) => each.tabs.includes(path))) return;
			g.tabs.push(path);
			g.active ??= path;
		});
	}
	if (isCurrent()) sayKeptRestored();
}

export async function loadProject() {
	const seq = ++projectLoadSeq;
	const startEpoch = workspaceResetEpoch();
	const startRoot = snapshot(state).workspace?.root;
	const project = await guarded(() => backend.project());
	if (
		project &&
		seq === projectLoadSeq &&
		workspaceResetEpoch() === startEpoch &&
		snapshot(state).workspace?.root === startRoot
	) {
		setState((s) => {
			s.project = project;
		});
	}
}

/**
 * Reads the settings. `fresh` is for a folder that has just been opened: everything is taken as it is on disk. A
 * later reading (a setting saved, project.toml changed) keeps the layout on screen, which is the view's own and may
 * not be on disk yet (see saveSetting).
 */
/**
 * The settings files last said to be unreadable. Settings are read often, and a file broken by hand stays broken
 * until it is mended: each is said when it is first found so, and again only once it has read well in between.
 */
let settingsProblemsSaid: readonly string[] = [];

/** A reading's word on which settings files do not read: those not yet said are said, and those that read again are forgotten. */
function saySettingsProblems(problems: readonly string[]) {
	for (const problem of problems) if (!settingsProblemsSaid.includes(problem)) notify(problem, "error");
	settingsProblemsSaid = problems;
}

/** Asks the backend once more which settings files do not read, for the record alone: the settings on screen are not touched. */
async function recheckSettingsProblems() {
	const startEpoch = workspaceResetEpoch();
	const startKey = workspaceKeyOf(snapshot(state).workspace);
	const read = await backend.settings().catch(() => null);
	if (read && workspaceResetEpoch() === startEpoch && workspaceKeyOf(snapshot(state).workspace) === startKey) {
		saySettingsProblems(read.problems ?? []);
	}
}

/** Workspace-level effective settings (User + Workspace, without a specific Folder override). */
let workspaceBaseSettings: Settings = structuredClone(DEFAULT_SETTINGS);
/** Cached per-folder effective settings keyed by canonical folder path (User + Workspace + Folder). */
const folderEffectiveSettings = new Map<string, Settings>();
const [folderSettingsVersion, setFolderSettingsVersion] = createSignal(0);
export const folderSettingsNonce = folderSettingsVersion;

/** Non-reactive effective settings lookup for `path` (safe inside imperative code & `createEffect` `effectFn`). */
function resolveEffectiveSettingsForPath(path: string | null | undefined, ws: Workspace | null = snapshot(state).workspace): Settings {
	if (path && !isUntitled(path) && ws) {
		const folder = folderForPath(path, ws);
		if (folder) {
			const cached = folderEffectiveSettings.get(canonical(folder.path));
			if (cached) return cached;
		}
	}
	return workspaceBaseSettings;
}

/** Effective settings resolved for `path` (applying per-folder overrides when present). */
export function effectiveSettingsForPath(path: string | null | undefined, ws: Workspace | null = snapshot(state).workspace): Settings {
	void folderSettingsVersion();
	return resolveEffectiveSettingsForPath(path, ws);
}

/** Non-reactive live settings lookup for `path` (safe inside imperative callbacks, `save()`, and `createEffect` `effectFn`; N-6). */
export function resolveLiveSettingsForPath(path: string | null | undefined, ws: Workspace | null = snapshot(state).workspace): Settings {
	if (path && !isUntitled(path) && ws && (ws.workspaceFile || workspaceFoldersOf(ws).length > 1)) {
		const folder = folderForPath(path, ws);
		if (folder) {
			const cached = folderEffectiveSettings.get(canonical(folder.path));
			if (cached) return cached;
		}
	}
	return snapshot(state).settings;
}

/** Live effective settings for a document path: per-folder override in multi-root workspaces, else reactive `state.settings`. */
export function liveSettingsForPath(path: string | null | undefined, ws: Workspace | null = snapshot(state).workspace): Settings {
	void folderSettingsVersion();
	if (path && !isUntitled(path) && ws && (ws.workspaceFile || workspaceFoldersOf(ws).length > 1)) {
		const folder = folderForPath(path, ws);
		if (folder) {
			const cached = folderEffectiveSettings.get(canonical(folder.path));
			if (cached) return cached;
		}
	}
	return state.settings;
}

/**
 * Updates `sqlDialect` for the active SQL document without clobbering unrelated scopes. Inspects the
 * effective settings layers (`user` < `workspace` < `folder`) first so a secondary folder override only
 * writes to that folder (or refuses cleanly if read-only) and never mutates `.ssl-workspace` or Primary
 * folder settings. Returns true only when the effective dialect for `path` actually changed to `dialect`.
 */
export async function applySqlDialectForPath(dialect: SqlDialect, path: string | null | undefined): Promise<boolean> {
	if (fixedSqlDialectFor(path ?? undefined)) return false;
	const startEpoch = workspaceResetEpoch();
	const ws = snapshot(state).workspace;
	const startKey = workspaceKeyOf(ws);
	const folder = ws && path && !isUntitled(path) ? folderForPath(path, ws) : null;
	const isDistinctFolder = Boolean(folder && ws && (Boolean(ws.workspaceFile) || canonical(folder.path) !== canonical(ws.root)));
	const layers = await backend.settings(folder?.path).catch(() => null);
	const liveWs = snapshot(state).workspace;
	if (workspaceResetEpoch() !== startEpoch || workspaceKeyOf(liveWs) !== startKey) return false;
	const liveFolder = liveWs && path && !isUntitled(path) ? folderForPath(path, liveWs) : null;
	if (folder && (!liveFolder || canonical(liveFolder.path) !== canonical(folder.path))) return false;
	const effectiveDialectNow = () => {
		const curWs = snapshot(state).workspace;
		const eff = liveWs && (liveWs.workspaceFile || workspaceFoldersOf(liveWs).length > 1)
			? resolveEffectiveSettingsForPath(path, curWs)
			: snapshot(state).settings;
		return eff.sqlDialect;
	};

	// 1. Folder layer overrides sqlDialect for this file -> update ONLY this folder (never touch workspace/Primary).
	if (isDistinctFolder && liveFolder && layers?.folder?.sqlDialect !== undefined) {
		if (isFolderSettingsReadOnly(liveFolder.path, liveWs)) {
			const actual = sqlDialectInfo(effectiveDialectNow());
			notify(`Cannot switch SQL dialect: “${liveFolder.name}” is read-only and its folder settings keep ${actual.label} active.`, "error");
			return false;
		}
		const savedFolder = await saveSetting({ sqlDialect: dialect }, "folder", liveFolder.path);
		return Boolean(savedFolder && effectiveDialectNow() === dialect);
	}

	// 2. Workspace layer overrides sqlDialect -> update Workspace if writable, else distinct writable Folder, else refuse cleanly.
	if (liveWs && layers?.workspace?.sqlDialect !== undefined) {
		if (!isWorkspaceSettingsReadOnly(liveWs)) {
			const savedWs = await saveSetting({ sqlDialect: dialect }, "workspace");
			return Boolean(savedWs && effectiveDialectNow() === dialect);
		}
		if (isDistinctFolder && liveFolder && !isFolderSettingsReadOnly(liveFolder.path, liveWs)) {
			const savedFolder = await saveSetting({ sqlDialect: dialect }, "folder", liveFolder.path);
			return Boolean(savedFolder && effectiveDialectNow() === dialect);
		}
		const actual = sqlDialectInfo(effectiveDialectNow());
		notify(`Cannot switch SQL dialect: read-only workspace settings keep ${actual.label} active.`, "error");
		return false;
	}

	// 3. No Workspace/Folder override -> write User scope only.
	const savedUser = await saveSetting({ sqlDialect: dialect });
	if (!savedUser) return false;
	if (effectiveDialectNow() === dialect) return true;
	const actual = sqlDialectInfo(effectiveDialectNow());
	notify(`Saved user SQL dialect, but a read-only workspace or folder override still keeps ${actual.label} active.`, "error");
	return false;
}

/** Applies the active editor file's effective folder settings onto `state.settings` without altering `layout`. */
export function syncActiveFolderSettings(ws: Workspace | null = snapshot(state).workspace) {
	const cur = snapshot(state);
	const active = cur.groups[cur.activeGroup]?.active ?? null;
	const target = resolveEffectiveSettingsForPath(active, ws);
	const { layout: _onDisk, ...rest } = target;
	setState((s) => {
		reconcile({ ...rest, layout: snapshot(s.settings.layout) }, null)(s.settings);
	});
}

async function refreshFolderSettingsCache(ws: Workspace | null, startKey: string | null, startEpoch = workspaceResetEpoch()): Promise<void> {
	const seq = ++folderSettingsCacheSeq;
	if (!ws) {
		folderEffectiveSettings.clear();
		setFolderSettingsVersion((v) => v + 1);
		return;
	}
	const folders = workspaceFoldersOf(ws);
	if (!ws.workspaceFile && folders.length <= 1) {
		folderEffectiveSettings.clear();
		setFolderSettingsVersion((v) => v + 1);
		return;
	}
	const entries = await Promise.all(
		folders.map((folder) =>
			backend
				.settings(folder.path)
				.then((res) => [canonical(folder.path), structuredClone(res.effective)] as const)
				.catch(() => null),
		),
	);
	const liveWs = snapshot(state).workspace;
	if (seq !== folderSettingsCacheSeq || workspaceResetEpoch() !== startEpoch || workspaceKeyOf(liveWs) !== startKey) return;
	const activeFolders = new Set(workspaceFoldersOf(liveWs).map((f) => canonical(f.path)));
	folderEffectiveSettings.clear();
	for (const entry of entries) {
		if (entry && activeFolders.has(entry[0])) folderEffectiveSettings.set(entry[0], entry[1]);
	}
	setFolderSettingsVersion((v) => v + 1);
}

export async function loadSettings(fresh = false) {
	const seq = ++loadSettingsSeq;
	const startEpoch = workspaceResetEpoch();
	const startWs = snapshot(state).workspace;
	const startKey = workspaceKeyOf(startWs);
	const isCurrent = () =>
		seq === loadSettingsSeq &&
		workspaceResetEpoch() === startEpoch &&
		workspaceKeyOf(snapshot(state).workspace) === startKey;
	const [{ effective, problems = [] }, themes] = await Promise.all([backend.settings(), backend.themes()]);
	if (!isCurrent()) return;
	// A settings file with a slip in it gives none of its settings. Without a word here the app started with the
	// defaults and the person's own settings seemed lost, until the next change of a setting was refused.
	saySettingsProblems(problems);
	workspaceBaseSettings = structuredClone(effective);
	knownSaved = { key: startKey, settings: structuredClone(effective) };
	await refreshFolderSettingsCache(snapshot(state).workspace, startKey, startEpoch);
	if (!isCurrent()) return;
	const cur = snapshot(state);
	const active = cur.groups[cur.activeGroup]?.active ?? null;
	const activeEffective = resolveEffectiveSettingsForPath(active, cur.workspace);
	const wsKey = cur.workspace ? workspaceKeyOf(cur.workspace) : null;
	// Where the panels stand is kept on this computer alone: a layout in a settings file is somebody else's (ADR 0083).
	const usual: Settings["layout"] = { ...structuredClone(DEFAULT_SETTINGS.layout), ...(wsKey ? recallLocalLayout(wsKey) : null) };
	const { layout: _onDisk, ...rest } = activeEffective;
	setState((s) => {
		reconcile({ ...rest, layout: fresh ? usual : snapshot(s.settings.layout) }, null)(s.settings);
		s.themes = themes;
	});
}

/**
 * The settings whose whole value is worked out here from the one on screen and saved whole: the shortcuts, the
 * regions' colours, the models marked as the user's own. Two such changes in one moment (two shortcuts cleared by
 * one gesture) would each be worked out from the value before either, and the later would write the earlier away,
 * however orderly the saving. So the new value is on screen at once, where the next change is worked out from it.
 */
const WORKED_OUT_HERE = ["keys", "editorKeys", "markdownKeys", "regionColors", "agentOwnModels"] as const;
/** How many saves of settings have been asked for: tells the answer to the last from the answers before it. */
let settingsAsked = 0;
/** How many of them have not answered yet, and whether one of those that have, failed. */
let settingsOut = 0;
let settingFailed = false;
/**
 * The settings as they were last known to be saved, and the workspace key they were read in: from the last reading of
 * them, or the last save that answered. What a failed save is put back to when the disk cannot be read either.
 * A copy: the settings on screen are changed in place, and must not take this with them.
 */
let knownSaved: { key: string | null; settings: Settings } | null = null;

/**
 * Saves a setting, and answers with the settings as the save left them (nothing when it failed, which has been
 * said): what to ask whether the setting took, since what is on screen may by then be a later save's.
 */
export async function saveSetting(patch: SettingsPatch, scope: SettingsScope = "user", folderRoot?: string): Promise<Settings | undefined> {
	const startEpoch = workspaceResetEpoch();
	const startWs = snapshot(state).workspace;
	const startKey = workspaceKeyOf(startWs);
	const startRoot = startWs?.root;
	// Snapshot and clone before incrementing settingsOut so a proxy or uncloneable input never leaks settingsOut > 0.
	const immediate: Partial<Record<(typeof WORKED_OUT_HERE)[number], unknown>> = {};
	let hasImmediate = false;
	for (const key of WORKED_OUT_HERE) {
		if (patch[key] !== undefined && patch[key] !== null) {
			immediate[key] = structuredClone(snapshot(patch[key]));
			hasImmediate = true;
		}
	}
	const plainPatch = snapshot(patch);
	const mine = ++settingsAsked;
	settingsOut++;
	let effective: Settings | undefined;
	try {
		if (hasImmediate) {
			setState((s) => {
				for (const key of WORKED_OUT_HERE) {
					if (key in immediate) {
						const val = immediate[key];
						const target = (s.settings as any)[key];
						if (target && typeof target === "object" && val && typeof val === "object" && Array.isArray(target) === Array.isArray(val)) {
							reconcile(val, null)(target);
						} else {
							(s.settings as any)[key] = val;
						}
					}
				}
			});
			// Preserve the WORKED_OUT_HERE synchronous visibility contract across back-to-back writes in one tick.
			flush();
		}
		effective = await guarded(() => (folderRoot !== undefined ? backend.saveSettings(scope, plainPatch, folderRoot) : backend.saveSettings(scope, plainPatch)));
	} finally {
		settingsOut--;
	}
	const curWsAfter = snapshot(state).workspace;
	const sameWorkspace = workspaceResetEpoch() === startEpoch && workspaceKeyOf(curWsAfter) === startKey;
	const isFolderScope = scope === "folder";
	const resolvedFolderRoot = isFolderScope ? (folderRoot ?? startRoot) : undefined;
	const folderStillPresent = Boolean(
		resolvedFolderRoot &&
			curWsAfter &&
			workspaceFoldersOf(curWsAfter).some((f) => canonical(f.path) === canonical(resolvedFolderRoot)),
	);
	// In an untitled multi-root workspace, Primary's `.ssl-studio/settings.json` IS ALSO the Workspace layer
	// inherited by Secondary folders, so saving to Primary in folder scope must refresh workspaceBaseSettings + sibling caches.
	const isSharedUntitledPrimary = Boolean(
		isFolderScope &&
			resolvedFolderRoot &&
			curWsAfter &&
			!curWsAfter.workspaceFile &&
			canonical(resolvedFolderRoot) === canonical(curWsAfter.root),
	);
	if (!effective && sameWorkspace) settingFailed = true;
	// Whether or not it is shown (below): an answer is the settings as the save left them on disk.
	if (effective && sameWorkspace) {
		if (isFolderScope && resolvedFolderRoot && !isSharedUntitledPrimary) {
			if (folderStillPresent) {
				folderEffectiveSettings.set(canonical(resolvedFolderRoot), structuredClone(effective));
				setFolderSettingsVersion((v) => v + 1);
			}
		} else {
			if (isFolderScope && resolvedFolderRoot && folderStillPresent) {
				folderEffectiveSettings.set(canonical(resolvedFolderRoot), structuredClone(effective));
			}
			workspaceBaseSettings = structuredClone(effective);
			knownSaved = { key: startKey, settings: structuredClone(effective) };
		}
	}
	// A file on record as not reading may be the one this save has just written, which then reads again: a file
	// that does not is never written over. Left on record, the same slip made in it later was taken for the one
	// already said, and was not said. Only a reading tells which files still do not read.
	if (effective && sameWorkspace && settingsProblemsSaid.length) void recheckSettingsProblems();
	// Saves land, and answer, in the order they were asked for, and each answer is the settings as they then are:
	// the answer to a save asked for after this one holds this one's change too, and this older answer is not put
	// over what has been shown since.
	if (effective && sameWorkspace) {
		if (isFolderScope && resolvedFolderRoot && !isSharedUntitledPrimary) {
			if (folderStillPresent) {
				const cur = snapshot(state);
				const active = cur.groups[cur.activeGroup]?.active ?? null;
				const activeFolder = active && !isUntitled(active) ? folderForPath(active, cur.workspace) : null;
				if (mine === settingsAsked && activeFolder && canonical(activeFolder.path) === canonical(resolvedFolderRoot)) {
					const { layout: _onDisk, ...rest } = effective;
					setState((s) => {
						reconcile({ ...rest, layout: snapshot(s.settings.layout) }, null)(s.settings);
					});
				}
				if ("ssl" in plainPatch || "stylePreset" in plainPatch) {
					session.configure();
					setHouseIndentEverywhere();
				}
			}
		} else {
			const wsNow = snapshot(state).workspace;
			if (wsNow && (wsNow.workspaceFile || workspaceFoldersOf(wsNow).length > 1)) {
				await refreshFolderSettingsCache(wsNow, startKey, startEpoch);
			}
			if (mine === settingsAsked && workspaceResetEpoch() === startEpoch && workspaceKeyOf(snapshot(state).workspace) === startKey) {
				const cur = snapshot(state);
				const active = cur.groups[cur.activeGroup]?.active ?? null;
				const activeTarget = resolveEffectiveSettingsForPath(active, cur.workspace);
				// What comes back is the settings as they are on disk. The layout is the view's own and
				// is not kept there (ADR 0083): one that a file has must not come back over the one on screen.
				const { layout: _onDisk, ...rest } = activeTarget;
				setState((s) => {
					reconcile("layout" in patch ? { ...activeTarget, layout: effective.layout } : { ...rest, layout: snapshot(s.settings.layout) }, null)(s.settings);
				});
			}
			if (isSharedUntitledPrimary && workspaceResetEpoch() === startEpoch && ("ssl" in plainPatch || "stylePreset" in plainPatch)) {
				session.configure();
				setHouseIndentEverywhere();
			}
		}
	}
	// A save that failed has said so. What is on screen may then hold a value shown at once that was never saved,
	// or lack one from an answer passed over above: it is put back to what is on disk, once every save asked for
	// has answered (sooner, and a save still on its way would land after the reading and be passed over). Not if
	// another save is asked for while the disk is read: its own answer is the newer.
	if (!settingsOut && settingFailed) {
		settingFailed = false;
		const asked = settingsAsked;
		const rollbackEpoch = workspaceResetEpoch();
		const curWs = snapshot(state).workspace;
		const curKey = workspaceKeyOf(curWs);
		const initialActive = snapshot(state).groups[snapshot(state).activeGroup]?.active ?? null;
		const initialFolder = initialActive && !isUntitled(initialActive) ? folderForPath(initialActive, curWs) : null;
		let unread = "";
		const disk = await backend.settings().then(
			(read) => read.effective,
			(e) => void (unread = String(e?.message ?? e)),
		);
		if (disk && curWs && (curWs.workspaceFile || workspaceFoldersOf(curWs).length > 1)) {
			await refreshFolderSettingsCache(curWs, curKey, rollbackEpoch);
		}
		if (asked === settingsAsked && workspaceResetEpoch() === rollbackEpoch && workspaceKeyOf(snapshot(state).workspace) === curKey) {
			if (disk) {
				workspaceBaseSettings = structuredClone(disk);
				knownSaved = { key: curKey, settings: structuredClone(disk) };
			}
			const cur = snapshot(state);
			const active = cur.groups[cur.activeGroup]?.active ?? null;
			const activeFolder = active && !isUntitled(active) ? folderForPath(active, cur.workspace) : initialFolder;
			const cachedFolder = activeFolder ? folderEffectiveSettings.get(canonical(activeFolder.path)) : undefined;
			// The disk could not be read either: what was last known to be saved is what is shown, and that is said.
			// Left as it was, the value that was never saved stayed on screen as though it had been.
			const saved = disk
				? resolveEffectiveSettingsForPath(active, cur.workspace)
				: (cachedFolder
					? structuredClone(cachedFolder)
					: knownSaved && knownSaved.key === curKey
						? structuredClone(knownSaved.settings)
						: undefined);
			if (saved) {
				const { layout: _onDisk, ...rest } = saved;
				setState((s) => {
					reconcile({ ...rest, layout: snapshot(s.settings.layout) }, null)(s.settings);
				});
			}
			if (!disk) notify(`The settings could not be read back after the save failed (${unread || "no answer"}). ${saved ? "What is shown is what was last known to be saved." : "What is shown may not be what is saved."}`, "error");
		}
	}
	return effective;
}

// --- documents ---------------------------------------------------------------

/** True for floating untitled buffers that have not been saved to disk yet. */
export const isUntitled = (path: string | null | undefined): path is string => Boolean(path && path.startsWith("untitled:"));
export const displayName = (path: string) => (isUntitled(path) ? path.slice("untitled:".length) : baseName(path));

/** Plan view mode by file type per group (Source | Text | Chart). Defaults to Chart. */
export function planMode(path: string, group?: number): PlanViewMode {
	return shownAsText(path, group) ? "source" : groupPlanMode(group ?? state.activeGroup);
}

export function setPlanMode(path: string, mode: PlanViewMode, group?: number) {
	viewChosen(path, group);
	setState((s) => {
		const g = group ?? s.activeGroup;
		// The view set here is the one that plans open in from then on. The other half of a split, which may never have been
		// given one, stays as it is: it was turned too.
		for (const each of s.groups) each.planMode ??= resolvePlanMode(undefined, s.planViewMode);
		if (s.groups[g]) s.groups[g]!.planMode = mode;
		if (shouldUpdateDefaultMode(group, s.groups.length)) {
			s.planViewMode = mode;
			remember(PLAN_MODE_KEY, mode);
		}
	});
}

/**
 * Files in conflict. They open as text whatever a half shows others as: git's marks for the two sides are lines, which a
 * table took for rows and Live view for a quote. With each the halves in which the user turned it to another view: there
 * it stays so.
 */
const [conflicted, setConflicted] = createSignal<ReadonlyMap<string, ReadonlySet<number>>>(new Map());
/** The files in conflict as git last said. One that is not saved yet leaves the list above later than this one. */
let inConflict: readonly string[] = [];
/** A file is to turn to its text once the box that is open in its view is left. */
let turnsLater = false;
/** Whether the open text of a file is not settled, or not saved: git goes by the file alone. */
const unsettled = (path: string) => untrack(() => Boolean(state.dirty[path])) || hasConflictMarks(documents.get(path)?.model.getValue() ?? "");
/**
 * Says which files are in conflict now. One that no longer is has the view of its half again, where it was read as text,
 * once nothing of it is unsaved: whoever types on after a save would type into a table.
 */
export function setConflictedPaths(paths: readonly string[]) {
	inConflict = paths;
	const before = untrack(conflicted);
	const left = [...before.keys()].filter((path) => !paths.includes(path) && unsettled(path));
	const turnsBetween = (from: ReadonlyMap<string, ReadonlySet<number>>, to: ReadonlyMap<string, ReadonlySet<number>>) =>
		untrack(() => state.groups.flatMap(({ active: path }, group) => (path && asTextBy(from, path, group) !== asTextBy(to, path, group) && !ownViewIsText(path, group) ? [{ path, group }] : [])));
	let now = new Map([...paths, ...left].map((path) => [path, before.get(path) ?? new Set<number>()] as const));
	const entering = turnsBetween(before, now).filter(({ path }) => !before.has(path));
	// The view would go with the box that somebody is typing in, and the rest of it into the text.
	const waits = entering.find(({ path }) => boxOpen(path))?.path;
	if (waits) {
		now = new Map([...now].filter(([path]) => before.has(path) || !boxOpen(path)));
		if (!turnsLater) {
			turnsLater = true;
			void boxLeft(waits).then(() => ((turnsLater = false), setConflictedPaths(inConflict)));
		}
	}
	const turned = turnsBetween(before, now);
	const root = workspaceKey(snapshot(state).workspace);
	if (root) for (const { path, group, place } of placesShown()) if (before.has(path) && turned.some((each) => each.path === path && each.group === group)) placesOf(root).set(inHalf(path, group), place);
	// The view goes out of sight with the keyboard in it, and what is typed next would go nowhere.
	const typing = turned.some(({ group }) => group === untrack(() => state.activeGroup)) && Boolean(document.activeElement?.closest?.(".editor-sheet"));
	setConflicted((prev) => (now.size === prev.size && [...now].every(([path, chosen]) => prev.get(path) === chosen) ? prev : now));
	if (typing) queueMicrotask(focusEditor);
}
/** The files that are in conflict, or wait to be saved before they have their view back, each with whether it is unsaved. */
export const conflictsUnsaved = () => [...conflicted().keys()].map((path) => `${path}\t${Boolean(state.dirty[path])}`).join("\n");
const asTextBy = (map: ReadonlyMap<string, ReadonlySet<number>>, path: string, group: number) => map.has(path) && !map.get(path)!.has(group);
/** Whether the group shows a file as its text without a conflict too. */
const ownViewIsText = (path: string, group: number) => {
	const kind = shownAs(path);
	if (kind === "table") return groupTableText(group);
	if (kind === "chart") return groupPlanMode(group) === "source";
	return kind === "document" ? groupMarkdownMode(group) === "source" : !inBlocks(path, group);
};
const groupPlanMode = (group: number) => resolvePlanMode(state.groups[group]?.planMode, state.planViewMode);
const inBlocks = (path: string, group: number) => state.groups[group]?.mode === "blocks" && documents.get(path)?.model.getLanguageId() === "ssl";
const groupMarkdownMode = (group: number) => resolveMarkdownMode(state.groups[group]?.mdMode, state.mdViewMode, state.settings.livePreview);
const groupTableText = (group: number) => resolveTableTextMode(state.groups[group]?.tableText, state.tableTextDefault);
/** Whether a half shows a file as its text because it is in conflict, whatever it shows others as. */
export const shownAsText = (path: string, group = state.activeGroup) => asTextBy(conflicted(), path, group);
const viewChosen = (path: string, group = untrack(() => state.activeGroup)) => {
	const chosen = untrack(conflicted).get(path);
	if (chosen && !chosen.has(group)) setConflicted((prev) => new Map(prev).set(path, new Set([...chosen, group])));
};

/** Whether a half shows a script as blocks or as its text. */
export function editorMode(path: string | null | undefined, group: number): "text" | "blocks" {
	return path && shownAsText(path, group) ? "text" : (state.groups[group]?.mode ?? "text");
}

/** Obsidian-style Markdown mode by file type per group (Source | Live | Read). Allows Live + Read split side-by-side while keeping mode across documents. */
export function markdownMode(path: string, group?: number): MarkdownViewMode {
	return shownAsText(path, group) ? "source" : groupMarkdownMode(group ?? state.activeGroup);
}
export function setMarkdownMode(path: string, mode: MarkdownViewMode, group?: number) {
	viewChosen(path, group);
	setState((s) => {
		const g = group ?? s.activeGroup;
		// As with plans: Ctrl+E in one half of a split turned both.
		for (const each of s.groups) each.mdMode ??= resolveMarkdownMode(undefined, s.mdViewMode, s.settings.livePreview);
		if (s.groups[g]) s.groups[g]!.mdMode = mode;
		if (shouldUpdateDefaultMode(group, s.groups.length)) {
			s.mdViewMode = mode;
			remember(MARKDOWN_MODE_KEY, mode);
		}
	});
}

/** Syncs Source <-> Live when the user toggles the "Markdown live preview" setting (preserving Read mode). */
export function syncLivePreviewMode(enabled: boolean) {
	const from: MarkdownViewMode = enabled ? "source" : "live";
	const to: MarkdownViewMode = enabled ? "live" : "source";
	setState((s) => {
		if (s.mdViewMode === from) {
			s.mdViewMode = to;
			remember(MARKDOWN_MODE_KEY, to);
		}
		for (const g of s.groups) {
			if (g.mdMode === from) g.mdMode = to;
		}
	});
}

/** Table/CSV view mode by file type per group (`true` = plain text, `false` = interactive table). */
export function tableTextMode(path: string, group?: number): boolean {
	return shownAsText(path, group) || groupTableText(group ?? state.activeGroup);
}

export function setTableTextMode(path: string, text: boolean, group?: number) {
	viewChosen(path, group);
	setState((s) => {
		const g = group ?? s.activeGroup;
		for (const each of s.groups) each.tableText ??= resolveTableTextMode(undefined, s.tableTextDefault);
		if (s.groups[g]) s.groups[g]!.tableText = text;
		if (shouldUpdateDefaultMode(group, s.groups.length)) {
			s.tableTextDefault = text;
			remember(TABLE_TEXT_MODE_KEY, String(text));
		}
	});
}

/** One spelling per file: Monaco's (on Windows it lowercases the drive letter). Untitled paths stay as-is. */
export const canonical = (path: string) => (isUntitled(path) ? path : monaco.Uri.file(path).fsPath);

/**
 * What Tab writes in a script: what the script is indented with already, and where it has no indentation yet (a
 * new script, an empty one), what the house style says. Left to the editor's own defaults, a new script was
 * indented with four spaces under a house style of tabs, and the formatter then rewrote every line typed.
 */
function setHouseIndent(model: monaco.editor.ITextModel) {
	if (model.isDisposed()) return;
	const filePath = model.uri.scheme === "file" ? canonical(model.uri.fsPath) : null;
	// In a tab-separated file a tab is what ends a cell: Tab writes one, whatever is set, and nothing is guessed at.
	if (filePath && csvDelimiterForPath(filePath) === "\t") return model.updateOptions({ insertSpaces: false });
	if (model.getLanguageId() !== "ssl") return;
	const ssl = resolveEffectiveSettingsForPath(filePath, snapshot(state).workspace).ssl;
	const size = Number(getPath(ssl, "format.indentSize") ?? SERVER_DEFAULTS.format.indentSize);
	const spaces = (getPath(ssl, "format.indentStyle") ?? SERVER_DEFAULTS.format.indentStyle) === "space";
	model.detectIndentation(spaces, Number.isInteger(size) && size > 0 ? size : 4);
}

/** The same for every script that is open, when the house style has changed. */
export function setHouseIndentEverywhere() {
	for (const doc of docs.values()) setHouseIndent(doc.model);
}

/**
 * "Go to line" in the box at the top of the window, as VS Code has it, for every editor and from anywhere (ADR 0044):
 * the code editor's own box opened inside the editor, unlike every other list of the app's.
 */
export function openLinePicker() {
	const doc = activeDoc();
	if (!doc || doc.binary) return notify(doc ? "The open file is not text: it has no lines to go to." : "Open a file to go to a line of it.");
	setState((s) => {
		s.quickPick = "line";
	});
}

/**
 * Opens a floating untitled buffer (Untitled-1, Untitled-2, ...) that stays in memory until saved. It is plain text
 * until its language is chosen or it is saved, as in VS Code: what is pasted may be a log or a letter (ADR 0070).
 */
export function newUntitled(group = snapshot(state).activeGroup, language = "plaintext"): string {
	const cur = snapshot(state);
	if (!cur.workspace) {
		notify("Open a folder first.");
		return "";
	}
	const targetGroup = Math.max(0, Math.min(group, Math.max(0, cur.groups.length - 1)));
	if (!cur.groups[targetGroup]) return "";
	let n = 1;
	// Not a name that unsaved text is still kept under, either: the two would be one document the next time.
	while (docs.has(`untitled:Untitled-${n}`) || keptPending.has(`untitled:Untitled-${n}`)) n++;
	const path = `untitled:Untitled-${n}`;
	// An earlier one of this name may have been left somewhere.
	forgetPlace(path);
	attachUntitled(path, "", language);
	closeComparison();
	closeReplaceableReview();
	setState((s) => {
		const g = s.groups[targetGroup];
		if (g) {
			if (!g.tabs.includes(path)) g.tabs.push(path);
			g.active = path;
		}
		s.activeGroup = targetGroup;
		s.centerView = "editors";
	});
	onFlush(() => {
		const cur = snapshot(state);
		if (cur.centerView !== "editors" || cur.groups[cur.activeGroup]?.active !== path) return;
		focusEditor();
	});
	return path;
}

/** Makes a model the open document for a name that has no file yet, and follows its edits. With text, it is unsaved from the start. */
function attachUntitled(path: string, text: string, language: string): Doc {
	const uri = monaco.Uri.parse(path);
	const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(text, language, uri);
	const doc: Doc = { path, model, savedVersion: text === "" ? model.getAlternativeVersionId() : -1, savedText: "", mtime: 0 };
	docs.set(path, doc);
	model.onDidChangeContent(() => {
		const dirty = model.getAlternativeVersionId() !== doc.savedVersion && model.getValue() !== doc.savedText;
		markDirty(path, dirty);
		keepUnsavedSoon();
	});
	// A script not yet saved is the language server's to read as well: it is told of it here, or when the
	// document is made a script by its language mode (setDocumentLanguage).
	session.track(model);
	setHouseIndent(model);
	doc.validatorDispose = attachValidator(model, path, language);
	return doc;
}

/**
 * A document with no file yet, as it was left: the text that was kept for it, unsaved (ADR 0042). Says whether
 * it is there now. Its text is on record as kept, so that it is not written again until it changes.
 */
function attachUntitledKept(kept: KeptText): boolean {
	if (keptPending.get(kept.path) === kept) keptPending.delete(kept.path);
	if (docs.has(kept.path)) return true;
	if (!kept.text) return false;
	const doc = attachUntitled(kept.path, kept.text, kept.language || "plaintext");
	keptVersions.set(kept.path, versionNow(doc));
	setState((s) => {
		s.dirty[kept.path] = true;
	});
	return true;
}

/** What was not saved in it is given up: what goes with the lines, as breakpoints do, is where the file has them again. */
function giveUpUnsaved(doc: Doc) {
	if (!doc.binary && !doc.model.isDisposed()) writeAnew(doc.model, doc.savedText, []);
}

/** What a file is shown as, by its name. */
const shownAs = (path: string) => (isPlanPath(path) ? "chart" : isTablePath(path) ? "table" : /\.(md|markdown)$/i.test(path) ? "document" : "code");

/** Where one is in an open file goes along to another path. Each kind of view knows its own places; from one to another the line and the column go. */
function placeGoesAlong(from: string, to: string) {
	placesGoAlong(from, to);
	const place = rememberedPlace(from);
	if (place) rememberPlace(to, place);
	forgetPlace(from);
	if (shownAs(from) !== shownAs(to)) forgetPath(to);
}

/** The file that had this path has another one. Its views kept their places by the first one as they went, and what comes to be there next is a new file. */
function nothingLeftOf(path: string) {
	clearEditorViewStates(path);
	forgetPath(path);
	forgetPlace(path);
}

/** An open file goes on under another path, as `now`: where one is in it, and what can be undone, are there too. Says whether Undo is. */
function goesOnAs(now: Doc, was: Doc): boolean {
	placeGoesAlong(was.path, now.path);
	return carryUndo(was.model, now.model);
}

/** Its view is a new one then, and what had the keyboard in the old one is gone: the new one has it. */
function keyboardGoesAlong() {
	if (typeof document !== "undefined" && document.activeElement === document.body) focusEditor();
}

function disposeDoc(doc: Doc) {
	doc.validatorDispose?.();
	doc.validatorDispose = undefined;
	if (doc.model?.uri) session.untrack(doc.model);
	if (doc.model && !doc.model.isDisposed()) doc.model.dispose();
}

/**
 * Attaches the IDE's own check matching `languageId` (or plan path) using a scoped model
 * proxy so switching language mode cleanly stops timers, listeners, and markers without disposing the model.
 */
function attachValidator(model: monaco.editor.ITextModel, path: string, languageId: string): (() => void) | undefined {
	if (model.isDisposed()) return undefined;
	const wantsPlan = isPlanPath(path) && languageId === "json";
	const wantsDoc = languageId === "markdown";
	// A plan's own check says where it cannot be read (plan/check.ts): one source of findings to a document.
	// JSONC files (.jsonc, .ssl-workspace, .code-workspace) allow comments and trailing commas (ADR 0018, ADR 0056).
	const wantsJson = languageId === "json" && !wantsPlan && !isJsoncPath(path);
	const wantsToml = languageId === "toml";
	const wantsXml = languageId === "xml";
	const wantsColumns = languageId === "ssl" || languageId === "sql";
	if (!wantsPlan && !wantsDoc && !wantsJson && !wantsToml && !wantsXml && !wantsColumns) return undefined;

	let stopped = false;
	let cleaning = false;
	const cleanups: (() => void)[] = [];
	const onDispose = (cb: () => void): monaco.IDisposable => {
		cleanups.push(cb);
		return {
			dispose: () => {
				const idx = cleanups.indexOf(cb);
				if (idx >= 0) cleanups.splice(idx, 1);
			},
		};
	};
	const scoped = new Proxy(model, {
		get(target, prop) {
			// During synchronous cleanup, report the underlying model's real disposal state so
			// `publishFindings(model, owner, null)` still clears Monaco markers on language switch;
			// afterward report disposed so any in-flight async validator (TOML/Plan) drops stale results.
			if (prop === "isDisposed") return () => (stopped && !cleaning) || target.isDisposed();
			if (prop === "onWillDispose") return onDispose;
			const value = Reflect.get(target, prop, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	let returnedDispose: (() => void) | undefined;
	const stop = () => {
		if (stopped) return;
		stopped = true;
		realDisposeSub.dispose();
		cleaning = true;
		try {
			for (const fn of cleanups.splice(0)) fn();
			returnedDispose?.();
		} finally {
			cleaning = false;
		}
	};
	const realDisposeSub = model.onWillDispose(() => stop());
	let raw: unknown;
	if (wantsPlan) raw = trackPlan(scoped);
	else if (wantsDoc) raw = trackDoc(scoped, path);
	else if (wantsJson) raw = trackJson(scoped);
	else if (wantsToml) raw = trackToml(scoped);
	else if (wantsXml) raw = trackXml(scoped);
	else if (wantsColumns) raw = trackColumns(scoped, path);
	if (typeof raw === "function") returnedDispose = raw as () => void;
	else if (raw && typeof (raw as monaco.IDisposable).dispose === "function") returnedDispose = () => (raw as monaco.IDisposable).dispose();
	if (!cleanups.length && !returnedDispose) {
		realDisposeSub.dispose();
		return undefined;
	}
	return stop;
}

/**
 * Marks a document unsaved or not, as an edit of it leaves it. Written only when that changes: the store's own
 * writing of an equal value still set what reads it running, and on every key typed in a script of 1.7 MB that was
 * a quarter of a second.
 */
function markDirty(path: string, dirty: boolean) {
	if (snapshot(state).dirty[path] === dirty) return;
	setState((s) => {
		s.dirty[path] = dirty;
	});
}

/** Makes a model the open document for a path, and follows its edits. */
function attach(path: string, text: string, saved: { text: string; mtime: number }): Doc {
	const uri = monaco.Uri.file(path);
	// A data source that is SQL from its first line opens as SQL. One with SSL directives above its SQL is seen
	// for what it is once the language server has said what it read (`readDataSource`).
	const sqlFrom = isDataSourceName(path) ? sqlBodyStart(text, null) : null;
	const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(text, sqlFrom === null ? languageFor(path) : "sql", uri);
	const doc: Doc = { path, model, savedVersion: text === saved.text ? model.getAlternativeVersionId() : -1, savedText: saved.text, mtime: saved.mtime };
	if (sqlFrom !== null) doc.sqlBodyLine = sqlFrom;
	docs.set(path, doc);
	model.onDidChangeContent(() => {
		const dirty = model.getAlternativeVersionId() !== doc.savedVersion && model.getValue() !== doc.savedText;
		markDirty(path, dirty);
		// A file that is being written in is not one that was only looked at: its tab stays. Asked a moment later: a
		// reload from disk is an edit too, and says the file is unchanged once it is done.
		if (dirty) queueMicrotask(() => snapshot(state).dirty[path] && keepTab(path));
		// And what is unsaved of it is kept, within the second (ADR 0042).
		keepUnsavedSoon();
	});
	session.track(model);
	setHouseIndent(model);
	doc.validatorDispose = attachValidator(model, path, model.getLanguageId());
	if (isDataSourceName(path)) followDataSource(doc);
	return doc;
}

/** The language mode a document has when none is chosen for it: by its name, and for a data source by what it holds. */
function detectedLanguage(doc: Doc): string {
	return isDataSourceName(doc.path) && doc.sqlBodyLine !== undefined ? "sql" : languageFor(doc.path);
}

/** The same for an open document's path: what "Auto Detect" in the language picker goes back to. */
export const detectedLanguageOf = (path: string): string => {
	const doc = docs.get(canonical(path));
	return doc ? detectedLanguage(doc) : languageFor(path);
};

/**
 * Reads an open data source as SQL or as SSL, and shows it in that language mode (ADR 0038).
 *
 * The language server says what it read as SSL (its lexical tokens): nothing of an SQL data source, or its
 * directives alone. What stands below that is the IDE's to read, and is SQL if it opens with an SQL statement
 * (`sqlBodyStart`). With no server to say, only a file that is SQL from its first line is taken for SQL. A mode
 * chosen by hand is left as chosen.
 */
async function readDataSource(doc: Doc): Promise<void> {
	const model = doc.model;
	if (model.isDisposed() || doc.binary || !isDataSourceName(doc.path)) return;
	const version = model.getVersionId();
	const lexical = await session.lexicalTokens(model).catch(() => null);
	if (model.isDisposed() || model.getVersionId() !== version || docs.get(doc.path) !== doc) return;
	const body = sqlBodyStart(model.getValue(), lexical);
	doc.sqlBodyLine = body ?? undefined;
	doc.sqlBodyChecked = lexical !== null;
	if (doc.languageChosen) return;
	const now = model.getLanguageId();
	const want = body === null ? "ssl" : isSqlLanguage(now) ? now : "sql";
	if (now !== want && (now === "ssl" || isSqlLanguage(now))) setDocumentLanguage(doc.path, want, false);
}

/** Reads a data source when it is opened, and again a moment after it is written in. */
function followDataSource(doc: Doc) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const written = doc.model.onDidChangeContent(() => {
		doc.sqlBodyChecked = false;
		clearTimeout(timer);
		timer = setTimeout(() => void readDataSource(doc), 400);
	});
	doc.model.onWillDispose(() => {
		clearTimeout(timer);
		written.dispose();
	});
	void readDataSource(doc);
}

// The server has started, or started again: what it reads of each open data source can be asked now.
session.onReady(() => {
	for (const doc of docs.values()) if (isDataSourceName(doc.path)) void readDataSource(doc);
});

/**
 * The open document for a file, read from disk if it is not open yet. `forTab` is for a file that is being opened
 * in a tab: it opens with the unsaved text that was kept for it, if there is any (ADR 0042). A file that is only
 * read (a definition peeked at) is read as it is on disk, and the kept text waits for its tab.
 */
let viewToCome: ((path: string) => Promise<unknown> | undefined) | undefined;
/** Who brings the view of a file that did not come with the first page (ADR 0136). It is there before the file has a tab, or the tab would first be empty and the place and the keyboard in it lost. */
export const bringViewsBy = (bring: (path: string) => Promise<unknown> | undefined) => (viewToCome = bring);

async function loadDoc(path: string, forTab = false): Promise<Doc | null> {
	path = canonical(path);
	const existing = docs.get(path);
	if (existing) return existing;
	const startEpoch = workspaceResetEpoch();
	const startWs = snapshot(state).workspace;
	const startedInsideWs = Boolean(!isUntitled(path) && startWs && isInsideWorkspace(path, startWs));
	const kept = forTab ? keptPending.get(path) : undefined;
	let file: Awaited<ReturnType<typeof backend.read>> | null = null;
	let unread = "";
	const view = viewToCome?.(path)?.catch(() => undefined);
	try {
		file = await backend.read(path);
	} catch (e: any) {
		// A file that is gone, or does not read, still has the text that was kept for it.
		if (!kept) throw e;
		unread = String(e?.message ?? e);
	}
	// One that cannot be read says so in the tab itself.
	if (view) await view;
	// Drop stale reads if a workspace reset or folder removal happened mid-read so no zombie model or stale didOpen attaches (C3-5).
	const curWsAfter = snapshot(state).workspace;
	if (workspaceResetEpoch() !== startEpoch || (startedInsideWs && !isInsideWorkspace(path, curWsAfter))) {
		return null;
	}
	// Two callers may have asked for the same file while it was being read.
	const known = docs.get(path);
	if (known) return known;
	if (kept && keptPending.get(path) === kept) {
		keptPending.delete(path);
		return attachKept(path, kept, file);
	}
	if (!file) throw new Error(unread);
	const doc = attach(path, file.text, file);
	doc.encoding = file.encoding;
	doc.binary = file.binary;
	return doc;
}

/**
 * A file's document as it was left: the unsaved text that was kept for it, over the file as those edits found it
 * (ADR 0042). It is as if the app had stayed open, so what happened to the file meanwhile is met as it is in an
 * open document: a file that changed on disk is marked, and saving asks which to keep (ADR 0009); one that is gone
 * is put back by saving. A file that has the kept text already has nothing unsaved, and opens as it is.
 */
function attachKept(path: string, kept: KeptText, file: { text: string; mtime: number; encoding?: string; binary?: { size: number; image?: string } } | null): Doc {
	if (file && !file.binary && file.text === kept.text) {
		const doc = attach(path, file.text, file);
		doc.encoding = file.encoding;
		// On record as kept, and not unsaved: the next keep forgets it.
		keptVersions.set(path, { model: doc.model, version: doc.model.getAlternativeVersionId() });
		keepUnsavedSoon(0);
		return doc;
	}
	const same = Boolean(file && !file.binary && kept.saved && file.text === kept.saved.text);
	// With the file as it was, its date now: a file that was only touched has not changed under these edits. With
	// another file there, a date that is not its own, so that saving asks whatever the two dates are.
	const mtime = same ? file!.mtime : kept.saved && kept.saved.mtime !== file?.mtime ? kept.saved.mtime : -1;
	const base = { text: kept.saved?.text ?? "", mtime };
	const doc = attach(path, kept.text, base);
	const fileEncoding = file && !file.binary ? file.encoding : undefined;
	const restoredEncoding =
		!fileEncoding || (kept.encoding && kept.encoding !== "utf-8" && (same || fileEncoding === "utf-8"))
			? (kept.encoding ?? fileEncoding)
			: fileEncoding;
	if (restoredEncoding) doc.encoding = restoredEncoding;
	// The backend has this text already, with this file under it.
	keptVersions.set(path, { model: doc.model, version: doc.model.getAlternativeVersionId() });
	if (kept.saved) keptBases.set(path, { text: kept.saved.text, mtime: kept.saved.mtime, ...(restoredEncoding && restoredEncoding !== "utf-8" ? { encoding: restoredEncoding } : {}) });
	setState((s) => {
		s.dirty[path] = true;
		if (!same) s.conflicts[path] = file ? true : "gone";
	});
	if (!same) keptRestored.push({ path, file: file ? "changed" : "gone" });
	return doc;
}

session.sslSettings = () => snapshot(state).settings.ssl ?? {};
session.sslSettingsForUri = (uri) => {
	if (uri) {
		try {
			const parsed = monaco.Uri.parse(uri);
			if (parsed.scheme === "file") {
				return resolveLiveSettingsForPath(canonical(parsed.fsPath), snapshot(state).workspace).ssl ?? {};
			}
		} catch {
			// Fall back to active workspace SSL settings on malformed URI.
		}
	}
	return snapshot(state).settings.ssl ?? {};
};
session.scratchFolder = () => {
	const cur = snapshot(state);
	const active = cur.groups[cur.activeGroup]?.active;
	return (active && !isUntitled(active) && cur.workspace && folderForPath(active, cur.workspace)?.path) || "";
};
session.isPathReadOnly = (p) => isPathReadOnly(p, snapshot(state).workspace);
session.workspaceFoldersFor = (root) => {
	const ws = snapshot(state).workspace;
	if (ws && canonical(ws.root) === canonical(root)) return workspaceFolders(ws);
	return [{ path: root, name: baseName(root) }];
};

setFormattingHost({
	sqlBodyLine: async (model) => {
		const doc = model.uri.scheme === "file" ? docs.get(canonical(model.uri.fsPath)) : undefined;
		if (!doc) return undefined;
		// Read again now: the text may have been written in since it was last read.
		await readDataSource(doc);
		return doc.sqlBodyLine;
	},
	options: (path) => {
		const s = resolveLiveSettingsForPath(path, snapshot(state).workspace);
		const maxLen = Number(getPath(s.ssl, "format.maxLineLength") ?? SERVER_DEFAULTS.format.maxLineLength);
		return {
			printWidth: maxLen > 0 ? maxLen : SERVER_DEFAULTS.format.maxLineLength,
			sqlDialect: s.sqlDialect ?? DEFAULT_SQL_DIALECT,
			sqlKeywordCase: getPath(s.ssl, "format.sql.keywordCase") ?? SERVER_DEFAULTS.format.sql.keywordCase,
		};
	},
	formatSsl: async (code, path) => {
		if (snapshot(state).lsp.state !== "running") {
			if (untrack(lspStarts)) return { ok: false, error: "The language server is starting. When it runs, ask again to format SSL code.", lspOffline: "starting" };
			return { ok: false, error: "Start or restart the language server to format SSL code.", lspOffline: "not running" };
		}
		try {
			const ws = snapshot(state).workspace;
			const s = resolveLiveSettingsForPath(path, ws);
			const indentStyle = getPath(s.ssl, "format.indentStyle") ?? SERVER_DEFAULTS.format.indentStyle;
			const tabSize = Number(getPath(s.ssl, "format.indentSize") ?? SERVER_DEFAULTS.format.indentSize);
			const input = code.replace(/\r\n/g, "\n");
			const normalized = input.endsWith("\n") ? input : `${input}\n`;
			const folderRoot = path ? folderForPath(path, ws)?.path : undefined;
			const formatted = await session.formatText(normalized, { tabSize, insertSpaces: indentStyle === "space" }, path, folderRoot);
			return { ok: true, text: formatted };
		} catch (err: any) {
			return { ok: false, error: String(err?.message ?? err) };
		}
	},
	isReadOnly: (p) => isPathReadOnly(p, snapshot(state).workspace),
	onError: (error, path) => notify(`Could not format ${displayName(path)}: ${error}`, "error"),
	onNotice: (message) => notify(message),
});

/** Models for files the language server points at (peek, rename) without opening a tab. */
session.ensureModel = async (uri) => {
	const startEpoch = workspaceResetEpoch();
	const path = canonical(monaco.Uri.parse(uri).fsPath);
	const ws = snapshot(state).workspace;
	if (!ws || !isInsideWorkspace(path, ws)) return null;
	const existed = docs.has(path);
	try {
		const doc = await loadDoc(path);
		if (!doc || doc.binary || doc.model.isDisposed()) return null;
		const curWs = snapshot(state).workspace;
		if (workspaceResetEpoch() !== startEpoch || !curWs || !isInsideWorkspace(path, curWs)) {
			if (!existed) letGoIfOnlyRead(path);
			return null;
		}
		return doc.model;
	} catch {
		return null;
	}
};

/**
 * A rename across files changes files that are not open. Each gets a tab, unsaved, behind the one being written in,
 * as VS Code does it: without one, saving the file at hand left the others on disk calling a name that was gone,
 * with nothing on screen to say so. And it is said how many files changed, when any but the one at hand did.
 */
session.onRenamed = (rename) => followRename(rename, () => sayRenamed(rename));
session.onClassRename = (path) => void import("./panels/Explorer").then(({ renameFile }) => renameFile(path));

/** Whether an open document's text is not the one on disk, as it is this moment: `state.dirty` says it a little later. */
export const isUnsaved = (path: string) => {
	const doc = docs.get(path);
	return Boolean(doc) && doc!.model.getAlternativeVersionId() !== doc!.savedVersion && doc!.model.getValue() !== doc!.savedText;
};

/** Opens what a rename changed, and says so. Gives the notices it said it with. */
function sayRenamed({ files, from, to, said: words }: Renamed): number[] {
	const changed = [...docs.values()].filter((doc) => files.some((each) => each.model === doc.model)).map((doc) => doc.path);
	const cur = snapshot(state);
	const at = cur.groups[cur.activeGroup]?.active;
	const said: number[] = [];
	const say: typeof notify = (...given) => (notify(...given), void said.push(saidNow()));
	// A name put back as it was on disk leaves nothing to save, and needs no tab for it.
	const unsaved = changed.filter(isUnsaved);
	setState((s) => {
		const g = s.groups[s.activeGroup] ?? s.groups[0];
		for (const path of unsaved) {
			if (g && !s.groups.some((each) => each.tabs.includes(path))) g.tabs.push(path);
			s.dirty[path] = true;
		}
	});
	if (changed.some((path) => path !== at)) {
		const where = changed.length === 1 ? displayName(changed[0]!) : `${changed.length} files`;
		const what = from ? `Renamed “${from}” to “${to}” in ${where}` : `Renamed to “${to}” in ${where}`;
		const saying = (count: number) => `${what}, ${count < changed.length ? `${count} of them not saved yet` : `which ${changed.length === 1 ? "is" : "are"} not saved yet`}.`;
		// As they are saved it says how many are left, and goes with the last.
		const now = () => {
			const count = unsaved.filter((path) => state.dirty[path]).length;
			return count ? saying(count) : null;
		};
		if (!unsaved.length) say(`${what}.`);
		else say(saying(unsaved.length), "info", { label: "Save all", run: () => void saveAll() }, now);
	}
	// A call the server left on the old name fails when it is run, and nothing else here shows it: so what it says
	// of them stays on screen until it is put away.
	for (const text of words) say(text, "error", { label: "Show them", run: () => showUses(from) });
	// Text is left as it is by a rename, and rightly. But a name in quotes is often the same name: a list of the tests to run.
	if (from && !words.length) {
		const left = () => quotedStill(from, files.map((each) => each.model).filter((model) => !model.isDisposed()));
		const saying = (places: ReturnType<typeof left>) => `“${from}” still stands in quotes ${places.length === 1 ? `on line ${places[0]!.line} of ${displayName(places[0]!.path)}` : `in ${places.length} places`}: a rename leaves text as it is.`;
		// Put right by hand, in the text: that is what the notice waits for, and a text tells nobody else that it changed.
		const [written, setWritten] = createSignal(0);
		const now = () => {
			written();
			const places = left();
			return places.length ? saying(places) : null;
		};
		const show = () => {
			const [first, ...more] = left();
			if (more.length) showUses(from);
			else if (first) void openFile(first.path, { reveal: { line: first.line, column: first.column } });
		};
		if (left().length) {
			say(saying(left()), "info", { label: left().length === 1 ? "Show it" : "Show them", run: show }, now);
			// As long as the notice stands: put right, or put away.
			const stands = () => snapshot(state).messages.some((each) => each.now === now);
			const watched = files.map((each) =>
				each.model.onDidChangeContent(() => {
					if (stands()) setWritten((times) => times + 1);
					else for (const one of watched) one.dispose();
				}),
			);
		}
	}
	return said;
}

/** Where a name stands by itself in quotes, in these texts. */
function quotedStill(name: string, models: readonly monaco.editor.ITextModel[]): { path: string; line: number; column: number }[] {
	const pattern = new RegExp(`(["'])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\1`, "gi");
	return models.flatMap((model) => {
		const path = [...docs.values()].find((doc) => doc.model === model)?.path;
		if (!path) return [];
		return model.getValue().split("\n").flatMap((text, at) => [...text.matchAll(pattern)].map((found) => ({ path, line: at + 1, column: found.index + 2 })));
	});
}

export type Reveal = { line: number; column?: number; endLine?: number; endColumn?: number; preserveFocus?: boolean };
const pendingReveal = new Map<string, Reveal>();
export const takeReveal = (path: string) => {
	const reveal = pendingReveal.get(path);
	pendingReveal.delete(path);
	return reveal;
};

/** Each look asked for, counted: one that is still being read when a later one is asked for gives way to it. */
let looks = 0;
/** A document that is not to be given up without a question: it has unsaved changes, or differs from its file on disk. */
const heldOpen = (path: string) => {
	const cur = snapshot(state);
	return Boolean(cur.dirty[path] || cur.conflicts[path]);
};

/** The file being brought to the front for a look, while it is: a click on its row in a list, whether or not it had a tab. */
let lookedAt: string | null = null;
/**
 * Whether a file is coming to the front only to be looked at. Such a file leaves the keyboard where it is, on the
 * row that was clicked, so that the keys that follow (Delete, F2, copy, the arrows) are still the list's. (A look
 * that goes to a place in the file puts the keyboard at that place, unless it says `preserveFocus`, as a search
 * result's does.) So does a file that is opened quietly: the agent makes one while the next question is being typed.
 */
export const openedForALook = (path: string) => lookedAt === path;

/** Opens a file at the procedure on a line (from 1), with the cursor on its name: F2 and Find All References work from there. */
export async function openAtName(path: string, line: number) {
	const epoch = workspaceResetEpoch();
	const model = snapshot(state).lsp.state === "running" ? await session.ensureModel(monaco.Uri.file(path).toString()) : null;
	const asked = model?.getLanguageId() === "ssl" ? session.nameOnLine(model, line).catch(() => null) : null;
	// A server that is slow to answer does not hold up the file.
	const name = asked && (await Promise.race([asked, new Promise<null>((done) => setTimeout(done, 500, null))]));
	if (workspaceResetEpoch() !== epoch) return;
	await openFile(path, { reveal: { line, column: name?.startColumn ?? 1 } });
}

/**
 * Opens a file in a tab and brings it to the front. With `preview` it is opened for a look, as one click in a list
 * does: it takes the place of the tab last opened that way, and its own tab is given up to the next. With `keep` a
 * tab it has for a look becomes one that stays (a double click, "Open" on a menu). With neither, a file that has no
 * tab gets one that stays, and one that has a tab keeps it as it is: going to a place in a file looked at (a symbol,
 * a problem, back and forward) is still looking at it. Editing a tab, pinning it or moving it keeps it too.
 */
export async function openFile(path: string, options: { group?: number; reveal?: Reveal; preview?: boolean; keep?: boolean; duringReview?: boolean; /** A tab for it, with what is in front and the keyboard left as they are. */ behind?: boolean; /** In front, with the keyboard left where it is. */ quiet?: boolean } = {}) {
	path = canonical(path);
	const activeReview = currentReviewSync();
	if (!options.duringReview && !options.behind && activeReview && !activeReview.compare && !activeReview.replaceable) {
		const reviewTarget = resolveReviewTargetPath(activeReview.path, snapshot(state).workspace?.root, isInsideWorkspace, canonical);
		if (!reviewTarget || canonical(reviewTarget) !== path) {
			notify("Accept or reject the open review before switching to another file.");
			return;
		}
	}
	const startWs = snapshot(state).workspace;
	const startRoot = startWs?.root;
	const startEpoch = workspaceResetEpoch();
	const startedInsideWs = Boolean(!isUntitled(path) && startWs && isInsideWorkspace(path, startWs));
	const look = ++looks;
	// What was only read (a definition peeked at) had no tab to keep it true, and the file may have changed, gone, or
	// been made anew since. It is let go, and the file is read as it is now: nothing of the old reading is left to undo.
	letGoIfOnlyRead(path);
	const doc = await guarded(() => loadDoc(path, true));
	if (!doc) return;
	const curAfterRead = snapshot(state);
	// The workspace reset, changed primary, or removed the folder owning an in-workspace file while it was being read:
	// let the loaded model go instead of opening it in the new workspace (C3-2, C3-P3-1).
	if (
		workspaceResetEpoch() !== startEpoch ||
		curAfterRead.workspace?.root !== startRoot ||
		(startedInsideWs && !isInsideWorkspace(path, curAfterRead.workspace))
	) {
		return letGoIfOnlyRead(path);
	}
	// Another file was opened (for a look or to stay) while this preview was being read: that one is what is wanted now.
	// Without this the slower preview read would land last and steal focus or take the tab of the file opened last.
	if (options.preview && look !== looks) return letGoIfOnlyRead(path);
	const group = Math.max(0, Math.min(options.group ?? curAfterRead.activeGroup, Math.max(0, curAfterRead.groups.length - 1)));
	if (options.behind) {
		setState((s) => {
			const g = s.groups[group];
			if (!g) return;
			if (!g.tabs.includes(path)) g.tabs.push(path);
			else if (g.preview === path) g.preview = null;
			g.active ??= path;
		});
		if (!isUntitled(path)) recordRecentFile(path);
		return;
	}
	if (options.reveal) pendingReveal.set(path, options.reveal);
	closeComparison();
	closeReplaceableReview();
	/** The tab that gave its place to this one: it was only looked at. */
	let replaced: string | null = null as string | null;
	// Said for as long as the editors hear of the change during the pending flush.
	lookedAt = options.preview || options.quiet ? path : null;
	setState((s) => {
		const g = s.groups[group];
		if (g) {
			if (g.tabs.includes(path)) {
				// A tab opened for a look, and now opened to stay, is kept.
				if (options.keep && g.preview === path) g.preview = null;
			} else if (options.preview && !heldOpen(path)) {
				// A tab that shows unsaved changes, or a file changed on disk, is never the one that gives way.
				const next = previewed(g.tabs, g.pinned ?? [], g.preview, path, heldOpen);
				g.tabs = next.tabs;
				g.preview = path;
				replaced = next.replaced;
			} else g.tabs.push(path);
			g.active = path;
		}
		s.activeGroup = group;
		// The call graph covers the editors: a file opened behind it would look like nothing happened.
		s.centerView = "editors";
		// A maximized bottom panel covers the editors too: opening a file restores it so the file is visible.
		if (s.bottomMaximized) s.bottomMaximized = false;
	});
	// What was only looked at and has no tab left is let go. It has no unsaved changes: a tab that shows some never gives way.
	if (replaced && !snapshot(state).groups.some((g) => g.tabs.includes(replaced!))) {
		// The editors hear of the change of tab first, as they do when a tab is closed: the one showing this file
		// keeps its place in it (cursor, scroll) while it still has the model, so the file comes back where it was left.
		flush();
		letGoIfOnlyRead(replaced);
	}
	if (!isUntitled(path)) recordRecentFile(path);
	onFlush(() => {
		const wasLook = openedForALook(path);
		if (lookedAt === path) lookedAt = null;
		const cur = snapshot(state);
		if (cur.centerView !== "editors" || cur.groups[cur.activeGroup]?.active !== path) return;
		revealSignal.fire(path);
		// Opened to be worked on (a double click, Enter in a list of files, a plan or a document just made): the keyboard
		// goes to it, also when it was already showing for a look and the editor had no change of file to hear of. From
		// the palette it went back to where it had been before: what was typed for a new chart went to the agent.
		if (!options.preview && !wasLook && !options.quiet && !options.duringReview && !options.reveal?.preserveFocus) focusEditor();
	});
}

/** Keeps a tab that was opened for a look: in one group, or in every group that has it so. */
export function keepTab(path: string, group?: number) {
	setState((s) => {
		s.groups.forEach((g, index) => {
			if ((group === undefined || group === index) && g.preview === path) g.preview = null;
		});
	});
}

/** Lets an already-visible editor scroll to a new reveal. */
export const revealSignal = (() => {
	const listeners = new Set<(path: string) => void>();
	return {
		fire: (path: string) => listeners.forEach((l) => l(path)),
		listen: (l: (path: string) => void) => (listeners.add(l), () => listeners.delete(l)),
	};
})();

/**
 * Goes to a place in the file that is in front, at once: what is typed next lands there. Opening the file does the
 * same a moment later, and until then the keyboard is where it was. False when it is not the one in front.
 */
export function revealInFront(path: string, reveal: Reveal): boolean {
	const cur = snapshot(state);
	if (cur.centerView !== "editors" || cur.groups[cur.activeGroup]?.active !== path) return false;
	pendingReveal.set(path, reveal);
	revealSignal.fire(path);
	// Taken by the editor that shows it. Not, where a view of the file has no lines to go to.
	return !pendingReveal.delete(path);
}

/** Brings a tab to the front and leaves the keyboard where it is: the arrow keys on the row of tabs. */
export function frontTab(path: string, group: number) {
	const cur = snapshot(state);
	// In front already: nothing is drawn, and nothing would come to end the look.
	if (cur.activeGroup === group && cur.groups[group]?.active === path) return;
	lookedAt = path;
	setState((s) => {
		s.activeGroup = group;
		const g = s.groups[group];
		if (g) g.active = path;
	});
	onFlush(() => {
		if (lookedAt === path) lookedAt = null;
	});
}

/** Tabs closed in this session, newest last, for "Reopen closed tab". */
const closedTabs: string[] = [];

export const hasClosedTabs = () => closedTabs.length > 0;

// --- Recently opened workspaces & per-workspace recent files (VS Code Open Recent) ---

const MAX_RECENT_FILES = 25;
const [recentFoldersSig, setRecentFoldersSig] = createSignal<string[]>([]);
const [recentFilesSig, setRecentFilesSig] = createSignal<string[]>([]);
const [recentVersionSig, setRecentVersionSig] = createSignal(0);
let recentFoldersSeq = 0;

const recentFilesKey = (root: string) => `recent-files:${canonical(root)}`;

export const recentFolders = recentFoldersSig;
export const recentFiles = recentFilesSig;
export const recentVersion = recentVersionSig;

function persistRecentFiles(root: string, list: readonly string[]) {
	try {
		remember(recentFilesKey(root), JSON.stringify(list));
	} catch {
		// Storage unavailable or full; keep in-memory list working.
	}
}

/** Loads persisted recent files for `root` (workspace key), filtering out malformed or out-of-workspace entries. */
export function loadRecentFilesForWorkspace(root: string | null) {
	if (!root) {
		setRecentFilesSig([]);
		return;
	}
	const raw = recall(recentFilesKey(root));
	if (!raw) {
		setRecentFilesSig([]);
		return;
	}
	try {
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) {
			setRecentFilesSig([]);
			return;
		}
		const curWs = snapshot(state).workspace;
		const seen = new Set<string>();
		const safe: string[] = [];
		for (const item of parsed) {
			if (typeof item !== "string" || !item || isUntitled(item)) continue;
			const inside = curWs ? isInsideWorkspace(item, curWs) : isInside(root, item);
			if (!inside) continue;
			const c = canonical(item);
			if (seen.has(c)) continue;
			seen.add(c);
			safe.push(c);
			if (safe.length >= MAX_RECENT_FILES) break;
		}
		setRecentFilesSig(safe);
	} catch {
		setRecentFilesSig([]);
	}
}

/** Records a workspace file as the most recently opened file. */
export function recordRecentFile(path: string) {
	const ws = snapshot(state).workspace;
	const key = workspaceKey(ws);
	if (!ws || !key || !path || isUntitled(path) || !isInsideWorkspace(path, ws)) return;
	const canon = canonical(path);
	const next = mergeRecentPath(recentFilesSig(), canon, MAX_RECENT_FILES, canonical);
	setRecentFilesSig(next);
	persistRecentFiles(key, next);
}

/** Refreshes the list of recently opened workspace folders from the backend. */
export async function refreshRecentFolders(): Promise<string[]> {
	if (typeof backend.recent !== "function") return recentFoldersSig();
	const seq = ++recentFoldersSeq;
	try {
		const list = await backend.recent();
		if (seq === recentFoldersSeq && Array.isArray(list)) {
			setRecentFoldersSig(list);
			return list;
		}
	} catch {
		// Backend unavailable.
	}
	return recentFoldersSig();
}

/** Removes one folder from the persisted recently opened workspaces list. */
export async function removeRecentFolder(path: string): Promise<void> {
	if (typeof backend.removeRecent !== "function") return;
	const seq = ++recentFoldersSeq;
	try {
		const surviving = await backend.removeRecent(path);
		if (seq === recentFoldersSeq && Array.isArray(surviving)) {
			setRecentFoldersSig(surviving);
			setRecentVersionSig((n) => n + 1);
		}
	} catch (e: any) {
		notify(`Could not update recent folders: ${String(e?.message ?? e)}`, "error");
	}
}

/** Clears recently opened workspaces, per-workspace recent files, and closed-tab history. */
export async function clearRecentHistory(): Promise<void> {
	const key = workspaceKey(snapshot(state).workspace);
	const seq = ++recentFoldersSeq;
	if (typeof backend.clearRecent === "function") {
		await backend.clearRecent();
	}
	if (seq === recentFoldersSeq) {
		setRecentFoldersSig([]);
	}
	closedTabs.length = 0;
	setRecentFilesSig([]);
	if (key) persistRecentFiles(key, []);
	setRecentVersionSig((n) => n + 1);
}

const askAboutUnsaved = (path: string, prompt = choose) => prompt(`${displayName(path)} has unsaved changes.`, ["Save", "Discard changes"], { danger: "Discard changes" });

/** Says whether the tab closed: a refused or failed save keeps it open. */
export async function closeTab(
	path: string,
	group = snapshot(state).activeGroup,
	options: { discard?: boolean; pinned?: boolean; prompt?: typeof choose } = {},
): Promise<boolean> {
	// A cell still being typed in is an unsaved change like any other: in the document before it is asked about.
	commitPendingEdits();
	const curBefore = snapshot(state);
	if (!curBefore.groups[group]?.tabs.includes(path)) return true;
	// A pinned tab stays until it is let go: a close by key or by pointer says so and leaves it.
	if (curBefore.groups[group]!.pinned?.includes(path) && !options.pinned) {
		notify(`${displayName(path)} is pinned. Unpin it to close it: right-click its tab.`);
		return false;
	}
	let closePath = path;
	const startEpoch = workspaceResetEpoch();
	const lastView = curBefore.groups.filter((g) => g.tabs.includes(path)).length === 1;
	if (curBefore.dirty[path] && lastView && !options.discard) {
		const answer = await askAboutUnsaved(path, options.prompt);
		if (!answer || workspaceResetEpoch() !== startEpoch) return false;
		// A save that failed has already said why: the tab stays, with the edits in it.
		if (answer === "Save") {
			let promoted: string | null = null;
			if (!(await save(path, { onPromoted: (target) => (promoted = target) }))) return false;
			if (workspaceResetEpoch() !== startEpoch) return false;
			if (promoted) closePath = promoted;
		}
	}
	if (workspaceResetEpoch() !== startEpoch) return false;
	const curNow = snapshot(state);
	if (!curNow.groups[group]?.tabs.includes(closePath)) return true;
	const closingLastView = curNow.groups.filter((g) => g.tabs.includes(closePath)).length === 1;
	if (closingLastView && !isUntitled(closePath)) closedTabs.push(closePath);
	let removedGroup = false;
	let activeChanged = false;
	setState((s) => {
		const g = s.groups[group];
		if (!g) return;
		const index = g.tabs.indexOf(closePath);
		if (index < 0) return;
		g.tabs.splice(index, 1);
		if (g.pinned) g.pinned = g.pinned.filter((p) => p !== closePath);
		if (g.preview === closePath) g.preview = null;
		if (g.active === closePath) {
			g.active = g.tabs[Math.min(index, g.tabs.length - 1)] ?? null;
			if (group === curNow.activeGroup) activeChanged = true;
		}
		if (s.groups.length > 1 && !g.tabs.length) {
			s.groups.splice(group, 1);
			s.activeGroup = 0;
			removedGroup = true;
		}
	});
	// Dismiss any open comparison or replaceable review (e.g. Local History restore preview) when its target closes or active tab changes (C3-P3-D3).
	const openRev = currentReviewSync();
	if (openRev && (openRev.compare || openRev.replaceable)) {
		const revTarget = resolveReviewTargetPath(openRev.path, curNow.workspace?.root, isInsideWorkspace, canonical);
		if (activeChanged || (closingLastView && revTarget && revTarget === canonical(closePath))) {
			closeComparison();
			closeReplaceableReview();
		}
	}
	if (removedGroup) removeRecentGroup(group);
	clearEditorViewStates(closePath, group);
	takePlaceInHalf(closePath, group);
	writePlacesSoon();
	if (!snapshot(state).groups.some((g) => g.tabs.includes(closePath))) {
		flush();
		clearEditorViewStates(closePath);
		forgetPlace(closePath);
		const doc = docs.get(closePath);
		if (doc) {
			if (snapshot(state).dirty[closePath] && !isUntitled(closePath)) giveUpUnsaved(doc);
			docs.delete(closePath);
			disposeDoc(doc);
			setState((s) => {
				delete s.dirty[closePath];
				delete s.conflicts[closePath];
			});
		}
		if (isUntitled(closePath)) {
			pathChanges.gone.forEach((told) => told((p) => p === closePath));
		}
	}
	// The keyboard was in what is gone: the editor in front takes it. A panel that has it keeps it.
	onFlush(() => {
		const has = typeof document === "undefined" ? null : document.activeElement;
		if (typeof document !== "undefined" && (!has || has === document.body || has.isConnected === false)) focusEditor();
	});
	return true;
}

/** The tabs of the active group, to step through. */
function stepTab(by: number) {
	// What is being typed in the view about to be left (a table cell, a field of a plan step) goes into its document
	// first. A tab left by the keyboard does not take the focus out of the field as a click does, so nothing
	// committed it, and the text went with the view.
	commitPendingEdits();
	const cur = snapshot(state);
	const group = cur.groups[cur.activeGroup];
	if (!group?.active || group.tabs.length < 2) return;
	const next = group.tabs[(group.tabs.indexOf(group.active) + by + group.tabs.length) % group.tabs.length]!;
	closeComparison();
	closeReplaceableReview();
	setState((s) => {
		if (s.groups[cur.activeGroup]) s.groups[cur.activeGroup]!.active = next;
	});
	onFlush(() => {
		const cur = snapshot(state);
		if (cur.centerView !== "editors" || cur.groups[cur.activeGroup]?.active !== next) return;
		revealSignal.fire(next);
		focusEditor();
	});
}
export const nextTab = () => stepTab(1);
export const previousTab = () => stepTab(-1);

/**
 * Closes several tabs, or none of them: what has unsaved changes is asked about first, one file after the other, and
 * saved where that was the answer. A question left without one, or a save that fails, and every tab is still there.
 */
async function closeTabs(tabs: { path: string; group: number }[], prompt?: typeof choose) {
	commitPendingEdits();
	const startEpoch = workspaceResetEpoch();
	const { dirty, groups } = snapshot(state);
	const goes = (path: string, group: number) => tabs.some((tab) => tab.path === path && tab.group === group);
	const answers = new Map<string, string>();
	for (const path of new Set(tabs.map((tab) => tab.path))) {
		// One that stays open in the other half of a split is not closed, and nothing in it is lost.
		if (!dirty[path] || groups.some((group, i) => group.tabs.includes(path) && !goes(path, i))) continue;
		const answer = await askAboutUnsaved(path, prompt);
		if (!answer || workspaceResetEpoch() !== startEpoch) return;
		answers.set(path, answer);
	}
	const savedAs = new Map<string, string>();
	for (const [path, answer] of answers) {
		if (answer !== "Save") continue;
		if (!(await save(path, { onPromoted: (target) => savedAs.set(path, target) })) || workspaceResetEpoch() !== startEpoch) return;
	}
	for (const { path, group } of tabs) {
		if (!(await closeTab(savedAs.get(path) ?? path, group, { prompt, discard: answers.get(path) === "Discard changes" })) || workspaceResetEpoch() !== startEpoch) return;
	}
}

/** Closes every tab of a group but one and the pinned. */
export async function closeOtherTabs(keep?: string | null, group = snapshot(state).activeGroup, options?: { prompt?: typeof choose }) {
	const g = snapshot(state).groups[group];
	const others = othersOf(g?.tabs ?? [], g?.pinned ?? [], keep !== undefined ? keep : (g?.active ?? null));
	await closeTabs(others.map((path) => ({ path, group })), options?.prompt);
}

/** Closes the tabs after one in its row, the pinned left alone. */
export async function closeTabsToRight(path?: string | null, group = snapshot(state).activeGroup, options?: { prompt?: typeof choose }) {
	const g = snapshot(state).groups[group];
	const from = path !== undefined ? path : (g?.active ?? null);
	if (from && g) await closeTabs(rightOf(g.tabs, g.pinned ?? [], from).map((path) => ({ path, group })), options?.prompt);
}

/** Closes every tab that is not pinned: of one group, or of them all. */
export async function closeAllTabs(only?: number, options?: { prompt?: typeof choose }) {
	// The last group first: one that is left empty goes, and those after it move up.
	const all = snapshot(state).groups.flatMap((g, group) => (only === undefined || only === group ? othersOf(g.tabs, g.pinned ?? [], null).map((path) => ({ path, group })) : []));
	await closeTabs(all.sort((a, b) => b.group - a.group), options?.prompt);
}

/** Moves the open tab to the other group, making one when there is only one. The keyboard's way to do what a drag does. */
export function sendTabAcross() {
	const cur = snapshot(state);
	const path = cur.groups[cur.activeGroup]?.active ?? null;
	if (!path) return;
	if (cur.groups.length === 1 && cur.groups[0]!.tabs.length <= 1) return;
	const from = cur.activeGroup;
	if (cur.groups.length === 1) setState((s) => { s.groups.push({ tabs: [], active: null }); });
	moveTab(path, from, from === 0 ? 1 : 0, null);
}

/**
 * A tab moved by hand: along its row, or to another group's row, to stand
 * before `before` (last, with null). The file stays open as it is, edits and
 * all; a group left with no tabs closes.
 */
export function moveTab(path: string, from: number, to: number, before: string | null) {
	// A tab that is put somewhere by hand is one to keep.
	keepTab(path);
	if (from !== to) keepPlaces(path, from);
	const curGroups = snapshot(state).groups as Group[];
	const next = movedAcross(curGroups, path, from, to, before);
	const removedGroup = next.groups.length < curGroups.length;
	setState((s) => {
		const apply = (target: Group, src: Group) => {
			target.tabs = src.tabs;
			target.active = src.active;
			if (src.pinned) target.pinned = src.pinned;
			else delete target.pinned;
		};
		if (removedGroup) {
			// The group it left is gone: the one it came to is changed where it stands, so that its editor stays.
			if (s.groups[to]) apply(s.groups[to]!, next.groups[next.active]!);
			s.groups.splice(from, 1);
		} else {
			next.groups.forEach((g, i) => {
				if ((i === from || i === to) && s.groups[i]) apply(s.groups[i]!, g);
			});
		}
		s.activeGroup = next.active;
	});
	if (removedGroup) removeRecentGroup(from);
	const targetActive = next.groups[next.active]?.active ?? null;
	onFlush(() => {
		const cur = snapshot(state);
		if (!targetActive || cur.centerView !== "editors" || cur.groups[cur.activeGroup]?.active !== targetActive) return;
		if (from !== to) revealSignal.fire(path);
		focusEditor();
	});
}

/** The open tab one place along its row, left or right, among the pinned or among the others. */
export function shiftTab(by: 1 | -1, group = snapshot(state).activeGroup) {
	const g = snapshot(state).groups[group];
	const path = g?.active;
	if (!g || !path) return;
	const at = g.tabs.indexOf(path);
	const before = by < 0 ? (g.tabs[at - 1] ?? path) : (g.tabs[at + 2] ?? null);
	keepTab(path, group);
	setState((s) => {
		if (s.groups[group]) s.groups[group]!.tabs = placed(g.tabs, g.pinned ?? [], path, before);
	});
}

/** Pins a tab, or lets a pinned one go. */
export function togglePin(path?: string | null, group?: number) {
	const cur = snapshot(state);
	const targetGroup = group ?? cur.activeGroup;
	const g = cur.groups[targetGroup];
	const targetPath = path !== undefined ? path : (g?.active ?? null);
	if (!targetPath || !g?.tabs.includes(targetPath)) return;
	keepTab(targetPath, targetGroup);
	const next = withPin(g.tabs, g.pinned ?? [], targetPath, !g.pinned?.includes(targetPath));
	setState((s) => {
		if (s.groups[targetGroup]) {
			s.groups[targetGroup]!.tabs = next.tabs;
			s.groups[targetGroup]!.pinned = next.pinned;
		}
	});
	rememberTabs();
}

export async function reopenClosedTab() {
	const startEpoch = workspaceResetEpoch();
	for (let path = closedTabs.pop(); path; path = closedTabs.pop()) {
		if (workspaceResetEpoch() !== startEpoch) return;
		if (snapshot(state).groups.some((g) => g.tabs.includes(path!))) continue;
		const existed = docs.has(canonical(path));
		let loaded: Doc | null = null;
		try {
			loaded = await loadDoc(path);
		} catch {
			if (workspaceResetEpoch() !== startEpoch) return;
			continue; // Gone from disk since it was closed: try the one before.
		}
		if (!loaded) {
			if (workspaceResetEpoch() !== startEpoch) return;
			continue;
		}
		if (workspaceResetEpoch() !== startEpoch || !isInsideWorkspace(loaded.path, snapshot(state).workspace)) {
			if (!existed) letGoIfOnlyRead(loaded.path);
			return;
		}
		return openFile(loaded.path);
	}
	if (workspaceResetEpoch() !== startEpoch) return;
	notify("No closed tab to reopen.");
}

/** Told when files are renamed or go, for whatever keeps paths of its own: the places to go back to. */
export const pathChanges = {
	renamed: new Set<(rename: (path: string) => string) => void>(),
	gone: new Set<(gone: (path: string) => boolean) => void>(),
};

pathChanges.renamed.add((rename) => {
	const cur = recentFilesSig();
	if (cur.length) {
		const next = applyRecentPathRename(cur, rename, canonical);
		if (next.length !== cur.length || next.some((p, i) => p !== cur[i])) {
			setRecentFilesSig(next);
			const key = workspaceKey(snapshot(state).workspace);
			if (key) persistRecentFiles(key, next);
		}
	}
	for (let i = 0; i < closedTabs.length; i++) {
		closedTabs[i] = rename(closedTabs[i]!);
	}
	// Where it was left, for the next time the folder is opened.
	const root = workspaceKey(snapshot(state).workspace);
	for (const [key, place] of root ? [...placesOf(root)] : []) {
		const [path, half] = key.split("\n") as [string, string?];
		if (rename(path) === path) continue;
		forgetPlace(path);
		rememberPlace(half === undefined ? rename(path) : inHalf(rename(path), +half), place);
	}
});

pathChanges.gone.add((gone) => {
	const cur = recentFilesSig();
	if (cur.length) {
		const next = applyRecentPathDelete(cur, gone, canonical);
		if (next.length !== cur.length) {
			setRecentFilesSig(next);
			const key = workspaceKey(snapshot(state).workspace);
			if (key) persistRecentFiles(key, next);
		}
	}
	for (let i = closedTabs.length - 1; i >= 0; i--) {
		if (gone(canonical(closedTabs[i]!))) closedTabs.splice(i, 1);
	}
});

/**
 * Lets go of a document that was only read (a search's results, a definition peeked at): it has no tab, so nobody
 * is shown it and nothing else would let it go. One with a tab, or with edits nobody saved, is left alone. Kept
 * past its file, it would be taken for the text of whatever comes to be at that path next.
 */
function letGoIfOnlyRead(path: string) {
	const doc = docs.get(path);
	const cur = snapshot(state);
	if (!doc || isUntitled(path) || cur.dirty[path] || cur.groups.some((g) => g.tabs.includes(path))) return;
	docs.delete(path);
	disposeDoc(doc);
	if (cur.conflicts[path]) setState((s) => { delete s.conflicts[path]; });
}

/** A file or folder was renamed in the Explorer: its open tabs follow it, with their edits. */
export function fileRenamed(oldPath: string, newPath: string) {
	oldPath = canonical(oldPath);
	newPath = canonical(newPath);
	if (oldPath === newPath) return;
	pathChanges.renamed.forEach((told) => told((path) => (path === oldPath ? newPath : isInside(oldPath, path) ? newPath + path.slice(oldPath.length) : path)));
	// What was only read at the new path, or under it, before its file went is not what has come to be there.
	for (const path of [...docs.keys()]) if (path === newPath || isInside(newPath, path)) letGoIfOnlyRead(path);
	const affected = [...docs].filter(([path]) => path === oldPath || isInside(oldPath, path));
	if (!affected.length) {
		invalidateImageCache(oldPath);
		invalidateImageCache(newPath);
		return;
	}
	const curDirty = snapshot(state).dirty;
	const moves: { path: string; target: string; dirty: boolean; doc: Doc; staleTarget?: Doc; kindChanged: boolean; moved: Doc }[] = [];
	for (const [path, doc] of affected) {
		const target = path === oldPath ? newPath : newPath + path.slice(oldPath.length);
		const dirty = Boolean(curDirty[path]);
		const text = doc.model.getValue();
		docs.delete(path);
		const prevTarget = docs.get(target);
		let moved: Doc;
		let staleTarget: Doc | undefined;
		let kindChanged = false;
		if (prevTarget && prevTarget !== doc && !prevTarget.model.isDisposed()) {
			// Reuse the live Monaco model at `target` in place so any editor displaying `target` never sees its model disposed.
			kindChanged = Boolean(prevTarget.binary) !== Boolean(doc.binary) || Boolean(prevTarget.binary && doc.binary);
			prevTarget.encoding = doc.encoding;
			prevTarget.binary = doc.binary;
			prevTarget.savedText = doc.savedText;
			prevTarget.mtime = doc.mtime;
			prevTarget.model.setEOL(doc.model.getEOL() === "\r\n" ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
			if (prevTarget.model.getValue() !== text) {
				writeAnew(prevTarget.model, text, monaco.editor.getEditors());
			}
			prevTarget.savedVersion = !dirty && text === doc.savedText ? prevTarget.model.getAlternativeVersionId() : -1;
			placeGoesAlong(path, target);
			moved = prevTarget;
		} else {
			if (prevTarget && prevTarget !== doc) {
				docs.delete(target);
				staleTarget = prevTarget;
			}
			moved = attach(target, text, { text: doc.savedText, mtime: doc.mtime });
			// The numbers of its versions are those of before: Undo back to what was saved leaves nothing to save.
			if (goesOnAs(moved, doc)) moved.savedVersion = dirty ? doc.savedVersion : moved.model.getAlternativeVersionId();
			moved.encoding = doc.encoding;
			moved.binary = doc.binary;
		}
		moves.push({ path, target, dirty, doc, staleTarget, kindChanged, moved });
	}
	const anyKindChanged = moves.some((m) => m.kindChanged);
	setState((s) => {
		for (const { path, target, dirty, moved } of moves) {
			for (const g of s.groups) {
				const hadPath = g.tabs.includes(path);
				const hadTarget = g.tabs.includes(target);
				g.tabs = [...new Set(g.tabs.map((tab) => (tab === path ? target : tab)))];
				if (g.pinned) g.pinned = [...new Set(g.pinned.map((tab) => (tab === path ? target : tab)))];
				if (g.preview === path) g.preview = hadTarget ? null : target;
				else if (hadPath && g.preview === target) g.preview = null;
				if (g.active === path) g.active = target;
			}
			delete s.dirty[path];
			delete s.conflicts[path];
			delete s.conflicts[target];
			s.dirty[target] = dirty || moved.savedVersion === -1;
		}
		if (anyKindChanged) s.kindVersion += 1;
	});
	// Commit updated tabs before disposing old Monaco models so editors detach first.
	flush();
	keyboardGoesAlong();
	for (const { path, target, doc, staleTarget } of moves) {
		nothingLeftOf(path);
		invalidateImageCache(path);
		invalidateImageCache(target);
		if (staleTarget) disposeDoc(staleTarget);
		disposeDoc(doc);
	}
}

const isScript = (path: string) => /\.(srvscr|ssl|ds)(\.txt)?$/i.test(path);
/** True for workspace SSL/DS scripts that affect Call Graph, excluding `.ssl-studio/` scratch files (`C3-BG-Q1`). */
export const isCallGraphScriptPath = (path: string) => isScript(path) && !/[\\/]\.ssl-studio[\\/]/.test(path);

/**
 * Tells the language server of scripts that have come to be at a path, or under it, without being written by a
 * save: after a move (`from` is where they were, which it is told are gone) or a copy. It hears of files only as
 * they are named to it, and a folder's move names none of the scripts in it.
 */
export async function scriptsCameTo(to: string, from?: string, kind: "file" | "dir" = "dir") {
	to = canonical(to);
	const startEpoch = workspaceResetEpoch();
	// One file is itself, a script or not: only a folder's scripts have to be looked for.
	const found = kind === "file" ? [to] : (await backend.files().catch(() => [] as string[])).map(canonical);
	if (workspaceResetEpoch() !== startEpoch) return;
	const here = found.filter((path) => (path === to || isInside(to, path)) && isScript(path));
	if (from && kind === "file" && isCallGraphScriptPath(from) && !isCallGraphScriptPath(to)) {
		scriptsChanged.fire(from, startEpoch);
	}
	for (const path of here) {
		if (from) session.fileChanged(canonical(from) + path.slice(to.length), false);
		session.fileChanged(path, true);
		scriptsChanged.fire(path, startEpoch);
	}
	if (here.length) recheckPlans();
}

/**
 * What is held at a path, or under it: a tab, or edits nobody saved in a document that has no tab (a rename across
 * files changes scripts that are not open). A file that was only read (for a search's results, a definition) is
 * neither, and does not count.
 */
function heldAt(path: string): { kind: "tab" | "unsaved"; path: string } | null {
	const at = canonical(path);
	const there = (other: string) => other === at || isInside(at, other);
	const cur = snapshot(state);
	for (const group of cur.groups) for (const tab of group.tabs) if (there(tab)) return { kind: "tab", path: tab };
	for (const other of docs.keys()) if (there(other) && cur.dirty[other]) return { kind: "unsaved", path: other };
	return null;
}

/**
 * A path nothing is at on disk may still have a tab on it, or edits nobody saved: a file that was removed, kept
 * for them. A file put there (moved, copied or made new) would be taken for it. Says so, and says true, when that
 * is so. Where something is there on disk the path is simply taken, and whoever writes there says that instead.
 */
export async function heldFromBefore(to: string): Promise<boolean> {
	const held = heldAt(to);
	if (!held) return false;
	// Asked of the disk itself, which knows whether two spellings of a name are one file, and of names no list shows.
	const onDisk = await backend.sizes([to]).then(
		(sizes) => to in sizes,
		() => false,
	);
	if (onDisk) return false;
	if (held.kind === "tab") notify(`${baseName(held.path)} is still open in a tab from before it was removed. Close that tab first, then try again.`, "error");
	else
		notify(`${baseName(held.path)} was removed while it held changes nobody saved. Open it to save them or to give them up: the name is free once they are given up.`, "error", {
			label: "Open it",
			run: () => void openFile(held.path),
		});
	return true;
}

/** A file or folder went to the trash: its tabs close, except those holding edits nobody saved. */
export function fileRemoved(removed: string, how = `moved to ${OS.theBin}`) {
	removed = canonical(removed);
	if (isCallGraphScriptPath(removed)) scriptsChanged.fire(removed);
	if (/\.plan\.md$/i.test(removed)) {
		bumpPlanDocVersion();
		recheckPlans();
	}
	const dirtyNow = snapshot(state).dirty;
	// A file whose unsaved edits stay open is still somewhere to go.
	pathChanges.gone.forEach((told) => told((path) => (path === removed || isInside(removed, path)) && !dirtyNow[path]));
	for (const path of [...docs.keys()]) {
		if (path !== removed && !isInside(removed, path)) continue;
		const cur = snapshot(state);
		if (cur.dirty[path]) {
			setState((s) => {
				s.conflicts[path] = "gone";
			});
			notifyMarked("gone", [path], `${baseName(path)} was ${how}. Its unsaved edits are still open: save to put the file back.`);
			continue;
		}
		// From the last group back: a group left empty goes, and those after it move up a place.
		for (let i = cur.groups.length - 1; i >= 0; i--) {
			if (snapshot(state).groups[i]?.tabs.includes(path)) void closeTab(path, i, { discard: true, pinned: true });
		}
		letGoIfOnlyRead(path);
	}
}

/** Opens a file in the group beside the one at hand, which is made if there is none. */
export async function openToSide(path: string) {
	const curBefore = snapshot(state);
	// With nothing open there is no side to open it to: it opens where a file would.
	if (curBefore.groups.length === 1 && !curBefore.groups[0]!.tabs.length) return openFile(path, { keep: true });
	const made = curBefore.groups.length === 1;
	if (made) setState((s) => { s.groups.push({ tabs: [], active: null }); });
	await openFile(path, { group: curBefore.activeGroup === 0 ? 1 : 0, keep: true });
	// A file that could not be read opened nothing: the group made for it is not left standing empty.
	const curAfter = snapshot(state);
	if (made && curAfter.groups.length === 2 && !curAfter.groups[1]!.tabs.length) {
		setState((s) => {
			s.groups = s.groups.slice(0, 1);
			s.activeGroup = 0;
		});
		removeRecentGroup(1);
	}
}

export function split() {
	const cur = snapshot(state);
	const path = cur.groups[cur.activeGroup]?.active ?? null;
	if (path) void openToSide(path);
}

/**
 * The file on disk is not the one these edits started from. Nothing is written
 * until the user has chosen; says whether to go on and write. Without an edit
 * there is nothing to choose between: the disk has the text ("theirs").
 */
async function settleConflict(doc: Doc, unasked?: (why: string, asks?: boolean) => void): Promise<boolean | "theirs"> {
	let disk;
	try {
		disk = await backend.read(doc.path);
	} catch {
		return docs.get(doc.path) === doc && !doc.model.isDisposed(); // Deleted or moved on disk: saving puts it back.
	}
	if (docs.get(doc.path) !== doc || doc.model.isDisposed()) return false;
	if (disk.mtime === doc.mtime) return true;
	// Bytes where there was text have no text to compare: they are a change, whatever the empty text of them equals.
	const turnedBytes = Boolean(disk.binary) && !doc.binary;
	if (!turnedBytes && (disk.text === doc.savedText || disk.text === doc.model.getValue())) return true;
	if (!snapshot(state).dirty[doc.path]) return "theirs";
	// Where nothing can be asked (see `saveAllUnasked`) the file on disk stays as it is, and that is the answer.
	if (unasked) return unasked("it changed on disk after it was opened, and which of the two to keep cannot be asked here", true), false;
	const name = baseName(doc.path);
	const answer = await choose(`${name} changed on disk after you opened it. Saving would replace what is there.`, ["Compare", "Overwrite the file on disk", "Reload from disk"], { danger: "Overwrite the file on disk" });
	if (docs.get(doc.path) !== doc || doc.model.isDisposed()) return false;
	if (answer === "Overwrite the file on disk") {
		if (currentReviewSync()?.path && canonical(currentReviewSync()!.path!) === canonical(doc.path)) closeReview();
		return true;
	}
	if (answer === "Reload from disk") {
		if (currentReviewSync()?.path && canonical(currentReviewSync()!.path!) === canonical(doc.path)) closeReview();
		await revert(doc.path);
	}
	if (answer === "Compare") void reviewConflict(doc, disk);
	return false;
}

/** The same text, line ends apart: a review's right side has the line ends of its left, whatever the document has. */
const sameButLineEnds = (a: string, b: string) => a === b || a.replace(/\r\n/g, "\n") === b.replace(/\r\n/g, "\n");

/**
 * The review of a file that changed on disk, against the edits made here: `disk` is the file as it was just read,
 * and `shown` what stands on the right, which is the document unless it is given.
 *
 * "Keep mine and save" acts on the document and the file as they are when it is chosen, not as they were when the
 * review opened. It wrote the text the review was opened with: a property set in the Info panel, a table action or
 * a replace made while the review stood open was undone by it without a word, and whether the text went into the
 * document and the save went through was not looked at, so a save that failed closed the review as if it had not.
 * Now, if the document or the file is no longer what the review shows, nothing is applied and the review is opened
 * again on both as they are. One case cannot be shown in two columns: the document changed elsewhere and the right
 * side was edited here too. Then the review stays as it is and says so, for the edits made in it to be copied out.
 */
function reviewConflict(doc: Doc, disk: { text: string; mtime: number; binary?: unknown }, shown = doc.model.getValue()): Promise<boolean> {
	const name = baseName(doc.path);
	/** The document's text that the right side stands for: as the review found it, then as the review left it. */
	let known = doc.model.getValue();
	const openAsText = () => docs.get(doc.path) === doc && !doc.model.isDisposed() && !doc.binary;
	return openReview({
		title: `${name}: the file on disk, against your edits`,
		path: doc.path,
		original: disk.text,
		proposed: shown,
		language: doc.model.getLanguageId(),
		note: "Left: the file as it is on disk now. Right: your edits, which you can change here. Keep mine and save keeps the right side and saves it over the file.",
		acceptLabel: "Keep mine and save",
		onAccept: async (text) => {
			// What is still being typed in a cell or a field is part of the document as it is now.
			commitPendingEdits();
			if (!openAsText()) throw new Error(`${name} is no longer open as text`);
			// The file as it is now. Gone from the disk, there is nothing there to lose: the save puts it back.
			const now = await backend.read(doc.path).catch(() => null);
			if (!openAsText()) throw new Error(`${name} is no longer open as text`);
			const docChanged = doc.model.getValue() !== known;
			const diskChanged = Boolean(now) && (Boolean(now!.binary) !== Boolean(disk.binary) || now!.text !== disk.text);
			if (docChanged || diskChanged) {
				// Edited here: the right side is not the document the review was opened on. (It may have been given so:
				// the right side of a review before this one, kept when the file changed again.)
				if (docChanged && !sameButLineEnds(text, known)) {
					throw new Error(`${name} was also changed outside this review, and keeping the right side as it stands would undo that. Copy what you changed here, close the review, and save again`);
				}
				const where = docChanged ? (diskChanged ? "in the app and on disk" : "in the app") : "on disk again";
				notify(`${name} changed ${where} while the review was open. Nothing was saved: the review now shows both sides as they are.`);
				// The review that is being accepted gives way to the next without a question (reviewFlow).
				await reviewConflict(doc, now ?? disk, docChanged ? undefined : text);
				return;
			}
			if (!applyText(doc.path, text)) throw new Error(`${name} is no longer open as text`);
			known = doc.model.getValue();
			// The save that follows starts from the file as it is: it was looked at here, and is not asked about again.
			if (now) {
				doc.mtime = now.mtime;
				doc.savedText = now.text;
			}
			// Why it was not saved has been said by the save itself. The review stays open, and says that it was not.
			if (!(await save(doc.path))) throw new Error(`${name} was not saved: the right side is in the document now, unsaved`);
		},
	});
}

/** Says whether the file is on disk as it is in the editor. */
export async function save(
	path?: string | null,
	options: {
		/** False to leave the lines as they are, whatever the setting says. */
		format?: boolean;
		/** True for one of many saves that follow each other: it makes no version in local history. */
		passing?: boolean;
		/** True for a save that nobody asked for (the agent's): what is typed in the file before it is written is not saved with it, and so nothing is. */
		untouched?: boolean;
		/** Is told the text that goes to the disk, when it does: "format on save" may have changed it. */
		writes?: (text: string) => void;
		/** Asks for a name and a place, for a file that has them too: "Save as…". What was not saved in the old file goes with the new one. */
		as?: boolean;
		/** Receives the promoted file path when saving an untitled buffer. */
		onPromoted?: (target: string) => void;
		/**
		 * For where no question can be asked and no notice is seen (`saveAllUnasked`): a file that needs a question is
		 * not saved, and this is told why any file was not, in words that follow its name. `asks` when it is for want
		 * of a question.
		 */
		unasked?: (why: string, asks?: boolean) => void;
	} = {},
): Promise<Saved> {
	// What is being typed in an open cell is part of what is saved, and not of a save that nobody asked for.
	if (!options.untouched) commitPendingEdits();
	const startEpoch = workspaceResetEpoch();
	const curStart = snapshot(state);
	const resolvedPath = path === undefined ? (curStart.groups[curStart.activeGroup]?.active ?? null) : path;
	if (!resolvedPath) return false;
	path = resolvedPath;
	const doc = docs.get(path);
	if (!doc || doc.model.isDisposed()) return options.unasked?.("it is no longer open"), false;
	const named = !isUntitled(path);
	if (named && options.as && doc.binary) return notify(`${baseName(path)} is not text. Copy it in the Explorer to have it under another name.`), false;
	// First save of a floating untitled buffer, or one under another name: ask for a path, write to disk, and promote the tab.
	if (!named || options.as) {
		if (options.unasked) return options.unasked("it has no file name yet, and one cannot be asked for here", true), false;
		const ws = snapshot(state).workspace;
		if (!ws) return notify("Open a folder first: a file is saved in one.", "error"), false;
		const root = workspaceFolders(ws).find((f) => !isPathReadOnly(f.path, ws))?.path ?? ws.root;
		const ending = named ? (/\.[^.]+$/.exec(baseName(path))?.[0] ?? "") : defaultExtensionForLanguage(doc.model.getLanguageId(), doc.model.getValue());
		const unsavedThere = (at: string) => Boolean(snapshot(state).dirty[canonical(at)]);
		const picked = await browsePath({
			title: `Save ${displayName(path)}${named ? " as" : ""}`,
			mode: "save",
			dir: named ? dirName(path) : savedIn && isInsideWorkspace(savedIn, ws) && !isPathReadOnly(savedIn, ws) ? savedIn : root,
			name: named ? baseName(path) : `${displayName(path)}${ending}`,
			ending,
			within: foldersToBrowse(ws),
			problem: (at) => (isPathReadOnly(at, snapshot(state).workspace) ? READ_ONLY_HERE : ""),
			replaceNote: (at) => (canonical(at) !== path && unsavedThere(at) ? `${baseName(at)} is open with edits that are not saved. Saving replaces those edits and the file.` : ""),
		});
		if (!picked) return false;
		if (docs.get(path) !== doc || doc.model.isDisposed()) return false;
		const target = canonical(picked.path);
		// Its own name again: a plain save.
		if (target === path) return save(path, { ...options, as: false });
		if (isPathReadOnly(target, snapshot(state).workspace)) {
			notify("Cannot save into a read-only workspace folder. Choose a writable folder or unlock it first.", "error");
			return false;
		}
		const onDisk = await backend
			.sizes([target])
			.then((sizes) => Boolean(sizes && (target in sizes || Object.keys(sizes).some((k) => canonical(k) === target))))
			.catch(() => false);
		if (docs.get(path) !== doc || doc.model.isDisposed()) return false;
		const existingBefore = docs.get(target);
		const isOpen = Boolean(existingBefore && !existingBefore.model.isDisposed());
		const isDirtyTarget = Boolean(snapshot(state).dirty[target]);
		// Asked in the dialog, where it was there when the folder was listed.
		if (!picked.replacing && (onDisk || isOpen || isDirtyTarget)) {
			const prompt = isDirtyTarget
				? `${baseName(target)} is already open with unsaved edits. Overwriting it will replace both those edits and the file on disk.`
				: `${baseName(target)} already exists. Overwriting it will replace its contents.`;
			const answer = await choose(prompt, ["Overwrite"], { danger: "Overwrite" });
			if (answer !== "Overwrite") return false;
			if (docs.get(path) !== doc || doc.model.isDisposed()) return false;
		}
		// Re-check read-only status after awaiting disk check / overwrite prompt (C3-6).
		if (isPathReadOnly(target, snapshot(state).workspace)) {
			notify("Cannot save into a read-only workspace folder. Choose a writable folder or unlock it first.", "error");
			return false;
		}
		const curBeforeFormat = snapshot(state);
		if (
			options.format !== false &&
			resolveLiveSettingsForPath(target, curBeforeFormat.workspace).formatOnSave &&
			doc.model.getLanguageId() === "ssl" &&
			languageFor(target) === "ssl" &&
			curBeforeFormat.lsp.state === "running"
		) {
			await formatChanged(doc, target);
			if (docs.get(path) !== doc || doc.model.isDisposed()) return false;
		}
		if (isPathReadOnly(target, snapshot(state).workspace)) {
			notify("Cannot save into a read-only workspace folder. Choose a writable folder or unlock it first.", "error");
			return false;
		}
		const version = doc.model.getAlternativeVersionId();
		const text = named ? tableTextToWrite(path, textToSave(doc.model), doc.savedText) : textToSave(doc.model);
		// What is written over is kept as any other overwriting here keeps it.
		if (onDisk) await backend.historyKeep(target).catch(() => {});
		if (docs.get(path) !== doc || doc.model.isDisposed()) return false;
		const created = await guarded(() => backend.write(target, text, true, doc.encoding));
		if (!created) return false;
		if (!named) savedIn = dirName(target);
		if (docs.get(path) !== doc || doc.model.isDisposed()) return false;
		const currentText = doc.model.getValue();
		const stillDirty = doc.model.getAlternativeVersionId() !== version && currentText !== text;
		const existing = docs.get(target);
		let realDoc: Doc;
		let wasBinary = false;
		if (existing && !existing.model.isDisposed()) {
			wasBinary = Boolean(existing.binary);
			existing.encoding = created.encoding ?? existing.encoding ?? doc.encoding ?? "utf-8";
			existing.binary = undefined;
			existing.savedText = text;
			existing.mtime = created.mtime;
			const nextEol = currentText.includes("\n")
				? lineEnds(currentText) === "\r\n"
					? monaco.editor.EndOfLineSequence.CRLF
					: monaco.editor.EndOfLineSequence.LF
				: doc.model.getEOL() === "\r\n"
					? monaco.editor.EndOfLineSequence.CRLF
					: monaco.editor.EndOfLineSequence.LF;
			existing.model.setEOL(nextEol);
			if (existing.model.getValue() !== currentText) {
				writeAnew(existing.model, currentText, monaco.editor.getEditors());
			}
			existing.savedVersion = stillDirty ? -1 : existing.model.getAlternativeVersionId();
			realDoc = existing;
			placeGoesAlong(path, target);
		} else {
			realDoc = attach(target, currentText, { text, mtime: created.mtime });
			const undone = goesOnAs(realDoc, doc);
			// The editor's text may differ from the file's in its line ends alone, and is saved all the same.
			realDoc.savedVersion = !stillDirty ? realDoc.model.getAlternativeVersionId() : undone ? version : -1;
			realDoc.encoding = created.encoding ?? doc.encoding ?? "utf-8";
		}
		setState((s) => {
			for (const g of s.groups) {
				const idx = g.tabs.indexOf(path);
				if (idx >= 0) {
					if (g.tabs.includes(target)) g.tabs.splice(idx, 1);
					else g.tabs[idx] = target;
				}
				if (g.active === path) g.active = target;
				if (g.pinned) g.pinned = [...new Set(g.pinned.map((p) => (p === path ? target : p)))];
				if (g.preview === path || (idx >= 0 && g.preview === target)) g.preview = null;
			}
			delete s.dirty[path];
			s.dirty[target] = stillDirty;
			delete s.conflicts[path];
			delete s.conflicts[target];
			s.treeVersion += 1;
			if (wasBinary) s.kindVersion += 1;
		});
		// Commit the promoted tab before disposing the untitled Monaco model so editors detach first.
		flush();
		keyboardGoesAlong();
		// A file that had a name keeps it, and what is known of it: it is another one that is open now.
		if (!named) pathChanges.renamed.forEach((told) => told((p) => (p === path ? target : p)));
		if (named) clearEditorViewStates(path);
		else nothingLeftOf(path);
		if (wasBinary) invalidateImageCache(target);
		// The first file is as it was saved, and its steps of Undo are the new one's.
		if (named) giveUpUnsaved(doc), dropUndo(doc.model);
		if (docs.get(path) === doc) docs.delete(path);
		disposeDoc(doc);
		session.saved(realDoc.model);
		historyChanged.fire(target);
		scriptsChanged.fire(target, startEpoch);
		options.onPromoted?.(target);
		return true;
	}
	// A picture, or other bytes: there is no text of it here to save.
	if (doc.binary) return notify(`${baseName(path)} is not text: there is nothing of it to save here.`), options.unasked?.("it is not text"), false;
	if (isPathReadOnly(path, snapshot(state).workspace)) {
		const folder = readOnlyFolderForPath(path, snapshot(state).workspace) ?? folderForPath(path, snapshot(state).workspace);
		notify(`“${folder?.name ?? baseName(path)}” is marked read-only. Unlock the folder to save changes.`, "error");
		options.unasked?.("its workspace folder is read-only");
		return false;
	}
	let asItWas = doc.model.getAlternativeVersionId();
	const goes = await settleConflict(doc, options.unasked);
	if (goes === "theirs") return void fileChangedOnDisk(path, { deferTree: true }), true;
	if (!goes) return false;
	if (docs.get(path) !== doc || doc.model.isDisposed()) return false;
	if (isPathReadOnly(path, snapshot(state).workspace)) {
		const folder = readOnlyFolderForPath(path, snapshot(state).workspace) ?? folderForPath(path, snapshot(state).workspace);
		notify(`“${folder?.name ?? baseName(path)}” is marked read-only. Unlock the folder to save changes.`, "error");
		options.unasked?.("its workspace folder is read-only");
		return false;
	}
	const curBeforeFormat = snapshot(state);
	const docSettings = resolveLiveSettingsForPath(path, curBeforeFormat.workspace);
	if (options.format !== false && docSettings.formatOnSave && doc.model.getLanguageId() === "ssl" && curBeforeFormat.lsp.state === "running") {
		// It lays out only a text that nobody has changed since.
		const formatted = await formatChanged(doc);
		if (docs.get(path) !== doc || doc.model.isDisposed()) return false;
		if (formatted) asItWas = doc.model.getAlternativeVersionId();
	}
	if (options.untouched && doc.model.getAlternativeVersionId() !== asItWas) return options.unasked?.("the user is typing in it"), false;
	if (isPathReadOnly(path, snapshot(state).workspace)) {
		const folder = readOnlyFolderForPath(path, snapshot(state).workspace) ?? folderForPath(path, snapshot(state).workspace);
		notify(`“${folder?.name ?? baseName(path)}” is marked read-only. Unlock the folder to save changes.`, "error");
		options.unasked?.("its workspace folder is read-only");
		return false;
	}
	// Undo stops at what is saved here before it goes on back.
	doc.model.pushStackElement();
	const version = doc.model.getAlternativeVersionId();
	// A table Excel wrote keeps its bare LF inside cells: the model made every line end of it CRLF when it was opened.
	const text = tableTextToWrite(path, textToSave(doc.model), doc.savedText);
	options.writes?.(text);
	// "It was read as text": a file that holds a zero byte the user typed is still theirs to save.
	let result: { mtime: number; encoding?: string };
	try {
		result = await (options.passing ? backend.write(path, text, true, doc.encoding, true) : backend.write(path, text, true, doc.encoding));
	} catch (e: any) {
		// Said as a notice, as every failure is, and told to whoever cannot see one.
		const message = String(e?.message ?? e);
		notify(message, "error");
		options.unasked?.(plainFileError(message, snapshot(state).workspace?.root));
		return false;
	}
	if (!result) return false;
	if (docs.get(path) !== doc || doc.model.isDisposed()) return false;
	doc.savedText = text;
	doc.savedVersion = version;
	doc.mtime = result.mtime;
	if (result.encoding) doc.encoding = result.encoding;
	const stillDirty = doc.model.getAlternativeVersionId() !== version && doc.model.getValue() !== text;
	setState((s) => {
		s.dirty[path] = stillDirty;
		delete s.conflicts[path];
		s.treeVersion += 1;
	});
	session.saved(doc.model);
	historyChanged.fire(path);
	scriptsChanged.fire(path, startEpoch);
	if (/\.plan\.md$/i.test(path)) {
		bumpPlanDocVersion();
		recheckPlans();
	}
	// project.toml chooses the docs folders, model, and style; workspace/folder settings.json and .ssl-workspace choose layered settings (`C3-5`).
	const curWsAfterSave = snapshot(state).workspace;
	if (isProjectTomlFile(path, curWsAfterSave)) {
		await Promise.all([loadProject(), loadSettings()]);
	} else if (isWorkspaceSettingsFile(path, curWsAfterSave)) {
		const prevLive = snapshot(state).settings.livePreview !== false;
		await loadSettings();
		const nextLive = snapshot(state).settings.livePreview !== false;
		if (nextLive !== prevLive) syncLivePreviewMode(nextLive);
		if (snapshot(state).lsp.state === "running") session.configure();
		setHouseIndentEverywhere();
	}
	return true;
}

/** True when `path` is any open folder's `.ssl-studio/settings.json` or the active `.ssl-workspace` file (`C3-5`). */
export function isWorkspaceSettingsFile(path: string, ws: Workspace | null = snapshot(state).workspace): boolean {
	if (!ws) return false;
	const target = canonical(path);
	if (ws.workspaceFile && target === canonical(ws.workspaceFile)) return true;
	for (const f of workspaceFoldersOf(ws)) {
		const sep = f.path.includes("\\") && !f.path.includes("/") ? "\\" : "/";
		const base = f.path.endsWith("/") || f.path.endsWith("\\") ? f.path.slice(0, -1) : f.path;
		if (target === canonical(`${base}${sep}.ssl-studio${sep}settings.json`)) return true;
	}
	return false;
}

function isProjectTomlFile(path: string, ws: Workspace | null = snapshot(state).workspace): boolean {
	const curProj = snapshot(state).project;
	const target = canonical(path);
	if (curProj && target === canonical(curProj.path)) return true;
	if (!ws) return false;
	const sep = ws.root.includes("\\") && !ws.root.includes("/") ? "\\" : "/";
	const base = ws.root.endsWith("/") || ws.root.endsWith("\\") ? ws.root.slice(0, -1) : ws.root;
	return target === canonical(`${base}${sep}.ssl-studio${sep}project.toml`);
}

export const historyChanged = (() => {
	const listeners = new Set<(path: string) => void>();
	return {
		fire: (path: string) => listeners.forEach((l) => l(path)),
		listen: (l: (path: string) => void) => (listeners.add(l), () => listeners.delete(l)),
	};
})();

/**
 * Notifies Call Graph when a workspace SSL/DS script changes on disk via local save,
 * move/copy, removal, or WebSocket peer/watcher `fileChanged` (`C3-BG-Q1` Option A), and
 * with the folder's own path when a folder of the project was replaced, with all scripts in it. With
 * `folder` it is a path within the project that may have been a folder: who listens knows whether it had scripts.
 * Filters out `.ssl-studio/` scratch files, non-script docs/configs, external paths,
 * and stale events from earlier workspace epochs.
 */
export const scriptsChanged = (() => {
	const listeners = new Set<(info: { path: string; epoch: number; folder?: FolderMoved }) => void>();
	return {
		fire: (path: string, epoch = workspaceResetEpoch(), folder?: FolderMoved) => {
			const ws = snapshot(state).workspace;
			if (!path || !(folder || isCallGraphScriptPath(path) || workspaceFolders(ws).some((folder) => canonical(folder.path) === canonical(path)))) return;
			if (!ws || epoch !== workspaceResetEpoch() || !isInsideWorkspace(path, ws)) return;
			const payload = { path: canonical(path), epoch, ...(folder ? { folder } : {}) };
			for (const l of listeners) l(payload);
		},
		listen: (l: (info: { path: string; epoch: number; folder?: FolderMoved }) => void) => (listeners.add(l), () => listeners.delete(l)),
	};
})();

const [planDocRev, setPlanDocRev] = createSignal(0);
/** Reactive counter bumped whenever a `.plan.md` companion doc is created, edited, saved, or removed (C3-6). */
export const planDocVersion = () => planDocRev();
export const bumpPlanDocVersion = () => setPlanDocRev((v) => v + 1);

/**
 * How long a save waits for the language server to format its changed lines, in milliseconds. The server is the only
 * formatter (ADR 0003) and a save does not depend on it: when the time is up the file is written as it was typed.
 * `silent` is the wait while the server is not answering, so that "Save all" over a server that says nothing does
 * not wait the long time once for every file. Whether it answers is the session's to say (`session.answering`): a
 * save that gives up tells it, and reads it. (An object, so that a test can shorten the waits.)
 */
export const formatOnSaveWait = { answering: 2000, silent: 250 };
/** The silence, by the session's count of them, in which a save last said that files are saved without formatting. */
let saidUnformatted = 0;

/**
 * Format on save formats only the lines changed since the last save (ARCHITECTURE), and leaves them as "Format
 * document" would: they are taken from a format of the whole document (`formatRangesAsDocument`). It holds the
 * save no longer than `formatOnSaveWait`: a server that runs and does not answer once kept Ctrl+S from writing
 * the file at all. Says whether it has changed the text.
 */
async function formatChanged(doc: Doc, targetPath?: string): Promise<boolean> {
	if (doc.model.isDisposed()) return false;
	const checkPath = targetPath ?? doc.path;
	if (!isUntitled(checkPath) && isPathReadOnly(checkPath, snapshot(state).workspace)) return false;
	const eol = doc.model.getEOL();
	const version = doc.model.getAlternativeVersionId();
	const lines = doc.model.getValue().split(eol);
	const ranges = changedRanges(doc.savedText.split(/\r?\n/), lines);
	// With both sides of a merge still in it a script is no script: it is formatted when that is settled.
	if (!ranges.length || hasConflictMarks(lines.join("\n"))) return false;
	// Set when the save has gone on without the answer: one that comes later is not put into a file already written.
	let left = false;
	let formatted = false;
	const wanted = () =>
		!left &&
		!doc.model.isDisposed() &&
		doc.model.getAlternativeVersionId() === version &&
		(isUntitled(checkPath) || !isPathReadOnly(checkPath, snapshot(state).workspace));
	const answered = (async () => {
		// Format only the lines changed since the last save (ADR 0037, ADR 0063): taken from a format of the whole
		// document so block indentation and built-in casing match "Format document" without rewriting untouched lines.
		const whole = doc.model.getValueLength() <= FORMAT_WHOLE_UP_TO ? await session.formatRangesAsDocument(doc.model, ranges, doc.model.getOptions()) : null;
		if (!wanted()) return;
		const edits = whole ?? (await session.formatRanges(doc.model, ranges, doc.model.getOptions(), true));
		if (wanted() && edits.length) applyAsOneStep(doc.model, edits, "format-on-save"), (formatted = true);
	})().then(
		() => "answered" as const,
		(e: any) => {
			if (!left) log(`format on save skipped: ${e?.message ?? e}`);
			return "answered" as const;
		},
	);
	// A silence ends with any answer, late or a refusal (a restart refuses what was asked of the old server): the
	// session knows of it, and the long wait and the notice then apply anew.
	const wait = session.answering ? formatOnSaveWait.answering : formatOnSaveWait.silent;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const waited = new Promise<"waited">((resolve) => {
		timer = setTimeout(() => resolve("waited"), wait);
	});
	const outcome = await Promise.race([answered, waited]);
	clearTimeout(timer);
	if (outcome === "answered") return formatted;
	left = true;
	log(`format on save skipped: the language server did not answer in ${wait / 1000} s`);
	// The save has waited as long as it will. The session is told, so that the status bar and the panels say what
	// the notice says, and the saves after this one wait the short time.
	session.unanswered();
	if (session.answering) {
		// It has answered something else since it was asked for this: the server is there, and slow over this file.
		notify(`${displayName(doc.path)} was saved without formatting: the language server took longer than ${wait / 1000} s over it.`);
		return false;
	}
	// Said once for a silence, not at every save of it: Output has each.
	if (saidUnformatted === session.silences) return false;
	saidUnformatted = session.silences;
	notify("The language server is not answering: files are saved without formatting until it does.", "info", {
		label: "Restart",
		run: () => (notify("Restarting the language server."), void restartLsp()),
	});
	return false;
}

/**
 * Edits made for the user and not by them, as one step of undo of their own. Without the stops on either side
 * the formatting of a save joined the typing before it, and one undo took both away: the formatting, and the
 * last words typed.
 *
 * They go through an editor that shows the document, where there is one, so that the step holds where the cursor
 * was and undo puts it back there.
 */
export function applyAsOneStep(model: monaco.editor.ITextModel, edits: monaco.editor.IIdentifiedSingleEditOperation[], source: string) {
	const showing = monaco.editor.getEditors().filter((editor) => editor.getModel() === model);
	const editor = showing.find((candidate) => candidate.hasTextFocus()) ?? showing[0];
	if (editor) {
		editor.pushUndoStop();
		// False from an editor that may not be written in (a read-only view of the file): the model takes them.
		if (editor.executeEdits(source, edits)) return void editor.pushUndoStop();
	}
	model.pushStackElement();
	model.pushEditOperations([], edits, () => null);
	model.pushStackElement();
}

/**
 * Switches an open text document's Monaco language mode (VS Code "Change Language Mode") and updates LSP & reactive views.
 * `chosen` says a person picked the mode: it then stays until they pick another, unless what they picked is the
 * mode the document would have anyway, which is to go back to having it worked out.
 */
export function setDocumentLanguage(path: string, languageId: string, chosen = true): boolean {
	const doc = docs.get(canonical(path));
	if (!doc || doc.binary || doc.model.isDisposed()) return false;
	if (chosen) doc.languageChosen = languageId !== detectedLanguage(doc);
	const prev = doc.model.getLanguageId();
	if (prev === languageId) return false;
	doc.validatorDispose?.();
	doc.validatorDispose = undefined;
	monaco.editor.setModelLanguage(doc.model, languageId);
	// The server is told of what it reads in the new mode, and no longer of what it does not. A data source shown
	// as SQL it reads still, so its findings there are kept.
	if (session.reads(doc.model)) session.track(doc.model);
	else session.untrack(doc.model);
	if (languageId === "ssl") setHouseIndent(doc.model);
	else doc.validatorDispose = attachValidator(doc.model, doc.path, languageId);
	// The mode of a document that has no file yet is kept with its unsaved text (ADR 0042), and this changes none of
	// that text: the keep is asked for here.
	if (isUntitled(doc.path)) keepUnsavedSoon();
	setState((s) => {
		s.kindVersion += 1;
	});
	return true;
}

/** Replaces a document's text with one undoable edit over the part that changed. */
export function applyText(path: string, text: string): boolean {
	if (isPathReadOnly(path, snapshot(state).workspace)) {
		const folder = readOnlyFolderForPath(path, snapshot(state).workspace) ?? folderForPath(path, snapshot(state).workspace);
		notify(`“${folder?.name ?? baseName(path)}” is marked read-only. Unlock the folder to edit.`, "error");
		return false;
	}
	const doc = docs.get(path);
	if (!doc || doc.model.isDisposed()) return false;
	const edit = minimalReplace(doc.model.getValue(), text.replace(/\r?\n/g, doc.model.getEOL()));
	if (!edit) return true;
	doc.model.pushStackElement();
	doc.model.pushEditOperations(
		[],
		[{ range: monaco.Range.fromPositions(doc.model.getPositionAt(edit.start), doc.model.getPositionAt(edit.end)), text: edit.text }],
		() => null,
	);
	doc.model.pushStackElement();
	return true;
}

/**
 * Says whether every file was saved. One that could not be, or whose question was put aside, does not keep the
 * others from being saved; which ones are left is said, where it is not plain from there being one file.
 */
export async function saveAll(): Promise<Saved> {
	// First, so that a file whose only change is a cell still being typed in is among the unsaved ones.
	commitPendingEdits();
	const epoch = workspaceResetEpoch();
	const paths = snapshotUnsavedPaths();
	const left: string[] = [];
	for (const path of paths) {
		// Another folder was opened while a question stood: these are no longer its files.
		if (workspaceResetEpoch() !== epoch) return false;
		if (!(await save(path))) left.push(path);
	}
	const still = left.filter((path) => docs.has(path) && isUnsaved(path));
	if (paths.length > 1 && still.length) {
		const text = `Not saved: ${namesOf(still)}.`;
		notify(text, "info", undefined, () => (still.some((path) => state.dirty[path]) ? text : null));
	}
	return !left.length;
}

/** A file that could not be saved where nothing can be asked, and why, in words that follow its name. */
export type NotSaved = { path: string; why: string; /** It needs a question, which only the editor can ask. */ asks?: boolean };

/**
 * Saves every unsaved file without asking anything, and answers with those it could not save and why. For the
 * card that stands in the app's place when its view has failed (main.tsx): the dialogs and the notices are part
 * of what the card replaced, so `saveAll` from there said nothing when a save failed, and never came back from a
 * file that needs a question (one changed on disk, one with no name yet). Here such a file is left as it is and
 * named, every other file is still tried, and nothing is formatted first: that asks the language server, and this
 * is the way out when something is already wrong.
 */
export async function saveAllUnasked(): Promise<NotSaved[]> {
	commitPendingEdits();
	const notSaved: NotSaved[] = [];
	for (const path of snapshotUnsavedPaths()) {
		let why = "";
		let asks = false;
		let saved = false;
		try {
			saved = await save(path, { format: false, unasked: (reason, question) => ((why = reason), (asks = Boolean(question))) });
		} catch (e: any) {
			why = String(e?.message ?? e);
		}
		if (!saved) notSaved.push({ path, why: why || "it could not be saved", ...(asks ? { asks } : {}) });
	}
	return notSaved;
}

/**
 * What the card says of files `saveAllUnasked` could not save: a line that counts them, a line for each, and what
 * to do about those that need a question. A reason that names its file itself (what the file system said of it)
 * stands alone on its line; any other follows the file's name.
 */
export function notSavedText(notSaved: readonly NotSaved[]): string {
	if (!notSaved.length) return "";
	const line = (file: NotSaved) => {
		const name = displayName(file.path);
		const why = `${file.why.replace(/\.$/, "")}.`;
		return why.includes(name) ? why : `${name}: ${why}`;
	};
	const lines = [notSaved.length === 1 ? "1 file was not saved:" : `${notSaved.length} files were not saved:`, ...notSaved.map(line)];
	if (notSaved.some((file) => file.asks)) lines.push("“Try again” may bring the editor back, where that can be asked.");
	return lines.join("\n");
}

function applyFileToDoc(path: string, doc: Doc, file: { text: string; mtime: number; encoding?: string; binary?: { size: number; image?: string } }) {
	doc.encoding = file.encoding;
	doc.binary = file.binary;
	// The line ends go back to the file's too: put in as an edit, the text would take on whichever kind the editor
	// has now, and a change of line ends would survive the revert unseen.
	// A text of one line has no line end to go back to: the editor keeps the kind it gave it when it was opened.
	if (file.text.includes("\n")) doc.model.setEOL(lineEnds(file.text) === "\r\n" ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
	writeAnew(doc.model, file.text, monaco.editor.getEditors());
	doc.savedText = file.text;
	doc.savedVersion = doc.model.getAlternativeVersionId();
	doc.mtime = file.mtime;
	setState((s) => {
		s.dirty[path] = false;
		delete s.conflicts[path];
		s.kindVersion += 1;
	});
}

export async function revert(path: string) {
	if (isUntitled(path)) return;
	const doc = docs.get(path);
	if (!doc || doc.model.isDisposed()) return;
	const file = await guarded(() => backend.read(path));
	// The document may have been let go, or moved away, while the file was read.
	if (!file || docs.get(path) !== doc || doc.model.isDisposed()) return;
	applyFileToDoc(path, doc, file);
}

const WATCHER_TREE_DEBOUNCE_MS = 60;
var watcherTreeTimer: ReturnType<typeof setTimeout> | undefined;
var watcherTreeRoot: string | undefined;
var watcherTreeEpoch: number | undefined;

function cancelWatcherTreeRefresh() {
	if (watcherTreeTimer !== undefined) {
		clearTimeout(watcherTreeTimer);
		watcherTreeTimer = undefined;
	}
	watcherTreeRoot = undefined;
	watcherTreeEpoch = undefined;
}

function scheduleWatcherTreeRefresh(root: string | undefined, epoch = workspaceResetEpoch()) {
	watcherTreeRoot = root;
	watcherTreeEpoch = epoch;
	if (watcherTreeTimer !== undefined) return;
	watcherTreeTimer = setTimeout(() => {
		watcherTreeTimer = undefined;
		const expectedRoot = watcherTreeRoot;
		const expectedEpoch = watcherTreeEpoch;
		watcherTreeRoot = undefined;
		watcherTreeEpoch = undefined;
		if (workspaceResetEpoch() !== expectedEpoch || snapshot(state).workspace?.root !== expectedRoot) return;
		setState((s) => {
			s.treeVersion += 1;
		});
	}, WATCHER_TREE_DEBOUNCE_MS);
}

on("fileChanged", ({ path, folder }) => {
	// Told before the open files in it are read, which the server then hears of one by one.
	if (folder && !awaited.has(canonical(path))) folderMovedOnDisk(canonical(path), folder);
	return fileChangedOnDisk(path, { deferTree: true });
});
/** A folder within the project came, went or is another one: what was read of the files in it is read again. No file that is gone with it is told of by itself. */
function folderMovedOnDisk(path: string, folder: FolderMoved) {
	bumpPlanDocVersion();
	session.folderMoved(path, folder.here);
	scriptsChanged.fire(path, workspaceResetEpoch(), folder);
	recheckPlans();
}
/**
 * Another folder stands in the place of one of the project, or none. Of what is in it no file is told of by itself: what was
 * read of one is read again, as it is wanted. The language server is started anew by who tells this, and knows it from there.
 */
on("folderReplaced", ({ path }) => {
	keepAnew();
	bumpPlanDocVersion();
	scriptsChanged.fire(path);
	void fileChangedOnDisk(path, { deferTree: true });
	for (const own of ["settings.json", "project.toml"]) void fileChangedOnDisk(`${path}/.ssl-studio/${own}`, { deferTree: true });
	const started = session.onReady(() => (started(), recheckPlans()));
});
on("historyChanged", ({ path }) => {
	historyChanged.fire(path ? canonical(path) : "");
});

/** Files the app itself is about to change on disk, and will see to afterwards: what the watcher says of them meanwhile is not news. */
const awaited = new Set<string>();
/** Brackets a change the app makes to a file on disk by some way other than a save (a discard): no alarm is raised for it. */
export async function changingOnDisk<T>(path: string, change: () => Promise<T>): Promise<T> {
	const at = canonical(path);
	awaited.add(at);
	try {
		return await change();
	} finally {
		awaited.delete(at);
	}
}

/** How long a file must be away before it is said to be gone, in milliseconds. */
const GONE_AFTER = 400;

/** Files that changed on the disk while somebody was at a box for them. */
const readLater = new Set<string>();

/**
 * A file was changed on disk by something other than a save here: the tree, the language server and an open copy follow.
 * With each new version of the tree the documents are read through for their links, so many files in a row are one: the
 * watcher's come together (`deferTree`), and who goes through a list tells the tree itself at its end (`treeAfter`).
 */
export async function fileChangedOnDisk(changed: string, options?: { deferTree?: boolean; treeAfter?: boolean }) {
	const path = canonical(changed);
	if (awaited.has(path)) return;
	const startEpoch = workspaceResetEpoch();
	const startRoot = snapshot(state).workspace?.root;
	invalidateImageCache(path);
	if (options?.deferTree) {
		scheduleWatcherTreeRefresh(startRoot, startEpoch);
	} else if (!options?.treeAfter) {
		cancelWatcherTreeRefresh();
		setState((s) => {
			s.treeVersion += 1;
		});
	}
	const curWs = snapshot(state).workspace;
	if (isProjectTomlFile(path, curWs)) {
		if (settingsOut === 0) void Promise.all([loadProject(), loadSettings()]);
	} else if (isWorkspaceSettingsFile(path, curWs)) {
		if (settingsOut === 0) {
			const prevLive = snapshot(state).settings.livePreview !== false;
			void loadSettings().then(() => {
				if (workspaceResetEpoch() !== startEpoch || snapshot(state).workspace?.root !== startRoot) return;
				const nextLive = snapshot(state).settings.livePreview !== false;
				if (nextLive !== prevLive) syncLivePreviewMode(nextLive);
				if (snapshot(state).lsp.state === "running") session.configure();
				setHouseIndentEverywhere();
			});
		}
	}
	const doc = docs.get(path);
	// A folder that is moved or renamed is told of by its own name alone: what is open of it is looked at too.
	if (!doc) for (const open of [...docs.keys()]) if (open !== path && isInside(path, open)) void fileChangedOnDisk(open, { deferTree: true });
	// The kinds of file the server asks to be told about.
	const script = isScript(path);
	const planCompanion = /\.plan\.md$/i.test(path);
	if (planCompanion) {
		bumpPlanDocVersion();
		recheckPlans();
	}
	if (!doc && !script) return;
	const told = (exists: boolean) => {
		if (!script) return;
		session.fileChanged(path, exists);
		scriptsChanged.fire(path, startEpoch);
		recheckPlans();
	};
	const before = doc?.savedVersion;
	let file;
	try {
		file = await backend.read(path);
	} catch {
		const here = () => workspaceResetEpoch() === startEpoch && snapshot(state).workspace?.root === startRoot;
		if (!here()) return;
		told(false);
		// Deleted or moved: a copy open in a tab is kept, and one that was only read is not.
		letGoIfOnlyRead(path);
		if (!doc || docs.get(path) !== doc) return;
		// Some programs save by putting another file in the place of this one, and for a moment there is none. If it is
		// back, what is there now is told of by the next change the watcher sees.
		await new Promise((done) => setTimeout(done, GONE_AFTER));
		if (await backend.read(path).then(() => true, () => false)) return;
		if (!here() || docs.get(path) !== doc || awaited.has(path)) return;
		const now = snapshot(state);
		if (now.conflicts[path] === "gone") return;
		setState((s) => {
			s.conflicts[path] = "gone";
		});
		if (now.dirty[path]) notifyMarked("gone", [path], `${baseName(path)} was deleted or moved on disk. Its unsaved edits are still open: save to put the file back.`);
		return;
	}
	const cur = snapshot(state);
	if (
		workspaceResetEpoch() !== startEpoch ||
		!cur.workspace ||
		cur.workspace.root !== startRoot ||
		!isInsideWorkspace(path, cur.workspace)
	) {
		return;
	}
	// It was saved here while it was read: this can be the text from before that, and it is read again.
	if (doc && docs.get(path) === doc && doc.savedVersion !== before) return fileChangedOnDisk(path, { treeAfter: true });
	told(true);
	// It may have been let go, or moved away, while the file was read.
	if (!doc || docs.get(path) !== doc || doc.model.isDisposed()) return;
	// It was gone, and is there again.
	if (cur.conflicts[path] === "gone") {
		setState((s) => {
			delete s.conflicts[path];
		});
	}
	// A picture, or other bytes, has no text to compare: a later date on it is the change.
	if (doc.binary && file.binary) {
		if (file.mtime !== doc.mtime) {
			doc.mtime = file.mtime;
			doc.binary = file.binary;
			setState((s) => {
				s.kindVersion += 1;
			});
		}
		return;
	}
	// Text that turned into bytes, or bytes into text, is a change whatever the two texts are (bytes have none).
	const turned = Boolean(file.binary) !== Boolean(doc.binary);
	// The file is as these edits have it, or as they found it (it was only moved, or touched, or put back): nothing on
	// disk has changed under them, and a save has nothing to ask.
	const asFound = file.text === doc.savedText;
	if (!turned && (asFound || file.text === doc.model.getValue())) {
		if (asFound) doc.mtime = file.mtime;
		if (cur.conflicts[path]) {
			setState((s) => {
				delete s.conflicts[path];
			});
		}
		return;
	}
	if (cur.dirty[path] || isUnsaved(path)) {
		const known = snapshot(state).conflicts[path] === true;
		setState((s) => {
			s.conflicts[path] = true;
		});
		if (!known) notifyMarked("changed", [path], `${baseName(path)} changed on disk while you have unsaved edits. Saving will ask which to keep.`);
	} else if (boxOpen(path)) {
		// Looked at once more when the box is left. What was typed in it is an unsaved change by then, like any other.
		if (readLater.has(path)) return;
		readLater.add(path);
		void boxLeft(path).then(() => (readLater.delete(path), fileChangedOnDisk(path, { deferTree: true })));
	} else if (cur.workspace && isInsideWorkspace(path, cur.workspace)) {
		applyFileToDoc(path, doc, file);
		log(`reloaded ${path} after an external change`);
	}
}

let remoteWorkspaceSeq = 0;

/**
 * Reconciles this view when another browser tab or the backend broadcasts `workspaceChanged`
 * (ADR 0056 / browser-host shared-backend reconciliation).
 */
export async function handleRemoteWorkspaceChange(
	workspace: Workspace | null,
	reason?: "reset" | "mutation",
): Promise<void> {
	if (foldersOpening > 0) return;
	if (reason === "mutation" && liveMutationsInFlight > 0) {
		// Sync LSP root/folders and untrack clean removed-folder docs immediately BEFORE backend's
		// syncLiveMutation restarts starlims-lsp so initialize uses the updated workspaceFolders
		// and never re-opens removed-folder tabs (C3-1).
		if (workspace) {
			session.setRoot(workspace.root, workspaceFolders(workspace));
			const curDirty = snapshot(state).dirty;
			for (const [key, doc] of docs) {
				if (!isUntitled(doc.path) && !isInsideWorkspace(doc.path, workspace) && !curDirty[key]) {
					session.untrack(doc.model);
				}
			}
		}
		return;
	}
	const seq = ++remoteWorkspaceSeq;
	const curWs = snapshot(state).workspace;

	if (!workspace) {
		if (!curWs) return;
		openSeq++;
		cancelWatcherTreeRefresh();
		resetAssists();
		resetBuildRuns();
		closeReview();
		resetTidy();
		runWorkspaceFullResets();
		syncWorkspaceThreads(null);
		syncDebugWorkspace(null, null);
		folderEffectiveSettings.clear();
		setFolderSettingsVersion((v) => v + 1);
		settingsAsked++;
		settingFailed = false;
		setTabsReadyFlag(false);
		closedTabs.length = 0;
		pendingReveal.clear();
		resetRecentTabs();
		const oldDocs = [...docs.values()];
		docs.clear();
		forgetKeptRecord();
		settingsProblemsSaid = [];
		setState((s) => {
			s.workspace = null;
			s.groups = [{ tabs: [], active: null }];
			s.activeGroup = 0;
			s.dirty = {};
			s.conflicts = {};
			s.bottomMaximized = false;
			s.quickPick = null;
			s.centerView = "editors";
			s.treeVersion += 1;
			s.kindVersion += 1;
			s.project = null;
		});
		loadRecentFilesForWorkspace(null);
		flush();
		clearEditorViewStates();
		invalidateImageCache();
		for (const doc of oldDocs) disposeDoc(doc);
		session.reset();
		await loadSettings(true);
		if (seq === remoteWorkspaceSeq) notify("Workspace was closed in another tab.");
		return;
	}

	const prevKey = workspaceKey(curWs);
	const nextKey = workspaceKey(workspace) ?? workspace.root;
	const prevFolderPaths = new Set(workspaceFolders(curWs).map((f) => canonical(f.path)));
	const nextFolderPaths = workspaceFolders(workspace).map((f) => canonical(f.path));
	const overlaps =
		Boolean(curWs) &&
		(Boolean(prevKey && canonical(prevKey) === canonical(nextKey)) ||
			nextFolderPaths.some((p) => prevFolderPaths.has(p)));
	const isFullReset = !curWs || reason === "reset" || (reason !== "mutation" && !overlaps);

	// Full workspace switch in another tab (or opened from Welcome): cleanly tear down old docs & state first.
	// Branches explicitly on `reason === "reset"` so overlapping switches ([A, B] -> [A, C]) never clobber target stores (C2-D1).
	if (isFullReset) {
		const hadWs = Boolean(curWs);
		const sameKeyReset = Boolean(prevKey && canonical(nextKey) === canonical(prevKey));
		openSeq++;
		resetAssists();
		resetBuildRuns();
		closeReview();
		resetTidy();
		runWorkspaceFullResets();
		folderEffectiveSettings.clear();
		setFolderSettingsVersion((v) => v + 1);
		settingsAsked++;
		settingFailed = false;
		setTabsReadyFlag(false);
		closedTabs.length = 0;
		pendingReveal.clear();
		resetRecentTabs();
		const oldDocs = [...docs.values()];
		docs.clear();
		forgetKeptRecord();
		settingsProblemsSaid = [];
		setState((s) => {
			s.workspace = workspace;
			s.groups = [{ tabs: [], active: null }];
			s.activeGroup = 0;
			s.dirty = {};
			s.conflicts = {};
			s.bottomMaximized = false;
			s.quickPick = null;
			s.centerView = "editors";
			s.treeVersion += 1;
			s.kindVersion += 1;
			s.project = null;
		});
		if (sameKeyReset) {
			syncWorkspaceThreads(canonical(nextKey), nextKey, true);
			resetChatSession(false);
			syncDebugWorkspace(canonical(nextKey), workspace.root, true, nextKey);
		} else {
			syncWorkspaceThreads(canonical(nextKey), nextKey);
			syncDebugWorkspace(canonical(nextKey), workspace.root, false, nextKey);
		}
		loadRecentFilesForWorkspace(nextKey);
		void refreshRecentFolders();
		flush();
		clearEditorViewStates();
		invalidateImageCache();
		for (const doc of oldDocs) disposeDoc(doc);
		session.reset();
		await Promise.all([loadSettings(true), loadProject()]);
		if (seq !== remoteWorkspaceSeq || foldersOpening > 0) return;
		session.setRoot(workspace.root);
	if (workspace.folders?.length) session.setRoot(workspace.root, workspaceFolders(workspace));
		const lsp = await backend.lspState().catch(() => null);
		if (seq !== remoteWorkspaceSeq || foldersOpening > 0) return;
		if (lsp) {
			setState((s) => {
				reconcile(lsp, null)(s.lsp);
			});
			if (lsp.state === "running") void session.ensureStarted(workspace.root, workspaceFolders(workspace)).catch(() => {});
		}
		await restoreTabs();
		if (hadWs && seq === remoteWorkspaceSeq) notify(`Switched to workspace “${workspace.name}” in another tab.`);
		return;
	}

	// Same workspace mutated live in another tab (add/remove/lock/reorder/Primary/Save Workspace As).
	const prevPrimary = curWs.root;
	const primaryChanged = canonical(prevPrimary) !== canonical(workspace.root);
	const keyChanged = Boolean(prevKey && canonical(prevKey) !== canonical(nextKey));
	setState((s) => {
		s.workspace = workspace;
		s.treeVersion += 1;
		s.kindVersion += 1;
	});
	session.setRoot(workspace.root);
	if (workspace.folders?.length) session.setRoot(workspace.root, workspaceFolders(workspace));

	// Untrack clean removed-folder models synchronously before awaiting closeTab so an in-flight
	// LSP restart never re-opens tabs whose folder was removed in a sibling tab (C3-1).
	const cur = snapshot(state);
	for (const [key, doc] of docs) {
		if (!isUntitled(doc.path) && !isInsideWorkspace(doc.path, workspace) && !cur.dirty[key]) {
			session.untrack(doc.model);
		}
	}
	// Close any clean open tabs belonging to folders removed in another tab.
	const strandedDirty: string[] = [];
	for (let gi = cur.groups.length - 1; gi >= 0; gi--) {
		const tabs = [...(cur.groups[gi]?.tabs ?? [])];
		for (const tab of tabs) {
			if (isUntitled(tab) || isInsideWorkspace(tab, workspace)) continue;
			if (!cur.dirty[tab]) {
				await closeTab(tab, gi, { discard: true, pinned: true });
			} else {
				strandedDirty.push(tab);
			}
		}
	}
	if (seq !== remoteWorkspaceSeq || foldersOpening > 0) return;
	pruneRemovedFolderDocs(workspace);
	if (strandedDirty.length) {
		notify(`A folder was removed in another tab; unsaved tabs (${namesOf(strandedDirty)}) were kept open.`, "error");
	}
	const folderRemoved = nextFolderPaths.length < prevFolderPaths.size || [...prevFolderPaths].some((p) => !nextFolderPaths.includes(p));
	if (folderRemoved) {
		closeReviewOutsideWorkspace(workspace, prevPrimary);
		pruneRemovedFolderHistory(workspace);
	}
	reconcileTidyWorkspace(workspace, primaryChanged);
	if (keyChanged && prevKey) {
		rememberTabs();
		rememberViews();
		persistRecentFiles(nextKey, recentFilesSig());
		if (folderRemoved) pruneDebugStateForWorkspace(workspace, false);
		if (primaryChanged) syncWorkspaceThreads(canonical(nextKey), nextKey);
		else migrateWorkspaceThreadsKey(canonical(nextKey), nextKey);
		await migrateDebugWorkspaceKey(canonical(nextKey), workspace.root, nextKey);
	} else if (primaryChanged) {
		if (folderRemoved) pruneDebugStateForWorkspace(workspace, false);
		await migrateDebugWorkspaceKey(canonical(nextKey), workspace.root, nextKey);
	} else if (folderRemoved) {
		pruneDebugStateForWorkspace(workspace);
	}
	if (primaryChanged) {
		if (!keyChanged) resetChatSession(false);
		let hadUntitled = false;
		for (const p of [...keptVersions.keys()]) {
			if (isUntitled(p)) {
				keptVersions.delete(p);
				hadUntitled = true;
			}
		}
		if (hadUntitled || snapshotUnsavedPaths().some((p) => isUntitled(p))) keepUnsavedSoon(0);
		await Promise.all([loadProject(), loadSettings()]);
	} else {
		await loadSettings();
	}
	void refreshRecentFolders();
}

// Keep workspace folder state in sync when another window/tab or backend updates workspace metadata.
on("workspaceChanged", ({ workspace, reason }) => handleRemoteWorkspaceChange(workspace, reason));

// Keep settings, themes, Agent chat session, and per-folder caches in sync when a sibling browser tab saves settings (`C3-11`, `C3-05`).
on("settingsChanged", () => {
	if (settingsOut > 0) return;
	const startEpoch = workspaceResetEpoch();
	const startRoot = snapshot(state).workspace?.root;
	const prevSettings = snapshot(state).settings;
	const prevLive = prevSettings.livePreview !== false;
	const prevAgentModel = prevSettings.agentModel ?? "";
	const prevOwnModels = JSON.stringify(prevSettings.agentOwnModels ?? []);
	const prevServerUrl = prevSettings.agentServerUrl ?? "";
	const prevServerConfig = prevSettings.agentServerConfig ?? "";
	const prevReasoningVariant = prevSettings.agentReasoningVariant ?? "";
	const prevUseBgService = Boolean(prevSettings.agentUseBackgroundService);
	return loadSettings().then(() => {
		if (workspaceResetEpoch() !== startEpoch || snapshot(state).workspace?.root !== startRoot) return;
		const nextSettings = snapshot(state).settings;
		const nextLive = nextSettings.livePreview !== false;
		if (nextLive !== prevLive) syncLivePreviewMode(nextLive);
		const modelChanged = (nextSettings.agentModel ?? "") !== prevAgentModel;
		const ownChanged = JSON.stringify(nextSettings.agentOwnModels ?? []) !== prevOwnModels;
		const serverChanged =
			(nextSettings.agentServerUrl ?? "") !== prevServerUrl ||
			(nextSettings.agentServerConfig ?? "") !== prevServerConfig ||
			Boolean(nextSettings.agentUseBackgroundService) !== prevUseBgService;
		const variantChanged = (nextSettings.agentReasoningVariant ?? "") !== prevReasoningVariant;
		if (modelChanged || serverChanged || variantChanged) {
			resetChatSession(false);
		}
		if (ownChanged && !serverChanged) {
			void refreshAgentModels();
		}
		if (snapshot(state).lsp.state === "running") session.configure();
		setHouseIndentEverywhere();
	});
});

// The backend has something to say that no call's answer carries (a save whose copy for local history was not made).
on("notice", (said) => {
	if (typeof said?.text === "string" && said.text) notify(said.text, said.kind === "error" ? "error" : "info");
});

// The desktop window was asked to close with edits that are not on disk, or with a view open that may hold text
// still being typed: `leaveUnsavedKept` puts that text in its document, has what is unsaved kept, and the app is
// closed without a question (ADR 0042). It asks only where the text could not be kept.
let closePromptOpen = false;
on("closeRequested", async () => {
	if (closePromptOpen) return;
	closePromptOpen = true;
	try {
		await flushDebugPersistedState();
		if (!(await leaveDraftsKept())) return;
		if (await leaveUnsavedKept("Closing the window would lose them.")) await backend.closeWindow();
	} finally {
		closePromptOpen = false;
	}
});

// Structured backend log lines routed directly to their Output panel channel.
on("output", (entry) => {
	if (typeof entry?.text !== "string" || !entry.text) return;
	const lines = /[\r\n]/.test(entry.text) ? splitLogLines(entry.text) : [entry.text];
	logLines(lines, entry.channel, entry.level);
});

session.onLog = (line, level) => log(line, "lsp", level);
session.onLogBatch = (lines, level) => logLines(lines, "lsp", level);
session.onShowMessage = (message, level) => notify(message, level === "info" ? "info" : "error");

let lastLoggedLspState = "";
on("lspState", (lsp) => {
	setState((s) => {
		reconcile(lsp, null)(s.lsp);
	});
	const level: OutputLevel = lsp.state === "failed" ? "error" : lsp.state === "restarting" ? "warn" : "info";
	if (lsp.message) {
		log(lsp.message, "lsp", level);
		lastLoggedLspState = `${lsp.state}:${lsp.message}`;
	} else if (lsp.state !== lastLoggedLspState && (lsp.state === "starting" || lsp.state === "running" || lsp.state === "stopped")) {
		log(`starlims-lsp ${lsp.state}.`, "lsp", level);
		lastLoggedLspState = lsp.state;
	}
});
