// The menu bar across the top of the window: File, Edit, Selection, View, Go,
// Run and Help. What each menu holds is data (src/shared/menuBar.ts); this
// draws it with cascading submenus, gives it the keyboard, and runs what is
// chosen.
//
// The keyboard, as a menu bar has it everywhere: F10 goes to the bar, Alt and
// a menu's first letter opens that menu, Left and Right go from menu to menu
// (and open/close cascading submenus), Up and Down through a menu, a letter to
// the next entry that starts with it, Enter runs, Escape backs out of a submenu
// or closes the menu and then leaves the bar. Leaving puts the keyboard back
// where it was.
//
// An entry that cannot run now is still an entry: the keyboard lands on it,
// and its tooltip and accessible status announce why it cannot.
//
// At the bar's far end are the window's parts as buttons: the side panel, the
// bottom panel and the right panel, each shown or hidden by a press, and a
// menu for the rest of the layout.
import { createMemo, createSignal, createUniqueId, For, onCleanup, onFlush, onSettled, Show, snapshot } from "solid-js";
import { clampMenuBarLeftOffset, placeSubmenu, type RectBox } from "../shared/contextMenu";
import { folderParts } from "../shared/docSections";
import { FIELD_COMMANDS, formatRecentFileItem, formatRecentFolderItem, isBarSubmenu, letterItem, MENU_BAR, menuForLetter, missing, MUTATING_EDITOR_ACTIONS, MUTATING_MENU_COMMANDS, PRIMARY_MUTATING_MENU_COMMANDS, stepMenu, WORKSPACE_MUTATING_MENU_COMMANDS, type BarEntry, type Has } from "../shared/menuBar";
import { baseName, joinPath } from "../shared/paths";
import { DOC_FOLDERS, isCatalog } from "../shared/projectDocs";
import { isWorkspaceFilePath } from "../shared/workspaceFile";
import { isEditorCommand } from "../shared/editorKeymap";
import { keymap, keysFor, onOpenMenu, runCommand } from "./commands";
import { debug, isDebuggableFile, isDebugLaunchPending, isDebugSessionActive, isRunnablePath } from "./debug/store";
import { Icon } from "./Icon";
import { crowdedOut, isPanelAvailable, isShown, movePanel, narrowHosted, narrowPanels, panelOn, PANELS, showPanel, sideOf } from "./panels/registry";
import { activeTerminalBridge } from "./panels/terminalBridge";
import { activeBlocksView } from "./blocks/blocksBridge";
import { activeEditor } from "./editor/EditorGroup";
import { baseEditorKeys, displayEditorKey, editorKeysOf } from "./editor/editorKeys";
import { editorKeyLeft } from "./keys";
import { activeLiveEditor, CARDS, hasTableFind, NOT_FROM_A_BOX, openReadFind, openTableFind, PAGE_BOXES, whyNotFromABox, worksFromAPageBox } from "./editor/liveBridge";
import { review } from "./editor/Review";
import { Menu, type MenuItem } from "./Menu";
import { setKeyboardLender, setMenuPopupOpen } from "./modal";
import { canGo } from "./navigation";
import { isPlanPath } from "./plan/model";
import { docs, isMarkdown, isTable } from "./project";
import { canExportDocx, pickActiveTicket, ticketAtHand } from "./projectDocs";
import { activeDoc, activePath, canonical, documents, focusEditor, hasClosedTabs, isInsideWorkspace, isPathReadOnly, isPrimaryReadOnly, markdownMode, notify, onWorkspaceFullReset, openFile, openFolder, openWorkspaceFile, planMode, readOnlyFolderForPath, recentFiles, recentFolders, refreshRecentFolders, relativeInWorkspace, setState, state, tableTextMode, workspaceFolders, workspaceResetEpoch } from "./state";

/** A file is in front, not the call graph or a review of changes. */
const inFront = () => state.centerView === "editors" && !review();

/** What the window has now, for the entries that need something before they can run. */
function has(): Has {
	const path = activePath();
	const group = state.groups[state.activeGroup];
	// A plan opens as its chart, a read-only document as its page, a script perhaps as blocks: none of them is editable text.
	const asText = (file: string) =>
		isPlanPath(file)
			? planMode(file, state.activeGroup) === "source"
			: isMarkdown(file)
				? markdownMode(file, state.activeGroup) !== "read"
				: isTable(file)
					? tableTextMode(file, state.activeGroup)
					: !(group?.mode === "blocks" && documents.get(file)?.model.getLanguageId() === "ssl");
	// A picture, or other bytes, has no text at all.
	return { folder: Boolean(state.workspace), file: Boolean(path), text: Boolean(path) && inFront() && !documents.get(path!)?.binary && asText(path!) };
}

type KeyService = { lookupKeybinding(id: string): { getLabel(): string | null } | undefined };

/** The keys the text editor has for one of its own commands, as it names them: they differ from system to system. */
function editorKeys(id: string): string {
	// One of the commands whose keys Settings lists: the key it has now, and none where the shell has taken it.
	if (isEditorCommand(id) && baseEditorKeys()) {
		const keys = editorKeysOf(id, { map: keymap(), chosen: state.settings.keys ?? {} });
		return keys.length ? displayEditorKey(keys[keys.length - 1]!) : "";
	}
	// The editor has no public way to ask. Without this the menu shows no keys, and still runs the command.
	const service = (activeEditor() as unknown as { _standaloneKeybindingService?: KeyService } | undefined)?._standaloneKeybindingService;
	try {
		return editorKeyLeft(service?.lookupKeybinding(id)?.getLabel(), keymap());
	} catch {
		return "";
	}
}

/** Commands that work cleanly in Markdown Read view and SSL Blocks mode without requiring raw text mode. */
const NON_TEXT_OK_COMMANDS = new Set([
	"rename-heading",
	"copy-code-citation",
	"copy-code-citation-excerpt",
	"quick-outline",
]);

function runEditor(id: string, shown: boolean) {
	// Call Graph canvas finder when Call Graph is in front.
	if (id === "actions.find" && state.centerView === "graph" && !review()) {
		void import("./graph/GraphView").then((m) => (m as { focusActiveGraphFinder?: () => boolean }).focusActiveGraphFinder?.());
		return;
	}
	// Plan canvas finder when a `.plan.json` is active in chart/text view (not raw source).
	if (id === "actions.find" && inFront() && isPlanPath(activePath()) && !shown) {
		void import("./plan/PlanView").then((m) => (m as { focusActivePlanFinder?: () => boolean }).focusActivePlanFinder?.());
		return;
	}
	// Guard all mutating editor actions on read-only files even if invoked directly (I-01).
	if (MUTATING_EDITOR_ACTIONS.has(id) && inFront() && isPathReadOnly(activePath())) {
		const path = activePath();
		const folder = readOnlyFolderForPath(path);
		notify(`“${folder?.name ?? baseName(path ?? "")}” is marked read-only. Unlock the folder to edit this file.`);
		return;
	}
	// TableView Find & Replace when a CSV/TSV grid is showing.
	if ((id === "actions.find" || id === "editor.action.startFindReplaceAction") && hasTableFind()) {
		openTableFind(id === "editor.action.startFindReplaceAction");
		return;
	}
	// Undo/redo, Find (Blocks/Markdown), and Quick Outline still work when raw text is hidden.
	if (!shown) {
		if (id === "actions.find" && (activeBlocksView()?.openFilter?.() || activeLiveEditor()?.runAction(id) || openReadFind())) return;
		if (id === "editor.action.quickOutline") {
			setState((s) => {
				s.quickPick = "outline";
			});
			return;
		}
		if (id === "undo" || id === "redo") {
			return void (id === "undo" ? activeDoc()?.model.undo() : activeDoc()?.model.redo());
		}
		return;
	}
	const live = activeLiveEditor();
	if (live) {
		live.runAction(id);
		return;
	}
	const editor = activeEditor();
	if (!editor) return;
	editor.focus();
	editor.trigger("menu", id, null);
}

