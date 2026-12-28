// The workspace tree, loaded a folder at a time, with a size badge on files
// near or over the house size limit. What can be done to a file or a folder
// is on its menu (right-click, the menu key, Shift+F10), on F2 and Delete,
// on Ctrl+X, Ctrl+C and Ctrl+V, and in the command palette. A row dragged
// onto a folder is moved there, after asking.
import { OS } from "../../shared/osWords";
import { Icon } from "../Icon";
import { FileMark } from "../FileMark";
import { createEffect, createMemo, createSignal, createStore, For, onSettled, reconcile, Show, snapshot, untrack } from "solid-js";
import type { DocFile, Entry, WorkspaceFolder } from "../../shared/protocol";
import { backend, fileExists, inApp } from "../backend";
import { linksTo } from "../linksTo";
import { ask, browsePath, choose, quickPick } from "../dialogs";
import {
	activePath,
	addWorkspaceFolder,
	canonical,
	closeAllTabs,
	closeOtherTabs,
	closeTab,
	fileMade,
	fileRemoved,
	fileRenamed,
	focusEditor,
	folderForPath,
	foldersToBrowse,
	heldFromBefore,
	historyChanged,
	isInsideWorkspace,
	isMultiRootWorkspace,
	isPathReadOnly,
	isPrimaryReadOnly,
	isUntitled,
	mention,
	notify,
	onWorkspaceFullReset,
	openFile,
	openToSide,
	primaryFolder,
	readOnlyFolderForPath,
	relativeInWorkspace,
	removeWorkspaceFolder,
	renameWorkspaceFolder,
	saveAll,
	scriptsCameTo,
	setFolderReadOnly,
	setPrimaryFolder,
	setState,
	state,
	workspaceFolders,
	workspaceKey,
	workspaceResetEpoch,
} from "../state";
import { closeComparison, closeReplaceableReview } from "../editor/Review";
import { baseName, dirName, isAllowedContextPath, isInside, joinPath, relativeTo, resolvePath } from "../../shared/paths";
import { imageType, looksBinary, utf16Kind } from "../../shared/fileKind";
import { DRAG_TYPE, dragEffect, effectAllowedFor } from "../../shared/editorDocHelpers";
import { htmlToMarkdown } from "../../shared/htmlToMarkdown";
import {
	ADD_FOLDER_TO_WORKSPACE,
	ancestorDirs,
	ATTACH_TO_AGENT,
	COPY,
	COPY_NAME,
	COPY_PATH,
	COPY_RELATIVE,
	CUT,
	FIND_IN_FOLDER,
	folderFor,
	holdsRoot,
	menuEntriesFor,
	menuForSeveral,
	MOVE,
	edgeStep,
	OPENS_AFTER_MS,
	placeNamed,
	sizeMark,
	NEW_FILE,
	NEW_FOLDER,
	OPEN,
	OPEN_GOVERNING_DOC,
	OPEN_SIDE,
	openFolders,
	PASTE,
	prunePathsToRoots,
	REMOVE_FOLDER_FROM_WORKSPACE,
	RENAME,
	RENAME_FOLDER_LABEL,
	retarget,
	OPEN_IN_TERMINAL,
	REVEAL_IN_FILE_MANAGER,
	SCHEMA_FROM_SQL,
	SET_PRIMARY_FOLDER,
	TOGGLE_FOLDER_READONLY,
	TRASH,
	without,
	type Action,
} from "./explorerMenu";
import { clipFollows, clipItems, copyName, copyProblem, countSaid, folderOf, moveProblem, outermost, pastedFromOutside, type Clip, type OutsideFile } from "./explorerMoves";
import { chooseFromMenu } from "./RowMenu";
import { submenuOrInline } from "../../shared/contextMenu";
import { othersOf } from "../../shared/tabOrder";
import { displayName } from "../state";
import { showPanel } from "./registry";
import { findInFolder } from "./Search";
import { catalogsKeptFor, followRename, generateSchemaDocFromSql, renameTicket, trashTicket } from "../projectDocs";
import { docs } from "../project";
import { isCatalog } from "../../shared/projectDocs";
import { buildDocNameIndex, lookupInIndex } from "../../shared/namedLinks";
import { docsGoverningFile, ticketWork } from "../../shared/workContext";
import { gitKindMapForAll, gitStatus } from "../git";
import { changeLetter } from "../../shared/gitStatus";
import { rowPick } from "./rowPick";
import { focusRowsBelow, focusRowsOrPanelFallback, IconButton, Row, Rows, type Point, type RowsApi } from "./Rows";
import { outlineAnyOpen, outlineHasExpandable, outlineMenuItems, SymbolOutline, toggleOutlineCollapseAll } from "./Objects";
import { SectionSplitter } from "./SectionSplitter";
import { Menu } from "../Menu";
import { FilterBox, filterKey, filterMenuItem, filterToggle } from "../FilterBox";
import { recall, remember } from "../graph/canvas";

/** Canonical UI identity key for Explorer paths so Windows drive casing (`C:\...` vs `c:\...`) and slashes match across Monaco, Node, and DOM `[data-row]`. */
export function explorerPathKey(path: string): string {
	const canon = canonical(path);
	if (/^[a-zA-Z]:[\\/]/.test(canon)) {
		return canon[0]!.toLowerCase() + canon.slice(1).replace(/\//g, "\\");
	}
	return canon;
}

const sameExplorerPath = (a: string, b: string) => explorerPathKey(a) === explorerPathKey(b);

/** Optional subfolder scope for Explorer (e.g. browsing a ticket bundle folder without workspace clutter). */
const [scopedFolder, setScopedFolder] = createSignal<{ path: string; label?: string } | null>(null);

/** Updates or clears Explorer's active subfolder scope when that folder is renamed, archived, or trashed. */
export function retargetScopedFolder(from: string, to: string | null, label?: string) {
	const cur = scopedFolder();
	if (!cur) return;
	if (sameExplorerPath(cur.path, from) || isInside(from, cur.path)) {
		if (!to) {
			setScopedFolder(null);
		} else {
			const nextPath = retarget([cur.path], from, to)[0]!;
			setScopedFolder({ path: nextPath, label: label ?? cur.label });
		}
	}
}

const [expanded, setExpanded] = createSignal<Set<string>>(new Set());
const toggle = (path: string) =>
	setExpanded((set) => {
		const key = explorerPathKey(path);
		const next = new Set(set);
		next.has(key) ? next.delete(key) : next.add(key);
		return next;
	});
/** The workspace whose open folders were last brought back from what was kept. */
let recalledFor: string | undefined;
/** The last workspace key observed by Explorer, used to clear stale cut/copy state on workspace switch without clobbering live Primary promotions. */
let lastWorkspaceKey: string | null | undefined;
/** Monotonic epoch bumped on full workspace resets so in-flight async file ops abort cleanly if the workspace switches mid-prompt or mid-RPC. */
let workspaceEpoch = 0;

type ExplorerOpContext = { epoch: number; stateEpoch: number; wsKey: string | null };
function captureExplorerOpContext(): ExplorerOpContext {
	return {
		epoch: workspaceEpoch,
		stateEpoch: workspaceResetEpoch(),
		wsKey: workspaceKey(snapshot(state).workspace),
	};
}
function isExplorerOpCurrent(ctx: ExplorerOpContext): boolean {
	const liveWs = snapshot(state).workspace;
	return (
		workspaceEpoch === ctx.epoch &&
		workspaceResetEpoch() === ctx.stateEpoch &&
		workspaceKey(liveWs) === ctx.wsKey &&
		Boolean(liveWs)
	);
}
/** Explorer accordion section names backed by `localStorage`. */
export type ExplorerSectionKey = "openEditors" | "workspace" | "outline";

/** Reads a persisted Explorer accordion section state (defaults to open when absent or non-"closed"). */
export function readExplorerSectionOpen(section: ExplorerSectionKey): boolean {
	return recall(`explorer.${section}`) !== "closed";
}

/** Persists an Explorer accordion section open/closed state to `localStorage`. */
export function writeExplorerSectionOpen(section: ExplorerSectionKey, open: boolean): void {
	remember(`explorer.${section}`, open ? "open" : "closed");
}

/** Persists `tree:<key>` (and multi-root `tree-roots:<key>`) only when persistence is allowed (not in selftest) and recall for `key` already completed. */
export function persistExplorerTreeIfAllowed(
	key: string | null | undefined,
	open: readonly string[],
	keep: boolean,
	lastRecalledFor: string | undefined,
	roots?: readonly string[],
): boolean {
	if (!key || !keep || lastRecalledFor !== key) return false;
	remember(`tree:${key}`, JSON.stringify(open));
	if (roots && roots.length > 1) {
		remember(`tree-roots:${key}`, JSON.stringify(roots.map(explorerPathKey)));
	}
	return true;
}

/** Prompt hooks used by Explorer file actions (delegating to live ESM bindings; overridable in headless tests without touching DialogQueue). */
export const explorerPrompts = {
	ask: (...args: Parameters<typeof ask>) => ask(...args),
	choose: (...args: Parameters<typeof choose>) => choose(...args),
	quickPick: ((options: any) => quickPick(options)) as typeof quickPick,
	chooseFromMenu: (...args: Parameters<typeof chooseFromMenu>) => chooseFromMenu(...args),
	browsePath: (...args: Parameters<typeof browsePath>) => browsePath(...args),
};

/** Host capability hook (defaults to `inApp`; overridable in headless tests for desktop-only trash confirmation flows). */
export const explorerHost = {
	canTrash: () => inApp,
};

/**
 * Formats an explicit ADR 0009 warning sentence when trashing a folder that is, or directly or transitively holds,
 * nested `.git` repositories (F-12, hidden in Explorer by `UNLISTED`). Names up to 3 repositories relative to the
 * owning root; `truncated` (the bounded backend scan stopped early) says the check was incomplete rather than
 * implying nothing is there.
 */
export function nestedRepoTrashWarning(entryPath: string, repos: readonly string[], ownerRoot?: string | null, truncated = false): string {
	const valid = repos.filter((p) => sameExplorerPath(p, entryPath) || isInside(entryPath, p));
	const incomplete = truncated ? " The check could not look through the whole folder, so there may be more." : "";
	if (!valid.length) {
		return truncated ? " Note: the check for nested Git repositories could not look through the whole folder, so it may hold some." : "";
	}
	const labelOf = (p: string) => {
		const rel = ownerRoot && isInside(ownerRoot, p) ? relativeTo(ownerRoot, p).replace(/\\/g, "/") : baseName(p);
		return rel || baseName(p);
	};
	if (valid.length === 1 && sameExplorerPath(valid[0]!, entryPath)) {
		return ` Warning: ${labelOf(valid[0]!)} is a Git repository of its own (.git); its history goes to ${OS.theBin} with it.`;
	}
	const shown = valid.slice(0, 3).map((p) => `${labelOf(p)}/.git`).join(", ");
	const more = valid.length > 3 ? ` and ${valid.length - 3} more` : "";
	const count = valid.length === 1 ? "a nested Git repository" : `${valid.length} nested Git repositories`;
	return ` Warning: contains ${count} (${shown}${more}); ${valid.length === 1 ? "its" : "their"} history goes to ${OS.theBin} with it.${incomplete}`;
}

/** Maps Ctrl/Cmd chord keys on an Explorer row to Cut/Copy/Paste (by key letter or physical key code). */
export function explorerChordAction(key: string, code: string): Action | null {
	return ({ x: CUT, c: COPY, v: PASTE } as Record<string, Action>)[key.toLowerCase()]
		?? ({ KeyX: CUT, KeyC: COPY, KeyV: PASTE } as Record<string, Action>)[code]
		?? null;
}

/** Maps direct row shortcut keys (`F2`, `Delete`) on an Explorer row to Rename / Move to trash. */
export function explorerRowKeyAction(key: string): Action | null {
	if (key === "F2") return RENAME;
	if (key === "Delete") return TRASH;
	return null;
}

/** True iff at least one visible collapsible folder is currently expanded in Explorer. */
export function hasOpenExplorerFolders(
	expandedPaths: Iterable<string>,
	roots: readonly string[],
	scopedPath: string | null,
): boolean {
	if (!roots.length) return false;
	if (!scopedPath && roots.length > 1) {
		const rootKeySet = new Set(roots.map(explorerPathKey));
		for (const p of expandedPaths) {
			if (rootKeySet.has(explorerPathKey(p))) return true;
		}
		return false;
	}
	const base = scopedPath ?? roots[0]!;
	const baseKey = explorerPathKey(base);
	for (const p of expandedPaths) {
		if (explorerPathKey(p) !== baseKey && isInside(base, p)) return true;
	}
	return false;
}

export type ExplorerReconcileInput = {
	root: string | undefined;
	key: string | null | undefined;
	roots: readonly string[];
	keeps: boolean;
	recalledFor: string | undefined;
	expanded: ReadonlySet<string>;
	seenMultiRoots: ReadonlySet<string>;
	clip: Clip | null;
	scoped: { path: string; label?: string } | null;
	recallTree: (treeKey: string) => string | null;
};

export type ExplorerReconcileResult = {
	recalledFor: string | undefined;
	expanded: Set<string>;
	seenMultiRoots: Set<string>;
	clip: Clip | null;
	scoped: { path: string; label?: string } | null;
};

/**
 * Reconciles Explorer's expanded folders, multi-root auto-expand memory, clipboard, and subfolder scope
 * across workspace switches (including same-root single <-> multi-root switches) and folder add/remove.
 */
export function reconcileExplorerWorkspace(input: ExplorerReconcileInput): ExplorerReconcileResult {
	const { root, key, roots, keeps, recallTree } = input;
	const scoped = input.scoped && roots.length && roots.some((r) => isInside(r, input.scoped!.path)) ? input.scoped : null;
	if (!root || !key || !roots.length) {
		return { recalledFor: undefined, expanded: new Set<string>(), seenMultiRoots: new Set<string>(), clip: null, scoped: null };
	}
	const isMulti = roots.length > 1;
	const rootKeys = roots.map(explorerPathKey);
	const rootKeySet = new Set(rootKeys);
	const keyChanged = input.recalledFor !== undefined && input.recalledFor !== key;
	const normalizeExpanded = (paths: Iterable<string>): string[] => {
		const pruned = prunePathsToRoots(paths, roots).map(explorerPathKey);
		if (isMulti) return pruned;
		const rootKey = rootKeys[0]!;
		return pruned.filter((p) => p !== rootKey);
	};
	const nextClip =
		keyChanged
			? null
			: clipFollows(input.clip, (path) => (prunePathsToRoots([path], roots).length ? path : null));

	if (keeps && input.recalledFor !== key) {
		const savedForKey = recallTree(`tree:${key}`);
		const kept = normalizeExpanded(openFolders(savedForKey ?? (key !== root ? recallTree(`tree:${root}`) : null), roots));
		const rawSaved = (() => {
			if (savedForKey === null) return [] as string[];
			try {
				const parsed: unknown = JSON.parse(savedForKey);
				return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === "string") : [];
			} catch {
				return [] as string[];
			}
		})();
		const prevSavedRoots = (() => {
			const raw = recallTree(`tree-roots:${key}`);
			if (raw === null) return null;
			try {
				const parsed: unknown = JSON.parse(raw);
				return Array.isArray(parsed)
					? new Set(parsed.filter((p): p is string => typeof p === "string").map(explorerPathKey))
					: null;
			} catch {
				return null;
			}
		})();
		const autoOpen = (() => {
			if (!isMulti) return [];
			if (savedForKey === null || !kept.some((p) => rootKeySet.has(p))) return rootKeys;
			if (prevSavedRoots) return rootKeys.filter((r) => !prevSavedRoots.has(r));
			const hadRemovedRoots = rawSaved.some((p) => !roots.some((r) => isInside(r, p)));
			return hadRemovedRoots ? rootKeys.filter((r) => !kept.some((p) => isInside(r, p))) : [];
		})();
		const carried = normalizeExpanded(input.expanded);
		return {
			recalledFor: key,
			expanded: new Set([...kept, ...autoOpen, ...carried]),
			seenMultiRoots: isMulti ? new Set(rootKeys) : new Set<string>(),
			clip: nextClip,
			scoped,
		};
	}

	const nextSeen = isMulti
		? new Set([...input.seenMultiRoots].map(explorerPathKey).filter((r) => rootKeySet.has(r)))
		: new Set<string>();
	let nextExpanded = new Set(normalizeExpanded(input.expanded));
	if (isMulti) {
		const added = rootKeys.filter((r) => !nextSeen.has(r));
		if (added.length) {
			for (const r of added) nextSeen.add(r);
			nextExpanded = new Set([...nextExpanded, ...added]);
		}
	}
	return {
		recalledFor: input.recalledFor,
		expanded: nextExpanded,
		seenMultiRoots: nextSeen,
		clip: nextClip,
		scoped,
	};
}

