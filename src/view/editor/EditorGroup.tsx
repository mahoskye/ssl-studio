// One editor group: a tab strip over one Monaco editor that shows the
// group's active document. Two groups side by side make a split.
import { shownPath } from "../../shared/osWords";
import { DEFAULT_CODE_FONT, resolveFontStack } from "../../shared/fonts";
import { canFormatNonSsl, fixedSqlDialectFor, SQL_DIALECTS, sqlDialectInfo } from "../../shared/format";
import { createMiddleCloseTracker } from "../../shared/middleClickGuard";
import { bringFindBarBack } from "./findBar";
import { continueLists } from "./markdownKeys";
import { listsWhileTyping } from "./markdownLinks";
import { bringInto, stillAt, type Page } from "./bringInto";
import { noPlaceForPicture, onlyPictures } from "./pastedPicture";
import { saveImageAttachment } from "./imageResolve";
import { emitSplitScrollSync, liveEditorAt, placeInSource, saveMarkdownSyncAnchor, takeMarkdownSyncAnchor, type Place } from "./liveBridge";
import { keyboardToReader, MarkdownLiveEditor } from "./MarkdownLiveEditor";
import { Icon } from "../Icon";
import { RegionBoundary } from "../RegionBoundary";
import { tabShown } from "../recentTabs";
import { createEffect, createMemo, createRoot, createSignal, flush, For, getOwner, onCleanup, onSettled, runWithOwner, Show, snapshot, untrack } from "solid-js";
import { createAsyncQuery } from "../asyncQuery";
import { monaco } from "./monaco";
import { activePath, applySqlDialectForPath, canonical, closeAllTabs, closeOtherTabs, closeTab, closeTabsToRight, displayName, documents, editorMode, focusRequest, folderForPath, frontTab, isInsideWorkspace, isMultiRootWorkspace, isPathReadOnly, isPrimaryReadOnly, isUntitled, keepTab, liveSettingsForPath, lspStarts, markdownMode, moveTab, newUntitled, mention, notify, onWorkspaceFullReset, openFile, openToSide, planMode, readOnlyFolderForPath, relativeInWorkspace, rememberedPlace, rememberPlace, resolveLiveSettingsForPath, revealSignal, revert, save, saveAll, setFolderReadOnly, setEditorMode, setMarkdownMode, setPlanMode, setState, setTableTextMode, split, state, tableTextMode, takePlaceInHalf, takeReveal, togglePin, openedForALook, workspaceResetEpoch } from "../state";
import { choose } from "../dialogs";
import { docAuditData } from "../docAudit";
import { requestHealthScope } from "../panels/healthModel";
import { showPanel } from "../panels/registry";
import { landsBefore } from "../../shared/tabOrder";
import { othersOf, rightOf } from "../../shared/tabOrder";
import { submenuOrInline } from "../../shared/contextMenu";
import { chooseFromMenu, type RowMenuEntry } from "../panels/RowMenu";
import type { Point } from "../panels/Rows";
import { symbols } from "../panels/Objects";
import { flatRegions, regionColor, symbolPath } from "./regions";
import { BlocksView } from "../blocks/BlocksView";
import { focusBlocks } from "../blocks/blocksBridge";
import { isPlanPath } from "../plan/model";
import { PlanView } from "../plan/PlanView";
import { baseName, dirName, joinPath, relativePath, relativeTo } from "../../shared/paths";
import { folderParts } from "../../shared/docSections";
import { linkWritten } from "../../shared/docLinks";
import { DRAG_TYPE, dragEffect, dropEffectFor, droppedFileNote, droppedInComment, droppedNoteLanguage, effectAllowedFor, extractCommentSpans } from "../../shared/editorDocHelpers";
import { sslCommentSpans } from "./textmate";
import { tabsDrawn, useFrontTabInSight } from "./CenterTabStrip";
import { tabLabels, tabSaid } from "./tabs";
import { pageOfSource, scrollToSource, withInSight } from "./topOfPage";
import { Menu, type MenuItem } from "../Menu";
import { shellKeysLabel } from "../keys";
import { linksTo } from "../linksTo";
import { docs, isMarkdown, isTable, wrapsLines } from "../project";
import { DOC_FOLDERS, isCatalog, registryTitle, toneOf } from "../../shared/projectDocs";
import { docsGoverningFile, ticketForFile } from "../../shared/workContext";
import { TableView } from "./TableView";
import { FileView } from "./FileView";
import { useDebugMarks } from "./debugMarks";
import { useConflictMarks } from "./conflictMarks";
import { useGitMarks } from "./gitMarks";
import { installCommentCommands } from "./sslComments";
import { installMenuOnHints } from "./hintMenu";
import { focusRenameBoxWhenDrawn } from "./renameBox";
import { installFormatterIndent, installPasteAndIndent } from "./sslIndent";
import { installUndoStops } from "./undoStops";
import { observeMarkerHoverSeverity } from "./hoverSeverity";
import { Start } from "../Start";
import { shouldPreserveExternalFocusOnMount } from "../shellEffects";
import { FileMark } from "../FileMark";
import { getPath, SERVER_DEFAULTS } from "../../shared/styleProfile";
import { RULER_MARGIN, rulerColumns } from "../../shared/houseStyle";
import { noteCursor } from "../navigation";
import { forgetPlaces, placesByTab, whileShown } from "./places";
import type { FilePlace } from "./sessionTabs";

/** Under a view that failed (RegionBoundary): what still works, since the tab strip above it does. */
const VIEW_FAILED_HINT = "The file is still open: another view of it, or closing its tab, works as before.";

/**
 * Where the cursor and the scroll were in each file a group showed. By the group's place in the row, since the groups are
 * made again each time a review or a comparison closes, and are the same groups to the user.
 */
const codePlaces = placesByTab<monaco.editor.ICodeEditorViewState | null>();
/** Most recently active Markdown tab path (used by code-citation commands to compute relative paths cleanly). */
const [lastMarkdownPath, setLastMarkdownPath] = createSignal<string | null>(null);
export const lastActiveMarkdownPath = () => lastMarkdownPath();

/** Lets go of where one was: in all files (another folder), in one tab of one group, or in a file that was closed. */
export function clearEditorViewStates(path?: string, groupIndex?: number) {
	forgetPlaces(path || undefined, groupIndex);
	if (!path) {
		setLastMarkdownPath(null);
		return;
	}
	if (groupIndex !== undefined) return;
	const lastMd = lastMarkdownPath();
	if (lastMd && canonical(path) === canonical(lastMd)) {
		setLastMarkdownPath(null);
	}
}

/** The editor width, in pixels, from which the minimap is shown: under it, code at the line length would run beneath the map. */
const MINIMAP_FROM = 640;
export const editors: monaco.editor.IStandaloneCodeEditor[] = [];
/** Counts each time an editor is put in `editors` or taken out, for what follows the editor in front. */
export const [editorsFiled, setEditorsFiled] = createSignal(0);

/** Resolves the editor group index owning `source` (including embedded widgets like Peek views inside a group editor). */
export function editorGroupOf(source: monaco.editor.ICodeEditor | null | undefined): number | undefined {
	if (!source) return undefined;
	const direct = editors.findIndex((ed) => ed === source);
	if (direct >= 0) return direct;
	const dom = typeof source.getDomNode === "function" ? source.getDomNode() : null;
	if (dom) {
		const hostIndex = editors.findIndex((ed) => Boolean(ed?.getDomNode()?.contains(dom)));
		if (hostIndex >= 0) return hostIndex;
	}
	return undefined;
}

/** Builds the governing-documents `<Menu>` entries for a code file, enforcing Primary and nested RO subfolder guards (`C3-7`). */
export function buildGoverningMenuItems(
	list: readonly { label: string; kind: string; reason: string; path: string; line?: number }[],
	citeOpts: { ticket?: string; codePath?: string; codeLine?: number; allowEmptySelection: true },
): MenuItem[] {
	const items: MenuItem[] = list.map((g) => ({
		label: `${g.label} (${g.kind} · ${g.reason})`,
		run: () => void openFile(g.path, g.line ? { reveal: { line: g.line } } : {}),
	}));
	if (items.length) items.push("separator");
	const root = state.workspace?.root;
	const docsDir = root ? joinPath(root, ...folderParts(state.project?.docs ?? "docs")) : "";
	const decisionsRo = isPrimaryReadOnly() || Boolean(docsDir && isPathReadOnly(joinPath(docsDir, DOC_FOLDERS.knowledge, "decisions")));
	const questionsRo = isPrimaryReadOnly() || Boolean(docsDir && isPathReadOnly(joinPath(docsDir, DOC_FOLDERS.knowledge, "questions")));
	items.push(
		{
			label: "New decision about this code…",
			disabled: decisionsRo,
			why: decisionsRo ? "The decisions folder is read-only. Unlock it to add a decision." : undefined,
			run: () => void import("../projectDocs").then((m) => m.newKnowledge("decisions", citeOpts)),
		},
		{
			label: "New question about this code…",
			disabled: questionsRo,
			why: questionsRo ? "The questions folder is read-only. Unlock it to add a question." : undefined,
			run: () => void import("../projectDocs").then((m) => m.newKnowledge("questions", citeOpts)),
		},
	);
	return items;
}

/** Dynamic tooltip & shortcut labels for EditorGroup chrome respecting user keymap overrides and platform (`C3-13`). */
export function editorGroupShortcutTooltips(overrides = state.settings.keys) {
	const close = shellKeysLabel("close", overrides);
	const mdMode = shellKeysLabel("toggle-markdown-mode", overrides);
	const format = shellKeysLabel("format", overrides);
	return {
		closeKeys: close || undefined,
		closeTitle: close ? `Close (${close})` : "Close",
		liveTitle: mdMode ? `Live Preview while editing (${mdMode} toggles Live and Read)` : "Live Preview while editing",
		readTitle: mdMode ? `Finished reading view (${mdMode} toggles Live and Read)` : "Finished reading view",
		formatTitle: format ? `Format document (${format})` : "Format document",
	};
}

/** The tab being dragged, and the group it is in. One at a time, whichever group it is over. */
let dragged: { path: string; group: number } | null = null;
/** Where it would land: in which group, and before which tab (last, with null). */
const [dropAt, setDropAt] = createSignal<{ group: number; before: string | null } | null>(null);
onWorkspaceFullReset(() => {
	dragged = null;
	setDropAt(null);
});

const base = (path: string) => displayName(path);