const NON_TEXT_BOX =
	".cm-content, .inputarea, .ime-text-area, .native-edit-context, .xterm-helper-textarea, input[type=checkbox], input[type=radio], input[type=button], input[type=submit], input[type=reset], input[type=range], input[type=color], input[type=file]";
const MUTATING_BOX_COMMANDS = new Set<(typeof FIELD_COMMANDS)[string]>(["cut", "paste", "undo", "redo"]);

function boxCannotEdit(box: HTMLElement): string {
	if (box instanceof HTMLInputElement || box instanceof HTMLTextAreaElement) {
		if (box.disabled) return "This text box is disabled";
		if (box.readOnly) return "This text box is read-only";
	}
	return "";
}

/** A box that text is typed into, other than the code/markdown editors' or terminal's own hidden surface: a search, a filter, Find/Replace, inline inputs, or the agent's prompt. */
export function textBox(el: Element | null): HTMLElement | null {
	if (!(el instanceof HTMLElement)) return null;
	if (!el.matches("input, textarea, [contenteditable=''], [contenteditable=true]")) return null;
	if (el.matches(NON_TEXT_BOX)) return null;
	return el;
}

/** True when keyboard focus sits inside the Integrated Terminal surface (excluding real text inputs such as Terminal Find; I-2 Option A). */
export function isTerminalFocus(el: Element | null): boolean {
	if (!el || typeof el !== "object") return false;
	if (textBox(el)) return false;
	const matches = typeof (el as HTMLElement).matches === "function" && (el as HTMLElement).matches(".xterm-helper-textarea");
	const inside = typeof (el as HTMLElement).closest === "function" && Boolean((el as HTMLElement).closest(".term-panel, .term-xterm"));
	return matches || inside;
}

/** One of a text box's own six commands, run in the box. */
export async function runInBox(box: HTMLElement, name: (typeof FIELD_COMMANDS)[string]) {
	if (MUTATING_BOX_COMMANDS.has(name) && boxCannotEdit(box)) return;
	box.focus();
	// The page's own history has what was typed in a cell or a callout, as Ctrl+Z there knows.
	if ((name === "undo" || name === "redo") && box.matches(PAGE_BOXES)) return void activeLiveEditor()?.runAction(name);
	if (name !== "paste") return void document.execCommand(name);
	// A page may not paste by itself; it may read the clipboard where the web view allows, and type what it read.
	const text = await navigator.clipboard.readText().catch(() => null);
	// Refused: said, since a menu entry that does nothing looks broken. The key still pastes.
	if (text === null) return notify("This window was not allowed to read the clipboard. Paste with the keyboard.");
	box.focus();
	document.execCommand("insertText", false, text);
}

const PASTE = "editor.action.clipboardPasteAction";
const NO_PASTE = "This window cannot read the clipboard: paste with the keyboard";

type BarMenuLeaf = {
	kind: "item";
	label: string;
	detail?: string;
	title?: string;
	keys?: string;
	run: () => void;
	why?: string;
};

type BarMenuSub = {
	kind: "submenu";
	label: string;
	dynamic?: "open-recent";
	children: BarMenuEntry[];
};

const MAX_RECENT_SUBMENU_FOLDERS = 6;
const MAX_RECENT_SUBMENU_FILES = 6;

function buildOpenRecentEntries(now: Has): BarMenuEntry[] {
	const ws = snapshot(state).workspace;
	const root = ws?.root ?? null;
	const rootCanon = root ? canonical(root) : null;
	const wsFileCanon = ws?.workspaceFile ? canonical(ws.workspaceFile) : null;
	const folders = recentFolders();
	const files = root ? recentFiles() : [];
	const closedAvailable = hasClosedTabs();
	const out: BarMenuEntry[] = [
		{
			kind: "item",
			label: "Reopen Closed Editor",
			keys: keysFor("reopen-tab"),
			run: () => runCommand("reopen-tab"),
			why: !now.folder ? "Open a folder first" : !closedAvailable ? "No recently closed tabs" : "",
		},
		"separator",
	];
	const shownFolders = folders.slice(0, MAX_RECENT_SUBMENU_FOLDERS);
	const shownFiles = files.slice(0, MAX_RECENT_SUBMENU_FILES);
	if (shownFolders.length) {
		for (const folder of shownFolders) {
			const folderCanon = canonical(folder);
			const isWsFile = isWorkspaceFilePath(folder);
			const isCurrent = isWsFile
				? Boolean(wsFileCanon && folderCanon === wsFileCanon)
				: Boolean(!wsFileCanon && rootCanon && folderCanon === rootCanon && (ws?.folders?.length ?? 1) <= 1);
			const fmt = formatRecentFolderItem(folder);
			out.push({
				kind: "item",
				label: fmt.label,
				detail: isCurrent ? (fmt.hint ? `Open · ${fmt.hint}` : "Open") : fmt.hint || undefined,
				title: folder,
				run: () => {
					if (isCurrent) {
						setState((s) => {
							s.centerView = "editors";
						});
					} else if (isWsFile) {
						void openWorkspaceFile(folder);
					} else {
						void openFolder(folder);
					}
				},
			});
		}
	}
	if (shownFolders.length && shownFiles.length) out.push("separator");
	if (shownFiles.length) {
		for (const file of shownFiles) {
			const fmt = formatRecentFileItem(file, root);
			const relWs = ws ? relativeInWorkspace(file, ws) : "";
			const wsHint = relWs && relWs.includes("/") ? relWs.slice(0, relWs.lastIndexOf("/")) : fmt.hint;
			out.push({
				kind: "item",
				label: fmt.label,
				detail: wsHint || undefined,
				title: file,
				run: () => void openFile(file, { keep: true }),
			});
		}
	}
	if (!shownFolders.length && !shownFiles.length) {
		out.push({
			kind: "item",
			label: "No recently opened folders or files",
			run: () => {},
			why: "Open a folder or file to populate recent history",
		});
	}
	out.push(
		"separator",
		{
			kind: "item",
			label: "More…",
			keys: keysFor("open-recent"),
			run: () => runCommand("open-recent"),
			why: !folders.length && !files.length ? "No recently opened folders or files" : "",
		},
		"separator",
		{
			kind: "item",
			label: "Clear Recently Opened…",
			keys: keysFor("clear-recent"),
			run: () => runCommand("clear-recent"),
			why: !folders.length && !files.length && !closedAvailable ? "No recently opened items to clear" : "",
		},
	);
	return out;
}

type BarMenuEntry = "separator" | BarMenuLeaf | BarMenuSub;

type OpenBarSub = {
	entry: BarMenuSub;
	parentIdx: number;
	rect: RectBox;
	triggerEl: HTMLButtonElement;
	focusFirst: boolean;
};

/** Context-aware active-debug stepping shortcuts (ADR 0034 & ADR 0055), shown in the Run menu unless overridden. */
const ACTIVE_DEBUG_KEY_HINTS: Record<string, { key: string; label: string }> = {
	"debug-continue": { key: "f5", label: "F5" },
	"debug-stop": { key: "shift+f5", label: "Shift+F5" },
	"debug-step-over": { key: "f10", label: "F10" },
	"debug-step-into": { key: "f11", label: "F11" },
	"debug-step-out": { key: "shift+f11", label: "Shift+F11" },
};