/** Whether the Workspace tree accordion is expanded (module-level so `showInExplorer` and create commands can open it before mount). */
const [wsOpen, setWsOpen] = createSignal(readExplorerSectionOpen("workspace"));
/** Outline section filter text & ADR 0050 toggle (module-level so `onWorkspaceFullReset` clears it whether Explorer is mounted or unmounted). */
const [outlineFilter, setOutlineFilter] = createSignal("");
const outlineFilterBox = filterToggle(outlineFilter, setOutlineFilter);
/** Exposed Outline filter controls for deterministic tests. */
export const explorerOutlineFilter = { toggle: outlineFilterBox, set: setOutlineFilter };

/** Sets and persists the Workspace accordion open state. */
export function setWorkspaceSectionOpen(open: boolean) {
	setWsOpen(open);
	writeExplorerSectionOpen("workspace", open);
}

/** Read-only snapshot of module-level Explorer state for deterministic behavioral tests. */
export function explorerSnapshot() {
	return {
		wsOpen: untrack(wsOpen),
		expanded: [...untrack(expanded)],
		scopedFolder: untrack(scopedFolder),
		clip: untrack(clip),
		outlineFilter: untrack(outlineFilter),
		outlineFilterShown: untrack(outlineFilterBox.shown),
	};
}
/** Monotonic sequence & active timer for `showInExplorer` / `browseFolderInExplorer` focus retry loops. */
let focusSearchSeq = 0;
let focusSearchTimer: ReturnType<typeof setTimeout> | null = null;
function cancelExplorerFocusSearch() {
	focusSearchSeq++;
	if (focusSearchTimer !== null) {
		clearTimeout(focusSearchTimer);
		focusSearchTimer = null;
	}
}
/** The row the keyboard is on, for the palette's commands. Forgotten once focus goes to work somewhere else. */
const [focused, setFocused] = createSignal<Entry | null>(null);
/** The tree on screen, to put the keyboard back in after a dialog. */
let tree: RowsApi | undefined;
/** What was cut or copied in the tree, until something else is, or a cut is pasted. */
const [clip, setClip] = createSignal<Clip | null>(null);
/** What was copied last is being put on the system's clipboard: a paste waits for it, or it would find what was there before. */
let offering: Promise<void> = Promise.resolve();
/** Holds an entry for a paste here, and offers a copy of it to the system's file manager. A cut is offered as a copy too: only this app moves its files. */
function holdForPaste(held: Clip) {
	setClip(held);
	offering = backend.filesToClipboard(clipItems(held).map((item) => item.path)).then(
		(there) => void (there?.length && setClip((cur) => (cur === held ? { ...held, offered: there } : cur))),
		() => {},
	);
}
/** Whether there may be something to paste: in the app the system's clipboard may hold files, which is found out when it is asked for. */
const mayPaste = () => clip() !== null || state.info?.host === "app";
/** The rows being dragged. */
let dragging: Entry[] | null = null;
/** The rows chosen together, with Ctrl or Shift: what is cut, copied, dragged or thrown away at once. */
const pick = rowPick<Entry>(() => tree?.keys() ?? []);
/** What an action on a row is for: all that are chosen, without what lies in another of them, where the row is one of them. */
const chosenWith = (entry: Entry): Entry[] => outermost(pick.with(explorerPathKey(entry.path), entry));
/** The folder a drag would move it into, were it let go now. */
const [dropInto, setDropInto] = createSignal<string | null>(null);

type GitStatusSnapshot = NonNullable<ReturnType<typeof gitStatus>>;
type GitChangeKind = NonNullable<GitStatusSnapshot["files"][number]["unstaged"] | GitStatusSnapshot["files"][number]["staged"]>;
const gitKindCache = new WeakMap<GitStatusSnapshot, Map<string, GitChangeKind>>();

/** Builds/caches a canonical-path -> git-change Map per status snapshot so each tree row looks up status in O(1). */
export function gitKindMapFor(st: GitStatusSnapshot | null | undefined): Map<string, GitChangeKind> {
	if (!st) return new Map();
	let map = gitKindCache.get(st);
	if (!map) {
		map = new Map();
		for (const f of st.files) {
			const key = canonical(f.path);
			if (map.has(key)) continue;
			const kind = f.unstaged ?? f.staged ?? null;
			if (kind) map.set(key, kind);
		}
		gitKindCache.set(st, map);
	}
	return map;
}