/** Resolves the Folio SQL dialect pill state (fixed read-only badge vs switchable menu button) (B8, C3-14). */
export function folioDialectIndicator(
	path: string | null | undefined,
	languageId: string | undefined,
	configuredDialect: Parameters<typeof sqlDialectInfo>[0],
): { fixed: boolean; id: string; short: string; label: string; title: string; ariaLabel: string } {
	const fixed = fixedSqlDialectFor(path ?? undefined, languageId);
	const info = sqlDialectInfo(fixed ?? configuredDialect);
	return fixed
		? {
				fixed: true,
				id: info.id,
				short: info.short,
				label: info.label,
				title: `SQL formatting dialect: ${info.label} (fixed by file type).`,
				ariaLabel: `SQL formatting dialect: ${info.label} (fixed by file type)`,
			}
		: {
				fixed: false,
				id: info.id,
				short: info.short,
				label: info.label,
				title: `SQL formatting dialect: ${info.label}. Click to switch.`,
				ariaLabel: `SQL formatting dialect: ${info.label}`,
			};
}

/**
 * Opens the SQL formatting dialect menu for an already-captured `targetPath` so
 * switching tabs while the menu is open cannot apply the dialect to another file (D6).
 */
export async function pickSqlDialectFor(
	targetPath: string | null | undefined,
	activeId: string,
	anchor: Point,
	pick: typeof chooseFromMenu = chooseFromMenu,
): Promise<boolean> {
	if (!targetPath || fixedSqlDialectFor(targetPath)) return false;
	const startEpoch = workspaceResetEpoch();
	const items: RowMenuEntry[] = SQL_DIALECTS.map((d) => ({ label: d.label, value: d.label, checked: d.id === activeId }));
	const picked = await pick("SQL formatting dialect", items, anchor);
	if (!picked || workspaceResetEpoch() !== startEpoch) return false;
	const found = SQL_DIALECTS.find((d) => d.label === picked);
	if (!found || found.id === activeId) return false;
	if (await applySqlDialectForPath(found.id, targetPath)) {
		mention(`SQL formatting dialect set to ${found.label}.`);
		return true;
	}
	return false;
}