function commandKeysLabel(id: string): string {
	const bound = keysFor(id);
	if (bound) return bound;
	const hint = ACTIVE_DEBUG_KEY_HINTS[id];
	if (!hint) return "";
	const overrides = snapshot(state).settings.keys ?? {};
	const overridden = Object.entries(overrides).some(([k, v]) => (Boolean(v) && k.trim().toLowerCase() === hint.key) || v === id);
	return overridden ? "" : hint.label;
}

export function debugCommandWhy(commandId: string, now: Has): string {
	if (!commandId.startsWith("debug-")) return "";
	const snap = snapshot(debug);
	const sess = snap.session;
	switch (commandId) {
		case "debug-run": {
			if (!now.folder) return "";
			if (isDebugLaunchPending()) return "Launch already in progress";
			const pinned = snap.pinnedTarget && isInsideWorkspace(snap.pinnedTarget) ? snap.pinnedTarget : null;
			const candidate = pinned || activePath();
			if (!candidate || !isRunnablePath(candidate) || !isDebuggableFile(candidate) || documents.get(canonical(candidate))?.binary) {
				return "Open or pin an SSL script, Data Source (.ds), or SQL file first";
			}
			return "";
		}
		case "debug-stop":
			return now.folder && !isDebugSessionActive() ? "No active debug session" : "";
		case "debug-continue":
		case "debug-step-over":
		case "debug-step-into":
		case "debug-step-out":
			return now.folder && sess.phase !== "paused" && sess.phase !== "replaying" ? "Pause or replay a debug session first" : "";
		case "debug-step-back":
			if (!now.folder) return "";
			if (sess.phase === "replaying") {
				return (sess.replayIndex ?? 0) <= 0 ? "Already at the first trace step" : "";
			}
			if (sess.phase === "paused" && sess.backend === "dap-stdio" && sess.capabilities?.supportsStepBack) {
				return "";
			}
			return "Available in Trace Replay or DAP adapters supporting Step Back";
		case "debug-pause":
			return now.folder && (sess.phase !== "running" || sess.backend !== "dap-stdio") ? "Available while a live DAP session is running" : "";
		case "debug-clear-breakpoints":
			return now.folder && snap.breakpoints.length === 0 ? "No breakpoints set" : "";
		case "debug-toggle-breakpoint":
		case "debug-conditional-breakpoint":
		case "debug-logpoint":
			return now.text && !isDebuggableFile(activePath()) ? "For SSL scripts, Data Sources (.ds), and SQL files" : "";
		default:
			return "";
	}
}

function workingDocsMenuReadOnlyWhy(commandId: string, now: Has): string {
	if (!now.folder) return "";
	const isPrimaryMutator = PRIMARY_MUTATING_MENU_COMMANDS.has(commandId);
	if (!isPrimaryMutator) return "";
	const root = state.workspace?.root;
	if (!root) return "";
	const docsDir = joinPath(root, ...folderParts(state.project?.docs ?? "docs"));
	const schemaDir = joinPath(root, ...folderParts(state.project?.schema ?? "schema"));
	const plansDir = joinPath(root, ...folderParts(state.project?.plans ?? "design"));
	const targetRo = (target?: string) => isPrimaryReadOnly() || Boolean(target && isPathReadOnly(target));
	const activeTicketDoc = () => {
		const key = ticketAtHand();
		if (!key) return undefined;
		return docs().find((d) => d.exists && d.group === "tickets" && !isCatalog(d) && d.ticket?.toLowerCase() === key.toLowerCase());
	};
	switch (commandId) {
		case "export-docx":
			return canExportDocx() ? "" : "Every open folder is read-only";
		case "new-ticket":
		case "import-tickets":
			return targetRo(joinPath(docsDir, DOC_FOLDERS.tickets)) ? "The tickets folder is read-only. Unlock it to make changes." : "";
		case "new-spec":
			return targetRo(joinPath(docsDir, DOC_FOLDERS.specs)) ? "The specs folder is read-only. Unlock it to make changes." : "";
		case "new-plan":
		case "import-mermaid-plan":
			return targetRo(plansDir) ? "The plans folder is read-only. Unlock it to make changes." : "";
		case "new-decision":
			return targetRo(joinPath(docsDir, DOC_FOLDERS.knowledge, "decisions")) ? "The decisions folder is read-only. Unlock it to make changes." : "";
		case "new-question":
			return targetRo(joinPath(docsDir, DOC_FOLDERS.knowledge, "questions")) ? "The questions folder is read-only. Unlock it to make changes." : "";
		case "new-table":
		case "generate-schema-doc":
			return targetRo(joinPath(schemaDir, "database")) ? "The schema database folder is read-only. Unlock it to make changes." : "";
		case "generate-er-diagram":
			return targetRo(schemaDir) ? "The schema folder is read-only. Unlock it to make changes." : "";
		case "add-selection-to-registry":
			return targetRo(joinPath(docsDir, DOC_FOLDERS.registries)) ? "The registries folder is read-only. Unlock it to make changes." : "";
		case "closeout-ticket": {
			const tDoc = activeTicketDoc();
			const target = tDoc ? tDoc.path : joinPath(docsDir, DOC_FOLDERS.tickets);
			return targetRo(target) ? "The active ticket or tickets folder is read-only. Unlock it to close out this ticket." : "";
		}
		case "generate-test-protocol": {
			const tDoc = activeTicketDoc();
			const runDir = tDoc?.ticketFolder ? joinPath(tDoc.ticketFolder, "test-runs") : joinPath(docsDir, "tests");
			return targetRo(runDir) ? "The test execution protocol folder is read-only. Unlock it to generate a test protocol." : "";
		}
		case "md-new-from-template":
			return targetRo(docsDir) ? "The docs folder is read-only. Unlock it to create a note from a template." : "";
		case "import-legacy-doc":
			return targetRo(docsDir) ? "The docs folder is read-only. Unlock it to import a document." : "";
		case "update-catalogs":
			return targetRo(docsDir) ? "The docs folder is read-only. Unlock it to update catalogs." : "";
		case "rename-tag":
			return targetRo(docsDir) ? "The docs folder is read-only. Unlock it to rename tags." : "";
		case "onboard-workspace":
			return targetRo(docsDir) || targetRo(joinPath(root, ".ssl-studio"))
				? "The docs or project settings folder is read-only. Unlock it to onboard the workspace."
				: "";
		default:
			return isPrimaryReadOnly() ? "The Primary folder is read-only. Unlock it to make changes." : "";
	}
}

/** Next non-separator entry in a menu panel (disabled items remain focusable so their reason is read aloud). */
function nextBarItem(entries: readonly BarMenuEntry[], from: number, by: 1 | -1): number {
	if (!entries.length) return -1;
	for (let step = 1; step <= entries.length; step++) {
		const at = (((from + by * step) % entries.length) + entries.length) % entries.length;
		if (entries[at] !== "separator") return at;
	}
	return from;
}