/** Clamps a recalled splitter height into `[min, max]`, falling back when missing or non-numeric. */
export function clampExplorerHeight(raw: string | null, min: number, max: number, fallback: number): number {
	if (raw === null || raw.trim() === "") return fallback;
	const n = Number(raw);
	return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

export const OPEN_EDITORS_MIN_H = 56;
export const OPEN_EDITORS_MAX_H = 360;

/** Computes the next Open Editors height when dragging the splitter, aligned with SectionSplitter min/max. */
export function resizeOpenEditorsHeight(current: number, cap: number, delta: number): number {
	const safeCap = Math.max(OPEN_EDITORS_MIN_H, cap);
	const base = delta < 0 ? Math.min(current, safeCap) : Math.max(current, OPEN_EDITORS_MIN_H);
	return Math.max(OPEN_EDITORS_MIN_H, Math.min(OPEN_EDITORS_MAX_H, base + delta));
}

const kb = (bytes: number) => `${Math.round(bytes / 1024)} KB`;
const indent = (depth: number) => ({ "padding-left": `${8 + depth * 14}px` });
const refresh = () =>
	setState((s) => {
		s.treeVersion += 1;
	});
/**
 * The tree has changed by the app's own hand: it is read again, and the catalog of a folder that has one and holds
 * one of these files is written afresh, so that it goes on saying what the folder holds.
 */
const changed = (...paths: string[]): Promise<void> => {
	refresh();
	return catalogsKeptFor(paths);
};
const errorText = (e: any) => String(e?.message ?? e);

type Listing = { path: string; error: string; entries: Entry[] };

/** Debounce window (ms) for coalescing repeated `treeVersion` refreshes on an already-loaded Explorer folder. */
export const LISTING_REFRESH_DEBOUNCE_MS = 50;

/**
 * A folder's entries, read again when the tree is refreshed. An entry that is
 * still there keeps its row, so focus and the open folders under it stay put.
 */
export function useListing(source: () => readonly [string, number] | false | null | undefined) {
	const [listing, setListing] = createStore<Listing>({ path: "", error: "", entries: [] });
	let loadedPath = "";
	const keyMemo = createMemo(source, {
		equals: (a, b) =>
			a === b ||
			(Boolean(a && b) &&
				(a as readonly [string, number])[0] === (b as readonly [string, number])[0] &&
				(a as readonly [string, number])[1] === (b as readonly [string, number])[1]),
	});
	createEffect(
		() => keyMemo(),
		(key) => {
			if (!key) {
				loadedPath = "";
				return;
			}
			let stale = false;
			let timer: ReturnType<typeof setTimeout> | undefined;
			const [path] = key;
			const load = () => {
				backend.list(path).then(
					(entries) => {
						if (stale) return;
						loadedPath = path;
						setListing((s) => {
							if (s.path !== path) {
								s.path = path;
								s.error = "";
								s.entries = entries;
							} else {
								s.error = "";
								reconcile(entries, "path")(s.entries);
							}
						});
					},
					(e) => {
						if (stale) return;
						loadedPath = path;
						setListing((s) => {
							s.path = path;
							s.error = errorText(e);
							s.entries = [];
						});
					},
				);
			};
			// Newly opened folders load immediately; rapid refresh bursts on an already-listed folder coalesce.
			if (loadedPath === path && LISTING_REFRESH_DEBOUNCE_MS > 0) {
				timer = setTimeout(load, LISTING_REFRESH_DEBOUNCE_MS);
			} else {
				load();
			}
			return () => {
				stale = true;
				if (timer !== undefined) clearTimeout(timer);
			};
		},
	);
	return listing;
}

function Listed(props: { listing: Listing; path: string; depth: number }) {
	return (
		<>
			<Show when={props.listing.error}>
				<Row role="treeitem" key={`${props.path}?error`} level={props.depth + 1} class="tree-row tree-note warn" style={indent(props.depth)} onActivate={refresh}>
					<span class="label">This folder could not be read: {props.listing.error.replace(/\.+$/, "")}. Press Enter here, or Refresh above, to try again.</span>
				</Row>
			</Show>
			<For each={props.listing.entries}>{(entry) => <EntryRow entry={entry} depth={props.depth} />}</For>
		</>
	);
}

const allWorkspaceRoots = () => workspaceFolders().map((f) => f.path);
/** Track workspace folder roots that have already been auto-expanded in multi-root mode. */
const seenMultiRoots = new Set<string>();

/**
 * The file whose row was clicked. It opens at once and has a row under Open editors then, which pushes the tree down: the
 * second click of a double click comes down on what stood above that row, and is for this file all the same.
 */
let clickedFile: string | null = null;
const secondClick = (e: MouseEvent) => {
	if (e.detail < 2) return void (e.type === "mousedown" && (clickedFile = null));
	const path = clickedFile;
	const row = (e.target as Element).closest(".explorer-workspace [data-row]");
	if (!path || e.button || row?.getAttribute("data-row") === explorerPathKey(path)) return;
	e.preventDefault();
	e.stopPropagation();
	if (e.type === "dblclick") void openFile(path, { keep: true });
};
/** Asked before any row is: what the click came down on must not hear of it. */
const hearSecondClicks = (panel: HTMLElement) => {
	for (const type of ["mousedown", "click", "dblclick"] as const) panel.addEventListener(type, secondClick, true);
};

function EntryRow(props: { entry: Entry; depth: number }) {
	const isDir = () => props.entry.kind === "dir";
	const rowKey = () => explorerPathKey(props.entry.path);
	const open = () => isDir() && expanded().has(rowKey());
	const listing = useListing(() => open() && ([props.entry.path, state.treeVersion] as const));
	const read = () => open() && listing.path === props.entry.path;
	const selected = () => {
		const active = activePath();
		return active !== null && sameExplorerPath(active, props.entry.path);
	};
	const size = () => sizeMark(props.entry.name, props.entry.size, state.settings.limits.bytes);
	const entry = (): Entry => ({ ...props.entry });
	const isCut = () => {
		const held = clip();
		return Boolean(held?.cut && clipItems(held).some((item) => sameExplorerPath(item.path, props.entry.path)));
	};
	const isPicked = () => pick.has(rowKey());
	pick.drawn(rowKey, entry);
	const isDrop = () => {
		const target = dropInto();
		return isDir() && !readOnly() && target !== null && sameExplorerPath(target, props.entry.path);
	};
	const isDirty = () => !isDir() && Boolean(state.dirty[canonical(props.entry.path)]);
	const readOnly = () => isPathReadOnly(props.entry.path);
	const gitKind = () => (isDir() ? null : (gitKindMapForAll().get(canonical(props.entry.path)) ?? null));
	return (
		<>
			<Row
				role="treeitem"
				key={rowKey()}
				level={props.depth + 1}
				expanded={isDir() ? open() : undefined}
				selected={selected() || isPicked()}
				classList={{ selected: selected(), "multi-selected": isPicked(), cut: isCut(), "drop-into": isDrop() }}
				style={indent(props.depth)}
				title={props.entry.path}
				draggable={true}
				onDragStart={(e) => {
					dragging = chosenWith(entry());
					// Its own kind of thing: outside the app, or on text that does not ask for it, it is nothing.
					e.dataTransfer?.setData(DRAG_TYPE["explorer-row"], props.entry.path);
					// What its targets ask for: a move into a folder, and a copy on an editor's text, where a note of the
					// file is written and the file stays. With `move` alone here no editor could ever take the drop.
					if (e.dataTransfer) e.dataTransfer.effectAllowed = effectAllowedFor("explorer-row");
				}}
				onDragEnd={() => {
					dragging = null;
					setDropInto(null);
				}}
				onDragOver={(e) => {
					e.stopPropagation();
					dragOver(e, folderOf(props.entry));
				}}
				onDrop={(e) => {
					e.stopPropagation();
					void dropOn(e, folderOf(props.entry));
				}}
				onChord={(e) => {
					if (pick.key(e)) return true;
					// By the key's place as well as its letter: on a keyboard that writes other letters, Ctrl+C is still that key.
					const action = explorerChordAction(e.key, e.code);
					if (!action) return false;
					void act(action, entry(), { home: props.entry.path, follow: true });
					return true;
				}}
				onClick={(e) => {
					if (pick.click(rowKey(), e)) return true;
					clickedFile = isDir() ? null : props.entry.path;
				}}
				onStep={(to, extend) => pick.step(rowKey(), to, extend)}
				// One click opens a file for a look: the next file clicked takes its tab. A double click keeps it.
				onActivate={() => (isDir() ? toggle(props.entry.path) : void openFile(props.entry.path, { preview: true }))}
				onKeep={() => !isDir() && void openFile(props.entry.path, { keep: true })}
				onToggle={() => toggle(props.entry.path)}
				onFocus={() => setFocused(entry())}
				onMenu={(at) => void entryMenu(entry(), at)}
				onKey={(e) => {
					if (pick.key(e)) return true;
					const action = explorerRowKeyAction(e.key);
					if (!action) return false;
					void act(action, entry(), { home: props.entry.path, follow: true });
					return true;
				}}
			>
				<span class="twisty" aria-hidden="true">
					<Show when={isDir()}>
						<Icon name={open() ? "chevron-down" : "chevron-right"} />
					</Show>
				</span>
				<FileMark name={props.entry.name} folder={isDir() ? { open: open() } : undefined} />
				<span class="label">{props.entry.name}</span>
				<Show when={isCut()}>
					<span class="visually-hidden"> (cut, waiting to be pasted)</span>
				</Show>
				<Show when={read() && listing.error}>
					<span class="meta warn" title={listing.error}>
						not readable
					</span>
				</Show>
				<Show when={read() && !listing.error && !listing.entries.length}>
					<span class="meta">empty</span>
				</Show>
				<Show when={!isDir() && size() !== "ok"}>
					<span class={`badge ${size()}`} title={`${size() === "over" ? "Over" : "Near"} the house size limit of ${kb(state.settings.limits.bytes)} for a script (program decision 0006)`}>
						{kb(props.entry.size)}
					</span>
				</Show>
				<Show when={isDirty()}>
					<span class="tree-dirty-dot" title="Unsaved changes" aria-label="Unsaved changes" />
				</Show>
				<Show when={gitKind()}>
					{(kind) => (
						<span class={`tree-git-badge git-letter ${kind()}`} title={`Git: ${kind()}`} aria-label={`Git: ${kind()}`}>
							{changeLetter(kind())}
						</span>
					)}
				</Show>
			</Row>
			<Show when={open()}>
				<div role="group">
					<Listed listing={listing} path={props.entry.path} depth={props.depth + 1} />
				</div>
			</Show>
		</>
	);
}

function WorkspaceRootRow(props: { folder: WorkspaceFolder }) {
	const rowKey = () => explorerPathKey(props.folder.path);
	const open = () => expanded().has(rowKey());
	const listing = useListing(() => open() && ([props.folder.path, state.treeVersion] as const));
	const read = () => open() && listing.path === props.folder.path;
	const entry = (): Entry => ({ name: props.folder.name, path: props.folder.path, kind: "dir", size: 0 });
	const effectiveRo = () => isPathReadOnly(props.folder.path);
	const blockerName = () => {
		const b = readOnlyFolderForPath(props.folder.path);
		return b && !sameExplorerPath(b.path, props.folder.path) ? b.name : null;
	};
	const isDrop = () => {
		const target = dropInto();
		return !effectiveRo() && target !== null && sameExplorerPath(target, props.folder.path);
	};
	return (
		<>
			<Row
				role="treeitem"
				key={rowKey()}
				level={1}
				expanded={open()}
				class="tree-row explorer-root"
				classList={{
					"is-primary": Boolean(props.folder.primary),
					"is-readonly": effectiveRo(),
					"drop-into": isDrop(),
				}}
				style={indent(0)}
				title={`${props.folder.name} — ${props.folder.path}${props.folder.primary ? " (Primary)" : ""}${effectiveRo() ? (blockerName() ? ` (Read-only via ${blockerName()})` : " (Read-only)") : ""}`}
				onDragOver={(e) => {
					e.stopPropagation();
					dragOver(e, props.folder.path);
				}}
				onDrop={(e) => {
					e.stopPropagation();
					void dropOn(e, props.folder.path);
				}}
				onChord={(e) => {
					const action = ({ v: PASTE } as Record<string, string>)[e.key.toLowerCase()] ?? ({ KeyV: PASTE } as Record<string, string>)[e.code];
					if (!action) return false;
					void act(action, entry(), { home: props.folder.path, follow: true });
					return true;
				}}
				onActivate={() => toggle(props.folder.path)}
				onToggle={() => toggle(props.folder.path)}
				onFocus={() => setFocused(entry())}
				onMenu={(at) => void rootFolderMenu(props.folder, at)}
			>
				<span class="twisty" aria-hidden="true">
					<Icon name={open() ? "chevron-down" : "chevron-right"} />
				</span>
				<FileMark name={props.folder.name} folder={{ open: open() }} />
				<span class="label explorer-root-name">{props.folder.name}</span>
				<Show when={props.folder.primary}>
					<span class="ws-badge ws-badge-primary" title="Primary folder (owns Docs, project.toml, and workspace defaults)">
						Primary
					</span>
				</Show>
				<Show when={effectiveRo()}>
					<span
						class="ws-badge ws-badge-ro"
						title={
							blockerName()
								? `Read-only via enclosing folder “${blockerName()}” (edits, saves, and file/git mutations blocked)`
								: "Read-only folder (edits, saves, and file/git mutations blocked)"
						}
					>
						<Icon name="lock" />
						<span>Read-only</span>
					</span>
				</Show>
			</Row>
			<Show when={open()}>
				<div role="group">
					<Show when={read() && !listing.error && !listing.entries.length}>
						<Row role="treeitem" key={`${props.folder.path}?empty`} level={2} class="tree-row tree-note" style={indent(1)}>
							<span class="label">This folder is empty.</span>
						</Row>
					</Show>
					<Listed listing={listing} path={props.folder.path} depth={1} />
				</div>
			</Show>
		</>
	);
}

/** Expands every ancestor folder of `path` inside the active Explorer view root (including the root row in multi-root mode). */
function expandAncestorsOf(path: string, fallbackParent?: string) {
	const scope = scopedFolder();
	const owner = folderForPath(path);
	const viewRoot = scope?.path ?? owner?.path ?? state.workspace?.root ?? "";
	const includeRoot = !scope && isMultiRootWorkspace();
	const above = viewRoot ? ancestorDirs(path, viewRoot, includeRoot).map(explorerPathKey) : [];
	if (above.length) {
		setExpanded((set) => new Set([...set, ...above]));
	} else if (fallbackParent && includeRoot) {
		setExpanded((set) => new Set(set).add(explorerPathKey(fallbackParent)));
	}
}

/** For the box that asks for a name: why it will not do there, or that a file has it already. `now` is what is renamed. */
const whyNot = (folder: string, now?: string) => async (name: string): Promise<string> => {
	if (!name.trim()) return "";
	const { path, problem } = placeNamed(folder, name, allWorkspaceRoots());
	if (!path) return problem!;
	// Another case of its own name is a name it may have.
	if (now && path.toLowerCase() === now.toLowerCase()) return "";
	return (await fileExists(path).catch(() => false)) ? `There is a file ${relativeInWorkspace(path).replace(/\\/g, "/")} already.` : "";
};

/** Asks for a name and makes the file or folder. Returns the path the keyboard should go back to. */
async function create(parent: string, kind: "file" | "dir"): Promise<string | null> {
	if (isPathReadOnly(parent)) {
		notify(`Cannot create a ${kind === "file" ? "file" : "folder"} inside a read-only workspace folder.`, "error");
		return null;
	}
	const opCtx = captureExplorerOpContext();
	const name = (await explorerPrompts.ask(`${kind === "file" ? NEW_FILE : NEW_FOLDER} in ${isInsideWorkspace(parent) ? relativeInWorkspace(parent).replace(/\\/g, "/") || baseName(parent) : baseName(parent)}`, "", { check: whyNot(parent) }))?.trim();
	if (!name || !isExplorerOpCurrent(opCtx) || !isInsideWorkspace(parent)) return null;
	const { path, problem } = placeNamed(parent, name, allWorkspaceRoots());
	if (!path) return notify(problem!, "error"), null;
	if (isPathReadOnly(path)) {
		notify(`Cannot create a ${kind === "file" ? "file" : "folder"} inside a read-only workspace folder.`, "error");
		return null;
	}
	if (await heldFromBefore(path)) return null;
	if (!isExplorerOpCurrent(opCtx) || !isInsideWorkspace(path) || isPathReadOnly(path)) return null;
	await backend.create(path, kind);
	fileMade.fire(path);
	if (!isExplorerOpCurrent(opCtx) || !isInsideWorkspace(path)) return null;
	setWorkspaceSectionOpen(true);
	expandAncestorsOf(path, parent);
	void changed(path);
	// It is made to be written in: the editor takes the keyboard, wherever that was.
	if (kind === "file") void openFile(path, { keep: true });
	return path;
}

/** Finds a ticket DocFile whose primary file or dedicated bundle folder matches `entry.path`. */
function ticketDocForEntry(entry: Entry) {
	return docs().find(
		(d) =>
			d.exists &&
			d.group === "tickets" &&
			!isCatalog(d) &&
			(sameExplorerPath(d.path, entry.path) || Boolean(d.ticketFolder && sameExplorerPath(d.ticketFolder, entry.path))),
	);
}

async function rename(entry: Entry): Promise<string | null> {
	if (!state.workspace || holdsRoot(allWorkspaceRoots(), entry.path)) return notify("The workspace folder itself cannot be renamed from here.", "error"), null;
	if (isPathReadOnly(entry.path)) return notify("Cannot rename files inside a read-only workspace folder.", "error"), null;
	// Delegate ticket files and bundle folders with a ticket key to bundle-aware `renameTicket` so sibling folders and references stay in sync.
	const ticketDoc = ticketDocForEntry(entry);
	if (ticketDoc?.ticket) {
		await renameTicket(ticketDoc);
		return null;
	}
	const opCtx = captureExplorerOpContext();
	const name = (await explorerPrompts.ask(`Rename ${entry.name}`, entry.name, { check: whyNot(dirName(entry.path), entry.path) }))?.trim();
	if (!name || name === entry.name || !isExplorerOpCurrent(opCtx)) return null;
	if (!isInsideWorkspace(entry.path) || holdsRoot(allWorkspaceRoots(), entry.path)) return null;
	const { path: to, problem } = placeNamed(dirName(entry.path), name, allWorkspaceRoots());
	if (!to) return notify(problem!, "error"), null;
	if (holdsRoot(allWorkspaceRoots(), to)) return notify("The workspace folder itself cannot be renamed from here.", "error"), null;
	if (isPathReadOnly(entry.path) || isPathReadOnly(to)) return notify("Cannot rename files into or inside a read-only workspace folder.", "error"), null;
	if (await heldFromBefore(to)) return null;
	if (!isExplorerOpCurrent(opCtx) || !isInsideWorkspace(entry.path) || !isInsideWorkspace(to) || isPathReadOnly(entry.path) || isPathReadOnly(to)) return null;
	// Snapshot docs before renaming so followNames has the exact pre-rename metadata without racing docs() refresh.
	const beforeDocs = docs().slice();
	await backend.rename(entry.path, to);
	if (!isExplorerOpCurrent(opCtx) || !isInsideWorkspace(to)) return null;
	// Open tabs follow the file, so saving one does not bring the old name back.
	fileRenamed(entry.path, to);
	historyChanged.fire(canonical(entry.path));
	historyChanged.fire(canonical(to));
	setExpanded((set) => new Set(retarget(set, entry.path, to).map(explorerPathKey)));
	expandAncestorsOf(to);
	setClip((held) => clipFollows(held, (path) => retarget([path], entry.path, to)[0]!));
	retargetScopedFolder(entry.path, to, scopedFolder() && sameExplorerPath(scopedFolder()!.path, entry.path) ? baseName(to) : undefined);
	void scriptsCameTo(to, entry.path, entry.kind);
	void changed(entry.path, to);
	void followRename(entry.path, to, beforeDocs);
	return to;
}

/** The documents and plans that refer to something that is to go, and what else has to be said of it first. */
async function referencesTo(entry: Entry) {
	const root = state.workspace!.root;
	// Pre-delete impact check: Markdown path links, [[wikilinks]], unified governing docs, and nested `.git` repositories (ADR 0009 / F-12).
	const isSelf = (p: string) => sameExplorerPath(p, entry.path) || isInside(entry.path, p);
	const allDocs = docs();
	const [incoming, allNames, nestedGitRepos] = await Promise.all([
		linksTo(entry.path).catch(() => []),
		backend.namesIn().catch(() => []),
		entry.kind === "dir"
			? backend.nestedRepos(entry.path).catch(() => ({ repos: [] as string[], truncated: true }))
			: Promise.resolve({ repos: [] as string[], truncated: false }),
	]);
	const referencingDocs = new Set<string>();
	for (const l of incoming) {
		if (!isSelf(l.path)) referencingDocs.add(canonical(l.path));
	}
	const nameIdx = buildDocNameIndex(allDocs, root);
	for (const n of allNames) {
		if (isSelf(n.path)) continue;
		const resolved = lookupInIndex(n.name, nameIdx);
		if (resolved && isSelf(resolved.path)) referencingDocs.add(canonical(n.path));
	}
	for (const g of docsGoverningFile(allDocs, entry.path, root)) {
		if (!isSelf(g.file.path)) referencingDocs.add(canonical(g.file.path));
	}
	// Also cross-check indexed `.plan.json` `nodeDocs` references so plan links are always flagged before deletion.
	for (const d of allDocs) {
		if (!d.exists || !d.nodeDocs?.length || isSelf(d.path)) continue;
		for (const ref of d.nodeDocs) {
			const cleanRef = ref.replace(/\\/g, "/").replace(/^\/+/, "");
			const abs = resolvePath(root, cleanRef);
			if (isSelf(abs)) {
				referencingDocs.add(canonical(d.path));
				break;
			}
		}
	}
	// If trashing a ticket or ticket bundle folder, also include specs, plans, sub-tickets, decisions, questions, and registry rows referencing that ticket.
	const matchedTickets = allDocs.filter(
		(d) => d.exists && d.group === "tickets" && d.ticket && (isSelf(d.path) || (d.ticketFolder && isSelf(d.ticketFolder))),
	);
	let siblingNote = "";
	for (const t of matchedTickets) {
		for (const group of ticketWork(allDocs, t.ticket!)) {
			for (const ref of group.files) {
				if (!isSelf(ref.path)) referencingDocs.add(canonical(ref.path));
			}
		}
		if (t.ticketFolder && !isSelf(t.ticketFolder)) {
			const relSibling = relativeTo(root, t.ticketFolder).split("\\").join("/");
			siblingNote = ` Note: sibling ticket folder ${relSibling}/ will remain on disk.`;
		}
	}
	return { referencingDocs, siblingNote, nestedGitRepos };
}

async function trash(entry: Entry): Promise<string | null> {
	if (!state.workspace || holdsRoot(allWorkspaceRoots(), entry.path)) return notify(`The workspace folder itself cannot be moved to ${OS.theBin} from here.`, "error"), null;
	if (isPathReadOnly(entry.path)) return notify(`Cannot move files inside a read-only workspace folder to ${OS.theBin}.`, "error"), null;
	if (!explorerHost.canTrash()) return notify(`${OS.moveToBin} is only available in the desktop app.`, "error"), null;
	// Delegate ticket bundle files/folders to `trashTicket` so Layout 1 & Layout 2 folders are never stranded on disk.
	const ticketDoc = ticketDocForEntry(entry);
	if (ticketDoc?.ticketFolder) {
		await trashTicket(ticketDoc);
		return "";
	}
	const opCtx = captureExplorerOpContext();
	const what = entry.kind === "dir" ? `the folder ${entry.name} and everything in it` : entry.name;
	const root = state.workspace.root;
	const { referencingDocs, siblingNote, nestedGitRepos } = await referencesTo(entry);
	if (!isExplorerOpCurrent(opCtx) || !isInsideWorkspace(entry.path) || holdsRoot(allWorkspaceRoots(), entry.path) || isPathReadOnly(entry.path)) return null;
	const referencingPlans = [...referencingDocs].filter((p) => /\.plan\.json$/i.test(p));
	const referencingOtherDocs = [...referencingDocs].filter((p) => !/\.plan\.json$/i.test(p));
	const planNames =
		referencingPlans.slice(0, 3).map(baseName).join(", ") +
		(referencingPlans.length > 3 ? ` and ${referencingPlans.length - 3} more` : "");
	const impactParts: string[] = [];
	if (referencingOtherDocs.length) {
		impactParts.push(
			`${referencingOtherDocs.length} ${referencingOtherDocs.length === 1 ? "project document" : "project documents"}`,
		);
	}
	if (referencingPlans.length) {
		impactParts.push(`${referencingPlans.length} ${referencingPlans.length === 1 ? "plan" : "plans"} (${planNames})`);
	}
	const ownerRoot = folderForPath(entry.path)?.path ?? root;
	const nestedRepoNote = entry.kind === "dir" ? nestedRepoTrashWarning(entry.path, nestedGitRepos.repos, ownerRoot, nestedGitRepos.truncated) : "";
	const impact =
		(impactParts.length
			? ` Warning: referenced by ${impactParts.join(" and ")}${referencingOtherDocs.length ? " (links, wikilinks, specs, or registries)" : ""}.`
			: "") +
		siblingNote +
		nestedRepoNote;
	if ((await explorerPrompts.choose(`Move ${what} to ${OS.theBin}?${impact}`, [TRASH], { danger: TRASH })) !== TRASH) return null;
	if (!isExplorerOpCurrent(opCtx) || !isInsideWorkspace(entry.path) || holdsRoot(allWorkspaceRoots(), entry.path) || isPathReadOnly(entry.path)) return null;
	await backend.trash(entry.path);
	if (!isExplorerOpCurrent(opCtx)) return null;
	gone(entry);
	if (!isInsideWorkspace(entry.path)) return null;
	void changed(entry.path);
	// Its row is going: the keyboard lands on the row that takes its place.
	return "";
}

/** What the app lets go of with a file or folder that went to the trash. */
function gone(entry: Entry) {
	fileRemoved(entry.path);
	// What was cut or copied and is now in the trash is no longer there to paste.
	setClip((held) => clipFollows(held, (path) => (without([path], entry.path).length ? path : null)));
	setExpanded((set) => new Set(without(set, entry.path).map(explorerPathKey)));
	setScopedFolder((cur) => (cur && without([cur.path], entry.path).length ? cur : null));
}

/** Moves several to the trash, asked about once. */
async function trashAll(entries: Entry[]): Promise<string | null> {
	if (!explorerHost.canTrash()) return notify(`${OS.moveToBin} is only available in the desktop app.`, "error"), null;
	const locked = entries.find((entry) => isPathReadOnly(entry.path) || holdsRoot(allWorkspaceRoots(), entry.path));
	if (locked) return notify(`${locked.name} cannot be moved to ${OS.theBin} from here: take it out of the selection.`, "error"), null;
	// A ticket goes with its folder and its links, which is asked about for each.
	const ticket = entries.find((entry) => ticketDocForEntry(entry)?.ticketFolder);
	if (ticket) return notify(`${ticket.name} is a ticket with a folder of its own. Tickets are moved to ${OS.theBin} one at a time.`, "error"), null;
	const opCtx = captureExplorerOpContext();
	const found = await Promise.all(entries.map(referencesTo));
	if (!isExplorerOpCurrent(opCtx)) return null;
	const going = (path: string) => entries.some((entry) => isInside(entry.path, path));
	const holders = new Set(found.flatMap((one) => [...one.referencingDocs]).filter((path) => !going(path)));
	const repos = entries.map((entry, i) => (entry.kind === "dir" ? nestedRepoTrashWarning(entry.path, found[i]!.nestedGitRepos.repos, folderForPath(entry.path)?.path, found[i]!.nestedGitRepos.truncated) : "")).join("");
	const names = `${entries.slice(0, 5).map((entry) => entry.name).join(", ")}${entries.length > 5 ? ` and ${entries.length - 5} more` : ""}`;
	const impact = holders.size ? ` ${holders.size} project ${holders.size === 1 ? "document refers" : "documents refer"} to them.` : "";
	if ((await explorerPrompts.choose(`Move ${countSaid(entries)} to ${OS.theBin}? ${names}.${impact}${repos}`, [TRASH], { danger: TRASH })) !== TRASH) return null;
	const failed: string[] = [];
	const went: string[] = [];
	for (const entry of entries) {
		if (!isExplorerOpCurrent(opCtx)) return null;
		if (!isInsideWorkspace(entry.path) || isPathReadOnly(entry.path)) continue;
		try {
			await backend.trash(entry.path);
			if (!isExplorerOpCurrent(opCtx)) return null;
			gone(entry);
			went.push(entry.path);
		} catch (e) {
			failed.push(`${entry.name}: ${errorText(e)}`);
		}
	}
	if (went.length) void changed(...went);
	if (failed.length) notify(`Not moved to ${OS.theBin}: ${failed.join("; ")}`, "error");
	pick.none();
	return went.length ? "" : null;
}

/** Moves several into a folder. The links to them are followed together, so that a document that names two of them is written once. */
async function moveAll(items: readonly OutsideFile[], into: string, options: { ask: boolean }): Promise<string | null> {
	const roots = allWorkspaceRoots();
	const failed: string[] = [];
	const can = items.filter((item) => {
		const problem = isPathReadOnly(item.path) ? `${baseName(item.path)} is in a read-only folder.` : moveProblem(item.path, into, roots);
		if (problem) failed.push(problem);
		return !problem;
	});
	const opCtx = captureExplorerOpContext();
	if (can.length && options.ask && (await explorerPrompts.choose(`Move ${countSaid(can)} into ${baseName(into)}?`, ["Move"])) !== "Move") return null;
	const beforeDocs = docs().slice();
	const moved: { from: string; to: string }[] = [];
	for (const item of can) {
		if (!isExplorerOpCurrent(opCtx)) return null;
		try {
			const to = await moveInto(item, into, { ask: false, alone: false });
			if (to) moved.push({ from: item.path, to });
		} catch (e) {
			failed.push(`${baseName(item.path)}: ${errorText(e)}`);
		}
	}
	if (!isExplorerOpCurrent(opCtx)) return null;
	if (failed.length) notify(`Not moved: ${failed.join(" ")}`, moved.length ? "info" : "error");
	const [first, ...rest] = moved;
	if (!first) return null;
	pick.none();
	void followRename(first.from, first.to, beforeDocs, rest);
	return first.to;
}

/** Moves what is chosen into a folder that is browsed for. */
async function moveToFolder(entries: Entry[]): Promise<string | null> {
	const [first] = entries;
	if (!first) return null;
	if (entries.some((entry) => holdsRoot(allWorkspaceRoots(), entry.path))) return notify("The workspace folder itself cannot be moved from here."), null;
	const locked = entries.find((entry) => isPathReadOnly(entry.path));
	if (locked) return notify(`${locked.name} is in a read-only folder and cannot be moved.`, "error"), null;
	const opCtx = captureExplorerOpContext();
	const what = entries.length > 1 ? countSaid(entries) : first.name;
	const into = await explorerPrompts.browsePath({ title: `Move ${what} into which folder?`, mode: "folder", verb: "Move into", dir: dirName(first.path), within: foldersToBrowse() });
	if (!into || !isExplorerOpCurrent(opCtx)) return null;
	const items = entries.map(({ path, kind }) => ({ path, kind }));
	return items.length > 1 ? moveAll(items, into.path, { ask: false }) : moveInto(items[0]!, into.path, { ask: false });
}

/** Moves a file or folder into another folder, under its own name. Returns where it is now. */
async function moveInto(from: OutsideFile, into: string, options: { ask: boolean; /** False for one of several: the links to them are followed when all are there. */ alone?: boolean }): Promise<string | null> {
	const roots = allWorkspaceRoots();
	if (!roots.length) return null;
	const problem = moveProblem(from.path, into, roots);
	if (problem) return notify(problem), null;
	const name = baseName(from.path);
	const to = joinPath(into, name);
	if (isPathReadOnly(from.path)) return notify("Cannot move files out of a read-only workspace folder.", "error"), null;
	if (isPathReadOnly(into) || isPathReadOnly(to)) return notify("Cannot move files into a read-only workspace folder.", "error"), null;
	const opCtx = captureExplorerOpContext();
	// A drop is easily made by a slip of the hand: it asks. A paste was asked for twice already.
	if (options.ask && (await explorerPrompts.choose(`Move ${from.kind === "dir" ? `the folder ${name} and everything in it` : name} into ${baseName(into)}?`, ["Move"])) !== "Move") return null;
	if (!isExplorerOpCurrent(opCtx) || moveProblem(from.path, into, allWorkspaceRoots()) || isPathReadOnly(from.path) || isPathReadOnly(into) || isPathReadOnly(to)) return null;
	if (await heldFromBefore(to)) return null;
	if (!isExplorerOpCurrent(opCtx) || moveProblem(from.path, into, allWorkspaceRoots()) || isPathReadOnly(from.path) || isPathReadOnly(into) || isPathReadOnly(to)) return null;
	const beforeDocs = docs().slice();
	await backend.rename(from.path, to);
	if (!isExplorerOpCurrent(opCtx) || !isInsideWorkspace(to)) return null;
	fileRenamed(from.path, to);
	historyChanged.fire(canonical(from.path));
	historyChanged.fire(canonical(to));
	setExpanded((set) => new Set(retarget(set, from.path, to).map(explorerPathKey)));
	expandAncestorsOf(to, into);
	setClip((held) => clipFollows(held, (path) => retarget([path], from.path, to)[0]!));
	retargetScopedFolder(from.path, to);
	void scriptsCameTo(to, from.path, from.kind);
	void changed(from.path, to);
	if (options.alone !== false) void followRename(from.path, to, beforeDocs);
	return to;
}

/** Copies a file or folder into a folder: under its own name, or as "… copy" where that name is taken. */
async function copyInto(from: { path: string; kind: "file" | "dir" }, into: string): Promise<string | null> {
	const roots = allWorkspaceRoots();
	if (!roots.length) return null;
	const problem = copyProblem(from.path, into, roots);
	if (problem) return notify(problem), null;
	if (isPathReadOnly(into)) return notify("Cannot copy files into a read-only workspace folder.", "error"), null;
	const opCtx = captureExplorerOpContext();
	// Names are compared without case: on Windows and on a Mac, two that differ only by case are one file.
	const there = new Set((await backend.list(into)).map((entry) => entry.name.toLowerCase()));
	if (!isExplorerOpCurrent(opCtx)) return null;
	const taken = (name: string) => there.has(name.toLowerCase());
	const name = baseName(from.path);
	const to = joinPath(into, taken(name) ? copyName(name, taken, from.kind) : name);
	if (isPathReadOnly(to)) return notify("Cannot copy files into a read-only workspace folder.", "error"), null;
	if (await heldFromBefore(to)) return null;
	if (!isExplorerOpCurrent(opCtx) || copyProblem(from.path, into, allWorkspaceRoots()) || isPathReadOnly(into) || isPathReadOnly(to)) return null;
	await backend.copy(from.path, to);
	if (!isExplorerOpCurrent(opCtx) || !isInsideWorkspace(to)) return null;
	expandAncestorsOf(to, into);
	void scriptsCameTo(to, undefined, from.kind);
	void changed(to);
	// The copy is of the file on disk: edits nobody saved are not in it, and that is said.
	const unsaved = Object.keys(state.dirty).filter((path) => state.dirty[path] && (sameExplorerPath(path, from.path) || isInside(from.path, path)));
	if (unsaved.length) notify(`The copy is of what is saved: the unsaved changes in ${unsaved.length === 1 ? baseName(unsaved[0]!) : `${unsaved.length} files`} are not in it.`);
	return to;
}

/** Copies files in that were copied in the system's file manager: each under its own name, or as "… copy" where that is taken. */
async function pasteFromOutside(files: OutsideFile[], into: string): Promise<string | null> {
	if (!isInsideWorkspace(into)) return null;
	if (isPathReadOnly(into)) return notify("Cannot copy files into a read-only workspace folder.", "error"), null;
	const opCtx = captureExplorerOpContext();
	const there = new Set((await backend.list(into)).map((entry) => entry.name.toLowerCase()));
	const taken = (name: string) => there.has(name.toLowerCase());
	const made: string[] = [];
	const failed: string[] = [];
	for (const file of files) {
		if (!isExplorerOpCurrent(opCtx) || !isInsideWorkspace(into) || isPathReadOnly(into)) return null;
		const name = baseName(file.path);
		const to = joinPath(into, taken(name) ? copyName(name, taken, file.kind) : name);
		try {
			if (await heldFromBefore(to)) continue;
			if (!isExplorerOpCurrent(opCtx)) return null;
			await backend.copyFromClipboard(file.path, to);
			there.add(baseName(to).toLowerCase());
			made.push(to);
			if (isExplorerOpCurrent(opCtx)) void scriptsCameTo(to, undefined, file.kind);
		} catch (e) {
			failed.push(`${name}: ${errorText(e)}`);
		}
	}
	if (!isExplorerOpCurrent(opCtx)) return null;
	if (made.length) {
		expandAncestorsOf(made[0]!, into);
		void changed(...made);
		mention(`Copied ${made.length === 1 ? baseName(made[0]!) : `${made.length} files and folders`} into ${baseName(into)}.`);
	}
	if (failed.length) notify(`Could not copy ${failed.join("; ")}`, "error");
	return made[0] ?? null;
}

/** Puts what was copied last, here or in the system's file manager, into the row's folder (the row itself, when it is one). */
async function paste(onto: Entry): Promise<string | null> {
	const pasteCtx = captureExplorerOpContext();
	await offering;
	const outside = pastedFromOutside(clip(), await backend.filesOnClipboard().catch(() => null));
	if (!isExplorerOpCurrent(pasteCtx)) return null;
	const held = clip();
	const into = folderOf(onto);
	if (outside) return pasteFromOutside(outside, into);
	if (!held) return notify("There are no copied files to paste."), null;
	if (held.more) {
		if (held.cut) {
			const to = await moveAll(clipItems(held), into, { ask: false });
			// All of them are where they were to go, or have been said not to be: nothing is left waiting.
			if (to && isExplorerOpCurrent(pasteCtx)) setClip((cur) => (cur?.cut ? null : cur));
			return to;
		}
		let first: string | null = null;
		for (const item of clipItems(held)) first = (await copyInto(item, into)) ?? first;
		return first;
	}
	if (!held.cut) return copyInto(held, into);
	const opCtx = captureExplorerOpContext();
	try {
		const to = await moveInto(held, into, { ask: false });
		if (to && isExplorerOpCurrent(opCtx)) {
			// Clear clip ONLY if it still represents the pasted item (never clobber a newer cut/copy made while moveInto was in flight).
			setClip((cur) =>
				cur === held || (cur?.cut && (sameExplorerPath(cur.path, held.path) || sameExplorerPath(cur.path, to))) ? null : cur,
			);
		}
		return to;
	} catch (e) {
		if (!isExplorerOpCurrent(opCtx)) throw e;
		// What was cut is let go only when it is no longer where it was; a move refused for another reason (the
		// name is taken there) leaves it cut, to be pasted somewhere else.
		const still = await backend.list(dirName(held.path)).then(
			(entries) => entries.some((entry) => sameExplorerPath(entry.path, held.path)),
			() => false,
		);
		if (!still && isExplorerOpCurrent(opCtx)) {
			setClip((cur) => (cur === held ? null : cur));
		}
		throw e;
	}
}

/**
 * One action on one entry. Afterwards the keyboard goes to what the action
 * made or renamed (`follow`), or back to the row it came from (`home`) when
 * nothing came of it. With neither, focus is left alone.
 */
async function act(action: string | null, entry: Entry, where: { home?: string; follow: boolean }) {
	const parent = entry.kind === "dir" ? entry.path : dirName(entry.path);
	const opCtx = captureExplorerOpContext();
	let back: string | null = null;
	const chosen = chosenWith(entry);
	try {
		if (action === OPEN) {
			void openFile(entry.path);
			return;
		}
		if (action === OPEN_SIDE) {
			void openToSide(entry.path);
			return;
		}
		if (action === FIND_IN_FOLDER) {
			const targetDir = entry.kind === "dir" ? entry.path : dirName(entry.path);
			const rel = relativeInWorkspace(targetDir);
			findInFolder(rel === "." ? "" : rel);
			return;
		}
		if (action === OPEN_IN_TERMINAL) {
			await (await import("../commands")).openTerminalIn(parent);
			return;
		}
		if (action === ADD_FOLDER_TO_WORKSPACE) {
			await addWorkspaceFolder();
			return;
		}
		if (action === REMOVE_FOLDER_FROM_WORKSPACE) {
			await removeWorkspaceFolder(entry.path);
			return;
		}
		if (action === SET_PRIMARY_FOLDER) {
			await setPrimaryFolder(entry.path);
			back = entry.path;
		} else if (action === TOGGLE_FOLDER_READONLY) {
			const folder = folderForPath(entry.path);
			if (folder) {
				if (folder.readOnly) await setFolderReadOnly(folder.path, false);
				else {
					const blocker = readOnlyFolderForPath(folder.path);
					if (blocker) await setFolderReadOnly(blocker.path, false);
					else await setFolderReadOnly(folder.path, true);
				}
			}
			back = entry.path;
		} else if (action === RENAME_FOLDER_LABEL) {
			const folder = folderForPath(entry.path);
			if (folder) {
				const next = (await explorerPrompts.ask("Folder label in workspace", folder.name))?.trim();
				if (!isExplorerOpCurrent(opCtx)) return;
				const stillPresent = workspaceFolders(snapshot(state).workspace).some((f) => sameExplorerPath(f.path, folder.path));
				if (!stillPresent) return;
				if (next && next !== folder.name) await renameWorkspaceFolder(folder.path, next);
			}
			back = entry.path;
		} else if (action === SCHEMA_FROM_SQL) {
			await generateSchemaDocFromSql(entry.path);
			back = entry.path;
		} else if (action === OPEN_GOVERNING_DOC) {
			const governing = docsGoverningFile(docs(), entry.path, state.workspace?.root);
			if (!governing.length) {
				notify(`No governing documents found for ${entry.name}.`);
				back = entry.path;
			} else if (governing.length === 1) {
				if (isInsideWorkspace(governing[0]!.file.path)) {
					await openFile(governing[0]!.file.path, { keep: true });
				}
				return;
			} else {
				const picked = await explorerPrompts.quickPick<DocFile>({
					title: `Open governing doc for ${entry.name}`,
					placeholder: "Filter governing documents…",
					items: governing.map((g) => {
						const title =
							g.file.ticket && g.file.title && !g.file.title.startsWith(g.file.ticket)
								? `${g.file.ticket}: ${g.file.title}`
								: g.file.ticket || g.file.title || g.file.name;
						const rel = state.workspace ? relativeTo(state.workspace.root, g.file.path).replace(/\\/g, "/") : g.file.path;
						return {
							value: g.file,
							label: title,
							description: g.reason,
							detail: rel,
							keywords: [title, g.reason, rel, g.file.ticket ?? ""].filter(Boolean).join(" "),
						};
					}),
				});
				if (!isExplorerOpCurrent(opCtx)) return;
				if (picked) {
					if (!isInsideWorkspace(picked.path)) return;
					await openFile(picked.path, { keep: true });
					return;
				}
				back = entry.path;
			}
		} else if (action === ATTACH_TO_AGENT) {
			(await import("../agent/Agent")).attachFileToAgent(entry.path);
			return;
		} else if (action === NEW_FILE) back = await create(parent, "file");
		else if (action === NEW_FOLDER) back = await create(parent, "dir");
		else if (action === RENAME) back = await rename(entry);
		else if (action === MOVE) back = await moveToFolder(chosen);
		else if (action === TRASH) back = await (chosen.length > 1 ? trashAll(chosen) : trash(entry));
		else if (chosen.length > 1 && (action === CUT || action === COPY)) {
			const locked = action === CUT && chosen.find((one) => isPathReadOnly(one.path));
			if (locked) notify(`${locked.name} is in a read-only folder and cannot be cut. Use Copy instead.`, "error");
			else {
				const [first, ...more] = chosen.map(({ path, kind }) => ({ path, kind }));
				holdForPaste({ ...first!, more, cut: action === CUT });
				mention(`${countSaid(chosen)} are ${action === CUT ? "cut: paste them into a folder to move them there." : "copied: paste them into a folder."}`);
			}
			back = entry.path;
		} else if (action === CUT || action === COPY) {
			if (state.workspace && holdsRoot(allWorkspaceRoots(), entry.path)) notify(`The workspace folder itself cannot be ${action === CUT ? "cut" : "copied"} from here.`);
			else if (action === CUT && isPathReadOnly(entry.path)) notify("Cannot cut files from a read-only workspace folder. Use Copy instead.", "error");
			else {
				holdForPaste({ path: entry.path, kind: entry.kind, cut: action === CUT });
				mention(action === CUT ? `${entry.name} is cut: paste it into a folder to move it there.` : `${entry.name} is copied: paste it into a folder.`);
			}
			back = entry.path;
		} else if (action === PASTE) back = await paste(entry);
		else if (action === COPY_PATH || action === COPY_RELATIVE || action === COPY_NAME) {
			// The commands are loaded when asked for, because commands.ts imports this file.
			const { copyPath, copyText } = await import("../commands");
			if (chosen.length > 1) {
				const said = (path: string) => (action === COPY_PATH ? path : action === COPY_NAME ? baseName(path) : relativeInWorkspace(path).replace(/\\/g, "/"));
				await copyText(chosen.map((one) => said(one.path)).join("\n"), `Copied ${chosen.length} paths.`);
			} else await copyPath(action === COPY_PATH ? "whole" : action === COPY_NAME ? "name" : "relative", entry.path);
			back = entry.path;
		} else if (action === REVEAL_IN_FILE_MANAGER) {
			await backend.revealInFileManager(entry.path);
			back = entry.path;
		} else return;
	} catch (e) {
		notify(errorText(e), "error");
	}
	// A new file opens in the editor, which takes the keyboard itself.
	if (!isExplorerOpCurrent(opCtx)) return;
	const to = back === null ? where.home : where.follow && action !== NEW_FILE ? back : undefined;
	if (to !== undefined && (!to || isInsideWorkspace(to))) tree?.focus(to ? explorerPathKey(to) : to);
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
	}
	return btoa(binary);
}