export function EditorGroup(props: { index: number }) {
	let host!: HTMLDivElement;
	let editor: monaco.editor.IStandaloneCodeEditor;
	const owner = getOwner();
	const [mountedEditor, setMountedEditor] = createSignal<monaco.editor.IStandaloneCodeEditor | undefined>(undefined);
	const group = () => state.groups[props.index];
	const active = () => group()?.active ?? null;
	const groupTabs = () => group()?.tabs ?? [];
	const groupPinned = () => group()?.pinned ?? [];
	const groupMode = () => editorMode(active(), props.index);
	const groupPreview = () => group()?.preview ?? null;
	const activeSettings = () => liveSettingsForPath(active(), state.workspace);
	let shown: string | null = null;
	const [lineCount, setLineCount] = createSignal(0);
	// A picture, or other bytes: shown for what it is, never as text, and never as what its name would make it.
	const showFile = () => {
		const p = active();
		return Boolean(state.kindVersion >= 0 && p && documents.get(p)?.binary);
	};
	const isPlan = () => isPlanPath(active()) && !showFile();
	const planViewMode = () => {
		const p = active();
		return p && isPlan() ? planMode(p, props.index) : "chart";
	};
	const showChart = () => isPlan() && planViewMode() !== "source";
	const activeLang = () => {
		const p = active();
		return state.kindVersion >= 0 && p ? documents.get(p)?.model.getLanguageId() : undefined;
	};
	const isSsl = () => activeLang() === "ssl" && !showFile();
	const isSql = () => (activeLang() === "sql" || activeLang() === "pgsql" || activeLang() === "mysql") && !showFile();
	const activeReadOnly = () => isPathReadOnly(active());
	const canFormat = () => {
		const path = active();
		const lang = activeLang();
		if (!path || !lang || showFile() || isPlan() || activeReadOnly()) return false;
		return lang === "ssl" || canFormatNonSsl(lang, path);
	};
	const formatDisabled = () => activeLang() === "ssl" && state.lsp.state !== "running";
	const dialectIndicator = () => folioDialectIndicator(active(), activeLang(), activeSettings().sqlDialect);
	const pickSqlDialect = (e: MouseEvent) => {
		const targetPath = active();
		const ind = dialectIndicator();
		if (ind.fixed) return;
		const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
		return pickSqlDialectFor(targetPath, ind.id, { x: box.left, y: box.bottom + 4 });
	};
	const runFormat = () => {
		setState((s) => {
			s.activeGroup = props.index;
		});
		void import("../commands").then((all) => all.runCommand("format"));
	};
	// Blocks are a view of SSL only. The group remembers the choice, so the next
	// script opens as blocks again, but a Markdown or SQL file never does.
	const showBlocks = () => groupMode() === "blocks" && isSsl() && !isPlan() && !showFile();
	const isDoc = () => isMarkdown(active()) && !showFile();
	const mdViewMode = () => {
		const p = active();
		return p && isDoc() ? markdownMode(p, props.index) : "read";
	};
	const showRendered = () => isDoc() && mdViewMode() === "read";
	/** Obsidian-grade CodeMirror 6 Live Preview when the Markdown file is in Live mode. */
	const showLive = () => isDoc() && mdViewMode() === "live";
	// A table of values opens as a table, with the same switch to its text as a document has.
	const isTabular = () => isTable(active()) && !showFile();
	const showTable = () => {
		const p = active();
		return Boolean(p && isTabular() && !tableTextMode(p, props.index));
	};
	const isMonacoVisible = () => !showBlocks() && !showChart() && !showRendered() && !showLive() && !showTable() && !showFile();

	// Horizontal tab-strip overflow detection + wheel scrolling (C9).
	let tabsHost: HTMLDivElement | undefined;
	const [canScrollLeft, setCanScrollLeft] = createSignal(false);
	const [canScrollRight, setCanScrollRight] = createSignal(false);
	const updateTabOverflow = () => {
		const el = tabsHost;
		if (!el) return (setCanScrollLeft(false), setCanScrollRight(false));
		setCanScrollLeft(el.scrollLeft > 2);
		setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
	};
	const scrollTabsBy = (delta: number) => {
		if (!tabsHost) return;
		tabsHost.scrollBy({ left: delta, behavior: "smooth" });
		setTimeout(updateTabOverflow, 180);
	};
	const hasTabs = createMemo(() => groupTabs().length > 0);
	createEffect(
		() => hasTabs(),
		(shownTabs) => {
			if (!shownTabs || !tabsHost) {
				tabsHost = undefined;
				setCanScrollLeft(false);
				setCanScrollRight(false);
				return;
			}
			const el = tabsHost;
			const ro =
				typeof ResizeObserver !== "undefined"
					? new ResizeObserver(() => {
							const curActive = snapshot(state).groups[props.index]?.active;
							if (curActive) tabs.get(curActive)?.scrollIntoView({ inline: "nearest", block: "nearest" });
							updateTabOverflow();
						})
					: null;
			ro?.observe(el);
			queueMicrotask(updateTabOverflow);
			return () => {
				ro?.disconnect();
				if (tabsHost === el) tabsHost = undefined;
			};
		},
	);

	/** The ruler at the style's line length, and the fainter ones the chosen number of columns to each side of it. */
	const rulersFor = (s: ReturnType<typeof activeSettings>) =>
		rulerColumns(s.rulers !== false, Number(getPath(s.ssl, "format.maxLineLength") ?? SERVER_DEFAULTS.format.maxLineLength), s.rulerMargin ?? RULER_MARGIN).map((ruler) => ({
			column: ruler.column,
			// Barely there: a ruler is for the eye to find when it looks, not to see all the time.
			color: ruler.main ? "color-mix(in srgb, var(--fg) 13%, transparent)" : "color-mix(in srgb, var(--fg) 6%, transparent)",
		}));
	const rulers = () => rulersFor(activeSettings());

	// A narrow editor has no room to give: the map would lie over the code it is a map of.
	const [roomy, setRoomy] = createSignal(true);
	const minimap = () => activeSettings().minimap && roomy();
	// Scroll-collapsing Folio header state with hysteresis (ADR 0027): >22px compacts, <6px expands.
	const [scrolled, setScrolled] = createSignal(false);
	const [shortWindow, setShortWindow] = createSignal(window.innerHeight <= 760);
	const onWinResize = () => setShortWindow(window.innerHeight <= 760);
	window.addEventListener("resize", onWinResize);
	onCleanup(() => window.removeEventListener("resize", onWinResize));
	const folioCompact = () => scrolled() || shortWindow() || state.groups.length > 1 || showBlocks();
	const folioFolder = () => {
		const path = active();
		if (!path || isUntitled(path)) return "";
		if (isMultiRootWorkspace()) {
			const owner = folderForPath(path);
			if (owner) {
				const relDir = relativeTo(owner.path, dirName(path));
				return relDir && relDir !== "." ? `${owner.name}/${relDir}` : owner.name;
			}
		}
		const rel = relativeTo(state.workspace?.root, dirName(path));
		return rel === "." ? "" : rel;
	};
	const folioCrumbs = () => (active() && active() === activePath() && symbols().length ? symbolPath(symbols(), state.cursor.line) : []);
	/** Last known visible top line while Monaco was shown (used for Source -> Live/Read scroll handoff). */
	let lastSourceTopLine = 1;
	let lastSavedSourceAnchorAt = 0;
	let disposed = false;
	let anchorRaf: number | undefined;
	let onTheWay: ReturnType<typeof bringInto> | undefined;
	const cancelAnchorRaf = () => {
		onTheWay?.stop();
		if (anchorRaf !== undefined) {
			cancelAnimationFrame(anchorRaf);
			anchorRaf = undefined;
		}
	};
	/** Where a drawn view left the document, and how the source shows it. As long as nobody goes elsewhere here, it goes back to just there. */
	let came: { place: Place; path: string; line: number; column: number; version: number; page: Page; topOf(): number } | undefined;
	onCleanup(() => {
		disposed = true;
		cancelAnchorRaf();
	});

	function saveSourceAnchor(path: string) {
		if (disposed || !state.groups[props.index] || !editor || shown !== path) return;
		lastSavedSourceAnchorAt = Date.now();
		const [at, version] = [editor.getPosition(), editor.getModel()?.getAlternativeVersionId()];
		const same = came?.path === path && came.version === version && came.line === at?.lineNumber && came.column === at.column;
		saveMarkdownSyncAnchor(props.index, path, same ? { ...came!.place, live: false } : placeInSource(editor, lastSourceTopLine));
	}

	function applySourceAnchor(path: string): boolean {
		if (disposed || !state.groups[props.index] || !editor || shown !== path || showLive() || showRendered()) return false;
		const anchor = takeMarkdownSyncAnchor(props.index, path);
		if (!anchor) return false;
		const model = editor.getModel();
		if (!model) return false;
		const line = Math.max(1, Math.min(anchor.line, model.getLineCount()));
		const column = Math.max(1, Math.min(anchor.column, model.getLineMaxColumn(line)));
		editor.layout();
		editor.setPosition({ lineNumber: line, column });
		if (anchor.topLine && anchor.topLine >= 1) {
			const top = { topLine: Math.min(anchor.topLine, model.getLineCount()), into: anchor.into };
			lastSourceTopLine = top.topLine;
			const page = pageOfSource(editor, () => !disposed && shown === path && untrack(isMonacoVisible));
			// Drawn, the lines are higher or lower than here, and the cursor that was in sight there may be below the page.
			const topOf = () => {
				const at = editor.getTopForPosition(line, column);
				return withInSight(scrollToSource(editor, top), page.clientHeight, anchor.seen ? { top: at, bottom: at + editor.getOption(monaco.editor.EditorOption.lineHeight) } : null);
			};
			came = { place: anchor, path, line, column, version: model.getAlternativeVersionId(), page, topOf };
			// The lines are wrapped only by the next frame, and are more then.
			cancelAnchorRaf();
			onTheWay = bringInto(page, topOf, () => {}, false);
		} else {
			editor.revealLineInCenterIfOutsideViewport(line, monaco.editor.ScrollType.Immediate);
		}
		return true;
	}

	// The editor is filed under the group's place in the row, and filed again when that place changes (the group
	// before it closed): "the active editor" is looked up by place.
	createEffect(
		() => ({ at: props.index, ed: mountedEditor() }),
		({ at, ed }) => {
			if (!ed) return;
			editors[at] = ed;
			setEditorsFiled((n) => n + 1);
			return () => {
				if (editors[at] === ed) delete editors[at];
				setEditorsFiled((n) => n + 1);
			};
		},
	);

	createEffect(
		() => ({
			ed: mountedEditor(),
			index: props.index,
			isActive: state.activeGroup === props.index,
			path: activePath(),
			groupActive: active(),
			liveShown: showLive(),
			monacoShown: isMonacoVisible(),
		}),
		({ ed, index, isActive, path, groupActive, liveShown, monacoShown }) => {
			if (!ed || !isActive || !path || path !== groupActive || disposed) return;
			if (liveShown) {
				const pos = liveEditorAt(index)?.getPosition();
				if (pos)
					setState((s) => {
						s.cursor = { line: pos.lineNumber, column: pos.column };
					});
			} else if (monacoShown) {
				const pos = ed.getPosition();
				if (pos)
					setState((s) => {
						s.cursor = { line: pos.lineNumber, column: pos.column };
					});
			}
		},
	);

	/** The editor writes the name of a pasted picture, "image.png", which leads nowhere. Asked before it, for it takes the paste itself. */
	const pastePicture = (e: ClipboardEvent) => {
		const pictures = onlyPictures(e.clipboardData);
		const path = untrack(active);
		if (!pictures.length || !path || editor?.getOption(monaco.editor.EditorOption.readOnly)) return;
		e.preventDefault();
		e.stopImmediatePropagation();
		if (!isMarkdown(path)) return void notify(noPlaceForPicture(base(path)));
		const model = editor!.getModel();
		const at = editor!.getSelections() ?? [];
		void Promise.all(pictures.map((picture) => saveImageAttachment(picture, path))).then((saved) => {
			const text = saved.flatMap((each) => each?.markdown ?? []).join("\n");
			if (!text || !model || model.isDisposed() || editor?.getModel() !== model) return;
			editor.pushUndoStop();
			editor.executeEdits("paste", at.map((range) => ({ range, text, forceMoveMarkers: true })));
			editor.pushUndoStop();
		});
	};

	onSettled(() => {
		const cur = snapshot(state);
		const initSettings = resolveLiveSettingsForPath(cur.groups[props.index]?.active, cur.workspace);
		editor = monaco.editor.create(host, {
			model: null,
			theme: "studio",
			automaticLayout: true,
			fontSize: initSettings.fontSize,
			glyphMargin: true,
			minimap: { enabled: initSettings.minimap && untrack(roomy) },
			wordWrap: initSettings.wordWrap ? "on" : "off",
			renderWhitespace: "selection",
			"semanticHighlighting.enabled": true,
			inlayHints: { enabled: initSettings.inlayHints === false ? "off" : "on" },
			autoIndent: initSettings.indentOnType ? "full" : "keep",
			// Ctrl+click adds a cursor, as in Sublime Text (ADR 0034); the editor's own default is Alt+click.
			multiCursorModifier: initSettings.ctrlClickAddsCursor === false ? "alt" : "ctrlCmd",
			fixedOverflowWidgets: true,
			// The last lines can be brought up to the top of the view, to be read there and not at the window's foot.
			scrollBeyondLastLine: true,
			rulers: rulersFor(initSettings),
			// A document drawn as it is written has headings larger than its text and code in another face: the editor
			// is told that a line may be taller than its neighbours, and a stretch of it in another size or face.
			allowVariableLineHeights: true,
			allowVariableFonts: true,
			allowVariableFontsInAccessibilityMode: true,
			// Prevent Linux X11 middle-click primary-selection paste into code/docs.
			selectionClipboard: false,
		});
		// The app's own commands for the code at hand, sectioned cleanly on the editor's right-click menu.
		for (const [groupId, order, id, label, precondition] of [
			["9_app_1_nav", 1, "open-schema-at-cursor", "Open Schema Doc for Table at Cursor", undefined],
			["9_app_1_nav", 2, "find-in-docs", "Find References in Docs", undefined],
			["9_app_2_docs", 1, "copy-code-citation", "Copy Markdown Code Citation", undefined],
			["9_app_2_docs", 2, "copy-code-citation-excerpt", "Copy Markdown Code Citation + Excerpt", undefined],
			["9_app_2_docs", 3, "add-selection-to-registry", "Add Selection to Registry…", undefined],
			["9_app_2_docs", 4, "new-decision", "New Decision About This Code…", undefined],
			["9_app_2_docs", 5, "new-question", "New Question About This Code…", undefined],
			["9_app_3_tools", 1, "agent-ask", "Ask the Agent About This…", undefined],
			["9_app_3_tools", 2, "wrap-region", "Wrap in Region…", "!editorReadonly"],
			["9_app_3_tools", 3, "copy-designer", "Copy for Designer", undefined],
		] as const) {
			editor.addAction({
				id: `app.${id}`,
				label,
				...(precondition ? { precondition } : {}),
				contextMenuGroupId: groupId,
				contextMenuOrder: order,
				// What says "this code" is about the cursor's line where nothing is selected. The same from the palette is not.
				run: () =>
					id === "new-decision" || id === "new-question"
						? void import("../projectDocs").then((m) => m.newKnowledge(id === "new-decision" ? "decisions" : "questions", { allowEmptySelection: true }))
						: void import("../commands").then((all) => all.runCommand(id)),
			});
		}
		editor.addAction({
			id: "app.show-in-call-graph",
			label: "Show in Call Graph",
			precondition: "editorLangId == 'ssl'",
			contextMenuGroupId: "9_app_1_nav",
			contextMenuOrder: 3,
			run: (ed) => {
				const p = snapshot(state).groups[props.index]?.active;
				if (!p) return;
				const line = ed.getPosition()?.lineNumber ?? 1;
				const startRoot = state.workspace?.root;
				const startEpoch = workspaceResetEpoch();
				const startModel = ed.getModel();
				void (async () => {
					let list = canonical(p) === canonical(activePath() ?? "") ? symbols() : [];
					if (!list.length && startModel && !startModel.isDisposed()) {
						const { session } = await import("../lsp/session");
						if (state.workspace?.root !== startRoot || workspaceResetEpoch() !== startEpoch || startModel.isDisposed()) return;
						list = await session.documentSymbols(startModel).catch(() => []);
					}
					if (state.workspace?.root !== startRoot || workspaceResetEpoch() !== startEpoch || (startModel && startModel.isDisposed())) return;
					const proc = [...symbolPath(list, line)]
						.reverse()
						.find((s) => s.kind === monaco.languages.SymbolKind.Function || s.kind === monaco.languages.SymbolKind.Method);
					const { openGraphFocusedOn } = await import("../graph/GraphView");
					if (state.workspace?.root !== startRoot || workspaceResetEpoch() !== startEpoch || (startModel && startModel.isDisposed())) return;
					openGraphFocusedOn(p, proc?.name);
				})();
			},
		});
		let disposeGitMarks: (() => void) | undefined;
		runWithOwner(owner, () => {
			createRoot((dispose) => {
				disposeGitMarks = dispose;
				useGitMarks(editor, () => active());
				useConflictMarks(editor);
				useDebugMarks(editor, () => active());
			});
		});
		// The editor keeps Ctrl+F12 for "Go to definition" to where it is told it is in a web view, where F12 alone
		// may be the browser's. It was never told, so the key the Go menu shows (the last the editor lists) did
		// nothing. Told here: Ctrl+F12 goes to the definition, and F12 goes on doing so where the window has it.
		editor.createContextKey("isWeb", true);
		// The code's own face, read before any custom font overrides.
		codeFont = editor.getOption(monaco.editor.EditorOption.fontFamily);
		const listKeys = continueLists(editor);
		const lists = listsWhileTyping(editor);
		// "Toggle comment" as a script needs it, under the editor's own commands and keys.
		const commentCommands = installCommentCommands(editor);
		// A new line, and a statement as it is ended, indented as the formatter indents them.
		const formatterIndent = installFormatterIndent(editor);
		const pasteIndent = installPasteAndIndent(editor);
		const hintMenu = installMenuOnHints(editor);
		focusRenameBoxWhenDrawn(editor);
		const undoStops = installUndoStops(editor, () => Boolean(shown && snapshot(state).dirty[shown]));
		const stopHoverSeverity = observeMarkerHoverSeverity(editor);
		setRoomy(editor.getLayoutInfo().width >= MINIMAP_FROM);
		editor.onDidLayoutChange((layout) => setRoomy(layout.width >= MINIMAP_FROM));
		editor.onDidFocusEditorText(() => {
			const at = editor.getPosition();
			const updateCursor = Boolean(at && isMonacoVisible());
			setState((s) => {
				s.activeGroup = props.index;
				if (updateCursor && at) s.cursor = { line: at.lineNumber, column: at.column };
			});
		});
		/** Where the file is now, for the next time the folder is opened. Not while the editor goes from one file to another. */
		const notePlace = () => {
			const place = placeNow();
			if (place) rememberPlace(shown!, place);
		};
		editor.onDidScrollChange((e) => {
			if (!e.scrollTopChanged) return;
			notePlace();
			if (came && shown === came.path && isMonacoVisible() && !stillAt(came.page, came.topOf())) came = undefined;
			if (e.scrollTop > 22 && !scrolled()) setScrolled(true);
			else if (e.scrollTop < 6 && scrolled()) setScrolled(false);
			if (shown && isMonacoVisible()) {
				const visible = editor.getVisibleRanges();
				const topLine = visible[0]?.startLineNumber ?? 1;
				lastSourceTopLine = topLine;
				if (isMarkdown(shown)) {
					const maxScroll = Math.max(1, e.scrollHeight - editor.getLayoutInfo().height);
					const ratio = Math.max(0, Math.min(1, e.scrollTop / maxScroll));
					emitSplitScrollSync(props.index, shown, topLine, ratio);
				}
			}
		});
		editor.onDidChangeModelContent(() => setLineCount(editor.getModel()?.getLineCount() ?? 0));
		editor.onDidChangeModel(() => {
			setLineCount(editor.getModel()?.getLineCount() ?? 0);
			setScrolled(editor.getScrollTop() > 22);
			lastSourceTopLine = editor.getVisibleRanges()[0]?.startLineNumber ?? 1;
			// A file taken up with the cursor where the editor already had it moves no cursor: without this the status bar
			// would go on saying the last file's line.
			// Not while the document's own view is what is shown: that one says where its cursor is.
			const at = untrack(showLive) ? null : editor.getPosition();
			if (at && state.activeGroup === props.index)
				setState((s) => {
					s.cursor = { line: at.lineNumber, column: at.column };
				});
		});
		editor.onDidChangeCursorPosition((e) => {
			onTheWay?.stop();
			notePlace();
			// A click into the other group gives this editor the keyboard and moves its cursor in one task, and the
			// store's `activeGroup` (set on focus, just above) still reads as the old group until the next flush. The
			// keyboard being here says the same thing sooner, so that first click is a place to go back to as well.
			if (state.activeGroup !== props.index && !editor.hasTextFocus()) return;
			// While the live view is what is shown, that one says where its cursor is.
			if (!untrack(showLive))
				setState((s) => {
					s.cursor = { line: e.position.lineNumber, column: e.position.column };
				});
			// Where the cursor comes to rest is somewhere to go back to. Not where the editor puts it as it takes a file
			// up or puts it back as it was, and not while Monaco is hidden behind Blocks/Markdown/Plan/Table views.
			if (shown && isMonacoVisible() && e.source !== "model" && e.source !== "restoreState")
				noteCursor({ path: shown, line: e.position.lineNumber, column: e.position.column });
		});
		const stop = revealSignal.listen((path) => {
			if (snapshot(state).activeGroup === props.index && path === snapshot(state).groups[props.index]?.active && shown === path && untrack(isMonacoVisible)) reveal(path);
		});
		// "Focus editor": the text editor, or whichever view of the file is showing in its place.
		const stopFocus = focusRequest.listen((target) => {
			if (target !== "editor" || state.activeGroup !== props.index) return;
			if (showLive()) {
				const live = liveEditorAt(props.index);
				if (live) return void live.focus();
				queueMicrotask(() => {
					if (disposed || state.activeGroup !== props.index || !showLive()) return;
					const deferred = liveEditorAt(props.index);
					if (deferred) deferred.focus();
					else keyboardToReader(section?.querySelector<HTMLElement>(".cm-md-host"));
				});
				return;
			}
			if (isMonacoVisible()) return editor.focus();
			if (showBlocks()) return focusBlocks(props.index);
			if (showRendered()) return keyboardToReader(section.querySelector<HTMLElement>(".cm-md-host"));
			section.querySelector<HTMLElement>(".blocks-scroll, .plan [tabindex], .cm-md-host, .md-view, .table-view td.cell-selected, .table-view, .file-view")?.focus();
		});
		setMountedEditor(editor);
		return () => {
			disposed = true;
			cancelAnchorRaf();
			stop();
			stopFocus();
			listKeys.dispose();
			lists.dispose();
			commentCommands.dispose();
			formatterIndent.dispose();
			pasteIndent.dispose();
			hintMenu.dispose();
			undoStops.dispose();
			stopHoverSeverity();
			disposeGitMarks?.();
			setMountedEditor(undefined);
			if (shown) keepView(shown);
			shown = null;
			editor.dispose();
		};
	});

	/** Keeps where the cursor and the scroll are in the file that is showing, before it stops showing. */
	function keepView(path: string) {
		const model = editor?.getModel();
		if (!model || model.isDisposed()) return;
		codePlaces.keep(path, props.index, editor.saveViewState());
	}
	/** The line and the column of the cursor, and the line at the top of the page. */
	function placeNow(): FilePlace | undefined {
		const at = editor?.getPosition();
		if (disposed || !shown || !at || !untrack(isMonacoVisible) || editor.getModel() !== documents.get(shown)?.model) return undefined;
		return { line: at.lineNumber, column: at.column, top: editor.getVisibleRanges()[0]?.startLineNumber ?? 1 };
	}
	// A tab about to leave for another group: where it was is kept now, since the group it goes to may ask first.
	onCleanup(whileShown(() => shown, () => props.index, () => !disposed && shown && keepView(shown), placeNow));

	function reveal(path: string): ReturnType<typeof takeReveal> {
		const r = takeReveal(path);
		if (!r) return undefined;
		onTheWay?.stop();
		const model = editor.getModel();
		const endLine = r.endLine ?? r.line;
		const endCol =
			r.endColumn ??
			(r.endLine && r.endLine > r.line && model
				? model.getLineMaxColumn(Math.min(endLine, model.getLineCount()))
				: r.column ?? 1);
		const range = new monaco.Range(r.line, r.column ?? 1, endLine, endCol);
		// It may just have come in the place of a chart or a table, and still have the size it had hidden: what is in sight
		// is reckoned by that.
		editor.layout();
		editor.setSelection(range);
		editor.revealRangeInCenterIfOutsideViewport(range, monaco.editor.ScrollType.Immediate);
		if (!r.preserveFocus) editor.focus();
		return r;
	}

	/** The code's own font, as the editor had it when it was made. */
	let codeFont = "";
	/**
	 * The file that is showing, and how the Monaco editor is configured for it (all code files
	 * plus Markdown in raw Source mode; Markdown Live Preview renders in CodeMirror 6).
	 */
	createEffect(
		() => {
			const s = activeSettings();
			return {
				ed: mountedEditor(),
				index: props.index,
				path: active(),
				monacoShown: isMonacoVisible(),
				fontSize: s.fontSize,
				codeFontSetting: s.codeFont,
				minimapEnabled: minimap(),
				wordWrap: wrapsLines(active(), s.wordWrap),
				inlayHints: s.inlayHints,
				indentOnType: Boolean(s.indentOnType),
				ctrlClickAddsCursor: s.ctrlClickAddsCursor,
				rulerList: rulers(),
				readOnly: activeReadOnly(),
			};
		},
		({ ed, index, path, monacoShown, fontSize, codeFontSetting, minimapEnabled, wordWrap, inlayHints, indentOnType, ctrlClickAddsCursor, rulerList, readOnly }) => {
			if (!ed) return;
			const activeCodeFont = codeFontSetting?.trim() ? resolveFontStack(codeFontSetting, DEFAULT_CODE_FONT) : codeFont || undefined;
			const options: monaco.editor.IEditorOptions & monaco.editor.IGlobalEditorOptions = {
				fontSize,
				fontFamily: activeCodeFont,
				minimap: { enabled: minimapEnabled },
				wordWrap: wordWrap ? "on" : "off",
				inlayHints: { enabled: inlayHints === false ? "off" : "on" },
				autoIndent: indentOnType ? "full" : "keep",
				multiCursorModifier: ctrlClickAddsCursor === false ? "alt" : "ctrlCmd",
				rulers: rulerList,
				readOnly,
				readOnlyMessage: { value: "This folder is marked read-only. Unlock the folder to edit." },
				lineNumbers: "on",
				lineDecorationsWidth: 10,
				renderLineHighlight: "line",
				guides: { indentation: true },
				wordBasedSuggestions: "matchingDocuments",
				// A name typed in full is written: Enter after it begins the next line.
				acceptSuggestionOnEnter: "smart",
				// No list of words while prose is written, as in VS Code: Enter took one in place of what was typed. Links,
				// tags and languages come with the signs they begin with. Nor in the text of a table, where Tab ends a cell and
				// Enter a row.
				quickSuggestions: isMarkdown(path) || isTable(path) ? false : { other: true, comments: false, strings: false },
				stickyScroll: { enabled: true },
				wrappingStrategy: "simple",
				padding: { top: 0, bottom: 0 },
				selectionClipboard: false,
			};
			if (path === shown) {
				ed.updateOptions(options);
				return;
			}
			const wasUnmounted = shown === null;
			untrack(() => {
				if (shown) keepView(shown);
				const doc = path ? documents.get(path) : undefined;
				ed.setModel(null);
				ed.updateOptions(options);
				// Shown again after a document or a table was in front, it still has the size it had hidden (five pixels
				// each way): a line was then brought into view of that, and the file stood scrolled down or to the right.
				if (monacoShown) ed.layout();
				ed.setModel(doc?.model ?? null);
				shown = doc ? path : null;
				if (doc && monacoShown) bringFindBarBack(ed);
				if (doc) {
					// It counts once. A drawn document has taken it by now, and a table takes it as soon as it has read its rows.
					const half = untrack(showTable) ? undefined : takePlaceInHalf(path!, index);
					const view = half ? undefined : codePlaces.of(path!, index);
					if (view) ed.restoreViewState(view);
					else if (monacoShown) {
						// The first time since the folder was opened: where it was left the last time.
						const place = half ?? rememberedPlace(path!);
						if (place) {
							const lines = doc.model.getLineCount();
							const line = Math.min(place.line, lines);
							ed.setPosition({ lineNumber: line, column: Math.min(place.column, doc.model.getLineMaxColumn(line)) });
							ed.setScrollTop(ed.getTopForLineNumber(Math.min(place.top, lines)), monaco.editor.ScrollType.Immediate);
						}
					}
					const isActiveGroup = state.activeGroup === index;
					const revealed = isActiveGroup && monacoShown ? reveal(path!) : undefined;
					const keepExternalFocus = wasUnmounted && shouldPreserveExternalFocusOnMount(section, document.activeElement, document.body);
					if (isActiveGroup && !openedForALook(path!) && monacoShown && !revealed?.preserveFocus && !keepExternalFocus) ed.focus();
				}
			});
		},
	);

	// Bidirectional Live/Read <-> Source cursor & scroll sync (works even when `path === shown`).
	let prevMdPath: string | null = null;
	let prevMdInCm = false;
	createEffect(
		() => ({ path: active(), inCm: showLive() || showRendered() }),
		({ path, inCm }) => {
			const wasInCm = prevMdInCm;
			const wasPath = prevMdPath;
			prevMdPath = path;
			prevMdInCm = inCm;
			if (!path || !isMarkdown(path)) return;
			if (inCm && !wasInCm && wasPath === path) {
				if (Date.now() - lastSavedSourceAnchorAt > 100) untrack(() => saveSourceAnchor(path));
				return;
			}
			if (!inCm && (wasInCm || wasPath !== path)) {
				cancelAnchorRaf();
				if (!untrack(() => applySourceAnchor(path))) {
					queueMicrotask(() => {
						if (disposed || !state.groups[props.index]) return;
						if (!applySourceAnchor(path)) {
							anchorRaf = requestAnimationFrame(() => {
								anchorRaf = undefined;
								void applySourceAnchor(path);
							});
						}
					});
				}
			}
		},
	);

	// The order tabs were used in: what Ctrl+Tab goes back through. Also track the most recent Markdown tab.
	createEffect(
		() => ({ index: props.index, path: active() }),
		({ index, path }) => {
			if (path) {
				tabShown(index, path);
				if (isMarkdown(path)) setLastMarkdownPath(path);
			}
		},
	);

	// The active tab is always in view, however many are open.
	const tabs = new Map<string, HTMLElement>();
	/** Closes tabs on middle-button release (`auxclick`/macrotask fallback) instead of mousedown so Linux primary-selection paste cannot leak into the revealed editor. */
	const middleClose = createMiddleCloseTracker();
	onCleanup(() => middleClose.dispose());
	const labels = createMemo(() => tabLabels(groupTabs(), state.workspace));
	// Where it stands in the row matters too: a tab that is pinned moves to the front, and one that gets a lock is wider and
	// moves those behind it along.
	useFrontTabInSight(
		() => [active(), tabsDrawn({ tabs: groupTabs(), pinned: groupPinned() }, labels())].join("\0"),
		() => tabs.get(snapshot(state).groups[props.index]?.active ?? ""),
		updateTabOverflow,
	);
	const activate = (path: string, focus = false) => {
		if (focus) {
			frontTab(path, props.index);
			queueMicrotask(() => tabs.get(path)?.focus());
			return;
		}
		setState((s) => {
			s.activeGroup = props.index;
			const g = s.groups[props.index];
			if (g) g.active = path;
		});
	};
	/** Left and Right walk the tabs, as in any tab strip; Delete closes one. */
	const onTabKey = (e: KeyboardEvent, path: string) => {
		const list = groupTabs();
		if (!list.length) return;
		const at = list.indexOf(path);
		const to = ({ ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: list.length - 1 } as Record<string, number>)[e.key];
		if (to !== undefined) {
			e.preventDefault();
			activate(list[(to + list.length) % list.length]!, true);
		} else if (e.key === "Enter" || e.key === " ") {
			e.preventDefault();
			// Enter on a tab opened for a look keeps it, as a double click does.
			keepTab(path, props.index);
			activate(path);
			queueMicrotask(() => focusRequest.fire("editor"));
		} else if (e.key === "Delete") {
			e.preventDefault();
			void closeTab(path, props.index);
		} else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
			// The menu key, or Shift+F10: the tab's menu, under the tab.
			e.preventDefault();
			const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
			void tabMenu(path, { x: box.left + 8, y: box.bottom });
		}
	};
	/** A tab's own menu: what a right-click on it offers. */
	const tabMenu = async (path: string, at: Point) => {
		const g = snapshot(state).groups[props.index];
		if (!g) return;
		const pinned = () => Boolean(g.pinned?.includes(path));
		const CLOSE = "Close";
		const OTHERS = "Close others";
		const RIGHT = "Close to the right";
		const ALL = "Close all";
		const PIN = pinned() ? "Unpin" : "Pin";
		const KEEP = "Keep open";
		const PATH = "Copy path";
		const RELATIVE = "Copy path in the project";
		const NAME = "Copy file name";
		const SHOW = "Show in the Explorer";
		const SIDE = "Open to the side";
		const SIDE_READ = isMarkdown(path) ? "Open Read preview to the side" : "";
		const untitled = isUntitled(path);
		const inFolder = !untitled && Boolean(state.workspace && isInsideWorkspace(path));
		const bulkClose: RowMenuEntry[] = [
			...(othersOf(g.tabs, g.pinned ?? [], path).length ? [OTHERS] : []),
			...(rightOf(g.tabs, g.pinned ?? [], path).length ? [RIGHT] : []),
			ALL,
		];
		const pathEntries: RowMenuEntry[] = [
			...(untitled ? [] : [PATH]),
			...(inFolder ? [RELATIVE] : []),
			NAME,
		];
		// Sectioned tab menu: close actions, tab state & layout, then path & reveal.
		const { closeKeys } = editorGroupShortcutTooltips(state.settings.keys);
		const items: RowMenuEntry[] = [
			...(pinned() ? [] : [{ label: CLOSE, value: CLOSE, ...(closeKeys ? { keys: closeKeys } : {}) }]),
			...submenuOrInline("Close tabs", bulkClose),
			"separator",
			...(g.preview === path ? [KEEP] : []),
			PIN,
			SIDE,
			...(SIDE_READ ? [SIDE_READ] : []),
			"separator",
			...submenuOrInline("Copy path", pathEntries),
			...(inFolder ? [SHOW] : []),
		];
		const startEpoch = workspaceResetEpoch();
		const picked = await chooseFromMenu(`Actions for the tab ${base(path)}`, items, at);
		if (!picked || workspaceResetEpoch() !== startEpoch) return;
		if (picked === CLOSE) await closeTab(path, props.index);
		else if (picked === KEEP) keepTab(path, props.index);
		else if (picked === OTHERS) await closeOtherTabs(path, props.index);
		else if (picked === RIGHT) await closeTabsToRight(path, props.index);
		// This row's tabs, as its neighbours in the menu are: the command "Close all tabs" closes every group's.
		else if (picked === ALL) await closeAllTabs(props.index);
		else if (picked === PIN) togglePin(path, props.index);
		else if (picked === PATH || picked === RELATIVE || picked === NAME) await (await import("../commands")).copyPath(picked === PATH ? "whole" : picked === NAME ? "name" : "relative", path);
		else if (picked === SHOW) (await import("../panels/Explorer")).showInExplorer(path);
		else if (picked === SIDE) {
			// This group is the one at hand, even when the keyboard came to its tabs without a click.
			activate(path);
			void openToSide(path);
		} else if (picked === SIDE_READ) {
			const otherGroup = props.index === 0 ? 1 : 0;
			activate(path);
			await openToSide(path);
			setMarkdownMode(path, "read", otherGroup);
		}
	};
	const onStripKey = (e: KeyboardEvent) => {
		if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
		e.preventDefault();
		const bands = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(".region-band")];
		bands[(bands.indexOf(document.activeElement as HTMLElement) + (e.key === "ArrowDown" ? 1 : -1) + bands.length) % bands.length]?.focus();
	};
	let section!: HTMLElement;
	/**
	 * The pane with the keyboard is the one the window's commands are for. A press brings it there, but not a press on a
	 * box to tick or a button that leaves the keyboard where it is: Ctrl+S saved this file then, not the one written in.
	 */
	const takeOver = () =>
		setState((s) => {
			s.activeGroup = props.index;
		});
	const inAnotherPane = () => {
		const pane = document.activeElement?.closest("section.group");
		return Boolean(pane && pane !== section);
	};
	/**
	 * Turns the file to another of its views, for the buttons beside the tabs. The keyboard goes to the view that was asked
	 * for, by a click and by Enter alike, as with the buttons in this place in VS Code: what is typed or pasted next is for
	 * what is seen, and on the button it went nowhere.
	 */
	const turnTo = (turn: (path: string) => void) => {
		const path = active();
		if (!path) return;
		turn(path);
		queueMicrotask(() => focusRequest.fire("editor"));
	};
	/** Where the dragged tab would land in this group if it were let go over `before`. */
	const markDrop = (index: number, before: string | null) => {
		if (!dragged) return;
		const g = state.groups[index];
		if (!g) return;
		const lands = landsBefore(g.tabs, g.pinned ?? [], dragged.path, before);
		// Let go where it already stands, it would not move: no mark.
		const stays = dragged.group === index && lands === (g.tabs[g.tabs.indexOf(dragged.path) + 1] ?? null);
		setDropAt(stays ? null : { group: index, before: lands });
	};
	/**
	 * A tab over a row of tabs is a move, and is said to be: a tab allows a copy too (a link to its file, on a
	 * Markdown document), and left to the browser's own choice the move would be shown as a copy.
	 */
	const overTabs = (e: DragEvent) => {
		if (e.dataTransfer) e.dataTransfer.dropEffect = dragEffect("tab", "tab-strip");
	};
	const drop = (e: DragEvent) => {
		const tab = dragged;
		if (!tab) return;
		e.preventDefault();
		e.stopPropagation();
		const at = dropAt();
		dragged = null;
		setDropAt(null);
		if (at) moveTab(tab.path, tab.group, at.group, at.before);
	};
	/**
	 * What can be done with the file in front: until now these were only in the
	 * command palette. The commands are loaded when the menu opens, because
	 * commands.ts imports this file.
	 */
	const fileActions = async (): Promise<MenuItem[]> => {
		const { commands, keysFor } = await import("../commands");
		const g = state.groups[props.index];
		if (!g) return [];
		const path = g.active;
		const none = "Open a file first";
		const inThisGroup = (fn: () => void) => () => {
			setState((s) => {
				s.activeGroup = props.index;
			});
			flush();
			fn();
		};
		const command = (id: string, label: string): MenuItem => {
			const found = commands.find((c) => c.id === id);
			return { label, keys: keysFor(id) || undefined, run: inThisGroup(() => found?.run()), disabled: !found || !path, why: found ? none : "Not available" };
		};
		const untitled = isUntitled(path);
		const readOnly = isPathReadOnly(path);
		const roWhy = "This folder is read-only";
		const editCommand = (id: string, label: string): MenuItem => {
			const baseItem = command(id, label);
			return typeof baseItem === "string" || !readOnly ? baseItem : { ...baseItem, disabled: true, why: roWhy };
		};
		const hasOtherClosable = othersOf(g.tabs, g.pinned ?? [], path).length > 0;
		const viewToggleItems: MenuItem[] =
			isSsl() && !isPlan() && !showFile()
				? [
						{
							label: groupMode() === "blocks" ? "Switch to Text view" : "Switch to Blocks view",
							keys: keysFor("blocks") || undefined,
							run: inThisGroup(() =>
								setEditorMode(props.index, groupMode() === "blocks" ? "text" : "blocks"),
							),
						},
					]
				: [];
		return [
			{ label: "Save", keys: keysFor("save") || undefined, run: inThisGroup(() => void save(path)), disabled: !path || readOnly || (!state.dirty[path] && !untitled), why: readOnly ? roWhy : path ? "Nothing to save" : none },
			{ label: "Save all", keys: keysFor("save-all") || undefined, run: () => void saveAll(), disabled: !Object.values(state.dirty).some(Boolean), why: "Nothing to save" },
			{ label: "Revert to the file on disk", run: inThisGroup(() => path && void revert(path)), disabled: !path || untitled || !state.dirty[path], why: !path ? none : untitled ? "Not saved on disk yet" : "No unsaved changes" },
			"separator",
			editCommand("format", "Format document"),
			command("copy-designer", "Copy for Designer"),
			editCommand("wrap-region", "Wrap the selected lines in a region…"),
			editCommand("tidy", "Tidy this file with the agent"),
			...(viewToggleItems.length ? (["separator", ...viewToggleItems] as MenuItem[]) : []),
			"separator",
			{ label: "Split editor", keys: keysFor("split") || undefined, run: inThisGroup(split), disabled: !path, why: none },
			{ label: "Close other tabs", run: inThisGroup(() => void closeOtherTabs(path, props.index)), disabled: !hasOtherClosable, why: "No other tabs" },
			{ label: "Close all tabs", run: inThisGroup(() => void closeAllTabs(props.index)), disabled: !g.tabs.length, why: "No tabs" },
		];
	};

	// Reverse Code -> Docs ("Governed by"): unified lookup combining plans, specs, tickets, decisions,
	// questions, schema docs (`source:`), CSV registries (`files.csv`, `settings.csv`, `database.csv`),
	// and incoming Markdown links. Uses a fingerprint of `docs()` so unrelated code saves don't spam `linksTo`.
	const docsFingerprint = createMemo(() => {
		const list = docs()
			.filter((d) => d.exists)
			.map(
				(d) =>
					`${d.path}|${d.source ?? ""}|${(d.codeRefs ?? []).join(",")}|${(d.tickets ?? []).join(",")}|${(d.specs ?? []).join(",")}|${(d.plans ?? []).join(",")}`,
			)
			.join("\0");
		return `${state.treeVersion}:${list}`;
	});
	const isGovernableFile = () => {
		const p = active();
		return Boolean(p && !isUntitled(p) && !isMarkdown(p) && !isTable(p) && !isPlanPath(p) && state.workspace?.root);
	};
	const [governingLinks] = createAsyncQuery(
		() => {
			const p = active();
			if (!isGovernableFile() || !p) return null;
			return { path: p, fp: docsFingerprint() };
		},
		({ path }) => linksTo(path).catch(() => []),
	);
	const governingRaw = createMemo(() => {
		const p = active();
		if (!isGovernableFile() || !p) return [];
		return docsGoverningFile(docs(), p, state.workspace?.root, governingLinks() ?? []);
	});
	const governingDocs = createMemo(() =>
		governingRaw().map(({ file: d, reason, line }) => {
			const label =
				d.group === "registries"
					? registryTitle(d.name)
					: d.ticket && d.title && !d.title.startsWith(d.ticket)
						? `${d.ticket}: ${d.title}`
						: d.title || d.heading || d.name;
			const kind = d.group === "knowledge" && d.kind ? d.kind : d.group;
			return { path: d.path, line, label, kind, reason };
		}),
	);
	const folioAlert = (): { kind: "near" | "over"; text: string; icon?: "warning" | "question"; title?: string; onClick?: () => void } | null => {
		const path = active();
		if (!path) return null;
		if (state.conflicts[path]) return { kind: "over", text: state.conflicts[path] === "gone" ? "No longer on disk" : "Changed on disk" };
		// How large a script is, is said once: in the status bar, with its number.
		// Doc-health alert: drifted #L code citations pointing to/from this file.
		const canonPath = canonical(path);
		const drifted = (docAuditData().citationIssues ?? []).filter(
			(c) => canonical(c.targetPath) === canonPath || canonical(c.docPath) === canonPath,
		);
		if (drifted.length) {
			const severe = drifted.some((c) => c.level === "warn" || c.kind === "out-of-range");
			return {
				kind: severe ? "over" : "near",
				icon: "warning",
				text: drifted.length === 1 ? "1 drifted citation" : `${drifted.length} drifted citations`,
				title: "Drifted #L citations involve this file — click to open Health",
				onClick: () => {
					requestHealthScope("file");
					showPanel("health");
				},
			};
		}
		// Doc-health alert: open Questions governing this file.
		let openQuestions = governingRaw()
			.map((g) => g.file)
			.filter((d) => d.group === "knowledge" && d.kind === "questions" && toneOf(d.status) === "waiting");
		if (!openQuestions.length && isMarkdown(path)) {
			const allDocs = docs();
			const here = allDocs.find((d) => d.exists && canonical(d.path) === canonPath);
			const ticketKeys = new Set<string>(
				[
					...(here?.group === "tickets" && here.ticket ? [here.ticket] : []),
					...(here?.group !== "registries" ? (here?.tickets ?? []) : []),
				].map((k) => k.toLowerCase()),
			);
			if (ticketKeys.size) {
				openQuestions = allDocs.filter(
					(d) =>
						d.exists &&
						!isCatalog(d) &&
						d.group === "knowledge" &&
						d.kind === "questions" &&
						toneOf(d.status) === "waiting" &&
						canonical(d.path) !== canonPath &&
						Boolean(d.tickets?.some((t) => ticketKeys.has(t.toLowerCase()))),
				);
			}
		}
		if (openQuestions.length) {
			const first = openQuestions[0]!;
			return {
				kind: "near",
				icon: "question",
				text: openQuestions.length === 1 ? "1 open question" : `${openQuestions.length} open questions`,
				title:
					openQuestions.length === 1
						? `Open question: ${first.title || first.name} — click to open`
						: `${openQuestions.length} open questions governing this file — click to open Health`,
				onClick: () => (openQuestions.length === 1 ? void openFile(first.path) : (requestHealthScope("project"), showPanel("health"))),
			};
		}
		return null;
	};
	const governingMenu = (): MenuItem[] => {
		const codePath = active() ?? undefined;
		const codeLine = editor?.getPosition()?.lineNumber;
		const govTicket =
			(codePath ? ticketForFile(docs(), codePath, state.workspace?.root, governingLinks() ?? []) : undefined) ??
			state.settings.activeTicket?.trim() ??
			undefined;
		return buildGoverningMenuItems(governingDocs(), { ticket: govTicket, codePath, codeLine, allowEmptySelection: true });
	};

	return (
		<section
			ref={(el) => {
				section = el;
				el.addEventListener("focusin", takeOver);
				// Heard before what is pressed hears it: a table's cell and a callout keep the press to themselves.
				el.addEventListener("mousedown", () => !inAnotherPane() && takeOver(), true);
			}}
			onMouseDown={(e) => !e.defaultPrevented && takeOver()}
			class={[
				"group",
				{
					active: state.activeGroup === props.index,
					empty: !active(),
					"first-tab-active": Boolean(groupTabs().length && groupTabs()[0] === active()),
				},
			]}
		>
			<Show when={groupTabs().length > 0}>
				<div class="tabs-row">
					<Show when={canScrollLeft() || canScrollRight()}>
						<button
							class="tabs-scroll-btn"
							data-steps=""
							disabled={!canScrollLeft()}
							title="Scroll tabs left"
							aria-label="Scroll tabs left"
							onClick={() => scrollTabsBy(-180)}
						>
							<Icon name="chevron-left" />
						</button>
					</Show>
					<div class={["tabs-scroll-wrap", { "can-left": canScrollLeft(), "can-right": canScrollRight() }]}>
						<div
							ref={(el) => (tabsHost = el)}
							class={["tabs", { "drop-end": dropAt()?.group === props.index && dropAt()?.before === null }]}
							role="tablist"
							aria-label="Open files"
							title="Double-click empty space to open a new untitled file"
							onScroll={updateTabOverflow}
							onWheel={(e) => {
								if (!tabsHost || tabsHost.scrollWidth <= tabsHost.clientWidth) return;
								if (Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
									e.preventDefault();
									tabsHost.scrollLeft += e.deltaY;
									updateTabOverflow();
								}
							}}
							onDblClick={(e) => {
								if (e.target === e.currentTarget) void newUntitled(props.index);
							}}
							// Past the last tab: the dragged one would stand last.
							onDragOver={(e) => dragged && (e.preventDefault(), overTabs(e), markDrop(props.index, null))}
							onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDropAt(null)}
							onDrop={drop}
						>
					<For each={groupTabs()}>
						{(path) => {
							let tabEl: HTMLDivElement | undefined;
							onCleanup(() => {
								if (tabs.get(path) === tabEl) tabs.delete(path);
							});
							return (
							<div
								class={[
									"tab",
									{
										active: active() === path,
										dirty: Boolean(state.dirty[path]),
										conflict: Boolean(state.conflicts[path]),
										pinned: groupPinned().includes(path),
										// Opened for a look by one click in a list: its name is in italics until it is kept.
										preview: groupPreview() === path,
										"read-only": isPathReadOnly(path),
										"drop-before": dropAt()?.group === props.index && dropAt()?.before === path,
									},
								]}
								role="tab"
								draggable="true"
								onDragStart={(e) => {
									dragged = { path, group: props.index };
									// The tab's own kind of thing: outside the app, or on text that does not ask for it, it is nothing.
									e.dataTransfer?.setData(DRAG_TYPE.tab, path);
									// What its targets ask for: a move along a row of tabs, and a copy on a Markdown document, which
									// writes a link to the tab's file. With `move` alone here that drop could never happen.
									if (e.dataTransfer) e.dataTransfer.effectAllowed = effectAllowedFor("tab");
								}}
								onDragEnd={() => {
									dragged = null;
									setDropAt(null);
								}}
								onDragOver={(e) => {
									if (!dragged) return;
									e.preventDefault();
									e.stopPropagation();
									overTabs(e);
									// Over a tab's first half it would stand before that tab, over its second half after it.
									const box = e.currentTarget.getBoundingClientRect();
									const row = groupTabs();
									markDrop(props.index, e.clientX > box.left + box.width / 2 ? (row[row.indexOf(path) + 1] ?? null) : path);
								}}
								ref={(el) => {
									tabEl = el;
									tabs.set(path, el);
								}}
								title={`${isUntitled(path) ? `${base(path)} (unsaved buffer)` : shownPath(path)}${isPathReadOnly(path) ? "\nRead-only workspace folder" : ""}${state.conflicts[path] === "gone" ? "\nNo longer on disk: saving puts it back" : state.conflicts[path] ? "\nChanged on disk since you opened it" : state.dirty[path] ? "\nUnsaved changes" : ""}${groupPreview() === path ? "\nOpened for a look: the next file clicked takes this tab. Double-click the tab, or press Enter on it, to keep it." : ""}`}
								tabindex={active() === path ? 0 : -1}
								aria-label={tabSaid(labels().get(path) ?? base(path), { readOnly: isPathReadOnly(path), preview: groupPreview() === path, pinned: groupPinned().includes(path), conflict: state.conflicts[path], dirty: state.dirty[path] })}
								aria-selected={active() === path ? "true" : "false"}
								aria-haspopup="menu"
								onKeyDown={(e) => e.target === e.currentTarget && onTabKey(e, path)}
								// The keyboard goes to the file, as in VS Code. The arrow keys walk the tabs from Tab or Shift+Tab.
								onClick={(e) => {
									if (!(e.target as Element).closest("button")) focusRequest.fire("editor");
								}}
								onDblClick={() => keepTab(path, props.index)}
								onContextMenu={(e) => {
									e.preventDefault();
									void tabMenu(path, { x: e.clientX, y: e.clientY });
								}}
								onMouseDown={(e) => {
									if (e.button === 1) {
										e.preventDefault();
										e.stopPropagation();
										middleClose.press(path);
									} else if (e.button === 0) {
										middleClose.cancel();
										activate(path);
									} else {
										middleClose.cancel();
									}
								}}
								onMouseLeave={() => middleClose.cancel(path)}
								onMouseUp={(e) => {
									if (e.button !== 1) return;
									e.preventDefault();
									e.stopPropagation();
									middleClose.release(path, () => void closeTab(path, props.index));
								}}
								onAuxClick={(e) => {
									if (e.button !== 1) return;
									e.preventDefault();
									e.stopPropagation();
									middleClose.auxClick(path, () => void closeTab(path, props.index));
								}}
							>
								<FileMark name={base(path)} />
								<span class="name">{labels().get(path) ?? base(path)}</span>
								<Show when={isPathReadOnly(path)}>
									<Icon name="lock" class="tab-lock" />
								</Show>
								<Show when={state.conflicts[path]}>
									<span class="conflict-mark" aria-label={state.conflicts[path] === "gone" ? "no longer on disk" : "changed on disk"}>
										!
									</span>
								</Show>
								<Show when={groupPinned().includes(path) && state.dirty[path]}>
									{/* The cross that turns into a dot is not on a pinned tab: its unsaved changes have a dot of their own. */}
									<span class="pinned-dot" aria-hidden="true">
										<span class="dot" />
									</span>
								</Show>
								<Show when={groupPinned().includes(path)}>
									{/* A pinned tab has a pin where the others have a cross: pressing it lets the tab go. */}
									<button class="pin" tabindex={-1} title="Pinned. Unpin" aria-label={`Unpin ${base(path)}${state.dirty[path] ? " (unsaved changes)" : ""}`} onMouseDown={(e) => e.button !== 1 && e.stopPropagation()} onClick={() => togglePin(path, props.index)}>
										<span class="pin-mark" aria-hidden="true" />
									</button>
								</Show>
								<button
									class="close"
									tabindex={-1}
									title={editorGroupShortcutTooltips(state.settings.keys).closeTitle}
									aria-label={`Close ${base(path)}${state.dirty[path] ? " (unsaved changes)" : ""}`}
									onMouseDown={(e) => e.button !== 1 && e.stopPropagation()}
									onClick={() => void closeTab(path, props.index)}
								>
									<span class="dot" aria-hidden="true" />
									<Icon name="close" class="x" />
								</button>
							</div>
							);
						}}
					</For>
						</div>
					</div>
					<Show when={canScrollLeft() || canScrollRight()}>
						<button
							class="tabs-scroll-btn"
							data-steps=""
							disabled={!canScrollRight()}
							title="Scroll tabs right"
							aria-label="Scroll tabs right"
							onClick={() => scrollTabsBy(180)}
						>
							<Icon name="chevron-right" />
						</button>
					</Show>
				<Show when={active()}>
					<Menu label="File actions" title="File actions: save, format, split, close…" class="tab-menu" items={fileActions}>
						<Icon name="ellipsis" />
					</Menu>
				</Show>
				<Show when={isSsl() && !isPlan() && !showFile()}>
					<div class="mode-switch" role="group" aria-label="View of this script">
						<button
							class={{ on: groupMode() !== "blocks" }}
							aria-pressed={groupMode() !== "blocks" ? "true" : "false"}
							onClick={() => turnTo(() => setEditorMode(props.index, "text"))}
						>
							Text
						</button>
						<button
							class={{ on: groupMode() === "blocks" }}
							aria-pressed={groupMode() === "blocks" ? "true" : "false"}
							onClick={() => turnTo(() => setEditorMode(props.index, "blocks"))}
						>
							Blocks
						</button>
					</div>
				</Show>
				<Show when={isPlan()}>
					<div class="mode-switch" role="group" aria-label="View of this plan">
						<button
							class={{ on: planViewMode() === "source" }}
							aria-pressed={planViewMode() === "source" ? "true" : "false"}
							title="Raw JSON source of this plan"
							onClick={() => turnTo((path) => setPlanMode(path, "source", props.index))}
						>
							Source
						</button>
						<button
							class={{ on: planViewMode() === "text" }}
							aria-pressed={planViewMode() === "text" ? "true" : "false"}
							title="Readable structured list and Focus view of the process"
							onClick={() => turnTo((path) => setPlanMode(path, "text", props.index))}
						>
							Text
						</button>
						<button
							class={{ on: planViewMode() === "chart" }}
							aria-pressed={planViewMode() === "chart" ? "true" : "false"}
							title="Visual interactive flowchart"
							onClick={() => turnTo((path) => setPlanMode(path, "chart", props.index))}
						>
							Chart
						</button>
					</div>
				</Show>
				<Show when={isTabular()}>
					<div class="mode-switch" role="group" aria-label="View of this table">
						<button class={{ on: !showTable() }} aria-pressed={!showTable() ? "true" : "false"} onClick={() => turnTo((path) => setTableTextMode(path, true, props.index))}>
							Text
						</button>
						<button class={{ on: showTable() }} aria-pressed={showTable() ? "true" : "false"} onClick={() => turnTo((path) => setTableTextMode(path, false, props.index))}>
							Table
						</button>
					</div>
				</Show>
				<Show when={isDoc()}>
					<div class="mode-switch" role="group" aria-label="View of this document">
						<button
							class={{ on: mdViewMode() === "source" }}
							aria-pressed={mdViewMode() === "source" ? "true" : "false"}
							title="Raw unformatted Markdown text"
							onClick={() => turnTo((path) => setMarkdownMode(path, "source", props.index))}
						>
							Source
						</button>
						<button
							class={{ on: mdViewMode() === "live" }}
							aria-pressed={mdViewMode() === "live" ? "true" : "false"}
							title={editorGroupShortcutTooltips(state.settings.keys).liveTitle}
							onClick={() =>
								turnTo((path) => {
									if (mdViewMode() === "source") saveSourceAnchor(path);
									setMarkdownMode(path, "live", props.index);
								})
							}
						>
							Live
						</button>
						<button
							class={{ on: mdViewMode() === "read" }}
							aria-pressed={mdViewMode() === "read" ? "true" : "false"}
							title={editorGroupShortcutTooltips(state.settings.keys).readTitle}
							onClick={() =>
								turnTo((path) => {
									if (mdViewMode() === "source") saveSourceAnchor(path);
									setMarkdownMode(path, "read", props.index);
								})
							}
						>
							Read
						</button>
					</div>
				</Show>
				</div>
			</Show>
			<div class="editor-sheet">
				{/* Smooth scroll-collapsing Folio header (ADR 0027): one persistent DOM node, pure sans-serif, clickable breadcrumbs. */}
				<Show when={!showRendered() && !showLive() && !showTable() && !showChart() && !showFile() ? active() : null}>
					{(activeFile) => (
					<nav class={["folio-hdr", { "is-compact": folioCompact() }]} aria-label="File header and breadcrumbs">
						<div class="folio-title-row">
							<div class="folio-title-left">
								<Show when={folioFolder()}>
									<span class="folio-crumb-prefix">
										<span class="folio-crumb-path" title={folioFolder()!}>{folioFolder()}</span>
										<span class="sep">›</span>
									</span>
								</Show>
								<span class="folio-filename">{base(activeFile())}</span>
								<Show when={folioCrumbs().length}>
									<span class="folio-crumb-suffix">
										<For each={folioCrumbs()}>
											{(s) => (
												<>
													<span class="sep">›</span>
													<button class={`crumb kind-${s.kind}`} onClick={() => void openFile(activeFile(), { reveal: { line: s.selectionRange.startLineNumber, column: s.selectionRange.startColumn } })}>
														{s.name}
													</button>
												</>
											)}
										</For>
									</span>
								</Show>
							</div>
							<div class="folio-actions">
								<Show when={activeReadOnly() ? activeFile() : null}>
									{(roPath) => (
									<button
										type="button"
										class="folio-readonly-pill"
										title={`“${(readOnlyFolderForPath(roPath()) ?? folderForPath(roPath()))?.name ?? "This folder"}” is marked read-only. Click to unlock.`}
										aria-label="Read-only folder. Click to unlock."
										onClick={() => {
											const folder = readOnlyFolderForPath(roPath()) ?? folderForPath(roPath());
											if (!folder) return;
											const epoch = workspaceResetEpoch();
											void choose(`Unlock “${folder.name}” so files inside it can be edited?`, ["Make Writable"]).then((ans) => {
												if (ans === "Make Writable" && workspaceResetEpoch() === epoch) void setFolderReadOnly(folder.path, false);
											});
										}}
									>
										<Icon name="lock" />
										<span>Read-only</span>
									</button>
									)}
								</Show>
								<Show when={folioAlert()}>
									{(alert) => (
										<Show
											when={alert().onClick}
											fallback={<span class={`folio-alert ${alert().kind}`} title={alert().title}>{alert().text}</span>}
										>
											<button
												type="button"
												class={`folio-alert ${alert().kind}`}
												title={alert().title}
												onClick={() => alert().onClick?.()}
												style={{ border: 0, cursor: "pointer", display: "inline-flex", "align-items": "center", gap: "4px" }}
											>
												<Show when={alert().icon}>
													{(icon) => <Icon name={icon()} />}
												</Show>
												<span>{alert().text}</span>
											</button>
										</Show>
									)}
								</Show>
								<Show when={isGovernableFile()}>
									<Menu
										floating
										class="folio-docs-menu"
										label={
											governingDocs().length
												? `Governed by ${governingDocs().length} project ${governingDocs().length === 1 ? "document" : "documents"}`
												: "Documents for this file"
										}
										title={
											governingDocs().length
												? `Plans, specs, tickets, and registries for this file (${governingDocs().length})`
												: "No governing docs linked yet — create a decision or question for this code"
										}
										items={governingMenu}
									>
										<Icon name="references" />
										<span>
											{governingDocs().length === 0
												? "Docs"
												: governingDocs().length === 1
													? "1 doc"
													: `${governingDocs().length} docs`}
										</span>
										<Icon name="chevron-down" />
									</Menu>
								</Show>
								<Show when={isSql()}>
									<Show
										when={dialectIndicator().fixed}
										fallback={
											<button
												type="button"
												class="folio-btn folio-dialect-btn"
												title={dialectIndicator().title}
												aria-label={dialectIndicator().ariaLabel}
												aria-haspopup="menu"
												onClick={(e) => void pickSqlDialect(e)}
											>
												<Icon name="database" />
												<span>{dialectIndicator().short}</span>
												<Icon name="chevron-down" />
											</button>
										}
									>
										<span
											class="folio-btn folio-dialect-btn is-fixed"
											title={dialectIndicator().title}
											aria-label={dialectIndicator().ariaLabel}
										>
											<Icon name="database" />
											<span>{dialectIndicator().short}</span>
										</span>
									</Show>
								</Show>
								<Show when={canFormat()}>
									<button
										type="button"
										class="folio-btn"
										disabled={formatDisabled()}
										title={
											formatDisabled()
												? lspStarts() ? "The language server is starting" : "Start or restart the language server to format SSL files"
												: editorGroupShortcutTooltips(state.settings.keys).formatTitle
										}
										aria-label="Format document"
										onClick={runFormat}
									>
										<Icon name="wand" />
										<span>Format</span>
									</button>
								</Show>
							</div>
						</div>
						<div class="folio-sub-wrap">
							<div class="folio-sub-inner">
								<Show when={folioFolder()}>
									<span class="folio-sub-path">{folioFolder()}</span>
								</Show>
								<For each={folioCrumbs()}>
									{(s, i) => (
										<>
											<Show when={folioFolder() || i() > 0}>
												<span class="sep">›</span>
											</Show>
											<button class={`crumb kind-${s.kind}`} onClick={() => void openFile(activeFile(), { reveal: { line: s.selectionRange.startLineNumber, column: s.selectionRange.startColumn } })}>
												{s.name}
											</button>
										</>
									)}
								</For>
							</div>
						</div>
					</nav>
					)}
				</Show>
				{/* Keyed by the file: a view built for one script is never reused for the next. */}
				{/* Each view in a boundary of its own, inside the keyed Show: a view that throws as it is built costs this
				    pane only, and the boundary goes with the view when the tab or the mode changes, so the tab strip
				    above can still close the tab or switch it to Source. */}
				<Show when={showBlocks() && active()} keyed>
					{(path) => (
						<RegionBoundary what="This view" hint={VIEW_FAILED_HINT}>
							<BlocksView path={path} group={props.index} />
						</RegionBoundary>
					)}
				</Show>
				<Show when={showChart() && active()} keyed>
					{(path) => (
						<RegionBoundary what="This view" hint={VIEW_FAILED_HINT}>
							<PlanView path={path} group={props.index} mode={planViewMode() === "text" ? "text" : "chart"} />
						</RegionBoundary>
					)}
				</Show>
				<Show when={(showRendered() || showLive()) && active()} keyed>
					{(path) => (
						<RegionBoundary what="This view" hint={VIEW_FAILED_HINT}>
							<MarkdownLiveEditor path={path} group={props.index} mode={showRendered() ? "read" : "live"} />
						</RegionBoundary>
					)}
				</Show>
				<Show when={showFile() && active()} keyed>
					{(path) => (
						<RegionBoundary what="This view" hint={VIEW_FAILED_HINT}>
							<FileView path={path} />
						</RegionBoundary>
					)}
				</Show>
				<Show when={showTable() && active()} keyed>
					{(path) => (
						<RegionBoundary what="This view" hint={VIEW_FAILED_HINT}>
							<TableView path={path} group={props.index} />
						</RegionBoundary>
					)}
				</Show>
				<div class={["editor-row", { hidden: showBlocks() || showChart() || showRendered() || showLive() || showTable() || showFile() }]}>
					{/* An overview of the whole file, top to bottom, to the left of the line numbers: not marks on the lines in view. */}
					<Show when={active() && active() === activePath() && lineCount() > 0 && flatRegions(symbols()).length ? active() : null}>
						{(activeFile) => (
						<nav class="region-strip" aria-label="Regions in this file, top to bottom" onKeyDown={onStripKey}>
							<For each={flatRegions(symbols())}>
								{({ symbol, depth }, i) => (
									<button
										class="region-band"
										tabindex={i() === 0 ? 0 : -1}
										title={`Region ${symbol.name}: lines ${symbol.range.startLineNumber} to ${symbol.range.endLineNumber}. Click to go there.`}
										aria-label={`Go to region ${symbol.name}, lines ${symbol.range.startLineNumber} to ${symbol.range.endLineNumber}`}
										style={{
											top: `${((symbol.range.startLineNumber - 1) / lineCount()) * 100}%`,
											height: `${Math.max(0.5, ((symbol.range.endLineNumber - symbol.range.startLineNumber + 1) / lineCount()) * 100)}%`,
											// A step in for each region it is inside, up to what the strip has room for.
											left: `${Math.min(depth, 3) * 3}px`,
											background: regionColor(symbol.name),
										}}
										onClick={() => void openFile(activeFile(), { reveal: { line: symbol.selectionRange.startLineNumber, column: 1 } })}
									/>
								)}
							</For>
						</nav>
						)}
					</Show>
					<div
						class="editor-host"
						ref={(el) => {
							host = el;
							el.addEventListener("paste", pastePicture, true);
						}}
						onDragOver={(e) => {
							// A file's row, from the Explorer or the Docs panel: a note of it is written, which is a copy.
							const effect = e.dataTransfer ? dropEffectFor("code-editor", e.dataTransfer.types) : "none";
							if (effect === "none") return;
							e.preventDefault();
							e.stopPropagation();
							e.dataTransfer!.dropEffect = effect;
						}}
						onDrop={(e) => {
							const droppedPath = e.dataTransfer?.getData(DRAG_TYPE["explorer-row"]);
							if (!droppedPath || !editor) return;
							const model = editor.getModel();
							const curPath = active();
							if (!model || !curPath) return;
							if (isPathReadOnly(curPath)) {
								e.preventDefault();
								e.stopPropagation();
								notify("This folder is read-only. Unlock the folder to insert text.");
								return;
							}
							e.preventDefault();
							e.stopPropagation();
							const hit = editor.getTargetAtClientPoint(e.clientX, e.clientY);
							const pos = hit?.position ?? editor.getPosition() ?? new monaco.Position(1, 1);
							const lang = model.getLanguageId();
							const noteLang = droppedNoteLanguage(lang);
							let snippet: string;
							if (lang === "markdown" || isMarkdown(curPath)) {
								const relRaw = relativePath(dirName(curPath), droppedPath).replace(/\\/g, "/");
								const relLink = linkWritten(relRaw, relRaw);
								const droppedDoc = docs().find((d) => d.exists && canonical(d.path) === canonical(droppedPath));
								const title = droppedDoc?.title?.trim() || baseName(droppedPath).replace(/\.[^.]+$/, "") || baseName(droppedPath);
								snippet = `[${title}](${relLink})`;
							} else if (noteLang) {
								const rel =
									state.workspace && isInsideWorkspace(droppedPath)
										? relativeInWorkspace(droppedPath).replace(/\\/g, "/")
										: relativePath(dirName(curPath), droppedPath).replace(/\\/g, "/");
								// Where a comment is in SSL is the grammar's to say, the one the colours come from (ADR 0003).
								// Null where it cannot be known, and then no comment is written (see `droppedFileNote`).
								const insideComment = droppedInComment(
									noteLang,
									pos.lineNumber,
									(n) => model.getLineContent(n),
									pos.column - 1,
									noteLang === "ssl" ? sslCommentSpans : extractCommentSpans,
								);
								const note = droppedFileNote(rel, noteLang, insideComment);
								if (note === null) {
									notify(`${rel} was not written here: its path has “${noteLang === "ssl" ? ";" : "*/"}” in it, which ends a comment in ${noteLang === "ssl" ? "SSL" : "SQL"}.`, "error");
									return;
								}
								snippet = note;
							} else {
								snippet =
									state.workspace && isInsideWorkspace(droppedPath)
										? relativeInWorkspace(droppedPath).replace(/\\/g, "/")
										: relativePath(dirName(curPath), droppedPath).replace(/\\/g, "/");
							}
							const range = new monaco.Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column);
							editor.executeEdits("drop-file", [{ range, text: snippet, forceMoveMarkers: true }]);
							editor.focus();
						}}
					/>
				</div>
				<Show when={!active()}>
					<div
						class="empty-group"
						onDblClick={(e) => {
							if (e.target === e.currentTarget) void newUntitled(props.index);
						}}
					>
						<Start />
					</div>
				</Show>
			</div>
		</section>
	);
}

export const activeEditor = () => editors[state.activeGroup];
export { activePath };