/** A menu's entries as they are now, with the keys they have. One that cannot run says why. `box` is the text box the keyboard was in, and `from` what had it, box or not. */
export function itemsOf(entries: readonly BarEntry[], box: HTMLElement | null, options?: { inTerminal?: boolean; from?: HTMLElement | null }): BarMenuEntry[] {
	const from = options?.from ?? box;
	// The keyboard on a drawn table itself, with cells marked or after a click beside them.
	const card = box ? null : from?.closest<HTMLElement>(CARDS);
	const now = has();
	const bytes = now.file && documents.get(activePath()!)?.binary ? "The open file is not text" : "";
	const build = (list: readonly BarEntry[]): BarMenuEntry[] =>
		list.map((entry): BarMenuEntry => {
			if (entry === "separator") return "separator";
			if (isBarSubmenu(entry)) {
				if (entry.dynamic === "open-recent") {
					return { kind: "submenu", label: entry.label, dynamic: "open-recent", children: buildOpenRecentEntries(now) };
				}
				return { kind: "submenu", label: entry.label, children: build(entry.entries) };
			}
			if ("command" in entry) {
				const lifted = NON_TEXT_OK_COMMANDS.has(entry.command) && now.file && inFront() && !bytes;
				const effective = lifted ? { ...now, text: true } : now;
				const way = ({ "go-back": -1, "go-forward": 1 } as Record<string, 1 | -1>)[entry.command];
				const nowhere = way && !canGo(way) ? (way < 0 ? "Nowhere to go back to yet" : "Nowhere to go forward to") : "";
				const allFolders = now.folder ? workspaceFolders() : [];
				const allFoldersReadOnly = allFolders.length > 0 && allFolders.every((f) => isPathReadOnly(f.path));
				const allRoCmd =
					WORKSPACE_MUTATING_MENU_COMMANDS.has(entry.command) && allFoldersReadOnly
						? "All workspace folders are read-only. Unlock a folder to make changes."
						: "";
				const readOnlyCmd =
					MUTATING_MENU_COMMANDS.has(entry.command) && now.file && (entry.needs === "file" || inFront()) && isPathReadOnly(activePath())
						? "This folder is read-only. Unlock it to edit this file."
						: "";
				const why = missing(entry, effective) || nowhere || allRoCmd || readOnlyCmd || workingDocsMenuReadOnlyWhy(entry.command, effective) || debugCommandWhy(entry.command, effective) || whyNotFromABox(entry.command, from);
				return { kind: "item", label: entry.label, keys: commandKeysLabel(entry.command), run: () => runCommand(entry.command), why };
			}
			// A web view that may not read the clipboard cannot paste from a menu; the key still does.
			const noPaste = entry.editor === PASTE && !navigator.clipboard?.readText ? NO_PASTE : "";
			const inBox = FIELD_COMMANDS[entry.editor];
			// With the keyboard in a text box, the box's own commands work on the box, and the code's are not for it.
			if (box && (inBox || !box.matches(PAGE_BOXES) || !worksFromAPageBox(entry.editor))) {
				if (!inBox) return { kind: "item", label: entry.label, keys: editorKeys(entry.editor), run: () => {}, why: "For the code: the keyboard is in a text box" };
				const readOnlyWhy = MUTATING_BOX_COMMANDS.has(inBox) ? boxCannotEdit(box) : "";
				return { kind: "item", label: entry.label, keys: editorKeys(entry.editor), run: () => void runInBox(box, inBox), why: readOnlyWhy || noPaste };
			}
			if (card && !worksFromAPageBox(entry.editor) && entry.editor !== "editor.action.selectAll" && !(card.dataset.hasRange === "true" && (entry.editor === "editor.action.clipboardCopyAction" || (entry.editor === "editor.action.clipboardCutAction" && !card.classList.contains("is-read")))))
				return { kind: "item", label: entry.label, keys: editorKeys(entry.editor), run: () => {}, why: NOT_FROM_A_BOX };
			// With the keyboard in the Integrated Terminal (ADR 0032, I-2 Option A), route Copy/Paste/Find/Select All
			// to the focused terminal and disable editor-only actions cleanly.
			if (options?.inTerminal) {
				const term = activeTerminalBridge();
				const hasTerm = Boolean(term?.hasActiveTerminal());
				if (entry.editor === "editor.action.clipboardCopyAction") {
					const why = !hasTerm ? "Open a terminal first" : !term?.activeTerminalHasSelection() ? "Select text in the terminal first" : "";
					return { kind: "item", label: entry.label, keys: term?.copyKeys() ?? "", run: () => void term?.copySelection(), why };
				}
				if (entry.editor === "editor.action.clipboardPasteAction") {
					const why = !hasTerm ? "Open a terminal first" : !term?.activeTerminalAlive() ? "Terminal has exited" : noPaste;
					return { kind: "item", label: entry.label, keys: term?.pasteKeys() ?? "", run: () => void term?.paste(), why };
				}
				if (entry.editor === "actions.find") {
					return { kind: "item", label: entry.label, keys: term?.findKeys() ?? "", run: () => term?.openFind(), why: hasTerm ? "" : "Open a terminal first" };
				}
				if (entry.editor === "editor.action.selectAll") {
					return { kind: "item", label: entry.label, keys: "", run: () => term?.selectAll(), why: hasTerm ? "" : "Open a terminal first" };
				}
				return { kind: "item", label: entry.label, keys: editorKeys(entry.editor), run: () => {}, why: "Not available in the terminal" };
			}
			// Undo and redo reach text that is not shown as text (blocks, a page), but not a file that is behind something else.
			// A picture, or other bytes, has no text to undo anything in.
			const graphFind = entry.editor === "actions.find" && state.centerView === "graph" && !review();
			const planFind = entry.editor === "actions.find" && now.file && inFront() && !bytes && isPlanPath(activePath()!);
			const readFind = entry.editor === "actions.find" && now.file && inFront() && !bytes && isMarkdown(activePath()!);
			const blocksFind = entry.editor === "actions.find" && now.file && inFront() && !bytes && Boolean(activeBlocksView()?.openFilter);
			const tableFind =
				(entry.editor === "actions.find" || entry.editor === "editor.action.startFindReplaceAction") &&
				now.file &&
				inFront() &&
				!bytes &&
				hasTableFind();
			const quickOutline = entry.editor === "editor.action.quickOutline" && now.file && inFront() && !bytes;
			const effective = graphFind
				? { ...now, file: true, text: true }
				: planFind || readFind || blocksFind || tableFind || quickOutline
					? { ...now, text: true }
					: now;
			const behind = graphFind ? "" : bytes || (!effective.text && now.file && !inFront() ? "The file is not in front" : "");
			const readOnlyEdit =
				MUTATING_EDITOR_ACTIONS.has(entry.editor) && now.file && inFront() && isPathReadOnly(activePath())
					? "This folder is read-only. Unlock it to edit this file."
					: "";
			return { kind: "item", label: entry.label, keys: editorKeys(entry.editor), run: () => runEditor(entry.editor, now.text), why: missing(entry, effective) || behind || readOnlyEdit || noPaste };
		});
	return build(entries);
}

/**
 * Whether the pointer itself moved. A web view also reports a move when the page changes under a pointer at rest
 * (a menu opens, the window is resized): that is not the user pointing at something, and must not take the menu
 * from the keyboard.
 */
let pointerAt = "";
let pointed = false;
/** Hears every move in the window before what is under the pointer does, and says whether it was a real one. */
function track(e: MouseEvent) {
	const at = `${e.screenX},${e.screenY}`;
	pointed = at !== pointerAt;
	pointerAt = at;
}

/**
 * The window's parts, at the bar's far end: a button each for the side panel, the bottom panel and the right panel,
 * pressed while its part is showing, and a menu for what is done less often. Each is a command too, with its key.
 */