/** Client-side size limit for external OS file drops before reading bytes into memory. */
export const MAX_DROP_FILE_BYTES = 20 * 1024 * 1024;

/** Sanitizes a dropped file's name: removes control chars, path/Windows-illegal chars, leading/trailing dots & spaces, and reserved temp suffixes. */
export function sanitizeDropName(raw: string): string {
	let cleaned = raw
		.replace(/[\u0000-\u001f\u007f]+/g, "")
		.replace(/[\\/:*?"<>|]+/g, "-")
		.replace(/[\s.]+$/, "");
	while (/\.ssl-studio-tmp$/i.test(cleaned)) {
		cleaned = cleaned.replace(/\.ssl-studio-tmp$/i, "").replace(/[\s.]+$/, "");
	}
	cleaned = cleaned.replace(/^[\s.]+/, "").replace(/[\s.]+$/, "");
	return cleaned || "imported";
}

/**
 * What is said of a dropped file that could not be imported. Of a Word document it cannot read the backend already
 * names the file, by the name it was sent under (the one its Markdown file was to take, which is not the dropped
 * file's when that name was taken). Put after the dropped file's name as well, the notice named the file twice.
 */
export function dropFailure(dropped: string, sentAs: string | null, said: string): string {
	if (sentAs && said.startsWith(`${sentAs} `)) return `${dropped}${said.slice(sentAs.length)}`;
	return `${dropped}: ${said}`;
}

/** What is said of a dropped file that is not text, a picture or a Word document. */
const NOT_DROPPABLE = "binary files other than images and .docx cannot be dropped here";

/**
 * Decodes dropped text bytes as what they are written in: UTF-16 where they open with its mark or, with no mark,
 * are plain letters each beside a zero byte; else strictly UTF-8, falling back to Windows-1252 so legacy STARLIMS
 * files never get U+FFFD corruption. The mark a text opens with is not part of the text.
 *
 * UTF-16 was read here by the byte, as Windows-1252: its mark came out as two letters and every character had a
 * NUL beside it. Bytes that open as UTF-16 and do not read as it (a byte left over, half a pair, a NUL) are not
 * text: they are refused, as other bytes are.
 */
export function decodeDroppedText(bytes: Uint8Array): string {
	const utf16 = utf16Kind(bytes);
	if (utf16) {
		let text: string;
		try {
			text = new TextDecoder(utf16, { fatal: true }).decode(bytes);
		} catch {
			throw new Error(NOT_DROPPABLE);
		}
		if (text.includes("\u0000")) throw new Error(NOT_DROPPABLE);
		return text;
	}
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch (e) {
		if (e instanceof TypeError) {
			return new TextDecoder("windows-1252").decode(bytes);
		}
		throw e;
	}
}

function isExternalFileDrag(e: DragEvent): boolean {
	if (dragging) return false;
	const types = e.dataTransfer?.types;
	return Boolean(types && [...types].includes("Files"));
}

/** Resolves the workspace attachments folder for external `.docx` drops (`attachmentsFolder` setting or `<docs>/attachments`). */
export function resolveDropAttachmentsDir(root: string, attachmentsFolder?: string, projectDocs?: string): string {
	const configuredAttach = attachmentsFolder?.trim();
	const docsRel = (projectDocs ?? "docs").replace(/^[./\\]+|[\\/]+$/g, "").replace(/\\/g, "/");
	return configuredAttach
		? resolvePath(root, configuredAttach.replace(/\\/g, "/").replace(/^\/+/, ""))
		: joinPath(root, ...(docsRel && docsRel !== "." ? docsRel.split("/") : ["docs"]), "attachments");
}

export async function importExternalFiles(files: File[], into: string): Promise<void> {
	const owner = folderForPath(into);
	const root = owner?.path ?? state.workspace?.root;
	if (!root || !isInsideWorkspace(into)) {
		notify("Drop files inside a workspace folder.", "error");
		return;
	}
	if (isPathReadOnly(into)) {
		notify("Cannot import files into a read-only workspace folder.", "error");
		return;
	}
	const opCtx = captureExplorerOpContext();
	const primary = primaryFolder();
	const inPrimary = Boolean(primary && sameExplorerPath(root, primary.path));
	const attachmentsDir = resolveDropAttachmentsDir(
		root,
		state.settings.attachmentsFolder,
		inPrimary ? state.project?.docs : undefined,
	);
	const dropTargetValid = (destPath?: string) =>
		isExplorerOpCurrent(opCtx) &&
		isInsideWorkspace(into) &&
		!isPathReadOnly(into) &&
		(!destPath || (isInsideWorkspace(destPath) && !isPathReadOnly(destPath)));

	const existing = new Set((await backend.list(into).catch(() => [])).map((entry) => entry.name.toLowerCase()));
	if (!dropTargetValid()) return;
	const taken = (name: string) => existing.has(name.toLowerCase());
	const reserveName = (wanted: string) => {
		const finalName = taken(wanted) ? copyName(wanted, taken, "file") : wanted;
		existing.add(finalName.toLowerCase());
		return finalName;
	};
	const existsOnDisk = async (path: string): Promise<boolean> => {
		try {
			const sizes = await backend.sizes([path]);
			return path in sizes;
		} catch {
			return false;
		}
	};
	const reserveAvailableDest = async (wanted: string): Promise<{ name: string; path: string } | null> => {
		let candidate = reserveName(wanted);
		for (let attempt = 0; attempt < 50; attempt++) {
			const destPath = joinPath(into, candidate);
			if (await existsOnDisk(destPath)) {
				existing.add(candidate.toLowerCase());
				candidate = reserveName(wanted);
				continue;
			}
			if (!dropTargetValid(destPath)) return null;
			if (await heldFromBefore(destPath)) return null;
			if (!dropTargetValid(destPath)) return null;
			return { name: candidate, path: destPath };
		}
		throw new Error(`could not find an unused file name for ${wanted}`);
	};

	const imported: string[] = [];
	const errors: string[] = [];
	let extractedImages = 0;

	for (const file of files) {
		if (!dropTargetValid()) return;
		if (file.size > MAX_DROP_FILE_BYTES) {
			errors.push(`${file.name}: exceeds the ${Math.round(MAX_DROP_FILE_BYTES / (1024 * 1024))} MB drop size limit`);
			continue;
		}
		const safeName = sanitizeDropName(file.name);
		/** The name a Word document goes to the backend under, once it has one. */
		let sentAs: string | null = null;
		try {
			if (/\.docx$/i.test(safeName)) {
				const stem = safeName.replace(/\.docx$/i, "") || "imported";
				const dest = await reserveAvailableDest(`${stem}.md`);
				if (!dest) {
					if (!dropTargetValid()) return;
					continue;
				}
				const docxNameForBackend = `${dest.name.replace(/\.md$/i, "")}.docx`;
				sentAs = docxNameForBackend;
				const bytes = new Uint8Array(await file.arrayBuffer());
				if (!dropTargetValid(dest.path)) return;
				const res = await backend.importDocxBytes({
					fileName: docxNameForBackend,
					base64: bytesToBase64(bytes),
					destDir: into,
					attachmentsDir,
				});
				imported.push(res.path);
				extractedImages += res.images.length;
			} else if (/\.html?$/i.test(safeName)) {
				const stem = safeName.replace(/\.html?$/i, "") || "imported";
				const dest = await reserveAvailableDest(`${stem}.md`);
				if (!dest) {
					if (!dropTargetValid()) return;
					continue;
				}
				const bytes = new Uint8Array(await file.arrayBuffer());
				if (!dropTargetValid(dest.path)) return;
				const md = htmlToMarkdown(decodeDroppedText(bytes));
				await backend.write(dest.path, md.endsWith("\n") ? md : `${md}\n`, true);
				imported.push(dest.path);
			} else if (imageType(safeName)) {
				const dest = await reserveAvailableDest(safeName);
				if (!dest) {
					if (!dropTargetValid()) return;
					continue;
				}
				const bytes = new Uint8Array(await file.arrayBuffer());
				if (!dropTargetValid(dest.path)) return;
				await backend.writeImage(dest.path, bytesToBase64(bytes));
				imported.push(dest.path);
			} else {
				const bytes = new Uint8Array(await file.arrayBuffer());
				if (!dropTargetValid()) return;
				if (looksBinary(bytes)) {
					errors.push(`${file.name}: ${NOT_DROPPABLE}`);
					continue;
				}
				// Read before a name is taken for it: bytes that turn out not to be text take none.
				const text = decodeDroppedText(bytes);
				const dest = await reserveAvailableDest(safeName);
				if (!dest) {
					if (!dropTargetValid()) return;
					continue;
				}
				if (!dropTargetValid(dest.path)) return;
				await backend.write(dest.path, text, true);
				imported.push(dest.path);
			}
		} catch (e: any) {
			errors.push(dropFailure(file.name, sentAs, errorText(e)));
		}
	}

	if (!isExplorerOpCurrent(opCtx) || !isInsideWorkspace(into)) return;
	if (imported.length) {
		expandAncestorsOf(imported[0]!, into);
		void changed(...imported);
		for (const p of imported) historyChanged.fire(canonical(p));
		const imgNote = extractedImages ? ` (${extractedImages} ${extractedImages === 1 ? "image" : "images"} extracted)` : "";
		if (imported.length === 1) {
			const rel = relativeTo(root, imported[0]!).replace(/\\/g, "/");
			notify(`Imported ${rel}${imgNote}.`);
			if (!imageType(imported[0]!)) void openFile(imported[0]!, { keep: true });
			else tree?.focus(explorerPathKey(imported[0]!));
		} else {
			notify(`Imported ${imported.length} files into ${baseName(into)}${imgNote}.`);
			tree?.focus(explorerPathKey(imported[0]!));
		}
	}
	if (errors.length) notify(`Could not import: ${errors.join("; ")}`, "error");
}

/** A row or external OS file is dragged over a folder: highlight when it can be moved or imported there. */
let over: { path: string; since: number } | null = null;
/**
 * The place a thing is dragged to need not be in sight when the drag begins: the tree goes on at its edges, and a closed
 * folder opens under it. The event comes again and again, also while the pointer rests.
 */
function wayTo(e: DragEvent, into: string) {
	let tree = e.target as Element | null;
	while (tree && !(tree.scrollHeight > tree.clientHeight && /auto|scroll/.test(getComputedStyle(tree).overflowY))) tree = tree.parentElement;
	const box = tree?.getBoundingClientRect();
	const step = box ? edgeStep(e.clientY, box.top, box.bottom) : 0;
	if (step) tree!.scrollTop += step;
	const path = explorerPathKey(into);
	if (over?.path !== path || step) over = { path, since: Date.now() };
	else if (Date.now() - over.since >= OPENS_AFTER_MS && !expanded().has(path)) toggle(into);
}

function dragOver(e: DragEvent, into: string) {
	const roots = allWorkspaceRoots();
	if (dragging || isExternalFileDrag(e)) wayTo(e, into);
	if (!roots.length || isPathReadOnly(into)) return setDropInto(null);
	if (isExternalFileDrag(e)) {
		if (!isInsideWorkspace(into)) return setDropInto(null);
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = dragEffect("os-files", "explorer-folder");
		setDropInto(into);
		return;
	}
	if (!dragging?.some((one) => !isPathReadOnly(one.path) && !moveProblem(one.path, into, roots))) return setDropInto(null);
	e.preventDefault();
	// Said here each time: a row allows a copy too (for the editors), and a folder left to the browser's own
	// choice would show the move as a copy.
	if (e.dataTransfer) e.dataTransfer.dropEffect = dragEffect("explorer-row", "explorer-folder");
	setDropInto(into);
}

async function dropOn(e: DragEvent, into: string) {
	const from = dragging;
	dragging = null;
	setDropInto(null);
	if (!from) {
		const dropped = e.dataTransfer?.files;
		if (!dropped?.length) return;
		e.preventDefault();
		await importExternalFiles(Array.from(dropped), into);
		return;
	}
	e.preventDefault();
	const opCtx = captureExplorerOpContext();
	try {
		const to = await (from.length > 1 ? moveAll(from, into, { ask: true }) : moveInto(from[0]!, into, { ask: true }));
		if (isExplorerOpCurrent(opCtx)) {
			const focusTarget = to ?? from[0]!.path;
			if (isInsideWorkspace(focusTarget)) tree?.focus(explorerPathKey(focusTarget));
		}
	} catch (error) {
		notify(errorText(error), "error");
	}
}

const BINARY_EXT_RE = /\.(png|jpe?g|gif|webp|avif|bmp|ico|pdf|docx?|xlsx?|pptx?|zip|7z|tar|gz|rar|exe|dll|so|dylib|bin|sdp|woff2?|ttf|otf|mp3|mp4|wav|avi|mov)$/i;

/** True iff an Explorer file may be attached to Agent chat (non-image, non-binary, allowed non-dotfile workspace path). */
export function isAttachableExplorerFile(name: string, relPath: string): boolean {
	return !imageType(name) && !BINARY_EXT_RE.test(name) && isAllowedContextPath(relPath);
}

async function rootFolderMenu(folder: WorkspaceFolder, at: Point) {
	const opCtx = captureExplorerOpContext();
	const folders = workspaceFolders();
	const entry: Entry = { name: folder.name, path: folder.path, kind: "dir", size: 0 };
	const effectiveRo = isPathReadOnly(folder.path);
	const blocker = effectiveRo ? readOnlyFolderForPath(folder.path) : null;
	const entries = menuEntriesFor("dir", folder.path, allWorkspaceRoots(), mayPaste(), {
		readOnly: effectiveRo,
		workspaceFolder: {
			primary: Boolean(folder.primary),
			readOnly: Boolean(folder.readOnly),
			readOnlyBlockerName: blocker && !sameExplorerPath(blocker.path, folder.path) ? blocker.name : undefined,
			canRemove: folders.length > 1,
		},
	});
	const action = await explorerPrompts.chooseFromMenu(`Folder ${folder.name}`, entries, at);
	if (!action || !isExplorerOpCurrent(opCtx)) return;
	const stillPresent = workspaceFolders(snapshot(state).workspace).some((f) => sameExplorerPath(f.path, folder.path));
	if (!stillPresent) return;
	await act(action, entry, { home: folder.path, follow: true });
}

export type PlannedExplorerMenu =
	| { kind: "rootFolder"; folder: WorkspaceFolder }
	| { kind: "entry"; title: string; entries: ReturnType<typeof menuEntriesFor>; home: string | undefined };

/**
 * Resolves whether right-clicking `entry` dispatches to a workspace-root folder menu or an entry menu.
 * Only an exact workspace root opens `rootFolderMenu`; intermediate folders enclosing nested roots fall through
 * to `menuEntriesFor` targeting the clicked folder itself (with `holdsRoot` omitting Cut/Copy/Rename/Trash).
 */
export function planExplorerMenu(
	entry: Entry,
	scope: { path: string; label?: string } | null,
	folders: readonly WorkspaceFolder[],
	hasClip: boolean,
	extra: Parameters<typeof menuEntriesFor>[4],
): PlannedExplorerMenu {
	const folderRoots = folders.map((f) => f.path);
	const roots = scope ? [scope.path, ...folderRoots] : folderRoots;
	const exactRoot = !scope ? folders.find((f) => sameExplorerPath(f.path, entry.path)) : undefined;
	if (exactRoot) return { kind: "rootFolder", folder: exactRoot };
	const isScopeRoot = Boolean(scope && sameExplorerPath(scope.path, entry.path));
	const title = isScopeRoot ? `New in ${baseName(scope!.path)}` : `Actions for ${entry.name}`;
	const entries = menuEntriesFor(entry.kind, entry.path, roots, hasClip, extra);
	return { kind: "entry", title, entries, home: isScopeRoot ? undefined : entry.path };
}

async function entryMenu(entry: Entry, at: Point) {
	const root = state.workspace?.root;
	if (!root) return;
	const opCtx = captureExplorerOpContext();
	const chosen = chosenWith(entry);
	if (chosen.length > 1) {
		const several = menuForSeveral({ readOnly: chosen.some((one) => isPathReadOnly(one.path)), canTrash: explorerHost.canTrash() });
		const action = await explorerPrompts.chooseFromMenu(`Actions for ${countSaid(chosen)}`, several, at);
		if (action && isExplorerOpCurrent(opCtx)) await act(action, entry, { home: entry.path, follow: true });
		return;
	}
	const scope = scopedFolder();
	const folders = workspaceFolders();
	const folderRoots = folders.map((f) => f.path);
	const roots = scope ? [scope.path, ...folderRoots] : folderRoots;
	const isRoot = holdsRoot(roots, entry.path);
	const readOnly = isPathReadOnly(entry.path);
	const owner = folderForPath(entry.path);
	const relForContext = relativeTo(owner?.path ?? root, entry.path);
	const extra =
		entry.kind === "file" && !isRoot
			? {
					sql: !isPrimaryReadOnly() && /\.(sql|ddl|pks|pkb)$/i.test(entry.name),
					governingCount: docsGoverningFile(docs(), entry.path, root).length,
					attachable: isAttachableExplorerFile(entry.name, relForContext),
					readOnly,
					canTrash: explorerHost.canTrash(),
				}
			: { readOnly, canTrash: explorerHost.canTrash() };
	const planned = planExplorerMenu(entry, scope, folders, mayPaste(), extra);
	if (planned.kind === "rootFolder") {
		await rootFolderMenu(planned.folder, at);
		return;
	}
	const action = await explorerPrompts.chooseFromMenu(planned.title, planned.entries, at);
	if (!action || !isExplorerOpCurrent(opCtx) || !isInsideWorkspace(entry.path)) return;
	await act(action, entry, { home: planned.home, follow: true });
}

/** What Rename and Move to trash in the command palette act on: the row the keyboard is on, else the active file. */
function target(verb: string): { entry: Entry; where: { home?: string; follow: boolean } } | null {
	const root = state.workspace?.root;
	const row = focused();
	const path = activePath();
	if (!root) notify("Open a folder first.");
	else if (row) return { entry: row, where: { home: row.path, follow: true } };
	else if (path && isInsideWorkspace(path)) return { entry: { name: baseName(path), path, kind: "file", size: 0 }, where: { follow: false } };
	else notify(`Nothing to ${verb}: put the keyboard on a row in the Explorer, or open a file from this workspace.`);
	return null;
}

/** Renames a file named from elsewhere (a row of the Docs panel): the tree's own steps, asking and all. */
export const renameFile = (path: string) => act(RENAME, { path, name: baseName(path), kind: "file", size: 0 }, { follow: false });
/** Prompts for and renames a workspace folder's display label (guarded against mid-prompt workspace resets/removals; C3-8). */
export const renameFolderLabel = (path: string) => act(RENAME_FOLDER_LABEL, { path, name: baseName(path), kind: "dir", size: 0 }, { follow: false });
/** Moves a file named from elsewhere to the trash, after asking. */
export const trashFile = (path: string) => act(TRASH, { path, name: baseName(path), kind: "file", size: 0 }, { follow: false });
/** Moves a file or folder entry to the trash, after pre-delete impact/nested-repo scan and confirmation. */
export const trashEntry = (entry: Entry) => act(TRASH, entry, { follow: false });
/** Cuts an Explorer entry, to be moved by a paste in the tree. */
export const explorerCut = (entry: Entry) => act(CUT, entry, { follow: false });
/** Copies an Explorer entry, to be pasted in the tree or in the system's file manager. */
export const explorerCopy = (entry: Entry) => act(COPY, entry, { follow: false });
/** Pastes what was copied last into `entry`'s folder. */
export const explorerPaste = (entry: Entry) => act(PASTE, entry, { follow: false });
/** Opens the Explorer context menu (entry or workspace-root menu) for `entry`. */
export const openExplorerEntryMenu = (entry: Entry, at: Point = { x: 0, y: 0 }) => entryMenu(entry, at);

/** The keys of the folders that have to be open for a file's row to show. A folder of several has a row of its own. */
export function foldersAbove(path: string, viewRoot: string, multi: boolean): string[] {
	const above: string[] = [];
	const rootKey = explorerPathKey(viewRoot);
	if (multi) above.push(rootKey);
	for (let dir = dirName(path); explorerPathKey(dir) !== rootKey && isInside(viewRoot, dir); dir = dirName(dir)) above.push(explorerPathKey(dir));
	return above;
}

let followSeq = 0;
/**
 * Opens the tree to the file in front, as VS Code does. Unlike `showInExplorer` it is not asked for: it takes no
 * keyboard, opens no panel, and leaves alone a tree that is closed or shows another folder only.
 */
function followInExplorer(path: string) {
	const owner = folderForPath(path);
	if (!owner || !wsOpen()) return;
	const scope = scopedFolder();
	if (scope && !isInside(scope.path, path)) return;
	const above = foldersAbove(path, scope?.path ?? owner.path, !scope && isMultiRootWorkspace());
	if (above.some((key) => !expanded().has(key))) setExpanded((set) => new Set([...set, ...above]));
	const seq = ++followSeq;
	let tries = 0;
	// Its folders are read from the disk as they open.
	const look = () => {
		if (seq !== followSeq) return;
		const row = document.querySelector(`[data-panel="explorer"] .explorer-workspace [data-row="${CSS.escape(explorerPathKey(path))}"]`);
		if (row) row.scrollIntoView({ block: "nearest" });
		else if (tries++ < 20) setTimeout(look, 100);
	};
	setTimeout(look);
}

/** Shows the Explorer with the keyboard on the file that is open, where that has a row in it. In the Explorer already, it stays where it is. */
export function showExplorerAtOpenFile() {
	const path = activePath();
	const scope = scopedFolder();
	if (!path || isUntitled(path) || !isInsideWorkspace(path) || (scope && !isInside(scope.path, path)) || document.activeElement?.closest('[data-panel="explorer"]')) return showPanel("explorer");
	showInExplorer(path);
}

/** Shows a file's or a folder's row in the Explorer, the folders above it opened, and puts the keyboard on it. */
export function showInExplorer(path: string) {
	const owner = folderForPath(path);
	if (!state.workspace || !owner) return notify("That file is not in this workspace.");
	// If Explorer is scoped to a subfolder that doesn't contain `path` (or IS `path`), step back to the full workspace first.
	let scope = scopedFolder();
	if (scope && (sameExplorerPath(path, scope.path) || !isInside(scope.path, path))) {
		setScopedFolder(null);
		scope = null;
	}
	const multi = !scope && isMultiRootWorkspace();
	const viewRoot = scope?.path ?? owner.path;
	// In single-root, the folder itself has no row of its own; in multi-root, each root folder has its own expandable row.
	const top = !multi && isInside(path, viewRoot);
	const targetKey = explorerPathKey(path);
	const above = top ? [] : foldersAbove(path, viewRoot, multi);
	setExpanded((set) => new Set([...set, ...above]));
	setWorkspaceSectionOpen(true);
	cancelExplorerFocusSearch();
	const seq = ++focusSearchSeq;
	showPanel("explorer");
	// The rows above it are read from the disk as they open: the row is looked for until it is there.
	let tries = 0;
	const look = () => {
		if (seq !== focusSearchSeq) return;
		focusSearchTimer = null;
		if (document.querySelector(`[data-panel="explorer"] [data-row${top ? "" : `="${CSS.escape(targetKey)}"`}]`) || tries++ > 20) return void tree?.focus(top ? undefined : targetKey);
		focusSearchTimer = setTimeout(look, 100);
	};
	look();
}

/** Opens Explorer focused directly on `folderPath` (e.g. a ticket bundle folder) with an easy back button to All files. */
export function browseFolderInExplorer(folderPath: string, label?: string) {
	if (!state.workspace || !isInsideWorkspace(folderPath)) return notify("That folder is not in this workspace.");
	setWorkspaceSectionOpen(true);
	setScopedFolder({ path: folderPath, label });
	cancelExplorerFocusSearch();
	const seq = ++focusSearchSeq;
	showPanel("explorer");
	let tries = 0;
	const look = () => {
		if (seq !== focusSearchSeq) return;
		focusSearchTimer = null;
		if (document.querySelector(`[data-panel="explorer"] .explorer-scope-bar`) || tries++ > 20) {
			tree?.focus();
			return;
		}
		focusSearchTimer = setTimeout(look, 60);
	};
	look();
}

function preferredWritableFolder(): WorkspaceFolder | null {
	const pf = primaryFolder();
	if (pf && !isPathReadOnly(pf.path)) return pf;
	return workspaceFolders().find((f) => !isPathReadOnly(f.path)) ?? null;
}

function resolveCreateTarget(): { folder: string; home?: string } | null {
	const roots = allWorkspaceRoots();
	if (!roots.length) return null;
	const rawScope = scopedFolder();
	const scope = rawScope && roots.some((r) => isInside(r, rawScope.path)) ? rawScope : null;
	if (rawScope && !scope) setScopedFolder(null);
	const targetRoots = scope ? [scope.path] : roots;
	const row = focused();
	const targetRow = row && targetRoots.some((r) => isInside(r, row.path)) ? row : null;
	const active = activePath();
	const scopedActive = active && targetRoots.some((r) => isInside(r, active)) ? active : null;
	const defaultRoot = scope ? scope.path : primaryFolder()?.path;
	let folder = folderFor(targetRow, scopedActive, targetRoots, defaultRoot);
	if (isPathReadOnly(folder) && !scope) {
		const writable = preferredWritableFolder();
		if (writable) folder = writable.path;
	}
	return { folder, home: targetRow?.path };
}

async function explorerCreate(kind: "file" | "dir"): Promise<void> {
	const resolved = resolveCreateTarget();
	if (!resolved) return notify("Open a folder first.");
	setWorkspaceSectionOpen(true);
	await act(
		kind === "file" ? NEW_FILE : NEW_FOLDER,
		{ name: baseName(resolved.folder), path: resolved.folder, kind: "dir", size: 0 },
		{ home: resolved.home, follow: false },
	);
}

/** Command palette: a new file beside the focused row (inside it, for a folder), else beside the active file. */
export const explorerNewFile = (): Promise<void> => explorerCreate("file");

/** Command palette: a new folder beside the focused row (inside it, for a folder), else beside the active file. */
export const explorerNewFolder = (): Promise<void> => explorerCreate("dir");

/** Command palette: reveal the focused Explorer entry, else active workspace file, else primary workspace root in the system file manager. */
export async function explorerRevealInFileManager(): Promise<void> {
	const root = state.workspace?.root;
	if (!root) return notify("Open a folder first.");
	const row = focused();
	const path = activePath();
	const chosen =
		row ??
		(path && isInsideWorkspace(path)
			? { name: baseName(path), path, kind: "file" as const, size: 0 }
			: { name: baseName(root), path: root, kind: "dir" as const, size: 0 });
	await act(REVEAL_IN_FILE_MANAGER, chosen, { home: row?.path, follow: false });
}

/** Command palette: rename the focused row, else the active file. */
export async function explorerRename(): Promise<void> {
	const on = target("rename");
	if (on) await act(RENAME, on.entry, on.where);
}

/** Command palette: move the focused row, else the active file, into a folder that is browsed for. */
export async function explorerMove(): Promise<void> {
	const on = target("move");
	if (on) await act(MOVE, on.entry, on.where);
}

/** Command palette: move the focused row, else the active file, to the trash (after asking). */
export async function explorerDelete(): Promise<void> {
	const on = target(`move to ${OS.theBin}`);
	if (on) await act(TRASH, on.entry, on.where);
}

export function Explorer() {
	const multiRoot = () => !scopedFolder() && isMultiRootWorkspace();
	const activeRootPath = () => scopedFolder()?.path ?? state.workspace?.root ?? "";
	const activeRootName = () => scopedFolder()?.label ?? (scopedFolder() ? baseName(scopedFolder()!.path) : state.workspace?.name ?? "");
	const root = useListing(() => (!multiRoot() && activeRootPath() ? ([activeRootPath(), state.treeVersion] as const) : null));
	const read = () => multiRoot() || (Boolean(activeRootPath()) && root.path === activeRootPath());
	const rootMenu = (at: Point) => activeRootPath() && void entryMenu({ name: activeRootName(), path: activeRootPath(), kind: "dir", size: 0 }, at);
	// A row stays "the focused row" while a dialog, the palette, its own menu or the menu bar has the keyboard, and no longer.
	const forget = (e: FocusEvent) => !(e.target as Element | null)?.closest?.(".explorer, .overlay, .quickpick, .row-menu, .menubar") && setFocused(null);
	onSettled(() => {
		document.addEventListener("focusin", forget);
		return () => {
			document.removeEventListener("focusin", forget);
			cancelExplorerFocusSearch();
			setFocused(null);
			tree = undefined;
		};
	});
	// The folders that were open in this workspace are open again next time. A self-test starts from a closed tree.
	const keeps = () => !state.info?.selftest && !state.info?.selftestClose;
	const workspaceRoot = createMemo(() => state.workspace?.root);
	const wsKey = createMemo(() => workspaceKey());
	const folderPathsSig = createMemo(() => allWorkspaceRoots().join("\n"));
	createEffect(
		() => ({ root: workspaceRoot(), key: wsKey(), sig: folderPathsSig(), keep: keeps(), roots: allWorkspaceRoots() }),
		({ root, key, keep, roots }) => {
			if (key !== lastWorkspaceKey) {
				lastWorkspaceKey = key;
				setClip(null);
				seenMultiRoots.clear();
			}
			const prevExpanded = untrack(expanded);
			const next = reconcileExplorerWorkspace({
				root,
				key,
				roots,
				keeps: keep,
				recalledFor,
				expanded: prevExpanded,
				seenMultiRoots,
				clip: untrack(clip),
				scoped: untrack(scopedFolder),
				recallTree: recall,
			});
			recalledFor = next.recalledFor;
			seenMultiRoots.clear();
			for (const r of next.seenMultiRoots) seenMultiRoots.add(r);
			if (next.scoped !== untrack(scopedFolder)) setScopedFolder(next.scoped);
			if (next.expanded.size !== prevExpanded.size || [...next.expanded].some((p) => !prevExpanded.has(p))) {
				setExpanded(next.expanded);
			}
			if (next.clip !== untrack(clip)) setClip(next.clip);
		},
	);
	createEffect(
		() => ({ key: wsKey(), open: [...expanded()], keep: keeps(), roots: allWorkspaceRoots() }),
		({ key, open, keep, roots }) => {
			// Only what was recalled for this workspace is written back for it. On a change of folder this effect
			// runs before the one above has recalled the new folder's tree, with the previous folder's set still in
			// hand: written then, it replaced the new folder's remembered tree, which came up shut for good.
			persistExplorerTreeIfAllowed(key, open, keep, recalledFor, roots);
		},
	);
	createEffect(
		() => ({ path: state.settings.explorerFollowsFile === false ? null : activePath(), key: wsKey() }),
		({ path }) => {
			if (path && !isUntitled(path)) untrack(() => followInExplorer(path));
		},
	);
	const [openEdOpen, setOpenEdOpen] = createSignal(readExplorerSectionOpen("openEditors"));
	const [openEdH, setOpenEdH] = createSignal(clampExplorerHeight(recall("explorer.openEditors.h"), OPEN_EDITORS_MIN_H, OPEN_EDITORS_MAX_H, 120));
	const toggleOpenEd = () => {
		const next = !openEdOpen();
		setOpenEdOpen(next);
		writeExplorerSectionOpen("openEditors", next);
	};
	const openEdCap = () => Math.max(OPEN_EDITORS_MIN_H, openEditorRows().length * 26 + 16);
	const resizeOpenEd = (delta: number) => {
		const next = resizeOpenEditorsHeight(openEdH(), openEdCap(), delta);
		setOpenEdH(next);
		remember("explorer.openEditors.h", String(Math.round(next)));
	};
	const resetOpenEd = () => {
		setOpenEdH(120);
		remember("explorer.openEditors.h", "120");
	};

	const hasScope = createMemo(() => Boolean(scopedFolder()));
	createEffect(
		() => hasScope(),
		(scoped) => {
			if (scoped) setWorkspaceSectionOpen(true);
		},
	);
	const toggleWs = () => {
		const next = !wsOpen();
		setWorkspaceSectionOpen(next);
		if (!next) tree = undefined;
	};

	const [outlineOpen, setOutlineOpen] = createSignal(readExplorerSectionOpen("outline"));
	const [outlineH, setOutlineH] = createSignal(clampExplorerHeight(recall("explorer.outline.h"), 80, 480, 210));
	const toggleOutline = () => {
		const next = !outlineOpen();
		setOutlineOpen(next);
		writeExplorerSectionOpen("outline", next);
	};
	const resizeOutline = (delta: number) => {
		const next = Math.max(80, Math.min(480, outlineH() - delta));
		setOutlineH(next);
		remember("explorer.outline.h", String(Math.round(next)));
	};
	const resetOutline = () => {
		setOutlineH(210);
		remember("explorer.outline.h", "210");
	};

	const openEditorRows = () =>
		state.groups.flatMap((g, groupIndex) =>
			g.tabs.map((path) => ({
				path,
				groupIndex,
				active: state.activeGroup === groupIndex && g.active === path && state.centerView === "editors",
				dirty: Boolean(state.dirty[path]),
				readOnly: !isUntitled(path) && isPathReadOnly(path),
				name: path.startsWith("untitled:") ? path.slice("untitled:".length) : baseName(path),
				folder: path.startsWith("untitled:") ? "" : (() => {
					const owner = folderForPath(path);
					if (isMultiRootWorkspace() && owner) {
						const sub = relativeTo(owner.path, dirName(path));
						return sub === "." || !sub ? owner.name : `${owner.name}/${sub}`;
					}
					const rel = state.workspace ? relativeTo(state.workspace.root, dirName(path)) : "";
					return rel === "." ? "" : rel;
				})(),
			})),
		);
	// The list goes to the one that is open, as VS Code's does: with more files than it has room for, that was out of sight.
	const openInList = createMemo(() => {
		const row = openEdOpen() ? openEditorRows().find(({ active }) => active) : null;
		return row && `${row.groupIndex}:${row.path}`;
	});
	createEffect(
		openInList,
		(row) => {
			if (row) setTimeout(() => document.querySelector('[data-panel="explorer"] .open-editor-row.selected')?.scrollIntoView({ block: "nearest" }));
		},
	);
	const openEditorMenu = async (path: string, groupIndex: number, at: Point) => {
		const tabs = state.groups[groupIndex]?.tabs ?? [];
		const others = othersOf(tabs, state.groups[groupIndex]?.pinned ?? [], path);
		const [CLOSE, OTHERS, ALL] = ["Close", "Close others", "Close all"];
		const disk = !isUntitled(path);
		const picked = await explorerPrompts.chooseFromMenu(
			`Actions for the open editor ${displayName(path)}`,
			[
				CLOSE,
				...(others.length ? [OTHERS] : []),
				ALL,
				...(disk ? (["separator", ...submenuOrInline("Copy path", [COPY_PATH, COPY_RELATIVE, COPY_NAME]), REVEAL_IN_FILE_MANAGER, OPEN_IN_TERMINAL] as const) : []),
			],
			at,
		);
		if (picked === CLOSE) await closeTab(path, groupIndex);
		else if (picked === OTHERS) await closeOtherTabs(path, groupIndex);
		else if (picked === ALL) await closeAllTabs();
		else if (picked) await act(picked, { name: baseName(path), path, kind: "file", size: 0 }, { follow: false });
	};
	const anyDirty = () => Object.values(state.dirty).some(Boolean);
	const anyOpen = () => hasOpenExplorerFolders(expanded(), allWorkspaceRoots(), scopedFolder()?.path ?? null);
	const toggleAllFolders = () => {
		const base = activeRootPath();
		if (!base) return;
		if (multiRoot()) {
			const rootKeys = allWorkspaceRoots().map(explorerPathKey);
			const rootSet = new Set(rootKeys);
			const openRoots = rootKeys.filter((r) => expanded().has(r));
			const hasVisibleSub =
				openRoots.length > 0 &&
				[...expanded()].some((p) => {
					const key = explorerPathKey(p);
					return !rootSet.has(key) && openRoots.some((r) => isInside(r, key));
				});
			if (hasVisibleSub) {
				setExpanded(new Set(openRoots));
			} else if (openRoots.length > 0) {
				setExpanded(new Set<string>());
			} else {
				setExpanded(new Set(rootKeys));
			}
			return;
		}
		if (anyOpen()) {
			if (!scopedFolder()) setExpanded(new Set<string>());
			else setExpanded((set) => new Set([...set].filter((p) => !isInside(base, p))));
		} else {
			const dirs = root.entries.filter((e) => e.kind === "dir").map((e) => explorerPathKey(e.path));
			setExpanded((set) => new Set([...set, ...dirs]));
		}
	};
	const canCreateInWorkspace = () => {
		if (scopedFolder()) return !isPathReadOnly(scopedFolder()!.path);
		return workspaceFolders().some((f) => !isPathReadOnly(f.path));
	};
	const newInTarget = (kind: "file" | "dir") => {
		const resolved = resolveCreateTarget();
		if (!resolved) return;
		setWorkspaceSectionOpen(true);
		void act(
			kind === "file" ? NEW_FILE : NEW_FOLDER,
			{ name: baseName(resolved.folder), path: resolved.folder, kind: "dir", size: 0 },
			// A new folder is where one goes on, as in VS Code: the keyboard stood on the button after it.
			{ home: resolved.home, follow: kind === "dir" },
		);
	};
	return (
		<div
			class={["panel-body explorer", { "drop-root": !multiRoot() && dropInto() !== null && Boolean(activeRootPath()) && sameExplorerPath(dropInto()!, activeRootPath()) }]}
			data-panel="explorer"
			ref={hearSecondClicks}
			// Below the rows, or between them: the active root folder (workspace or scoped ticket folder).
			onDragOver={(e) => !multiRoot() && activeRootPath() && dragOver(e, activeRootPath())}
			onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDropInto(null)}
			onDrop={(e) => !multiRoot() && activeRootPath() && void dropOn(e, activeRootPath())}
		>
			<div class="panel-title">
				<span>Explorer</span>
				<Show when={state.workspace}>
					<div class="explorer-title-actions">
						<IconButton label="Add folder to workspace" title="Add Folder to Workspace…" icon="add" onClick={() => void addWorkspaceFolder()} />
					</div>
				</Show>
			</div>

			{/* VS Code-style Open Editors accordion section */}
			<section class={["explorer-section explorer-open-editors", { open: openEdOpen() }]} aria-label="Open editors">
				<div class="explorer-section-head">
					<button class="explorer-section-toggle" aria-expanded={openEdOpen() ? "true" : "false"} onClick={toggleOpenEd}>
						<Icon name={openEdOpen() ? "chevron-down" : "chevron-right"} class="twisty" />
						<span class="explorer-section-title">Open editors</span>
					</button>
					<div class="explorer-section-actions">
						<Show when={anyDirty()}>
							<IconButton label="Save all" title="Save all unsaved files" icon="save-all" onClick={() => void saveAll()} />
						</Show>
						<Show when={openEditorRows().length}>
							<IconButton label="Close all editors" title="Close all open editors" icon="close-all" onClick={() => void closeAllTabs()} />
						</Show>
					</div>
				</div>
				<Show when={openEdOpen()}>
					<div class="explorer-section-body" style={{ height: `${Math.min(openEdH(), openEdCap())}px` }}>
						<Show when={openEditorRows().length} fallback={<p class="hint explorer-empty-hint">No open editors.</p>}>
							<div class="tree explorer-open-list" role="list" aria-label="Open editors">
								<For each={openEditorRows()} keyed={(item) => `${item.groupIndex}:${item.path}`}>
									{(item) => {
										const activateOpenEditor = () => {
											const cur = item();
											closeComparison();
											closeReplaceableReview();
											setState((s) => {
												if (s.bottomMaximized) s.bottomMaximized = false;
												s.centerView = "editors";
												s.activeGroup = cur.groupIndex;
												const grp = s.groups[cur.groupIndex];
												if (grp) grp.active = cur.path;
											});
											focusEditor();
										};
										return (
											<div
												class={["tree-row open-editor-row", { selected: item().active, dirty: item().dirty }]}
												role="listitem"
												tabindex={0}
												aria-current={item().active ? "true" : undefined}
												title={isUntitled(item().path) ? `${item().name} (unsaved buffer)` : item().path}
												onClick={activateOpenEditor}
												onContextMenu={(e) => {
													e.preventDefault();
													e.stopPropagation();
													void openEditorMenu(item().path, item().groupIndex, { x: e.clientX, y: e.clientY });
												}}
												onKeyDown={(e) => {
													if (e.target !== e.currentTarget) return;
													if (e.key === "Enter" || e.key === " ") {
														e.preventDefault();
														activateOpenEditor();
													}
												}}
											>
												<button
													class="open-editor-close"
													title={`Close ${item().name}`}
													aria-label={`Close ${item().name}`}
													onClick={(e) => {
														e.stopPropagation();
														const cur = item();
														void closeTab(cur.path, cur.groupIndex);
													}}
												>
													<Show when={item().dirty} fallback={<Icon name="close" />}>
														<span class="open-editor-dot" aria-hidden="true" />
														<Icon name="close" class="open-editor-x" />
													</Show>
												</button>
												<FileMark name={item().name} />
												<Show when={item().readOnly}>
													<span class="open-editor-lock" title="Read-only">
														<Icon name="lock" />
													</span>
												</Show>
												<span class="label">{item().name}</span>
												<Show when={item().folder}>
													<span class="meta open-editor-folder"><bdi>{item().folder}</bdi></span>
												</Show>
											</div>
										);
									}}
								</For>
							</div>
						</Show>
					</div>
				</Show>
			</section>
			<Show when={openEdOpen() && openEditorRows().length > 0}>
				<SectionSplitter
					label="Height of Open editors"
					value={Math.min(openEdH(), openEdCap())}
					min={OPEN_EDITORS_MIN_H}
					max={OPEN_EDITORS_MAX_H}
					onDrag={resizeOpenEd}
					onReset={resetOpenEd}
				/>
			</Show>

			{/* Collapsible Workspace root section (or focused subfolder scope, e.g. a ticket bundle folder) */}
			<section class={["explorer-section explorer-workspace", { open: wsOpen(), scoped: Boolean(scopedFolder()), multi: multiRoot() }]} aria-label={`Folder ${activeRootName()}`}>
				<div class="explorer-section-head">
					<button class="explorer-section-toggle" aria-expanded={wsOpen() ? "true" : "false"} onClick={toggleWs}>
						<Icon name={wsOpen() ? "chevron-down" : "chevron-right"} class="twisty" />
						<span class="explorer-section-title">{activeRootName()}</span>
						<Show when={!multiRoot() && !scopedFolder() && isPrimaryReadOnly()}>
							<span class="ws-badge ws-badge-ro" title="This folder is read-only">
								<Icon name="lock" />
								<span>Read-only</span>
							</span>
						</Show>
					</button>
					<div class="explorer-section-actions">
						<Show when={canCreateInWorkspace()}>
							<IconButton label="New file" title="New file…" icon="new-file" onClick={() => newInTarget("file")} />
							<IconButton label="New folder" title="New folder…" icon="new-folder" onClick={() => newInTarget("dir")} />
						</Show>
						<IconButton label="Refresh explorer" title="Refresh" icon="refresh" onClick={refresh} />
						<IconButton
							label={anyOpen() ? "Collapse all folders" : "Expand top-level folders"}
							title={anyOpen() ? "Collapse all folders" : "Expand top-level folders"}
							icon={anyOpen() ? "collapse-all" : "expand-all"}
							onClick={toggleAllFolders}
						/>
					</div>
				</div>
				<Show when={scopedFolder()}>
					{(scope) => {
						const scopedTicket = () =>
							docs().find((d) => d.exists && d.group === "tickets" && d.ticketFolder && sameExplorerPath(d.ticketFolder, scope().path));
						const relScope = () => relativeInWorkspace(scope().path).split("\\").join("/");
						return (
							<div class="explorer-scope-bar" role="region" aria-label={`Focused on ${activeRootName()}`}>
								<button
									type="button"
									class="explorer-scope-back"
									title="Back to full workspace folder"
									onClick={() => setScopedFolder(null)}
								>
									<Icon name="arrow-left" />
									<span>All files</span>
								</button>
								<span class="explorer-scope-path" title={scope().path}>
									{relScope()}/
								</span>
								<div class="explorer-scope-acts">
									<Show when={scopedTicket()}>
										{(t) => (
											<IconButton
												label={`Open ${t().ticket ?? t().name}`}
												title={`Open primary ticket ${t().ticket ?? t().name}`}
												icon="go-to-file"
												onClick={() => void openFile(t().path)}
											/>
										)}
									</Show>
									<IconButton
										label={`Search inside ${relScope()}`}
										title={`Search inside ${relScope()}/`}
										icon="search"
										onClick={() => findInFolder(relScope())}
									/>
								</div>
							</div>
						);
					}}
				</Show>
				<Show when={wsOpen()}>
					<div class="explorer-workspace-body">
						<Show when={!multiRoot() && !read()}>
							<p class="hint">Reading the folder…</p>
						</Show>
						<Show when={!multiRoot() && read() && !root.error && !root.entries.length}>
							<p class="hint">This folder is empty.{canCreateInWorkspace() ? " Use New file above to add one." : ""}</p>
						</Show>
						<Rows
							role="tree"
							label={`Files in ${activeRootName() || "the workspace"}`}
							multi
							api={(rows) => (tree = rows)}
							onContextMenu={(e) => {
								if (multiRoot()) return;
								e.preventDefault();
								rootMenu({ x: e.clientX, y: e.clientY });
							}}
						>
							<Show
								when={multiRoot()}
								fallback={<Listed listing={root} path={activeRootPath()} depth={0} />}
							>
								<For each={workspaceFolders()}>{(folder) => <WorkspaceRootRow folder={folder} />}</For>
							</Show>
						</Rows>
					</div>
				</Show>
			</section>

			{/* Resizable & collapsible Outline section with VS Code-style options menu + collapse/expand toggle */}
			<Show when={outlineOpen()}>
				<SectionSplitter
					label="Height of Outline"
					value={outlineH()}
					min={80}
					max={480}
					onDrag={resizeOutline}
					onReset={resetOutline}
				/>
			</Show>
			<section class={["explorer-section explorer-outline", { open: outlineOpen() }]} aria-label="Outline">
				<div class="explorer-section-head">
					<button class="explorer-section-toggle" aria-expanded={outlineOpen() ? "true" : "false"} onClick={toggleOutline}>
						<Icon name={outlineOpen() ? "chevron-down" : "chevron-right"} class="twisty" />
						<span class="explorer-section-title">Outline</span>
					</button>
					<div class="explorer-section-actions">
						<Menu
							floating
							label="Outline options"
							title="Outline options: filter, follow cursor, sort order"
							class="outline-more"
							items={() => [
								filterMenuItem(outlineFilterBox, () => !outlineOpen() && toggleOutline()),
								"separator",
								...outlineMenuItems(),
							]}
						>
							<Icon name="ellipsis" />
						</Menu>
						<Show when={outlineHasExpandable()}>
							<IconButton
								label={outlineAnyOpen() ? "Collapse all outline items" : "Expand all outline items"}
								title={outlineAnyOpen() ? "Collapse all" : "Expand all"}
								icon={outlineAnyOpen() ? "collapse-all" : "expand-all"}
								onClick={toggleOutlineCollapseAll}
							/>
						</Show>
					</div>
				</div>
				<Show when={outlineOpen()}>
					<div class="explorer-outline-body" tabindex={-1} style={{ height: `${outlineH()}px` }} onKeyDown={(e) => filterKey(e, outlineFilterBox)}>
						<FilterBox
							toggle={outlineFilterBox}
							label="Filter outline"
							placeholder="Filter outline…"
							value={outlineFilter()}
							style={{ margin: "4px 8px 4px", "flex-shrink": "0" }}
							onInput={setOutlineFilter}
							onKeyDown={(e) => e.key === "ArrowDown" && focusRowsBelow(e.currentTarget) && e.preventDefault()}
							onDismiss={(box) => focusRowsOrPanelFallback(box, ".explorer-outline-body", ["[data-rows]", ".explorer-outline-body"])}
						/>
						<SymbolOutline compact filter={outlineFilter()} label="Outline of the open file" />
					</div>
				</Show>
			</section>
		</div>
	);
}

/** Synchronously clears workspace-bound Explorer module state on full workspace switch/close (even while Explorer is unmounted). */
export function resetExplorerWorkspaceState() {
	workspaceEpoch++;
	cancelExplorerFocusSearch();
	recalledFor = undefined;
	lastWorkspaceKey = undefined;
	seenMultiRoots.clear();
	dragging = null;
	setScopedFolder(null);
	setClip(null);
	pick.none();
	setExpanded(new Set<string>());
	setDropInto(null);
	setFocused(null);
	outlineFilterBox.clear();
}

onWorkspaceFullReset(resetExplorerWorkspaceState);