function LayoutControls() {
	const folder = () => Boolean(state.workspace);
	const layout = () => state.settings.layout;
	// A side that is open but has no room in the window is not showing: its button brings it back.
	const left = () => folder() && layout().left && !crowdedOut("left") && !(narrowPanels() && narrowHosted());
	const right = () => (narrowPanels() ? folder() && Boolean(narrowHosted()) && layout().left && !crowdedOut("left") : folder() && layout().right && !crowdedOut("right"));
	const bottom = () => folder() && layout().bottom;
	const keys = (id: string) => (keysFor(id) ? ` (${keysFor(id)})` : "");
	const undocked = (side: "left" | "right") => folder() && !panelOn(side);
	const tip = (shown: boolean, what: string, id: string, side?: "left" | "right") =>
		!folder()
			? `The ${what}: open a folder first`
			: side && undocked(side)
				? `The ${what}: no panel is docked there. Right-click a panel's button to move it.`
				: side && crowdedOut(side) && (crowdedOut(side === "left" ? "right" : "left") || !layout()[side === "left" ? "right" : "left"])
					? // Open, in a window with no room for it even alone: a press cannot show it.
						`The ${what} is open, but the window has no room for it. Widen the window.`
					: `${shown ? "Hide" : "Show"} the ${what}${keys(id)}`;
	const items = (): MenuItem[] => {
		const none = "Open a folder first";
		const entry = (label: string, id: string, why = ""): MenuItem => ({ label, keys: keysFor(id) || undefined, run: () => runCommand(id), disabled: !folder() || Boolean(why), why: folder() ? why : none });
		const hostedRight = narrowPanels() ? narrowHosted() : null;
		const canMoveRightBack = right() && Boolean(hostedRight ? sideOf(hostedRight) === "right" : layout().right);
		return [
			entry(`${left() ? "Hide" : "Show"} the side panel`, "toggle-sidebar", panelOn("left") ? "" : "No panel is docked on the left"),
			entry(`${bottom() ? "Hide" : "Show"} the bottom panel`, "toggle-panel"),
			entry(`${right() ? "Hide" : "Show"} the right panel`, "toggle-right-panel", panelOn("right") ? "" : "No panel is docked on the right"),
			{ label: "Hide the menu bar", keys: keysFor("toggle-menu-bar") || undefined, run: () => runCommand("toggle-menu-bar") },
			"separator",
			entry("Move the side panel to the right", "move-panel", left() ? "" : "The side panel is not showing"),
			{
				label: "Move the right panel to the left",
				keys: keysFor("move-panel-back") || undefined,
				disabled: !folder() || !canMoveRightBack,
				why: folder() ? (canMoveRightBack ? "" : "The right panel is not showing") : none,
				run: () => {
					const hosted = narrowPanels() ? narrowHosted() : null;
					if (hosted && sideOf(hosted) === "right") movePanel(hosted);
					else runCommand("move-panel-back");
				},
			},
			"separator",
			entry("Reset the layout", "reset-layout"),
		];
	};
	const rightPanels = () => PANELS.filter((p) => sideOf(p.id) === "right" && isPanelAvailable(p.id));
	const activeRight = () => {
		const curId = narrowPanels() ? narrowHosted() : state.rightView;
		return rightPanels().find((p) => p.id === curId) ?? rightPanels()[0] ?? null;
	};
	const rightPanelItems = (): MenuItem[] => {
		if (!folder()) return [{ label: "Open a folder first", run: () => {}, disabled: true, why: "Open a folder first" }];
		const list = rightPanels();
		const panelEntries: MenuItem[] = list.length
			? list.map((p) => ({
					label: p.title.split(":")[0]!,
					keys: keysFor(p.id) || undefined,
					checked: isShown(p.id),
					run: () => showPanel(p.id),
				}))
			: [{ label: "No panels docked on the right", run: () => {}, disabled: true, why: "Right-click a panel icon to move it to the right" }];
		return [
			...panelEntries,
			"separator",
			{
				label: right() ? "Hide right panel" : "Show right panel",
				keys: keysFor("toggle-right-panel") || undefined,
				disabled: !panelOn("right"),
				why: "No panel is docked on the right",
				run: () => runCommand("toggle-right-panel"),
			},
		];
	};
	const rightSwitcherTitle = () => {
		if (!folder()) return "Right panels: open a folder first";
		const cur = activeRight();
		return cur ? `Right panels (${cur.title.split(":")[0]}): switch right-side panels` : "Right panels: switch right-side panels";
	};
	return (
		<div class="layout-controls" role="group" aria-label="Layout">
			<button
				title={tip(left(), "side panel", "toggle-sidebar", "left")}
				aria-label="Side panel"
				aria-pressed={left() ? "true" : "false"}
				disabled={!folder() || undocked("left")}
				onClick={() => runCommand("toggle-sidebar")}
			>
				<Icon name={left() ? "layout-sidebar-left" : "layout-sidebar-left-off"} />
			</button>
			<button
				title={tip(bottom(), "bottom panel", "toggle-panel")}
				aria-label="Bottom panel"
				aria-pressed={bottom() ? "true" : "false"}
				disabled={!folder()}
				onClick={() => runCommand("toggle-panel")}
			>
				<Icon name={bottom() ? "layout-panel" : "layout-panel-off"} />
			</button>
			<button
				title={tip(right(), "right panel", "toggle-right-panel", "right")}
				aria-label="Right panel"
				aria-pressed={right() ? "true" : "false"}
				disabled={!folder() || undocked("right")}
				onClick={() => runCommand("toggle-right-panel")}
			>
				<Icon name={right() ? "layout-sidebar-right" : "layout-sidebar-right-off"} />
			</button>
			<Menu label="Layout" title="Layout: what is shown, where the panels are, and back to how it started" class="layout-menu" items={items}>
				<Icon name="layout" />
			</Menu>
			<span class="layout-sep" aria-hidden="true" />
			<Menu label="Right panels" title={rightSwitcherTitle()} class={`layout-menu right-panel-menu${right() ? " active" : ""}`} items={rightPanelItems}>
				<Show when={activeRight()} fallback={<Icon name="layout-sidebar-right" />}>
					{(p) => <span class="codicon-glyph" aria-hidden="true">{p().icon}</span>}
				</Show>
				<Icon name="chevron-down" class="right-panel-caret" />
			</Menu>
		</div>
	);
}

export function MenuBar() {
	/** The menu that is open, by its place in the bar. */
	const [open, setOpen] = createSignal<number | null>(null);
	const menuBarToken = Symbol("menubar");
	const [items, setItems] = createSignal<BarMenuEntry[]>([]);
	/** Live entries for the dynamic `Open Recent` submenu so async refresh updates depth-1 without tearing down depth-0 triggers (D-04). */
	const [recentSubEntries, setRecentSubEntries] = createSignal<BarMenuEntry[]>([]);
	/** Open cascading submenu stack: index 0 is a child of root (depth 0), index 1 of depth 1, etc. */
	const [trail, setTrail] = createSignal<OpenBarSub[]>([]);
	/** The entry the keyboard is on, by panel depth and index, for the line that says why it cannot run. */
	const [focusedItem, setFocusedItem] = createSignal<{ depth: number; index: number }>({ depth: -1, index: -1 });
	/** The one name Tab stops on: the bar is one stop, and the arrow keys go along it. */
	const [stop, setStop] = createSignal(0);
	const whyId = createUniqueId();
	let bar!: HTMLDivElement;
	let list: HTMLDivElement | undefined;
	let openTimer: ReturnType<typeof setTimeout> | null = null;
	let closeTimer: ReturnType<typeof setTimeout> | null = null;
	let menuOpenSeq = 0;
	/** What had the keyboard before the bar took it. */
	let before: HTMLElement | null = null;
	/** The bar is moving the keyboard itself: what it hears of that is not the user leaving. */
	let moving = false;

	const clearOpenTimer = () => {
		if (openTimer) {
			clearTimeout(openTimer);
			openTimer = null;
		}
	};
	const clearCloseTimer = () => {
		if (closeTimer) {
			clearTimeout(closeTimer);
			closeTimer = null;
		}
	};
	const clearTimers = () => {
		clearOpenTimer();
		clearCloseTimer();
	};

	const names = () => (bar ? [...bar.querySelectorAll<HTMLElement>(".menubar-name")] : []);
	const panelEl = (depth: number): HTMLDivElement | undefined =>
		depth === 0 ? list : (bar?.querySelector<HTMLDivElement>(`[data-menubar-depth="${depth}"]`) ?? undefined);
	const childrenOf = (sub: BarMenuSub): BarMenuEntry[] => (sub.dynamic === "open-recent" ? recentSubEntries() : sub.children);
	const entriesAt = (depth: number): BarMenuEntry[] => {
		if (depth === 0) return items();
		const sub = trail()[depth - 1];
		return sub ? childrenOf(sub.entry) : [];
	};
	const rowsAt = (depth: number): HTMLElement[] => {
		const el = panelEl(depth);
		return el ? [...el.querySelectorAll<HTMLElement>(":scope > [data-item]")] : [];
	};
	const focusItemAt = (depth: number, index: number) => {
		if (index < 0) return;
		const row = rowsAt(depth)[index];
		if (!row) return;
		moving = true;
		row.focus({ preventScroll: true });
		setFocusedItem({ depth, index });
		moving = false;
	};
	const activeWhy = () => {
		if (open() === null) return "";
		const cur = focusedItem();
		if (cur.depth < 0) return "";
		const item = entriesAt(cur.depth)[cur.index];
		return item && item !== "separator" && item.kind === "item" ? (item.why ?? "") : "";
	};
	const outside = (e: MouseEvent) => {
		if (!bar.contains(e.target as Node)) shut("nowhere");
	};

	const placeSub = (el: HTMLDivElement, sub: OpenBarSub, subDepth: number, applyFocus: boolean) => {
		if (!el.isConnected) return;
		const vw = document.documentElement.clientWidth || window.innerWidth;
		const vh = document.documentElement.clientHeight || window.innerHeight;
		el.style.maxWidth = `${Math.max(160, vw - 16)}px`;
		const triggerRect = sub.triggerEl.isConnected ? sub.triggerEl.getBoundingClientRect() : sub.rect;
		const anchor: RectBox = { left: triggerRect.left, right: triggerRect.right, top: triggerRect.top, bottom: triggerRect.bottom };
		const box = el.getBoundingClientRect();
		const placed = placeSubmenu(
			anchor,
			{ width: Math.max(box.width, el.offsetWidth), height: Math.max(box.height, el.scrollHeight) },
			{ width: vw, height: vh },
			4,
			8,
			5,
		);
		el.style.left = `${placed.left}px`;
		el.style.top = `${placed.top}px`;
		el.style.maxHeight = `${placed.maxHeight}px`;
		el.style.zIndex = `${Math.min(64, 61 + subDepth)}`;
		if (applyFocus && sub.focusFirst) {
			const first = nextBarItem(childrenOf(sub.entry), -1, 1);
			if (first >= 0) focusItemAt(subDepth, first);
		}
	};

	const reposition = () => {
		const el = list;
		if (!el || !el.isConnected) return;
		el.style.left = "";
		el.style.maxWidth = "";
		const vw = document.documentElement.clientWidth || window.innerWidth;
		const margin = 8;
		el.style.maxWidth = `${Math.max(120, vw - margin * 2)}px`;
		const rect = el.getBoundingClientRect();
		const offset = clampMenuBarLeftOffset(rect.left, rect.width, vw, margin);
		if (offset !== 0) el.style.left = `${offset}px`;
		const activeTrail = trail();
		for (let i = 0; i < activeTrail.length; i++) {
			const subDepth = i + 1;
			const subEl = panelEl(subDepth);
			if (subEl && subEl.isConnected) placeSub(subEl, activeTrail[i]!, subDepth, false);
		}
	};

	const openSubAt = (depth: number, parentIdx: number, entry: BarMenuSub, triggerEl: HTMLButtonElement, focusFirst: boolean) => {
		clearTimers();
		const existing = trail()[depth];
		if (existing && existing.parentIdx === parentIdx) {
			if (focusFirst) {
				const first = nextBarItem(childrenOf(entry), -1, 1);
				if (first >= 0) focusItemAt(depth + 1, first);
			}
			return;
		}
		const r = triggerEl.getBoundingClientRect();
		const rect: RectBox = { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
		setTrail((prev) => [...prev.slice(0, depth), { entry, parentIdx, rect, triggerEl, focusFirst }]);
	};

	const closeSubFrom = (depth: number, refocusTrigger = false) => {
		clearTimers();
		const closing = trail()[depth];
		if (trail().length <= depth && !refocusTrigger) return;
		const activePanel = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-menubar-depth]");
		const activeDepth = activePanel ? Number(activePanel.dataset.menubarDepth) : -1;
		const shouldRefocus = refocusTrigger || activeDepth > depth;
		moving = true;
		setTrail((prev) => (prev.length > depth ? prev.slice(0, depth) : prev));
		if (shouldRefocus && closing?.triggerEl.isConnected) {
			closing.triggerEl.focus({ preventScroll: true });
			setFocusedItem({ depth, index: closing.parentIdx });
		}
		moving = false;
	};

	const scheduleOpenSub = (depth: number, parentIdx: number, entry: BarMenuSub, triggerEl: HTMLButtonElement) => {
		clearCloseTimer();
		const current = trail()[depth];
		if (current && current.parentIdx === parentIdx) return;
		clearOpenTimer();
		const delay = current ? 55 : 95;
		openTimer = setTimeout(() => {
			openTimer = null;
			if (open() !== null && triggerEl.isConnected) openSubAt(depth, parentIdx, entry, triggerEl, false);
		}, delay);
	};

	const scheduleCloseSub = (depth: number) => {
		clearOpenTimer();
		if (trail().length <= depth) return;
		clearCloseTimer();
		closeTimer = setTimeout(() => {
			closeTimer = null;
			closeSubFrom(depth, false);
		}, 160);
	};

	/** Opens a menu. From the keyboard the first entry has the keyboard; from the mouse the menu's name keeps it. */
	const show = (index: number, keyboard: boolean) => {
		clearTimers();
		const mySeq = ++menuOpenSeq;
		// What has the keyboard now, when it is not the bar already: a text box there has the Edit menu to itself.
		const from = bar?.contains(document.activeElement) ? before : (document.activeElement as HTMLElement | null);
		const menuDef = MENU_BAR[index]!;
		const box = textBox(from);
		const loaded = itemsOf(menuDef.entries, box, { inTerminal: !box && isTerminalFocus(from), from });
		const recentSub = loaded.find((it): it is BarMenuSub => it !== "separator" && it.kind === "submenu" && it.dynamic === "open-recent");
		const prevFoldersKey = recentFolders().join("\0");
		moving = true;
		setTrail([]);
		setItems(loaded);
		if (recentSub) setRecentSubEntries(recentSub.children);
		setFocusedItem({ depth: -1, index: -1 });
		setOpen(index);
		setMenuPopupOpen(menuBarToken, true);
		setStop(index);
		document.addEventListener("mousedown", outside, true);
		window.addEventListener("resize", reposition);
		names()[index]?.focus();
		moving = false;
		if (keyboard) onFlush(() => focusItemAt(0, nextBarItem(loaded, -1, 1)));
		if (recentSub) {
			const startEpoch = workspaceResetEpoch();
			void refreshRecentFolders()
				.then((fresh) => {
					if (mySeq !== menuOpenSeq || open() !== index || workspaceResetEpoch() !== startEpoch) return;
					if (fresh.join("\0") === prevFoldersKey) return;
					const refreshedChildren = buildOpenRecentEntries(has());
					const wasFocusedInRecent = Boolean(
						(document.activeElement as HTMLElement | null)?.closest('[data-menubar-depth="1"]') &&
							trail()[0]?.entry.dynamic === "open-recent",
					);
					// Only update the reactive depth-1 submenu signal so depth-0 items & trail[0].triggerEl stay mounted (D-04).
					moving = true;
					setRecentSubEntries(refreshedChildren);
					onFlush(() => {
						if (mySeq === menuOpenSeq && open() === index && workspaceResetEpoch() === startEpoch) {
							if (wasFocusedInRecent) focusItemAt(1, nextBarItem(refreshedChildren, -1, 1));
							const subEl = panelEl(1);
							const sub = trail()[0];
							if (subEl && subEl.isConnected && sub?.entry.dynamic === "open-recent") placeSub(subEl, sub, 1, false);
						}
						moving = false;
					});
				})
				.catch(() => {});
		}
	};
	/** The keyboard goes back to what had it; to the editor when that is gone. */
	const leave = () => {
		const to = before;
		before = null;
		if (to?.isConnected && to !== document.body) to.focus();
		else focusEditor();
	};
	const shut = (to: "before" | "name" | "nowhere") => {
		clearTimers();
		menuOpenSeq++;
		const at = open();
		// Taking the menu away takes the entry that had the keyboard with it: that is not the keyboard leaving the bar.
		moving = true;
		setTrail([]);
		setFocusedItem({ depth: -1, index: -1 });
		setOpen(null);
		setMenuPopupOpen(menuBarToken, false);
		list = undefined;
		document.removeEventListener("mousedown", outside, true);
		window.removeEventListener("resize", reposition);
		if (to === "name" && at !== null) names()[at]?.focus();
		moving = false;
		if (to === "before") leave();
		else if (to === "nowhere") before = null;
	};
	onCleanup(() => {
		setMenuPopupOpen(menuBarToken, false);
	});
	onCleanup(
		onWorkspaceFullReset(() => {
			if (open() !== null) shut("nowhere");
			else menuOpenSeq++;
		}),
	);
	onSettled(() => {
		onOpenMenu((index) => {
			if (index !== undefined) show(index, true);
			// The key that goes to the bar also comes back from it, as F10 and Alt do in Windows' own programs.
			else if (open() !== null) shut("before");
			else if (bar?.contains(document.activeElement)) leave();
			else names()[stop()]?.focus();
		});
		setKeyboardLender((has) => (bar?.contains(has) ? before : has));
		window.addEventListener("mousemove", track, true);
		return () => {
			clearTimers();
			onOpenMenu(null);
			setKeyboardLender((has) => has);
			document.removeEventListener("mousedown", outside, true);
			window.removeEventListener("resize", reposition);
			window.removeEventListener("mousemove", track, true);
		};
	});

	/** A menu that would run past the window's edge is moved back inside it (clamped >= 8px on both edges). */
	const place = (el: HTMLDivElement) => {
		list = el;
		queueMicrotask(reposition);
	};
	const pick = (item: BarMenuLeaf) => {
		// One that cannot run stays where it is, saying why.
		if (item.why) return;
		shut("before");
		item.run();
	};

	const onKey = (e: KeyboardEvent) => {
		if (e.ctrlKey || e.metaKey || e.altKey) return;
		const at = open();
		const activeEl = document.activeElement as HTMLElement | null;
		const activePanel = activeEl?.closest<HTMLElement>("[data-menubar-depth]");
		const depth = at !== null && activePanel ? Number(activePanel.dataset.menubarDepth) : -1;
		const panelEntries = depth >= 0 ? entriesAt(depth) : items();
		const on = depth >= 0 && activeEl ? rowsAt(depth).indexOf(activeEl) : -1;
		const menu = at ?? names().indexOf(activeEl as HTMLElement);
		if (menu < 0) return;

		const beside = (by: 1 | -1) => {
			const to = stepMenu(menu, by);
			if (at !== null) return show(to, true);
			setStop(to);
			names()[to]?.focus();
		};
		const moveInPanel = (targetDepth: number, index: number) => {
			if (index < 0) return;
			focusItemAt(targetDepth, index);
			const openChild = trail()[targetDepth];
			if (openChild && openChild.parentIdx !== index) closeSubFrom(targetDepth, false);
		};

		if (e.key === "ArrowRight") {
			if (at !== null && depth >= 0 && on >= 0) {
				const curEntry = panelEntries[on];
				if (curEntry && curEntry !== "separator" && curEntry.kind === "submenu") {
					openSubAt(depth, on, curEntry, activeEl as HTMLButtonElement, true);
				} else {
					beside(1);
				}
			} else {
				beside(1);
			}
		} else if (e.key === "ArrowLeft") {
			if (at !== null && depth > 0) closeSubFrom(depth - 1, true);
			else beside(-1);
		} else if (e.key === "ArrowDown") {
			if (at === null) show(menu, true);
			else if (depth < 0) moveInPanel(0, nextBarItem(items(), -1, 1));
			else moveInPanel(depth, nextBarItem(panelEntries, on, 1));
		} else if (e.key === "ArrowUp") {
			if (at === null) {
				show(menu, false);
				onFlush(() => focusItemAt(0, nextBarItem(items(), items().length, -1)));
			} else if (depth < 0) {
				moveInPanel(0, nextBarItem(items(), items().length, -1));
			} else {
				moveInPanel(depth, nextBarItem(panelEntries, on < 0 ? panelEntries.length : on, -1));
			}
		} else if (e.key === "Home" && at !== null) {
			const targetDepth = depth >= 0 ? depth : 0;
			moveInPanel(targetDepth, nextBarItem(entriesAt(targetDepth), -1, 1));
		} else if (e.key === "End" && at !== null) {
			const targetDepth = depth >= 0 ? depth : 0;
			const targetEntries = entriesAt(targetDepth);
			moveInPanel(targetDepth, nextBarItem(targetEntries, targetEntries.length, -1));
		} else if (e.key === "Escape") {
			if (at === null) leave();
			else if (depth > 0) closeSubFrom(depth - 1, true);
			else shut("name");
		} else if (e.key === "Tab" && at !== null) {
			shut("before");
		} else if (e.key.length === 1 && e.key !== " " && at !== null) {
			const targetDepth = depth >= 0 ? depth : 0;
			const targetEntries = entriesAt(targetDepth);
			const found = letterItem(
				targetEntries.map((item) => (item === "separator" ? null : item.label)),
				e.key,
				depth >= 0 ? on : -1,
			);
			if (found >= 0) moveInPanel(targetDepth, found);
		} else if (e.key.length === 1 && at === null && menuForLetter(e.key) >= 0) {
			// Alt, let go, then F: the File menu, by the letter Alt+F has.
			show(menuForLetter(e.key), true);
		} else return;
		e.preventDefault();
		e.stopPropagation();
	};

	const MenuPanelEntries = (props: { entries: BarMenuEntry[]; depth: number }) => (
		<>
			<For each={props.entries}>
				{(item, at) => {
					if (item === "separator") return <div class="menu-sep" role="separator" data-item />;
					if (item.kind === "submenu") {
						const isSubOpen = () => trail()[props.depth]?.parentIdx === at();
						return (
							<button
								type="button"
								class={["menu-item menu-sub-trigger", { "sub-open": isSubOpen() }]}
								role="menuitem"
								aria-haspopup="menu"
								aria-expanded={isSubOpen() ? "true" : "false"}
								data-item
								tabindex={-1}
								onFocus={() => setFocusedItem({ depth: props.depth, index: at() })}
								onMouseMove={(e) => {
									if (!pointed) return;
									if (document.activeElement !== e.currentTarget) e.currentTarget.focus({ preventScroll: true });
									scheduleOpenSub(props.depth, at(), item, e.currentTarget);
								}}
								onClick={(e) => {
									e.stopPropagation();
									openSubAt(props.depth, at(), item, e.currentTarget, e.detail === 0);
								}}
							>
								<span class="menu-label">{item.label}</span>
								<Icon name="chevron-right" class="menu-sub-arrow" />
							</button>
						);
					}
					return (
						<button
							type="button"
							class="menu-item"
							role="menuitem"
							data-item
							tabindex={-1}
							// Not the button's own "disabled": the keyboard must be able to land on it to hear why.
							aria-disabled={item.why ? "true" : undefined}
							aria-describedby={item.why ? whyId : undefined}
							title={item.why || item.title || undefined}
							onFocus={() => setFocusedItem({ depth: props.depth, index: at() })}
							// The pointer and the arrow keys move the same mark: there is one entry at hand, not two.
							onMouseMove={(e) => {
								if (!pointed) return;
								if (document.activeElement !== e.currentTarget) e.currentTarget.focus({ preventScroll: true });
								scheduleCloseSub(props.depth);
							}}
							onClick={() => pick(item)}
						>
							<span class="menu-label">{item.label}</span>
							<Show when={item.detail}>
								<span class="menu-detail">{item.detail}</span>
							</Show>
							<Show when={item.keys}>
								<span class="menu-keys">{item.keys}</span>
							</Show>
						</button>
					);
				}}
			</For>
		</>
	);

	const hasAnyTickets = createMemo(() => docs().some((d) => d.exists && d.group === "tickets" && Boolean(d.ticket)));
	const focusedTicket = createMemo(() => state.settings.activeTicket?.trim() || "");

	return (
		<div class="menubar">
			<Show when={state.workspace}>
				{(ws) => (
					<button
						class={["menubar-home", { active: state.centerView === "welcome" }]}
						aria-label="Projects: switch workspace or view recent folders"
						aria-pressed={state.centerView === "welcome" ? "true" : "false"}
						title={state.centerView === "welcome" ? `Return to ${ws().name}` : "Projects: switch folder or open a recent workspace"}
						onClick={() =>
							setState((s) => {
								s.centerView = s.centerView === "welcome" ? "editors" : "welcome";
							})
						}
					>
						<Icon name="home" />
					</button>
				)}
			</Show>
			<div
				class="menubar-menus"
				role="menubar"
				aria-label="Menus"
				ref={(el) => void (bar = el)}
				onKeyDown={onKey}
				onFocusIn={(e) => {
					const from = e.relatedTarget as HTMLElement | null;
					if (from && !bar.contains(from)) before = from;
				}}
				onFocusOut={(e) => {
					if (moving || bar.contains(e.relatedTarget as Node | null)) return;
					// The keyboard went somewhere else: an open menu does not stay behind.
					if (open() !== null) shut("nowhere");
					else before = null;
				}}
			>
				<For each={MENU_BAR}>
					{(menu, index) => (
						<span class="menu">
							<button
								class={["menubar-name", { open: open() === index() }]}
								role="menuitem"
								aria-haspopup="menu"
								aria-expanded={open() === index() ? "true" : "false"}
								title={`${menu.name} (Alt+${menu.letter.toUpperCase()})`}
								tabindex={stop() === index() ? 0 : -1}
								// A press does not move the keyboard by itself in every web view: the click does it, and says how it came.
								onMouseDown={(e) => e.preventDefault()}
								onClick={(e) => {
									if (open() === index()) return shut("before");
									// Enter and Space arrive as a click that no pointer made.
									show(index(), e.detail === 0);
								}}
								onMouseMove={() => pointed && open() !== null && open() !== index() && show(index(), false)}
							>
								{menu.name}
							</button>
							<Show when={open() === index()}>
								{/* A press on the menu's own ground leaves the keyboard where it is and the menu open. */}
								<div
									class="menu-pop"
									role="menu"
									aria-label={menu.name}
									data-menubar-depth="0"
									ref={place}
									onMouseDown={(e) => e.preventDefault()}
									onMouseEnter={() => clearCloseTimer()}
									onScroll={() => {
										if (trail().length > 0) closeSubFrom(0, false);
									}}
								>
									<MenuPanelEntries entries={items()} depth={0} />
								</div>
							</Show>
						</span>
					)}
				</For>
				<For each={trail()}>
					{(sub, levelIdx) => {
						const subDepth = () => levelIdx() + 1;
						return (
							<div
								class="menu-pop menubar-submenu"
								role="menu"
								aria-label={sub.entry.label}
								data-menubar-depth={String(subDepth())}
								ref={(el) => {
									const d = subDepth();
									queueMicrotask(() => placeSub(el, sub, d, true));
								}}
								style={{ left: `${sub.rect.right - 4}px`, top: `${sub.rect.top - 5}px` }}
								onMouseDown={(e) => e.preventDefault()}
								onMouseEnter={() => clearTimers()}
								onScroll={() => {
									if (trail().length > subDepth()) closeSubFrom(subDepth(), false);
								}}
							>
								<MenuPanelEntries entries={childrenOf(sub.entry)} depth={subDepth()} />
							</div>
						);
					}}
				</For>
				{/* Screen-reader announcement for disabled menu items (visual hint stays in native tooltip). */}
				<div class="visually-hidden" id={whyId} role="status">
					{activeWhy()}
				</div>
			</div>
			<span class="spacer" />
			<Show when={state.workspace}>
				{(ws) => (
					<div class="title-center">
						<div class="title-nav" role="group" aria-label="Navigation">
							<button
								type="button"
								class="title-nav-btn"
								disabled={!canGo(-1)}
								title={`Go Back${keysFor("go-back") ? ` (${keysFor("go-back")})` : ""}`}
								aria-label={`Go Back${keysFor("go-back") ? ` (${keysFor("go-back")})` : ""}`}
								onClick={() => runCommand("go-back")}
							>
								<Icon name="arrow-left" />
							</button>
							<button
								type="button"
								class="title-nav-btn"
								disabled={!canGo(1)}
								title={`Go Forward${keysFor("go-forward") ? ` (${keysFor("go-forward")})` : ""}`}
								aria-label={`Go Forward${keysFor("go-forward") ? ` (${keysFor("go-forward")})` : ""}`}
								onClick={() => runCommand("go-forward")}
							>
								<Icon name="arrow-right" />
							</button>
						</div>
						<div class={["cmd-center", { "has-ticket": Boolean(focusedTicket()) }]} role="group" aria-label="Command Center">
							<button
								type="button"
								class="cmd-center-search"
								title={`Search files by name…${keysFor("quick-open") ? ` (${keysFor("quick-open")})` : ""}`}
								aria-label={`Go to file in ${ws().name}${keysFor("quick-open") ? ` (${keysFor("quick-open")})` : ""}`}
								onClick={() => runCommand("quick-open")}
							>
								<Icon name="search" class="cmd-center-icon" />
								<span class="cmd-center-name">{ws().name}</span>
							</button>
							{/* A branch without the tickets does not take the pin away: what is active can be seen, and cleared. */}
							<Show when={hasAnyTickets() || focusedTicket()}>
								<button
									type="button"
									class={["title-ticket", { active: Boolean(focusedTicket()) }]}
									title={
										focusedTicket()
											? `Active working ticket: ${focusedTicket()} (coordinates Docs, Agent, Git, Search & Graph). Click to switch or clear.`
											: "Pin active working ticket (coordinates Docs, Agent, Git, Search & Graph)"
									}
									aria-label={focusedTicket() ? `Active working ticket: ${focusedTicket()}. Switch or clear.` : "Pin active working ticket."}
									onClick={() => void pickActiveTicket()}
								>
									<Icon name={focusedTicket() ? "pinned" : "pin"} />
									<Show when={focusedTicket()}>
										<span class="title-ticket-label">{focusedTicket()}</span>
									</Show>
								</button>
							</Show>
						</div>
					</div>
				)}
			</Show>
			<span class="spacer" />
			<LayoutControls />
		</div>
	);
}
