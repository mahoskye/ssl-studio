// Blocks mode: a Script & Procedure Card Workbench over the open SSL file —
// structured file overview, class card, color-coded region lanes, rich procedure
// cards with doc summaries, visibility/parameter/call chips, cross-region drag
// reordering, and clean line-numbered code expanded on demand. Always a view of
// the text, never a copy: every edit hits the Monaco model directly so one undo
// stack serves both modes (ADR 0002).
import { appMade } from "../editor/appMade";
import { Icon, type IconName } from "../Icon";
import { Menu, type MenuItem } from "../Menu";
import { createEffect, createMemo, createSignal, createStore, flush, For, Match, onCleanup, reconcile, Show, Switch, untrack } from "solid-js";
import { createAsyncQuery } from "../asyncQuery";
import { findCodeCitations } from "../../shared/codeCitations";
import { snippetAsText, TEMPLATES } from "../../shared/houseStyle";
import { dirName, joinPath, resolvePath } from "../../shared/paths";
import { isCatalog } from "../../shared/projectDocs";
import type { DocFile } from "../../shared/protocol";
import { codeMatchesRef, docsGoverningFile } from "../../shared/workContext";
import { backend } from "../backend";
import { chosenAt } from "../chosenAt";
import { sayNotPutIn } from "../notPutIn";
import { docAuditData } from "../docAudit";
import { monaco } from "../editor/monaco";
import { editors } from "../editor/EditorGroup";
import { keptByPath } from "../editor/places";
import { regionColor } from "../editor/regions";
import { lspAnswering, session } from "../lsp/session";
import { ask, choose, quickPick, type QuickPickOption } from "../dialogs";
import { noteCursor } from "../navigation";
import { docs, isMarkdown } from "../project";
import { canonical, dismiss, documents, folderForPath, holdsPendingEdit, isInsideWorkspace, isPathReadOnly, notify, onWorkspaceFullReset, openFile, readOnlyFolderForPath, relativeInWorkspace, resolveLiveSettingsForPath, setState, saidNow, state, workspaceKey, workspaceResetEpoch } from "../state";
import { displayKeyForPlatform, isMacPlatform } from "../keys";
import { keyboardIsLostIn } from "../keyboardHome";
import { typedBox } from "../typedBox";
import { keyboardIsFree, registerBlocksView, unregisterBlocksView, type BlocksBridgeHandle } from "./blocksBridge";
import {
	baseIndentOf,
	canRelocateSpan,
	cardMove,
	cardOf,
	cardsToRegion,
	changedLines,
	chooseCardPlacement,
	collectVisibleBlocks,
	cutOut,
	dedentForDisplay,
	dropLine,
	editBoxHeight,
	editedLines,
	extractScriptCalls,
	foldsOf,
	formatStaysWithin,
	gatherCards,
	hasInlineEditDrifted,
	indentForDrop,
	insertionAt,
	insertionLineFor,
	keepDepth,
	lineAfter,
	linesToDelete,
	linesWithEdits,
	openFolds,
	parseBannerSummary,
	parseClassSummary,
	parseDocBlockSummary,
	parseParamDefaults,
	parseVisibilityAnnotation,
	newProcedureAt,
	nodePlaces,
	procedureGroups,
	rawSpans,
	regionNameRefusal,
	regionsOf,
	resolveBlockKeyAction,
	resolveRelocateTarget,
	resolveVisibleSelectionKey,
	shownLine,
	splitHeader,
	staleNotice,
	staleReason,
	stepCards,
	summarizeEntryNodes,
	treeFromSyntax,
	type CardCallRef,
	type CardCallerRef,
	type CardHeads,
	type EntryCardDescriptor,
	type FoldMemory,
	type Node,
	type NodePlace,
	type ProcCallInfo,
	type Span,
} from "./model";

import { ticketRefsIn, type TicketSegment } from "../../shared/editorDocHelpers";
export { ticketRefsIn, type TicketSegment };

const CARD_DRAG_MIME = "application/x-ssl-studio-card";
type DraggedCardPayload = { path: string; kind: "procedure" | "region"; start: number; end: number; focusStart: number; name?: string };
type CardDropTarget = { targetLine: number; anchorStart: number; edge: "above" | "below" | "end"; label: string };

type BlockPlanBadge = { path: string; title: string; steps: number };
type BlockDocCitation = { docPath: string; docTitle: string; docLine: number; from: number; to: number; drifted?: boolean };

async function readWorkspaceText(path: string): Promise<string> {
	const open = documents.get(canonical(path));
	if (open) return open.model.getValue();
	return backend.read(path).then((r) => (r.binary ? "" : r.text), () => "");
}

function collectProcedureNames(node: Node): string[] {
	const names: string[] = [];
	const walk = (n: Node) => {
		if (n.kind === "procedure" && n.name) names.push(n.name.toLowerCase());
		for (const c of n.children) walk(c);
	};
	walk(node);
	return names;
}

// What is folded outlives the view, which is made anew for each tab and each switch to Blocks (`FoldMemory`, model.ts).
const collapsedByPath: FoldMemory = keptByPath(new Map());
/** Which cards have their embedded code pane expanded on demand, remembered per file across tab/mode switches. */
const codeOpenByPath = keptByPath(new Map<string, Set<string>>());
/** Scroll position in Blocks mode, remembered per file so Back returns to the exact place. */
const scrollTopByPath = keptByPath(new Map<string, number>());
let collapsedRoot: string | undefined;
const [blocksResetEpoch, setBlocksResetEpoch] = createSignal(0);

/** What was seen on the cards of each file, for the comments in its first lines (`CardHeads`, model.ts). */
const headsByPath = keptByPath(new Map<string, CardHeads>());
/** Several chosen procedures, by the lines they begin in, and the one that Shift chooses from. */
type Several = { lines: number[]; from?: number };
/** The block that was chosen before and after an edit made here, and all of them when there were several. */
const chosenCards = chosenAt<Span & { several?: Several }>();
const linesText = (n: number) => `${n} ${n === 1 ? "line" : "lines"}`;
const proceduresText = (region: Node) => {
	const n = region.children.filter((c) => c.kind === "procedure").length;
	return `${n} ${n === 1 ? "procedure" : "procedures"}`;
};

/** Clears module-level Blocks session caches on full workspace switch/close, even when BlocksView is unmounted. */
export function resetBlocksSessionCache(): void {
	collapsedByPath.clear();
	headsByPath.clear();
	codeOpenByPath.clear();
	scrollTopByPath.clear();
	collapsedRoot = undefined;
	setBlocksResetEpoch((v) => v + 1);
}
onWorkspaceFullReset(resetBlocksSessionCache);

/** Dynamic platform-aware shortcut hints for Blocks View controls (C3-Q1). */
export function blocksShortcutLabels(mac = isMacPlatform()) {
	const find = displayKeyForPlatform("ctrl+f", mac);
	const undo = displayKeyForPlatform("ctrl+z", mac);
	const alt = mac ? "Option" : "Alt";
	return {
		find,
		undo,
		alt,
		moveUp: `Move up (${alt}+Up)`,
		moveDown: `Move down (${alt}+Down)`,
		filter: `Filter regions and procedures (${find})`,
		overview: `Script structure overview. ${find} filters; Shift+Up/Down chooses several; ${alt}+Up/Down moves, into regions and out; Enter toggles code; ${undo} undoes.`,
	};
}

/** Respects `prefers-reduced-motion: reduce` before smooth-scrolling cards into view (CTR-11). */
export function preferredScrollBehavior(): ScrollBehavior {
	return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ? "auto" : "smooth";
}

function codeOpenFor(path: string): Set<string> {
	let set = codeOpenByPath.get(path);
	if (!set) codeOpenByPath.set(path, (set = new Set()));
	return set;
}

/** Theme-coloured HTML for a few lines of SSL, through the same tokenizer as the editor. */
function Code(props: { text: string }) {
	// One string for the source: text that reads the same is not coloured again, however often it is asked for.
	const [html] = createAsyncQuery(
		() => `${state.settings.theme}\u0000${state.settings.themeMaterial ?? ""}\u0000${props.text}`,
		(source) => monaco.editor.colorize(source.slice(source.indexOf("\u0000", source.indexOf("\u0000") + 1) + 1), "ssl", { tabSize: 4 }),
	);
	return <code ref={appMade} class="block-code" innerHTML={html() ?? ""} />;
}

export function BlocksView(props: { path: string; group: number }) {
	const doc = () => documents.get(props.path);
	const [tree, setTree] = createStore<{ root: Node | null }>({ root: null });
	const [version, setVersion] = createSignal(0);
	/**
	 * Bumped each time the tree is read again. A block's text is cut from the
	 * document by the block's lines; when an edit changes the words and not the
	 * lines, the tree comes back the same, and without this the block would go
	 * on showing what it said before.
	 */
	const [read, setRead] = createSignal(0);
	const [treePath, setTreePath] = createSignal<string | null>(null);
	const [editing, setEditing] = createSignal<string | null>(null);
	const [rawDropAt, setDropAt] = createSignal<number | null>(null);
	const [draggingCard, setDraggingCard] = createSignal<DraggedCardPayload | null>(null);
	const [cardDrop, setCardDrop] = createSignal<CardDropTarget | null>(null);
	// When dragging a card, unified top/bottom seam placement (`cardDrop`) owns all visual feedback;
	// `dropAt` remains active for Palette snippet / external text drops.
	const dropAt = () => (draggingCard() ? null : rawDropAt());
	const isCardDrop = (start: number, edge: "above" | "below" | "end") => {
		const cd = cardDrop();
		return Boolean(cd && cd.anchorStart === start && cd.edge === edge);
	};
	const [filterOpen, setFilterOpen] = createSignal(false);
	const [filterText, setFilterText] = createSignal("");
	const [rawBannerOpen, setRawBannerOpen] = createSignal(false);
	const [codeOpenVersion, setCodeOpenVersion] = createSignal(0);
	const [markersVersion, setMarkersVersion] = createSignal(0);
	let filterInput: HTMLInputElement | undefined;
	/** Why the structure could not be read, when it could not: said in the view, with a way to try again. */
	const [failed, setFailed] = createSignal<string | null>(null);
	const collapsed = () => foldsOf(collapsedByPath, props.path);
	const [collapseVersion, setCollapseVersion] = createSignal(0);
	// A fold is kept by the block's place in the structure (`fold`, model.ts), not by its line: kept by line, the
	// folds sat on other blocks as soon as a line was added or removed above them. A leaf has no fold to keep.
	const isFolded = (fold: string | undefined) => (collapseVersion(), Boolean(fold && collapsed().has(fold)));
	const isCollapsed = (n: Node) => isFolded(n.fold);
	const toggleFold = (fold: string | undefined) => {
		if (!fold) return;
		collapsed().has(fold) ? collapsed().delete(fold) : collapsed().add(fold);
		setCollapseVersion((v) => v + 1);
	};
	const toggle = (n: Node) => toggleFold(n.fold);
	/** The chosen procedures when there are several, by their folds: the names stay when the lines move. */
	const [chosenFolds, setChosenFolds] = createSignal<ReadonlySet<string>>(new Set());
	/** The one that Shift chooses from. */
	let chosenFrom: string | undefined;
	const chooseOne = () => void (untrack(chosenFolds).size && setChosenFolds(new Set<string>()));
	/**
	 * Where the chosen procedures stand in a text that was changed here, until its blocks are read. Their names do not
	 * say it: of two procedures with one name each is known by its place among them, and a move changes that.
	 */
	let chosenThere: (Several & { version: number }) | undefined;
	/** Chooses the same procedures in the blocks that are read now. Changed elsewhere, a text with two of one name does not say which is which, and none stays chosen but the one the cursor is on. */
	const chooseAgain = (root: Node, version: number) => {
		const there = chosenThere?.version === version ? chosenThere : undefined;
		const folds = untrack(chosenFolds);
		chosenThere = undefined;
		if (!there && (!folds.size || version === treeVersionId)) return;
		const proceduresOf = (from: Node) => [...nodePlaces(from).keys()].filter((n) => n.kind === "procedure");
		const now = proceduresOf(root);
		if (there) {
			chosenFrom = now.find((n) => n.start === there.from)?.fold;
			return void setChosenFolds(new Set(now.filter((n) => there.lines.includes(n.start)).map((n) => n.fold!)));
		}
		const twice = (all: Node[]) => all.some((n) => folds.has(n.fold!) && all.some((other) => other !== n && other.name === n.name));
		if (twice(now) || (tree.root && twice(proceduresOf(tree.root)))) chooseOne();
	};
	const isCodeOpen = (key: string) => (codeOpenVersion(), codeOpenFor(props.path).has(key));
	const toggleCodeOpen = (key: string) => {
		const set = codeOpenFor(props.path);
		set.has(key) ? set.delete(key) : set.add(key);
		setCodeOpenVersion((v) => v + 1);
	};

	let blocksDisposed = false;
	let editStartVersion = -1;
	let editStartEpoch = -1;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let reqSeq = 0;
	let treeVersionId = -1;
	/** When the text was last changed, here or elsewhere. */
	let changedAt = 0;
	const refreshNow = () => {
		clearTimeout(timer);
		timer = undefined;
		setVersion((v) => v + 1);
	};
	onCleanup(() => {
		blocksDisposed = true;
		reqSeq++;
		clearTimeout(timer);
		timer = undefined;
	});
	// Clear per-file fold & expanded-code memory when switching workspaces.
	const workspaceRoot = createMemo(() => workspaceKey() || state.workspace?.root);
	createEffect(
		() => workspaceRoot(),
		(root) => {
			if (collapsedRoot !== undefined && collapsedRoot !== root) {
				collapsedByPath.clear();
				headsByPath.clear();
				codeOpenByPath.clear();
				scrollTopByPath.clear();
				setCollapseVersion((v) => v + 1);
				setCodeOpenVersion((v) => v + 1);
			}
			collapsedRoot = root;
		},
	);
	// Reset workbench filter, open inline editor, and any in-flight drag state when switching to another file.
	createEffect(
		() => props.path,
		() => {
			editStartVersion = -1;
			editStartEpoch = -1;
			setEditing(null);
			setFilterText("");
			setFilterOpen(false);
			setRawBannerOpen(false);
			setDraggingCard(null);
			setCardDrop(null);
			setDropAt(null);
		},
		{ defer: true },
	);
	// Track live Monaco diagnostic markers for this file so cards show real error/warning badges.
	createEffect(
		() => props.path,
		(path) => {
			const model = documents.get(path)?.model;
			if (!model || model.isDisposed()) return;
			const uriStr = model.uri.toString();
			const sub = monaco.editor.onDidChangeMarkers((uris) => {
				if (uris.some((u) => u.toString() === uriStr)) setMarkersVersion((v) => v + 1);
			});
			setMarkersVersion((v) => v + 1);
			return () => sub.dispose();
		},
	);
	const pathAndLsp = createMemo(() => `${props.path}\u0000${state.lsp.state}\u0000${blocksResetEpoch()}`);
	createEffect(
		() => ({ key: pathAndLsp(), path: props.path }),
		({ path }) => {
			treeVersionId = -1;
			const model = documents.get(path)?.model;
			if (!model || model.isDisposed()) return;
			const sub = model.onDidChangeContent(() => {
				changedAt = performance.now();
				clearTimeout(timer);
				timer = setTimeout(() => setVersion((v) => v + 1), 300);
			});
			refreshNow();
			return () => {
				clearTimeout(timer);
				timer = undefined;
				sub.dispose();
			};
		},
	);
	createEffect(
		() => ({ version: version(), path: props.path, lspRunning: state.lsp.state === "running" }),
		({ path, lspRunning }) => {
			const req = ++reqSeq;
			const model = documents.get(path)?.model;
			if (!model || model.isDisposed()) return;
			if (!lspRunning) {
				setFailed(null);
				return;
			}
			const startVersion = model.getVersionId();
			const startEpoch = workspaceResetEpoch();
			const stale = () => blocksDisposed || req !== reqSeq || workspaceResetEpoch() !== startEpoch || model.isDisposed() || untrack(doc)?.model !== model || model.getVersionId() !== startVersion;
			void (async () => {
				try {
					await session.waitReady().catch(() => {});
					if (stale()) return;
					if (state.lsp.state !== "running") {
						setFailed(null);
						return;
					}
					// The server's own parse (L1): statement-level chips, arms, unreadable spans.
					const [result, symbols] = await Promise.all([
						session.request("ssl/syntaxTree", { textDocument: { uri: model.uri.toString() } }),
						session.documentSymbols(model).catch(() => []),
					]);
					if (stale()) return;
					// Parameter names come from the outline, which lists them per procedure.
					const params = new Map<string, string[]>();
					const walk = (list: monaco.languages.DocumentSymbol[]) =>
						list.forEach((s) => (s.kind === monaco.languages.SymbolKind.Function || s.kind === monaco.languages.SymbolKind.Method ? params.set(s.name, (s.children ?? []).map((c) => c.name)) : walk(s.children ?? [])));
					walk(symbols);
					if (!headsByPath.has(path)) headsByPath.set(path, new Map());
					const root = treeFromSyntax(model.getLinesContent(), result?.nodes ?? [], (name) => params.get(name), headsByPath.get(path));
					// The answer is for the text as it was when asked: a file closed, edited, or swapped since is not this one.
					if (stale()) return;
					chooseAgain(root, startVersion);
					treeVersionId = startVersion;
					setFailed(null);
					setTree((s) => {
						if (s.root && s.root.key === root.key) reconcile(root, "key")(s.root);
						else s.root = root;
					});
					setTreePath(path);
					setRead((v) => v + 1);
					// The banner opens folded; long files open as a region outline. Once for a file, the first time it is
					// read: set by each new view, as it was, the folds the user had opened were closed again on every way back.
					if (openFolds(collapsedByPath, path, root, model.getLineCount())) setCollapseVersion((v) => v + 1);
				} catch (e: any) {
					if (stale()) return;
					if (state.lsp.state !== "running") {
						setFailed(null);
						return;
					}
					treeVersionId = -1;
					setTree((s) => {
						s.root = null;
					});
					setFailed(String(e?.message ?? e));
				}
			})();
		},
	);

	// The tree is read a moment after the text changes, so a node can point past the
	// end of a file that just got shorter. Such a node shows nothing until the next read.
	const within = (n: Span) => {
		const model = doc()?.model;
		return Boolean(model && !model.isDisposed() && n.start >= 1 && n.end <= model.getLineCount());
	};
	const lines = (n: Span) => (read(), within(n) ? doc()!.model.getValueInRange(new monaco.Range(n.start, 1, n.end, doc()!.model.getLineMaxColumn(n.end))) : "");
	const firstLine = (n: Node) => (read(), within(n) ? doc()!.model.getLineContent(n.start) : "");
	// Worked out once for each change, however many rows ask: a row that worked it out for itself cost the whole tree.
	const selectedKey = () => selectedKeyMemo();
	const findSelectedKey = () => {
		// Follows the text cursor of whichever group shows this file: side by side, the blocks track the text.
		const active = state.groups[state.activeGroup]?.active;
		if (!tree.root || active !== props.path) return null;
		return resolveVisibleSelectionKey(
			tree.root,
			state.cursor.line,
			visible(),
			(node) => ownerProcedureOf(node)?.key ?? entryByNodeKey().get(node.key)?.anchorKey ?? bannerOwnerByKey().get(node.key) ?? null,
		);
	};
	const clampLine = (line: number) => {
		const model = doc()?.model;
		const lineCount = model && !model.isDisposed() ? model.getLineCount() : Math.max(1, line);
		return Math.max(1, Math.min(line, lineCount));
	};
	/** Records the current Blocks scroll & card anchor on the Back/Forward trail before leaving Blocks mode or this file. */
	const leaveBlocksForNav = (anchorLine?: number) => {
		if (scroller) scrollTopByPath.set(props.path, scroller.scrollTop);
		const backLine = clampLine(anchorLine ?? state.cursor.line ?? 1);
		noteCursor({ path: props.path, line: backLine, column: 1 });
	};
	const select = (n: Span, focusText = false, anchorLine?: number) => {
		const editor = editors[props.group];
		const line = clampLine(n.start);
		if (focusText) leaveBlocksForNav(anchorLine ?? state.cursor.line ?? line);
		setState((s) => {
			s.activeGroup = props.group;
			s.cursor = { line, column: 1 };
			if (focusText && s.groups[props.group]) s.groups[props.group]!.mode = "text";
		});
		// Keep a collapsed caret (nothing selected) so jumping to Text never highlights the whole block or comment.
		editor?.setPosition({ lineNumber: line, column: 1 });
		if (focusText) {
			queueMicrotask(() => {
				editor?.setPosition({ lineNumber: line, column: 1 });
				editor?.revealLineInCenter(line);
				editor?.focus();
				noteCursor({ path: props.path, line, column: 1 });
			});
		}
	};

	const runBlockCommand = (n: Node, commandId: string) => {
		select(n);
		// Citation, decision, and agent-ask commands operate on the block's full line span.
		const editor = editors[props.group];
		const model = doc()?.model;
		const startPath = props.path;
		const startWs = workspaceRoot();
		const startEpoch = workspaceResetEpoch();
		if (model && !model.isDisposed()) {
			const lineCount = model.getLineCount();
			const start = Math.max(1, Math.min(n.start, lineCount));
			const end = Math.max(start, Math.min(n.end, lineCount));
			editor?.setSelection(new monaco.Range(start, 1, end, model.getLineMaxColumn(end)));
		}
		void import("../commands").then((m) => {
			if (blocksDisposed || untrack(() => props.path) !== startPath || untrack(() => workspaceRoot()) !== startWs || workspaceResetEpoch() !== startEpoch) return;
			if (model && (model.isDisposed() || untrack(doc)?.model !== model)) return;
			return m.runCommand(commandId);
		});
	};

	// Workspace ticket lookup for clickable ticket pills in file banners & comments.
	const ticketLookup = createMemo(() => {
		const byKey = new Map<string, DocFile>();
		const keys: string[] = [];
		for (const d of docs()) {
			if (!d.exists || d.group !== "tickets" || isCatalog(d) || !d.ticket) continue;
			byKey.set(d.ticket.toLowerCase(), d);
			keys.push(d.ticket);
		}
		return { byKey, keys };
	});

	const TicketLinkedText = (p: { text: string }) => (
		<For each={ticketRefsIn(p.text, ticketLookup().keys)}>
			{(seg) => {
				if (!seg.ticket) return seg.text;
				const ticketDoc = () => ticketLookup().byKey.get(seg.ticket!.toLowerCase());
				return (
					<Show when={ticketDoc()} fallback={seg.text}>
						{(td) => (
							<button
								type="button"
								class="block-ticket-pill"
								title={`${td().ticket}${td().title ? `: ${td().title}` : ""}${td().status ? ` (${td().status})` : ""} — click to open ticket`}
								onClick={(e) => {
									e.stopPropagation();
									leaveBlocksForNav();
									void openFile(td().path);
								}}
							>
								{seg.text}
							</button>
						)}
					</Show>
				);
			}}
		</For>
	);

	// Governing Plan & Doc citation trace data for subtle badges on procedure and region cards.
	const govFingerprint = createMemo(() => {
		const folderRoot = folderForPath(props.path)?.path ?? state.workspace?.root;
		const relInWs = relativeInWorkspace(props.path);
		const gov = docsGoverningFile(docs(), props.path, folderRoot, [], relInWs);
		return `${props.path}|${workspaceRoot() ?? ""}|${blocksResetEpoch()}|${state.treeVersion}|${gov.map((g) => g.file.path).join(",")}`;
	});
	const [traceData] = createAsyncQuery(govFingerprint, async () => {
		const { path, wsRoot, allDocs, startEpoch } = untrack(() => ({
			path: props.path,
			wsRoot: state.workspace?.root,
			allDocs: docs(),
			startEpoch: workspaceResetEpoch(),
		}));
		const { folderRoot, relInWs } = untrack(() => ({
			folderRoot: folderForPath(path)?.path ?? wsRoot,
			relInWs: relativeInWorkspace(path).replace(/\\/g, "/"),
		}));
		const relInWsLower = relInWs.toLowerCase();
		const gov = docsGoverningFile(allDocs, path, folderRoot, [], relInWs);
		const planByProc = new Map<string, BlockPlanBadge[]>();
		const citations: BlockDocCitation[] = [];
		const canonSelf = canonical(path);
		const stillHere = () => !blocksDisposed && workspaceResetEpoch() === startEpoch && untrack(() => props.path) === path;
		const matchesScriptRef = (ref: string) => {
			if (codeMatchesRef(path, ref, folderRoot, relInWs)) return true;
			if (wsRoot && wsRoot !== folderRoot && codeMatchesRef(path, ref, wsRoot, relInWs)) return true;
			const cleanRef = ref.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
			return Boolean(relInWsLower && cleanRef === relInWsLower);
		};

		for (const g of gov) {
			if (!stillHere()) return { planByProc: new Map<string, BlockPlanBadge[]>(), citations: [] as BlockDocCitation[] };
			if (g.file.group === "plans") {
				const raw = await readWorkspaceText(g.file.path);
				if (!stillHere()) return { planByProc: new Map<string, BlockPlanBadge[]>(), citations: [] as BlockDocCitation[] };
				if (!raw) continue;
				try {
					const parsed = JSON.parse(raw) as {
						title?: string;
						nodes?: { id?: string; text?: string; ref?: string }[];
						targets?: (string | { script?: string; path?: string; procedures?: string[] })[];
						built?: { units?: { name?: string; script?: string; nodes?: string[] }[] };
					};
					const title = parsed.title || g.file.title || g.file.name.replace(/\.plan\.json$/i, "");
					const addProc = (procName: string, steps: number) => {
						const k = procName.toLowerCase();
						const arr = planByProc.get(k) ?? [];
						const existing = arr.find((x) => canonical(x.path) === canonical(g.file.path));
						if (existing) existing.steps = Math.max(existing.steps, steps);
						else arr.push({ path: g.file.path, title, steps });
						planByProc.set(k, arr);
					};
					for (const u of parsed.built?.units ?? []) {
						if (!u?.name) continue;
						if (u.script && !matchesScriptRef(u.script)) continue;
						addProc(u.name, Array.isArray(u.nodes) ? u.nodes.length : 0);
					}
					for (const t of parsed.targets ?? []) {
						if (typeof t === "object" && t && Array.isArray(t.procedures)) {
							const scriptRef = t.script ?? t.path ?? "";
							if (scriptRef && !matchesScriptRef(scriptRef)) continue;
							for (const pName of t.procedures) if (typeof pName === "string") addProc(pName, 0);
						}
					}
					for (const node of parsed.nodes ?? []) {
						if (!node?.ref) continue;
						const tail = node.ref.split(".").pop();
						if (tail) addProc(tail, 1);
					}
				} catch {
					// Ignore malformed plan JSON.
				}
			} else if (isMarkdown(g.file.path)) {
				const text = await readWorkspaceText(g.file.path);
				if (!stillHere()) return { planByProc: new Map<string, BlockPlanBadge[]>(), citations: [] as BlockDocCitation[] };
				if (!text) continue;
				const docTitle =
					g.file.ticket && g.file.title && !g.file.title.startsWith(g.file.ticket)
						? `${g.file.ticket}: ${g.file.title}`
						: g.file.title || g.file.name;
				for (const cit of findCodeCitations(text)) {
					if (!cit.file) continue;
					let matches = matchesScriptRef(cit.file);
					if (!matches && (wsRoot || folderRoot)) {
						const resolved = cit.file.startsWith("/")
							? joinPath(wsRoot || folderRoot || "", ...cit.file.split("/").filter(Boolean))
							: resolvePath(dirName(g.file.path), cit.file);
						if (isInsideWorkspace(resolved) && canonical(resolved) === canonSelf) matches = true;
					}
					if (matches) {
						citations.push({ docPath: g.file.path, docTitle, docLine: cit.line, from: cit.from, to: cit.to });
					}
				}
			}
		}
		return { planByProc, citations };
	});

	const allFileCitations = createMemo<BlockDocCitation[]>(() => {
		const base = traceData()?.citations ?? [];
		const canonSelf = canonical(props.path);
		const auditIssues = (docAuditData().citationIssues ?? []).filter((c) => canonical(c.targetPath) === canonSelf);
		if (!auditIssues.length) return base;
		const merged = base.map((c) => {
			const drifted = auditIssues.some((i) => canonical(i.docPath) === canonical(c.docPath) && i.docLine === c.docLine);
			return drifted ? { ...c, drifted: true } : c;
		});
		const allDocs = docs();
		for (const issue of auditIssues) {
			const exists = merged.some((c) => canonical(c.docPath) === canonical(issue.docPath) && c.docLine === issue.docLine);
			if (!exists) {
				const d = allDocs.find((f) => canonical(f.path) === canonical(issue.docPath));
				merged.push({
					docPath: issue.docPath,
					docTitle: d?.title || d?.name || issue.docPath,
					docLine: issue.docLine,
					from: issue.citation.from,
					to: issue.citation.to,
					drifted: true,
				});
			}
		}
		return merged;
	});

	const badgesFor = (n: Node): { plans: BlockPlanBadge[]; docs: BlockDocCitation[] } => {
		if (n.kind !== "procedure" && n.kind !== "region") return { plans: [], docs: [] };
		const planMap = traceData()?.planByProc;
		const planSeen = new Map<string, BlockPlanBadge>();
		if (planMap) {
			const procNames = n.kind === "procedure" ? (n.name ? [n.name.toLowerCase()] : []) : collectProcedureNames(n);
			for (const name of procNames) {
				for (const badge of planMap.get(name) ?? []) {
					const k = canonical(badge.path);
					if (!planSeen.has(k)) planSeen.set(k, badge);
				}
			}
		}
		const docSeen = new Map<string, BlockDocCitation>();
		for (const cit of allFileCitations()) {
			if (cit.from > n.end || cit.to < n.start) continue;
			const k = canonical(cit.docPath);
			const prev = docSeen.get(k);
			if (!prev || (cit.drifted && !prev.drifted)) docSeen.set(k, cit);
		}
		return { plans: [...planSeen.values()], docs: [...docSeen.values()] };
	};

	// Live call relationships from starlims-lsp (`ssl/callGraph`) for procedure & entry cards.
	const [callsRetry, setCallsRetry] = createSignal(0);
	let callsRetryTimer: ReturnType<typeof setTimeout> | undefined;
	let callsDisposed = false;
	onCleanup(() => {
		callsDisposed = true;
		clearTimeout(callsRetryTimer);
		callsRetryTimer = undefined;
	});
	createEffect(
		() => props.path,
		() => {
			clearTimeout(callsRetryTimer);
			callsRetryTimer = undefined;
			setCallsRetry(0);
		},
		{ defer: true },
	);
	const [scriptCalls] = createAsyncQuery(
		() => (state.lsp.state === "running" && session.supports("ssl/callGraph") ? `${props.path}\u0000${blocksResetEpoch()}\u0000${read()}\u0000${callsRetry()}` : ""),
		async (): Promise<Map<string, ProcCallInfo>> => {
			const { path, model, attempt, startWs, startEpoch } = untrack(() => ({
				path: props.path,
				model: doc()?.model,
				attempt: callsRetry(),
				startWs: workspaceRoot(),
				startEpoch: workspaceResetEpoch(),
			}));
			if (!model || model.isDisposed()) return new Map();
			const res = await session.request("ssl/callGraph", { textDocument: { uri: model.uri.toString() } }).catch(() => null);
			if (callsDisposed || blocksDisposed || untrack(() => props.path) !== path || untrack(() => workspaceRoot()) !== startWs || workspaceResetEpoch() !== startEpoch) return new Map();
			if (res?.indexing && attempt < 5) {
				clearTimeout(callsRetryTimer);
				callsRetryTimer = setTimeout(() => {
					if (!callsDisposed && !blocksDisposed && untrack(() => props.path) === path && untrack(() => workspaceRoot()) === startWs && workspaceResetEpoch() === startEpoch) {
						setCallsRetry((v) => v + 1);
					}
				}, 600);
			}
			return extractScriptCalls(res, path, (uri) => monaco.Uri.parse(uri).fsPath, canonical);
		},
	);

	// Live Monaco diagnostics tallied per card span.
	const fileMarkers = createMemo(() => {
		markersVersion();
		const model = doc()?.model;
		if (!model || model.isDisposed()) return [] as monaco.editor.IMarker[];
		return monaco.editor.getModelMarkers({ resource: model.uri });
	});
	const diagnosticsIn = (span: Span) => {
		let errors = 0;
		let warnings = 0;
		let firstLine = 0;
		for (const m of fileMarkers()) {
			if (m.startLineNumber > span.end || m.endLineNumber < span.start) continue;
			if (m.severity === monaco.MarkerSeverity.Error) {
				errors++;
				if (!firstLine) firstLine = m.startLineNumber;
			} else if (m.severity === monaco.MarkerSeverity.Warning) {
				warnings++;
				if (!firstLine) firstLine = m.startLineNumber;
			}
		}
		return { errors, warnings, firstLine };
	};

	const isTreeFresh = (model: monaco.editor.ITextModel | undefined): model is monaco.editor.ITextModel =>
		Boolean(model && !model.isDisposed() && model.getVersionId() === treeVersionId);
	/**
	 * Whether the blocks can be changed now, saying why when they cannot: the tree is not of the text as it stands
	 * (the language server is starting or stopped, or an edit has not been read yet), so the lines it names may not
	 * be the block's. Said, because a move, a delete, a wrap or a drop that did nothing without a word read as broken.
	 */
	const canChange = (model: monaco.editor.ITextModel | undefined): model is monaco.editor.ITextModel => {
		// A file that is closed has no blocks to change, and nothing to say.
		const open = Boolean(model && !model.isDisposed());
		if (isPathReadOnly(props.path)) {
			if (open) {
				const folder = readOnlyFolderForPath(props.path) ?? folderForPath(props.path);
				notify(`“${folder?.name ?? "This folder"}” is marked read-only. Unlock the folder to edit blocks.`);
			}
			return false;
		}
		if (isTreeFresh(model)) return true;
		if (open) notify(staleNotice(staleReason(state.lsp.state, session.answering), "change"));
		return false;
	};
	/** The text's version as this view's own last edit left it, and when: a tree behind only that is already being read again. */
	let ownEditVersion = -1;
	let ownEditAt = 0;
	/** How long a tree is taken to be on its way after an edit made here; one not read by then is said to be behind. */
	const READ_WITHIN_MS = 2000;
	const noteOwnEdit = () => {
		ownEditVersion = doc()?.model.getVersionId() ?? -1;
		ownEditAt = performance.now();
	};
	/** The card an edit is made on, and the one that is chosen after it, or several: undo and redo come back to them. */
	const editBegins = (span: Span) => chosenCards.before(doc()?.model, { start: span.start, end: span.end, several: severalNow() });
	const editEnds = (span: Span, several?: Several) => {
		chosenCards.after(doc()?.model, { start: span.start, end: span.end, several });
		chooseThere(several);
	};
	const severalNow = (): Several | undefined => (chosen().length ? { lines: chosen().map((n) => n.start), from: chosen().find((n) => n.fold === chosenFrom)?.start } : undefined);
	/** The same ones where their lines have gone. */
	const severalAt = (several: Several | undefined, line: (was: number) => number): Several | undefined => several && { lines: several.lines.map(line), from: several.from && line(several.from) };
	/** These are the chosen ones in the text as it is now, or with none the one alone that the cursor is on. */
	const chooseThere = (several: Several | undefined) => {
		const model = doc()?.model;
		chosenThere = several && model && !model.isDisposed() ? { ...several, version: model.getVersionId() } : undefined;
		if (!chosenThere) chooseOne();
	};
	/** One step of the text's own history, and the card the step was made on. */
	const step = (which: "undo" | "redo") => {
		const editor = editors[props.group];
		const model = doc()?.model;
		if (!model || model.isDisposed()) return;
		const at = chosenCards.step(model, () => (editor ? editor.trigger("blocks", which, null) : which === "redo" ? model.redo() : model.undo()));
		if (at) select(at), chooseThere(at.several);
		// Read at once: the keys that follow go by the blocks of the text as it is now.
		if (!isTreeFresh(model)) editedHere();
	};
	/** Reads the tree again after an edit made here. */
	const editedHere = () => {
		noteOwnEdit();
		refreshNow();
	};

	/** Replaces lines start..end (1-based) with `text`, as one undoable edit (or open for a following `formatLines`). */
	const replaceLines = (start: number, end: number, text: string | null, closeUndo = true) => {
		if (isPathReadOnly(props.path)) return;
		const model = doc()?.model;
		if (!model || model.isDisposed()) return;
		const eol = model.getEOL();
		const lineCount = model.getLineCount();
		let range: monaco.Range;
		let replacement = text ?? "";
		if (text === null) {
			// Delete whole lines, with their line break.
			if (start <= 1 && end >= lineCount) {
				range = new monaco.Range(1, 1, lineCount, model.getLineMaxColumn(lineCount));
			} else if (end < lineCount) {
				range = new monaco.Range(start, 1, end + 1, 1);
			} else {
				range = new monaco.Range(start - 1, model.getLineMaxColumn(start - 1), end, model.getLineMaxColumn(end));
			}
			replacement = "";
		} else range = new monaco.Range(start, 1, end, model.getLineMaxColumn(end));
		model.pushStackElement();
		model.pushEditOperations([], [{ range, text: replacement.replace(/\r?\n/g, eol) }], () => null);
		if (closeUndo) model.pushStackElement();
	};
	/**
	 * The range format that follows an edit made here (ADR 0002), over the lines the edit touched and no others.
	 * The edit was pushed with its undo step left open, and this closes it: one undo takes back both.
	 *
	 * "No others" is held to here, not left to the server. `raw` is the code the server could not read among the
	 * lines, as they stand after the edit: it is cut out of what is asked, each run of lines that is left is asked
	 * on its own, and an answer that changes any line outside its run is not applied at all (`formatStaysWithin`).
	 * No view may rewrite code it does not understand, and a statement the server finds no end of reaches as far
	 * as the procedure does.
	 *
	 * The answer says which line each line has become, and is nothing when the text was changed elsewhere meanwhile.
	 */
	const formatLines = async (start: number, end: number, raw: Span[] = []): Promise<((line: number) => number) | undefined> => {
		const startPath = props.path;
		const startEpoch = workspaceResetEpoch();
		const model = doc()?.model;
		const asWritten = (line: number) => line;
		if (!model || model.isDisposed() || isPathReadOnly(props.path)) return;
		try {
			// Asked only of a server that is running. One that is starting would be waited for, with the undo step
			// open all the while, and one that is stopped has no answer: the edit then stands as it was written.
			if (state.lsp.state !== "running") return asWritten;
			const version = model.getVersionId();
			const kept: monaco.editor.IIdentifiedSingleEditOperation[] = [];
			for (const run of cutOut({ start: Math.max(1, start), end: Math.min(end, model.getLineCount()) }, raw)) {
				const edits = await session.formatRanges(model, [[run.start - 1, run.end - 1]], model.getOptions());
				if (blocksDisposed || props.path !== startPath || workspaceResetEpoch() !== startEpoch || model.isDisposed() || doc()?.model !== model || isPathReadOnly(startPath) || model.getVersionId() !== version) return;
				const before = model.getLinesContent();
				if (edits.length && formatStaysWithin(before, linesWithEdits(before, edits), run)) kept.push(...edits);
			}
			if (kept.length && !blocksDisposed && props.path === startPath && workspaceResetEpoch() === startEpoch && !model.isDisposed() && doc()?.model === model && !isPathReadOnly(startPath)) {
				const before = model.getLinesContent();
				// A click on another card has put the text's cursor there meanwhile, and that ends a step (undoStops.ts).
				model.popStackElement();
				model.pushEditOperations([], kept, () => null);
				return (line) => lineAfter(line, before, kept);
			}
			return asWritten;
		} catch {
			// The edit stands unformatted; format on save will tidy it.
			return asWritten;
		} finally {
			if (!model.isDisposed()) model.pushStackElement();
		}
	};
	/** Formats the lines an edit made here left (`editedLines`, model.ts), then reads the tree again. */
	const formatEdited = async (span: Span, raw: Span[] = []) => {
		const startPath = props.path;
		const startEpoch = workspaceResetEpoch();
		const startModel = doc()?.model;
		noteOwnEdit();
		await formatLines(span.start, span.end, raw);
		if (blocksDisposed || props.path !== startPath || workspaceResetEpoch() !== startEpoch || !startModel || startModel.isDisposed() || doc()?.model !== startModel) return;
		editedHere();
	};
	const places = createMemo(() => (read(), tree.root ? nodePlaces(tree.root) : new Map<Node, NodePlace>()));
	const parentOf = (target: Node): Node | null => places().get(target)?.parent ?? null;
	const move = async (n: Node, direction: -1 | 1) => {
		const model = doc()?.model;
		// A key that comes while this view's own last move is still being read is early, not refused: holding
		// Alt+Down moves the block as fast as the tree is read, and says nothing in between.
		const early = Boolean(model && !model.isDisposed() && model.getVersionId() === ownEditVersion && state.lsp.state === "running" && performance.now() - ownEditAt < READ_WITHIN_MS);
		if (early && !isTreeFresh(model)) return;
		if (!canChange(model) || !within(n)) return;
		// The card as it is drawn moves past the card next to it: a procedure with its doc block, not past it.
		const cards = together(n);
		const swapped = stepCards(model.getLinesContent(), places(), cards, direction, isCollapsed);
		if (swapped === "apart") return void notify("The chosen procedures do not stand one behind the other. “Move to region…” takes them all.");
		if (!swapped) return;
		await carryOut(model, swapped, swapped.mapSpan, cards.map(spanOf), rawSpans(tree.root, swapped), n);
	};
	/** The card a node is drawn in, from its first line to its last. */
	const spanOf = (n: Node): Span => {
		const parent = parentOf(n);
		return parent ? cardOf(parent, n) : { start: n.start, end: n.end };
	};
	/** What a question calls a procedure or a region: its name, and its line when another has the same. */
	const nameOf = (n: Node) => `${n.name || "one without a name"}${[...places().keys()].some((other) => other !== n && other.kind === n.kind && other.name === n.name) ? ` in line ${n.start}` : ""}`;
	/**
	 * Brings the chosen procedures into another region, or out of the one they are in. The regions of the script are to
	 * choose from, and one made for them.
	 */
	const moveToRegion = async (n: Node | null) => {
		const model = doc()?.model;
		if (!canChange(model)) return;
		if (n?.kind !== "procedure") return void notify("Only procedures are moved from region to region. Choose one first, or several with Shift.");
		const [root, was, cards] = [tree.root!, places(), together(n)];
		const startPath = props.path;
		const startEpoch = workspaceResetEpoch();
		const beforeVer = model.getVersionId();
		const inRegion = (region: Node | null) => cards.every((card) => was.get(card)?.parent === (region ?? root));
		const now = (region: Node | null) => (inRegion(region) ? { text: "current", tone: "muted" } : undefined);
		const picked = await quickPick<{ region: Node; within: Node[] } | "none" | "new">({
			title: `Move ${cards.length > 1 ? `${cards.length} procedures` : n.name || "the procedure"} to a region`,
			placeholder: "Filter regions…",
			items: [
				...regionsOf(root).map(({ region, within }) => ({
					value: { region, within },
					label: region.name || "Region",
					icon: "symbol-namespace" as const,
					description: within.length ? `in ${within.map((up) => up.name).join(" › ")}` : undefined,
					detail: `${proceduresText(region)} · line ${region.start}`,
					badge: now(region),
				})),
				{ value: "none", label: "No region", icon: "close", detail: "Out of all regions", badge: now(null) },
				{ value: "new", label: "New region…", icon: "add", detail: "Around what is chosen, under a name of its own", divide: true },
			],
		});
		if (blocksDisposed || props.path !== startPath || workspaceResetEpoch() !== startEpoch || model.isDisposed() || doc()?.model !== model) return;
		if (picked === "new") return wrap(n);
		if (picked && canChange(model)) {
			if (model.getVersionId() !== beforeVer) return void notify("The text changed while the region was asked for. Nothing was moved: try again.");
			const { region, within: around } = picked === "none" ? { region: null, within: [] } : picked;
			const content = model.getLinesContent();
			const moved = cardsToRegion(content, was, cards, region);
			const change = moved && changedLines(content, moved.lines);
			if (moved && change) {
				// Folded, it or a region around it would hide what has just come into it.
				if (region) [...around, region].filter(isCollapsed).forEach(toggle);
				await carryOut(model, change, moved.at, cards.map(spanOf), rawSpans(root, { start: 1, end: content.length }), n);
			}
		}
		if (!blocksDisposed && props.path === startPath) scroller?.focus({ preventScroll: true });
	};
	const wrap = async (n: Node) => {
		const model = doc()?.model;
		if (!canChange(model) || !within(n)) return;
		const startPath = props.path;
		const startEpoch = workspaceResetEpoch();
		const beforeVer = model.getVersionId();
		// A card goes into the region whole: a doc block left outside it would no longer be its procedure's.
		const cards = together(n).map(spanOf);
		// A name that cannot be a region's name is refused before anything is changed (`regionNameRefusal`), and
		// asked for again with what was typed, so that only what is in the way has to go.
		const stillAlive = () => !blocksDisposed && props.path === startPath && workspaceResetEpoch() === startEpoch && !model.isDisposed() && doc()?.model === model;
		let name = await ask("Name of the new region");
		if (!stillAlive()) return;
		while (name !== null && regionNameRefusal(name)) {
			notify(regionNameRefusal(name)!);
			name = await ask("Name of the new region", name);
			if (!stillAlive()) return;
		}
		if (name === null) return;
		name = name.trim();
		if (!name) return;
		if (!stillAlive()) return;
		if (isPathReadOnly(props.path)) {
			const folder = readOnlyFolderForPath(props.path) ?? folderForPath(props.path);
			return notify(`“${folder?.name ?? "This folder"}” is marked read-only. Unlock the folder to edit blocks.`);
		}
		if (model.getVersionId() !== beforeVer || !cards.every(within)) return notify("The text changed while the name was asked for. Nothing was wrapped: try again.");
		// Several come together where the first of them stands.
		const content = model.getLinesContent();
		const { lines: gathered, at } = gatherCards(content, cards, cards[0]!.start);
		const card = { start: at(cards[0]!).start, end: at(cards.at(-1)!).end };
		// The region's own two lines are formatted, and stand as deep as what they enclose: that stays as it is written.
		const depth = /^[ \t]*/.exec(gathered[card.start - 1]!)![0];
		const change = changedLines(content, [...gathered.slice(0, card.start - 1), `${depth}/* region ${name};`, ...gathered.slice(card.start - 1, card.end), `${depth}/* endregion;`, ...gathered.slice(card.end)])!;
		const several = cards.length > 1 ? severalNow() : undefined;
		editBegins(n);
		replaceLines(change.start, change.end, change.lines.join("\n"), false);
		await formatLines(card.start, card.end + 2, [{ start: card.start + 1, end: card.end + 1 }]);
		if (blocksDisposed || props.path !== startPath || workspaceResetEpoch() !== startEpoch || model.isDisposed() || doc()?.model !== model) return;
		// Each is one line further down, under the region's first.
		const line = (was: number) => at({ start: was, end: was }).start + 1;
		const there = { start: line(n.start), end: line(n.end) };
		select(there);
		editEnds(there, severalAt(several, line));
		editedHere();
	};
	const remove = async (n: Node) => {
		const model = doc()?.model;
		if (!canChange(model) || !within(n)) return;
		if (together(n).length > 1) return removeAll(n);
		const startPath = props.path;
		const startEpoch = workspaceResetEpoch();
		const beforeVer = model.getVersionId();
		// A procedure goes with the doc block and the annotation drawn as part of its card: left behind, they
		// stood above whatever came next. A doc block or an annotation asked to go on its own goes alone.
		const parent = parentOf(n);
		const own = n.kind === "procedure" && parent ? cardOf(parent, n) : { start: n.start, end: n.end };
		const card = linesToDelete(model.getLinesContent(), own);
		// Without a name it is known by its first words: a number says nothing to somebody who looks at cards.
		const words = shownLine(model.getLinesContent().slice(n.start - 1, n.end).find((l) => /[\p{L}\p{N}]/u.test(l)) ?? firstLine(n));
		const what = n.name ? `${nameOf(n)}${own.start < n.start ? " and its doc block" : ""}` : n.start === n.end ? `line ${n.start}, “${words}”` : `lines ${n.start}-${n.end}, “${words}” and what follows it`;
		if ((await choose(`Delete ${what}? Undo brings it back.`, ["Delete"], { danger: "Delete" })) !== "Delete") return;
		if (blocksDisposed || props.path !== startPath || workspaceResetEpoch() !== startEpoch || model.isDisposed() || doc()?.model !== model) return;
		if (isPathReadOnly(props.path)) {
			const folder = readOnlyFolderForPath(props.path) ?? folderForPath(props.path);
			return notify(`“${folder?.name ?? "This folder"}” is marked read-only. Unlock the folder to edit blocks.`);
		}
		if (model.getVersionId() !== beforeVer || !within(card)) return notify("The text changed while this was asked. Nothing was deleted: try again.");
		// The two lines that meet once the card is gone are formatted, but not one the server could not read: the
		// line above stays where it was, the line below moves up to where the card began.
		const raw = [
			...rawSpans(tree.root, { start: card.start - 1, end: card.start - 1 }),
			...rawSpans(tree.root, { start: card.end + 1, end: card.end + 1 }).map(() => ({ start: card.start, end: card.start })),
		];
		// The card that comes up in its place is the chosen one, or the one before it at the end: on nothing, the
		// text's cursor chose what holds them all, and the arrow keys began again at the first.
		const after = parent && cardMove(parent, n, 1)?.b.start;
		const line = after ? after - (card.end - card.start + 1) : parent && cardMove(parent, n, -1)?.a.start;
		editBegins(n);
		replaceLines(card.start, card.end, null, false);
		if (line) select({ start: line, end: line });
		await formatEdited(editedLines(card.start, null, model.getLineCount()), raw);
		editEnds({ start: line || state.cursor.line, end: line || state.cursor.line });
	};
	/** Deletes all chosen procedures, each with its doc block. What stands between them is not touched. */
	const removeAll = async (n: Node) => {
		const model = doc()!.model;
		const cards = together(n);
		const startPath = props.path;
		const startEpoch = workspaceResetEpoch();
		const beforeVer = model.getVersionId();
		const names = cards.slice(0, 3).map(nameOf);
		const all = cards.length > 3 ? `${names.join(", ")} and ${cards.length - 3} more` : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
		if ((await choose(`Delete ${cards.length} procedures: ${all}? Undo brings them back.`, ["Delete"], { danger: "Delete" })) !== "Delete") return;
		if (blocksDisposed || props.path !== startPath || workspaceResetEpoch() !== startEpoch || model.isDisposed() || doc()?.model !== model || !canChange(model)) return;
		if (model.getVersionId() !== beforeVer) return notify("The text changed while this was asked. Nothing was deleted: try again.");
		const [first, last] = [cards[0]!, cards.at(-1)!];
		const [up, down] = [parentOf(first), parentOf(last)];
		// From the last to the first: the lines of those above it are still where they were.
		const content = model.getLinesContent();
		let left = content;
		let next = down && cardMove(down, last, 1)?.b.start;
		for (const card of [...cards].reverse()) {
			const gone = linesToDelete(left, spanOf(card));
			left = [...left.slice(0, gone.start - 1), ...left.slice(gone.end)];
			if (next) next -= gone.end - gone.start + 1;
		}
		const change = changedLines(content, left);
		const line = next || (up && cardMove(up, first, -1)?.a.start) || 1;
		if (!change) return;
		editBegins(n);
		replaceLines(change.start, change.end, change.lines.join("\n"));
		select({ start: line, end: line });
		editEnds({ start: line, end: line });
		editedHere();
	};
	/**
	 * An in-place editor's text, set once as it opens: bound reactively, a tree
	 * refresh while it is open would write the old text over what is typed.
	 */
	const opened = (el: HTMLInputElement | HTMLTextAreaElement, text: string, take: (typed: string) => void, select = false) => {
		box.show(el, text, take);
		queueMicrotask(() => (el.focus(), select && el.select(), el instanceof HTMLTextAreaElement && fitEdit(el)));
	};
	const CHANGED = "The text changed while you were editing this block. Copy your text or press Escape to drop it.";
	/** The notice that says why the box is still open. */
	let keptOpen: number | null = null;
	const keepOpen = (why: string) => {
		notify(why);
		keptOpen = saidNow();
	};
	const box = typedBox(holdsPendingEdit, {
		of: () => untrack(() => props.path),
		lost: (typed) => {
			const told = keptOpen;
			keptOpen = null;
			queueMicrotask(() => {
				if (told !== null) dismiss(told);
				sayNotPutIn("The line you were editing could not be changed.", typed);
			});
		},
	});
	onCleanup(box.release);
	/** The box is shut: what was in it is in the text, or was given up. */
	const shutBox = () => {
		box.done();
		keptOpen = null;
		setEditing(null);
	};
	// The tree read anew may have no place for the box: the line it stood on is gone, or another.
	createEffect(
		() => [read(), editing()] as const,
		() => queueMicrotask(box.look),
	);
	/** Whether the box was opened on blocks that were the text's as it stood then. */
	let editStartKnown = false;
	/** The lines a block names are still its own: as read now, or as the box was opened and the text has stood since. */
	const placeKnown = (model: monaco.editor.ITextModel | undefined): model is monaco.editor.ITextModel => {
		if (!model || model.isDisposed()) return false;
		const now = model.getVersionId();
		return now === treeVersionId || (editStartKnown && now === editStartVersion && !hasInlineEditDrifted(editStartVersion, now, editStartEpoch, workspaceResetEpoch()));
	};
	/**
	 * Lets the box a block is edited in grow with its text, as it opens and as it is typed in (`editBoxHeight`,
	 * model.ts). Only when some of the text is out of sight, and only ever taller. The box is then brought whole
	 * into the view: it has just grown downwards, and the line being typed on is most often its last.
	 */
	const fitEdit = (el: HTMLTextAreaElement) => {
		if (!scroller || el.scrollHeight <= el.clientHeight) return;
		const now = el.offsetHeight;
		// What shows all of the text: the text's own height, and the box's border around it.
		const height = editBoxHeight(now, el.scrollHeight + (now - el.clientHeight), scroller.clientHeight);
		if (height <= now) return;
		el.style.height = `${height}px`;
		el.scrollIntoView({ block: "nearest" });
	};
	/** A block header's condition (`:IF a > b;` → `a > b`), read fresh from the text. */
	const headerParts = (n: Node) => {
		read();
		const h = n.header;
		if (!h) return null;
		const model = doc()?.model;
		if (!model || model.isDisposed() || h.line < 1 || h.line > model.getLineCount()) return null;
		const maxCol = model.getLineMaxColumn(h.line);
		const startCol = Math.max(1, Math.min(h.startColumn, maxCol));
		const endCol = Math.max(startCol, Math.min(h.endColumn, maxCol));
		const split = splitHeader(model.getValueInRange(new monaco.Range(h.line, startCol, h.line, endCol)), h.keyword);
		return split && { ...split, rest: model.getLineContent(h.line).slice(endCol - 1) };
	};
	const conditionKey = (n: Node) => `${n.key}:condition`;
	/**
	 * Opens a block's in-place editor. Not while another is open: one is only still open here when its edit could
	 * not be made yet and was kept, and opening the next would close it with what was typed in it.
	 */
	const beginEdit = (key: string) => {
		if (isPathReadOnly(props.path)) {
			const folder = readOnlyFolderForPath(props.path) ?? folderForPath(props.path);
			notify(`“${folder?.name ?? "This folder"}” is marked read-only. Unlock the folder to edit.`);
			return;
		}
		const open = editing();
		if (open && open !== key) return notify("Another edit is still open here. Confirm it, or press Escape to drop it, first.");
		const model = doc()?.model;
		editStartVersion = model && !model.isDisposed() ? model.getVersionId() : -1;
		editStartEpoch = workspaceResetEpoch();
		editStartKnown = isTreeFresh(model);
		setEditing(key);
	};
	/** Replaces only the condition, then formats the statement's own line: one undo takes back both. */
	const commitCondition = (n: Node, value: string, leaving = false) => {
		if (editing() !== conditionKey(n)) return;
		if (isPathReadOnly(props.path)) {
			setEditing(null);
			const folder = readOnlyFolderForPath(props.path) ?? folderForPath(props.path);
			return notify(`“${folder?.name ?? "This folder"}” is marked read-only. Unlock the folder to edit.`);
		}
		const model = doc()?.model;
		// The field stays open with what was typed when the edit cannot be made now, and says why. Closed first,
		// as it was, what was typed was gone without a word whenever the language server was stopped or restarting.
		// A field nothing was changed in has nothing to keep, and closes; so does one whose file has been closed.
		const gone = !model || model.isDisposed();
		if (!placeKnown(model)) return void (gone ? setEditing(null) : value.trim() === headerParts(n)?.condition ? shutBox() : keepOpen(staleNotice(staleReason(state.lsp.state, session.answering), "edit")));
		if (hasInlineEditDrifted(editStartVersion, model.getVersionId(), editStartEpoch, workspaceResetEpoch())) {
			return void (value.trim() === headerParts(n)?.condition ? shutBox() : keepOpen(CHANGED));
		}
		const parts = headerParts(n);
		if (!parts) return void setEditing(null);
		shutBox();
		const condition = value.trim();
		if (condition === parts.condition) return;
		if (!condition) return notify("A condition cannot be empty; edit the statement in text to remove it.");
		const h = n.header!;
		const from = h.startColumn + parts.before.length;
		model.pushStackElement();
		model.pushEditOperations([], [{ range: new monaco.Range(h.line, from, h.line, from + parts.condition.length), text: condition }], () => null);
		if (leaving) return model.pushStackElement(), editedHere();
		void formatEdited({ start: h.line, end: h.line });
	};
	/** `leaving`: asked for by a save or a close. No format follows: it would come once the file is written, and change it again. */
	const commitEdit = (n: Node, text: string, leaving = false) => {
		if (editing() !== n.key) return;
		if (isPathReadOnly(props.path)) {
			setEditing(null);
			const folder = readOnlyFolderForPath(props.path) ?? folderForPath(props.path);
			return notify(`“${folder?.name ?? "This folder"}” is marked read-only. Unlock the folder to edit.`);
		}
		const model = doc()?.model;
		// As for a condition: the editor stays open with what was typed, and says why the edit is not made yet.
		const gone = !model || model.isDisposed();
		if (!placeKnown(model) || !within(n)) {
			const unchanged = within(n) && text === lines(n).replace(/\r\n/g, "\n");
			return void (gone ? setEditing(null) : unchanged ? shutBox() : keepOpen(staleNotice(staleReason(state.lsp.state, session.answering), "edit")));
		}
		if (hasInlineEditDrifted(editStartVersion, model.getVersionId(), editStartEpoch, workspaceResetEpoch())) {
			const unchanged = text === lines(n).replace(/\r\n/g, "\n");
			return void (unchanged ? shutBox() : keepOpen(CHANGED));
		}
		shutBox();
		const was = lines(n).replace(/\r\n/g, "\n");
		if (text === was) return;
		// Code the language server could not read is kept exactly as it is typed: no format follows it.
		if (n.kind === "raw") {
			replaceLines(n.start, n.end, text, true);
			return editedHere();
		}
		// A statement typed anew without its indentation stays at the depth it stood at (`keepDepth`).
		const put = keepDepth(was, text);
		if (put === was) return;
		replaceLines(n.start, n.end, put, leaving);
		if (leaving) return editedHere();
		void formatEdited(editedLines(n.start, put, model.getLineCount()));
	};
	const drop = (e: DragEvent, line: number) => {
		e.preventDefault();
		e.stopPropagation();
		const activeCardDrop = cardDrop();
		setDropAt(null);
		setCardDrop(null);
		setDraggingCard(null);
		const model = doc()?.model;
		if (!canChange(model)) return;
		const cardRaw = e.dataTransfer?.getData(CARD_DRAG_MIME);
		if (cardRaw) {
			let parsed: DraggedCardPayload | null = null;
			try {
				parsed = JSON.parse(cardRaw) as DraggedCardPayload;
			} catch {
				return;
			}
			// Never apply a card drag originating from another open file (e.g. a Split Editor pane).
			if (parsed.path && parsed.path !== props.path) return;
			const targetLine = activeCardDrop?.targetLine ?? resolveCardDropFromEvent(e, parsed)?.targetLine;
			void dropCardPayload(cardRaw, targetLine ?? line);
			return;
		}
		const text = e.dataTransfer?.getData("text/plain");
		if (!text) {
			const snippetPath = e.dataTransfer?.getData("application/x-ssl-studio-snippet");
			if (snippetPath) void dropSnippetFile(snippetPath, line);
			return;
		}
		insertRawAt(line, text);
	};
	/**
	 * What makes a block a place to drop on. The drop goes in above the block, and above the whole card when the
	 * block is part of one (`dropLine`, model.ts): never between a doc block and its procedure, whichever of the
	 * card's parts the pointer is over. The line is marked on the block that starts there, so over a documented
	 * procedure's header the mark shows above its doc block, where the text will land.
	 */
	const dropZone = (node: () => Node) => {
		const line = () => {
			const n = node();
			const parent = parentOf(n);
			return parent ? dropLine(parent, n) : n.start;
		};
		return {
			onDragOver: (e: DragEvent) => (e.preventDefault(), setDropAt(line())),
			onDragLeave: (e: DragEvent) => {
				if (!(e.currentTarget as HTMLElement | null)?.contains(e.relatedTarget as globalThis.Node | null)) {
					const target = line();
					setDropAt((prev) => (prev === target ? null : prev));
				}
			},
			onDrop: (e: DragEvent) => drop(e, line()),
		};
	};

	// Out of the Tab order: the keys on the view do the same (see onKey), and the buttons show for the selected block.
	const dropCardPayload = async (rawPayload: string, line: number) => {
		const model = doc()?.model;
		if (!canChange(model)) return;
		let payload: DraggedCardPayload;
		try {
			payload = JSON.parse(rawPayload) as DraggedCardPayload;
		} catch {
			return;
		}
		if (payload.path && payload.path !== props.path) return;
		const card: Span = { start: payload.start, end: payload.end };
		if (!within(card)) return;
		const kind = payload.kind === "region" ? "region" : "procedure";
		const content = model.getLinesContent();
		const targetLine = resolveRelocateTarget(tree.root, card, kind, line, content);
		if (targetLine === null) return;
		const dragged = { start: payload.focusStart, end: card.end };
		const cards = isAmongChosen(payload.focusStart) ? chosen().map(spanOf) : [card];
		const moved = gatherCards(content, cards, targetLine);
		const change = changedLines(content, moved.lines);
		if (!change) return;
		await carryOut(model, change, moved.at, cards, rawSpans(tree.root, { start: 1, end: content.length }), dragged);
	};
	/**
	 * Makes a move of cards as one step to undo: the lines that have changed places, and a format of the cards where
	 * changed lines are formatted on save. `at` says where a run of lines has gone. `cards` are the moved ones, `unread` is
	 * what the server could not read, and `from` the chosen one: it stays that, and with it the others when there are several.
	 */
	const carryOut = async (model: monaco.editor.ITextModel, swapped: Span & { lines: string[] }, at: (span: Span) => Span, cards: Span[], unread: Span[], from: Span) => {
		const startPath = props.path;
		const startEpoch = workspaceResetEpoch();
		const autoFormat = Boolean(resolveLiveSettingsForPath(props.path).formatOnSave);
		const several = cards.length > 1 ? severalNow() : undefined;
		const moved = cards.map(at);
		const own = { start: Math.min(...moved.map((card) => card.start)), end: Math.max(...moved.map((card) => card.end)) };
		// Only what was moved is formatted, and none of what it has passed: that was not touched, and its long lines came
		// out wrapped anew in the difference. Code the server could not read moves as it is written.
		const raw = [...unread.map(at), ...cutOut(own, moved)];
		editBegins(from);
		replaceLines(swapped.start, swapped.end, swapped.lines.join("\n"), !autoFormat);
		noteOwnEdit();
		const formatted = autoFormat ? await formatLines(own.start, own.end, raw) : (line: number) => line;
		if (blocksDisposed || props.path !== startPath || workspaceResetEpoch() !== startEpoch || model.isDisposed() || doc()?.model !== model) return;
		// The block that was moved stays the selected one. The selected block is the one the text cursor is in,
		// and the one edit that swaps the two left the cursor where the block used to be, inside its neighbour:
		// a second Alt+Up or Alt+Down then moved the neighbour, which put the first block back.
		const line = (was: number) => (formatted ?? ((now: number) => now))(at({ start: was, end: was }).start);
		const there = { start: line(from.start), end: line(from.end) };
		select(there);
		editEnds(there, formatted && severalAt(several, line));
		editedHere();
	};
	const insertRawAt = (line: number, text: string): boolean => {
		const model = doc()?.model;
		if (!canChange(model) || !text) return false;
		const content = model.getLinesContent();
		const opts = model.getOptions();
		const indentUnit = opts.insertSpaces ? " ".repeat(opts.tabSize) : "\t";
		const inserted = indentForDrop(content, insertionAt(content, line, text).start, text, tree.root, indentUnit);
		const { start, edit } = insertionAt(content, line, inserted);
		const eol = model.getEOL();
		const chosen = selectedNode();
		if (chosen) editBegins(chosen);
		model.pushStackElement();
		model.pushEditOperations([], [{ ...edit, text: edit.text!.replace(/\n/g, eol) }], () => null);
		const span = editedLines(start, inserted, model.getLineCount());
		// The first of its lines that says something is the chosen one: an empty line above it is no card.
		const own = { start: span.start + Math.max(0, inserted.split("\n").findIndex((l) => l.trim())), end: span.end };
		select(own);
		void formatEdited(span).then(() => editEnds(own));
		return true;
	};
	const dropSnippetFile = async (snippetPath: string, line: number) => {
		const startPath = props.path;
		const startModel = doc()?.model;
		const startVer = startModel?.getVersionId();
		const startEpoch = workspaceResetEpoch();
		let text: string;
		try {
			const res = await backend.read(snippetPath);
			if (res.binary) return;
			text = res.text;
		} catch (e: any) {
			if (!blocksDisposed && workspaceResetEpoch() === startEpoch) notify(`The snippet could not be read: ${e?.message ?? e}`, "error");
			return;
		}
		const model = doc()?.model;
		if (blocksDisposed || props.path !== startPath || workspaceResetEpoch() !== startEpoch || !startModel || !model || model !== startModel || model.isDisposed() || model.getVersionId() !== startVer) return;
		insertRawAt(line, text);
	};
	const endLine = () => (doc()?.model.getLineCount() ?? 0) + 1;
	const lineDropZone = (target: () => number) => ({
		onDragOver: (e: DragEvent) => (e.preventDefault(), setDropAt(target())),
		onDragLeave: (e: DragEvent) => {
			if (!(e.currentTarget as HTMLElement | null)?.contains(e.relatedTarget as globalThis.Node | null)) {
				const at = target();
				setDropAt((prev) => (prev === at ? null : prev));
			}
		},
		onDrop: (e: DragEvent) => drop(e, target()),
	});
	/** Resolves a unified top/bottom seam (or end-zone) target for a dragged procedure or region card. */
	const resolveCardDropFromEvent = (e: DragEvent, drag: DraggedCardPayload): CardDropTarget | null => {
		const model = doc()?.model;
		const content = model && !model.isDisposed() ? model.getLinesContent() : undefined;
		const el = e.target as HTMLElement | null;
		if (!el) return null;
		const dragName = drag.name ? `Move ${drag.name}` : "Move";

		if (el.closest(".b-drop-end-zone")) {
			const eof = endLine();
			if (!canRelocateSpan(tree.root, drag, drag.kind, eof, content)) return null;
			return { targetLine: eof, anchorStart: eof, edge: "end", label: `${dragName} to end of file` };
		}

		if (drag.kind === "procedure") {
			const regZone = el.closest<HTMLElement>(".wb-region-drop-zone");
			if (regZone) {
				const targetLine = Number(regZone.dataset.laneEndLine);
				const regName = regZone.dataset.laneName || "region";
				const isEmpty = regZone.dataset.laneEmpty === "true";
				if (Number.isFinite(targetLine) && canRelocateSpan(tree.root, drag, "procedure", targetLine, content)) {
					return {
						targetLine,
						anchorStart: targetLine,
						edge: "end",
						label: isEmpty ? `${dragName} into ${regName}` : `${dragName} to end of ${regName}`,
					};
				}
				return null;
			}
		}

		const selector =
			drag.kind === "region"
				? '[data-card-kind="region"], [data-card-kind="entry"], [data-card-kind="class"], [data-card-kind="banner"]'
				: '[data-card-kind="procedure"], [data-card-kind="item"], [data-card-kind="nested-region"], [data-card-kind="entry"], [data-card-kind="class"], [data-card-kind="banner"], [data-card-kind="region"]';
		const cardEl = el.closest<HTMLElement>(selector);
		if (!cardEl) return null;
		const start = Number(cardEl.dataset.cardStart);
		const end = Number(cardEl.dataset.cardEnd);
		if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
		const rect = cardEl.getBoundingClientRect();
		const preferBelow = e.clientY > 0 ? e.clientY > rect.top + rect.height / 2 : false;
		const placed = chooseCardPlacement(tree.root, drag, drag.kind, { start, end }, preferBelow, content);
		if (!placed) return null;
		const targetName = cardEl.dataset.cardLabel || cardEl.dataset.cardKind || "block";
		return {
			targetLine: placed.targetLine,
			anchorStart: start,
			edge: placed.edge,
			label: `${dragName} ${placed.edge} ${targetName}`,
		};
	};
	const updateCardDrop = (e: DragEvent) => {
		const drag = draggingCard();
		if (!drag) return;
		// Only show a drop seam where a child dropZone/lineDropZone called preventDefault() and will receive the drop.
		if (!e.defaultPrevented) {
			setCardDrop(null);
			return;
		}
		const next = resolveCardDropFromEvent(e, drag);
		setCardDrop((prev) =>
			prev && next && prev.targetLine === next.targetLine && prev.anchorStart === next.anchorStart && prev.edge === next.edge && prev.label === next.label
				? prev
				: next,
		);
	};
	/** Puts a new procedure where one can stand (`newProcedureAt`). A folded region it goes into is opened: it would not be seen. */
	const insertProcedure = (model: monaco.editor.ITextModel, body: string) => {
		const chosen = selectedNode();
		const { line, text } = newProcedureAt(tree.root, chosen, model.getLinesContent(), body);
		if (chosen?.kind === "region" && line <= chosen.end && isCollapsed(chosen)) toggle(chosen);
		return insertRawAt(line, text);
	};
	const addNewProcedure = () => {
		const tpl = TEMPLATES.find((t) => t.id === "procedure");
		if (!tpl) return;
		const model = doc()?.model;
		if (!canChange(model)) return;
		insertProcedure(model, snippetAsText(tpl.body()));
	};
	const addNewRegion = async () => {
		const model = doc()?.model;
		if (!canChange(model)) return;
		const startPath = props.path;
		const startEpoch = workspaceResetEpoch();
		const stillAlive = () => !blocksDisposed && props.path === startPath && workspaceResetEpoch() === startEpoch && !model.isDisposed() && doc()?.model === model;
		let name = await ask("Name of the new region");
		if (!stillAlive()) return;
		while (name !== null && regionNameRefusal(name, "added")) {
			notify(regionNameRefusal(name, "added")!);
			name = await ask("Name of the new region", name);
			if (!stillAlive()) return;
		}
		if (name === null) return;
		name = name.trim();
		if (!name) return;
		if (!stillAlive()) return;
		if (isPathReadOnly(props.path)) {
			const folder = readOnlyFolderForPath(props.path) ?? folderForPath(props.path);
			return notify(`“${folder?.name ?? "This folder"}” is marked read-only. Unlock the folder to edit blocks.`);
		}
		const { line, text } = newProcedureAt(null, null, model.getLinesContent(), `/* region ${name};\n\n/* endregion;\n`);
		insertRawAt(line, text);
	};
	const scrollToLocalProcedure = (procName: string, fromLine?: number) => {
		const target = findProcedureByName(tree.root, procName);
		if (!target) return;
		leaveBlocksForNav(fromLine);
		select(target);
		noteCursor({ path: props.path, line: target.start, column: 1 });
		const el = scroller?.querySelector<HTMLElement>(`[data-proc-name="${CSS.escape(procName.toLowerCase())}"]`);
		el?.scrollIntoView({ behavior: preferredScrollBehavior(), block: "nearest" });
	};
	const openCallTarget = (call: CardCallRef, anchorLine?: number) => {
		if (call.kind === "local" && call.targetProc) {
			scrollToLocalProcedure(call.targetProc, anchorLine);
			return;
		}
		if (call.targetPath) {
			leaveBlocksForNav(anchorLine);
			void openFile(call.targetPath, call.targetLine ? { reveal: { line: call.targetLine } } : undefined);
			return;
		}
		if (call.siteLine) select({ start: call.siteLine, end: call.siteLine }, true, anchorLine);
	};
	const scriptName = createMemo(() => props.path.replace(/\\/g, "/").split("/").pop()?.replace(/\.[^.]+$/, "") || "Script");
	const openCallersPicker = (procName: string, callers: CardCallerRef[], anchorLine?: number) => {
		if (!callers.length) return;
		if (callers.length === 1) {
			const c = callers[0]!;
			if (c.local) {
				if (c.name.endsWith(" (main)")) {
					leaveBlocksForNav(anchorLine);
					select({ start: c.line, end: c.line });
					noteCursor({ path: props.path, line: c.line, column: 1 });
					scroller?.querySelector<HTMLElement>(".wb-main-body")?.scrollIntoView({ behavior: preferredScrollBehavior(), block: "nearest" });
				} else {
					scrollToLocalProcedure(c.name, anchorLine);
				}
			} else {
				leaveBlocksForNav(anchorLine);
				void openFile(c.path, { reveal: { line: c.line } });
			}
			return;
		}
		void (async () => {
			const startPath = props.path;
			const startWs = workspaceRoot();
			const startEpoch = workspaceResetEpoch();
			const items: QuickPickOption<CardCallerRef>[] = callers.map((c) => ({
				value: c,
				label: c.name,
				icon: c.local ? "symbol-method" : "go-to-file",
				description: `Line ${c.line}`,
				detail: c.local ? "This script" : relativeInWorkspace(c.path).replace(/\\/g, "/"),
			}));
			const picked = await quickPick<CardCallerRef>({
				title: `Callers of ${procName}`,
				placeholder: "Filter callers…",
				items,
			});
			if (!picked || blocksDisposed || untrack(() => props.path) !== startPath || untrack(() => workspaceRoot()) !== startWs || workspaceResetEpoch() !== startEpoch) return;
			if (picked.local && !picked.name.endsWith(" (main)")) scrollToLocalProcedure(picked.name, anchorLine);
			else if (picked.local) {
				leaveBlocksForNav(anchorLine);
				select({ start: picked.line, end: picked.line });
				noteCursor({ path: props.path, line: picked.line, column: 1 });
				scroller?.querySelector<HTMLElement>(".wb-main-body")?.scrollIntoView({ behavior: preferredScrollBehavior(), block: "nearest" });
			} else {
				leaveBlocksForNav(anchorLine);
				void openFile(picked.path, { reveal: { line: picked.line } });
			}
		})();
	};
	const findProcedureByName = (from: Node | null, name: string): Node | null => {
		if (!from) return null;
		const want = name.toLowerCase();
		for (const c of from.children) {
			if (c.kind === "procedure" && c.name?.toLowerCase() === want) return c;
			const nested = findProcedureByName(c, name);
			if (nested) return nested;
		}
		return null;
	};
	const cardGroupOf = (proc: Node): { group: Node[]; docNode?: Span; annNode?: Node; card: Span } => {
		const group = places().get(proc)?.group ?? [proc];
		// What stands on the doc block is read with it, and what is under it is the annotation.
		const doc = group.findIndex((n) => n.kind === "comment" && n.doc);
		const docNode = doc < 0 ? undefined : { start: group[0]!.start, end: group[doc]!.end };
		const annNode = group.slice(doc + 1).find((n) => n.kind === "comment");
		return { group, docNode, annNode, card: { start: group[0]!.start, end: group.at(-1)!.end } };
	};
	const ownerProcedureOf = (node: Node): Node | null => places().get(node)?.owner ?? null;
	const belongsToProcedureCard = (node: Node): boolean => Boolean(ownerProcedureOf(node));
	const openWorkbenchFilter = () => {
		setFilterOpen(true);
		queueMicrotask(() => {
			filterInput?.focus();
			filterInput?.select();
		});
	};

	const shortcutLabels = () => blocksShortcutLabels();

	const moreMenuItems = (node: Node): MenuItem[] => {
		const several = together(node).length;
		select(node);
		const items: MenuItem[] = [];
		const toRegion: MenuItem = { label: "Move to region…", run: () => void moveToRegion(node) };
		if (several > 1)
			return [toRegion, { label: "Wrap in a region…", run: () => void wrap(node) }, "separator", { label: `Delete ${several} procedures`, keys: "Del", run: () => void remove(node) }];
		if (node.kind === "procedure") {
			const { docNode } = cardGroupOf(node);
			items.push({
				label: `Show ${node.name || "procedure"} in Call Graph`,
				run: () => {
					const startPath = props.path;
					const startWs = workspaceRoot();
					const startEpoch = workspaceResetEpoch();
					void import("../graph/GraphView").then((m) => {
						if (blocksDisposed || untrack(() => props.path) !== startPath || untrack(() => workspaceRoot()) !== startWs || workspaceResetEpoch() !== startEpoch) return;
						m.openGraphFocusedOn(startPath, node.name);
					});
				},
			});
			if (docNode) {
				items.push({
					label: "Edit doc block in Text",
					run: () => select(docNode, true, node.start),
				});
			}
			items.push(toRegion);
		}
		items.push(
			{ label: "Wrap in a region…", run: () => void wrap(node) },
			"separator",
			{ label: "Copy Markdown code citation", run: () => runBlockCommand(node, "copy-code-citation") },
			{ label: "New decision about this block…", run: () => runBlockCommand(node, "new-decision") },
			{ label: "Ask the Agent about this block…", run: () => runBlockCommand(node, "agent-ask") },
			"separator",
			{ label: "Delete block", keys: "Del", run: () => void remove(node) },
		);
		return items;
	};

	/** The keyboard goes to the cards: the arrow of one was clicked, and no key of theirs is one for a button. */
	const toCards = () => scroller?.focus({ preventScroll: true });
	/** What makes a card its one line, or shows again what there is to say of it. A card whose code shows is never one line. */
	const CardTwisty = (t: { fold: string | undefined; open: boolean; hideCode: () => void }) => {
		const small = () => isFolded(t.fold) && !t.open;
		return (
			<button
				type="button"
				class="twisty"
				tabindex={-1}
				aria-label={small() ? "Unfold" : "Fold"}
				aria-expanded={small() ? "false" : "true"}
				onClick={(e) => {
					e.stopPropagation();
					if (small() || !isFolded(t.fold)) toggleFold(t.fold);
					if (t.open) t.hideCode();
					toCards();
				}}
			>
				<Icon name={small() ? "chevron-right" : "chevron-down"} />
			</button>
		);
	};
	const Tools = (t: { node: Node }) => (
		<span class="block-tools" onClick={(e) => e.stopPropagation()} onDblClick={(e) => e.stopPropagation()}>
			<button type="button" tabindex={-1} title={shortcutLabels().moveUp} aria-label="Move up" onClick={() => void move(t.node, -1)}>
				<Icon name="arrow-up" />
			</button>
			<button type="button" tabindex={-1} title={shortcutLabels().moveDown} aria-label="Move down" onClick={() => void move(t.node, 1)}>
				<Icon name="arrow-down" />
			</button>
			<button type="button" tabindex={-1} title="Show in text" aria-label="Show in text" onClick={() => select(t.node, true)}>
				<Icon name="go-to-file" />
			</button>
			<Menu floating label="More block actions" title="More actions…" items={() => moreMenuItems(t.node)}>
				<Icon name="ellipsis" />
			</Menu>
		</span>
	);

	// --- the keyboard: the selected block is the one the text cursor is in -------------

	const procCodeKey = (n: Node) => n.fold ?? n.key;
	const hasRawInside = (n: Node): boolean => rawSpans(n, { start: n.start, end: n.end }).length > 0;
	const hasProceduresOrRegions = createMemo(() => {
		const root = tree.root;
		if (!root) return false;
		return root.children.some((c) => c.kind === "region" || c.kind === "procedure");
	});
	const isEntryCodeOpen = (entryKey: string, defaultOpen = !hasProceduresOrRegions()) =>
		(codeOpenVersion(), defaultOpen ? !codeOpenFor(props.path).has(`closed:${entryKey}`) : codeOpenFor(props.path).has(entryKey));
	const toggleEntryCodeOpen = (entryKey: string, defaultOpen = !hasProceduresOrRegions()) => {
		const set = codeOpenFor(props.path);
		if (defaultOpen) {
			const closedKey = `closed:${entryKey}`;
			set.has(closedKey) ? set.delete(closedKey) : set.add(closedKey);
		} else {
			set.has(entryKey) ? set.delete(entryKey) : set.add(entryKey);
		}
		setCodeOpenVersion((v) => v + 1);
	};

	// Live workbench filter matching (procedures, regions, doc summaries, params, and calls).
	const normFilter = createMemo(() => filterText().trim().toLowerCase());
	const procMatchesFilter = (proc: Node): boolean => {
		const q = normFilter();
		if (!q) return true;
		if (proc.name?.toLowerCase().includes(q)) return true;
		if (proc.params?.some((param) => param.toLowerCase().includes(q))) return true;
		const { docNode, annNode } = cardGroupOf(proc);
		if (docNode && lines(docNode).toLowerCase().includes(q)) return true;
		if (annNode && lines(annNode).toLowerCase().includes(q)) return true;
		const calls = scriptCalls()?.get((proc.name ?? "").toLowerCase());
		if (calls?.outgoing.some((c) => c.label.toLowerCase().includes(q))) return true;
		return false;
	};
	const regionMatchesFilter = (region: Node): boolean => {
		const q = normFilter();
		if (!q) return true;
		if (region.name?.toLowerCase().includes(q)) return true;
		return region.children.some((c) => (c.kind === "procedure" && procMatchesFilter(c)) || (c.kind === "region" && regionMatchesFilter(c)));
	};

	const scriptStats = createMemo(() => {
		read();
		const root = tree.root;
		const model = doc()?.model;
		const totalLines = model && !model.isDisposed() ? model.getLineCount() : 0;
		if (!root) return { regions: 0, procedures: 0, matchedProcedures: 0, isClass: false, totalLines };
		let regions = 0;
		let procedures = 0;
		let matchedProcedures = 0;
		let isClass = false;
		const walk = (n: Node) => {
			for (const c of n.children) {
				if (c.kind === "region") regions++;
				if (c.kind === "procedure") {
					procedures++;
					if (procMatchesFilter(c)) matchedProcedures++;
				}
				if (c.kind === "block" && c.classHead) isClass = true;
				walk(c);
			}
		};
		walk(root);
		return { regions, procedures, matchedProcedures, isClass, totalLines };
	});

	/** Partitions top-level file nodes in exact source order, grouping loose executable statements into EntryCard(s). */
	type WorkbenchSlot =
		| { kind: "banner"; key: string; node: Node; span: Span; extraKeys: string[] }
		| { kind: "entry"; key: string; nodes: Node[]; index: number; afterStructure: boolean; hasPriorMain: boolean }
		| { kind: "node"; key: string; node: Node }
		| { kind: "group"; key: string; group: Node[] };

	const topLevelSlots = createMemo<WorkbenchSlot[]>(() => {
		read();
		const root = tree.root;
		if (!root) return [];
		const model = doc()?.model;
		const fileLines = model && !model.isDisposed() ? model.getLinesContent() : [];
		const slots: WorkbenchSlot[] = [];
		const groups = procedureGroups(root.children);
		let startIdx = 0;

		// Merge contiguous leading comment nodes starting at line 1 (e.g. multi-line SSL Data Source headers)
		// into a single FileBannerCard so the whole header renders cleanly as File header.
		if (groups.length > 0 && groups[0]!.length === 1 && groups[0]![0]!.kind === "comment" && groups[0]![0]!.start === 1) {
			const first = groups[0]![0]!;
			let endLine = first.end;
			const extraKeys: string[] = [];
			startIdx = 1;
			while (
				startIdx < groups.length &&
				groups[startIdx]!.length === 1 &&
				groups[startIdx]![0]!.kind === "comment" &&
				!groups[startIdx]![0]!.doc &&
				groups[startIdx]![0]!.start === endLine + 1
			) {
				extraKeys.push(groups[startIdx]![0]!.key);
				endLine = groups[startIdx]![0]!.end;
				startIdx++;
			}
			slots.push({ kind: "banner", key: first.key, node: first, span: { start: first.start, end: endLine }, extraKeys });
		}

		let entryBuf: Node[] = [];
		let entryIdx = 0;
		let seenStructure = false;
		let seenExecutableMain = false;
		const flushEntry = () => {
			if (entryBuf.some((n) => n.kind !== "blank")) {
				const first = entryBuf.find((n) => n.kind !== "blank")!;
				const isMain = summarizeEntryNodes(fileLines, entryBuf)?.kind === "main";
				slots.push({
					kind: "entry",
					key: `entry:${first.start}`,
					nodes: entryBuf,
					index: entryIdx++,
					afterStructure: seenStructure,
					hasPriorMain: seenExecutableMain,
				});
				if (isMain) seenExecutableMain = true;
			}
			entryBuf = [];
		};
		for (let i = startIdx; i < groups.length; i++) {
			const group = groups[i]!;
			if (group.length > 1 || group[0]!.kind === "procedure") {
				flushEntry();
				seenStructure = true;
				const proc = group.find((c) => c.kind === "procedure") ?? group[0]!;
				slots.push(group.length > 1 ? { kind: "group", key: proc.key, group } : { kind: "node", key: proc.key, node: proc });
				continue;
			}
			const node = group[0]!;
			if (node.kind === "region" || node.kind === "raw" || (node.kind === "block" && node.classHead) || (node.kind === "comment" && node.start === 1)) {
				flushEntry();
				if (node.kind === "region") seenStructure = true;
				slots.push({ kind: "node", key: node.key, node });
				continue;
			}
			entryBuf.push(node);
		}
		flushEntry();
		return slots;
	});

	const bannerOwnerByKey = createMemo(() => {
		const map = new Map<string, string>();
		for (const slot of topLevelSlots()) {
			if (slot.kind !== "banner") continue;
			for (const extra of slot.extraKeys) map.set(extra, slot.node.key);
		}
		return map;
	});

	const entryByNodeKey = createMemo(() => {
		read();
		const map = new Map<string, EntryCardDescriptor>();
		const model = doc()?.model;
		const fileLines = model && !model.isDisposed() ? model.getLinesContent() : [];
		const noProcsOrRegs = !hasProceduresOrRegions();
		for (const slot of topLevelSlots()) {
			if (slot.kind !== "entry") continue;
			const summary = summarizeEntryNodes(fileLines, slot.nodes);
			if (!summary) continue;
			const anchor = slot.nodes.find((n) => n.kind !== "blank") ?? slot.nodes[0]!;
			const entryKey = `entry:${slot.index}`;
			const defaultOpen = slot.afterStructure || noProcsOrRegs;
			const hasRaw = slot.nodes.some((n) => hasRawInside(n));
			const desc: EntryCardDescriptor = {
				key: entryKey,
				kind: summary.kind,
				anchorKey: anchor.key,
				open: isEntryCodeOpen(entryKey, defaultOpen) || hasRaw,
				defaultOpen,
				span: { start: summary.start, end: summary.end },
			};
			for (const n of slot.nodes) map.set(n.key, desc);
		}
		return map;
	});

	/** Every block that is showing, top to bottom: folded regions and closed code/class/entry frames stay skipped. */
	const visible = createMemo(() => {
		read();
		if (!tree.root) return [];
		const entries = entryByNodeKey();
		const bannerExtras = bannerOwnerByKey();
		return collectVisibleBlocks(tree.root, {
			isCollapsed,
			isProcedureOpen: (child) => isCodeOpen(procCodeKey(child)) || hasRawInside(child),
			isClassOpen: (child) => isCodeOpen(`class:${child.start}`),
			matchesProcedure: procMatchesFilter,
			matchesRegion: regionMatchesFilter,
			belongsToProcedureCard,
			entryForNode: (child) => entries.get(child.key),
			isMergedBannerExtra: (child) => bannerExtras.has(child.key),
			hideEntries: Boolean(normFilter()),
		});
	});
	const selectedKeyMemo = createMemo(findSelectedKey);
	const selectedNode = () => {
		const key = selectedKey();
		return key ? visible().find((n) => n.key === key) ?? null : null;
	};
	const shownProcedures = () => visible().filter((n) => n.kind === "procedure");
	/**
	 * The chosen procedures, in the order of the text, when there are several: the one the text's cursor is in and those
	 * chosen with it. One that does not show, in a folded region or beside a filter, is not among them.
	 */
	const chosen = createMemo<Node[]>(() => {
		const all = chosenFolds();
		const node = all.size ? selectedNode() : null;
		if (!node?.fold || !all.has(node.fold)) return [];
		const found = shownProcedures().filter((n) => all.has(n.fold!));
		return found.length > 1 ? found : [];
	});
	/** What a command on a card is for: all that are chosen, when it is one of them, and that card alone when not. */
	const together = (n: Node): Node[] => (chosen().includes(n) ? chosen() : [n]);
	const isAmongChosen = (start: number) => chosen().some((n) => n.start === start);
	/** Chooses the procedures from the one Shift began at to this one. */
	const chooseTo = (to: Node) => {
		const all = shownProcedures();
		const lead = selectedNode();
		const from = all.findIndex((n) => n.fold === (chosen().length ? chosenFrom : lead?.fold));
		const at = all.indexOf(to);
		if (from >= 0 && at >= 0) {
			chosenFrom = all[from]!.fold;
			setChosenFolds(new Set(all.slice(Math.min(from, at), Math.max(from, at) + 1).map((n) => n.fold!)));
		}
		select(to);
	};
	const chooseAll = () => {
		const all = shownProcedures();
		if (!all.length) return;
		chosenFrom = all[0]!.fold;
		setChosenFolds(new Set(all.map((n) => n.fold!)));
		if (selectedNode()?.kind !== "procedure") select(all[0]!);
	};
	/** A click on a procedure: with Shift up to it, with Ctrl (Cmd on a Mac) it as well or not any more, and else it alone. */
	const clickProcedure = (e: MouseEvent, n: Node) => {
		if (e.shiftKey) return chooseTo(n);
		if (!(isMacPlatform() ? e.metaKey : e.ctrlKey)) return chooseOne(), select(n);
		const lead = selectedNode();
		const had = chosen().length ? chosen() : lead?.kind === "procedure" ? [lead] : [];
		const now = had.includes(n) ? had.filter((other) => other !== n) : [...had, n];
		if (!now.length) return;
		const next = now.includes(n) ? n : lead && now.includes(lead) ? lead : now.at(-1)!;
		chosenFrom = next.fold;
		setChosenFolds(new Set(now.map((other) => other.fold!)));
		select(next);
	};
	// Several are chosen for as long as the cursor stays on one of them. While the tree is behind the text its lines
	// say nothing about that: the card that was moved is still where it was.
	createEffect(
		() => ({ fold: selectedNode()?.fold, read: read() }),
		({ fold }) => {
			const all = untrack(chosenFolds);
			if (all.size && isTreeFresh(untrack(doc)?.model) && !(fold && all.has(fold))) chooseOne();
		},
	);
	/** The procedure that a block is or stands in. */
	const procedureAround = (n: Node | null): Node | null => (!n || n.kind === "procedure" ? n : procedureAround(ownerProcedureOf(n) ?? parentOf(n)));
	// Expose this mounted BlocksView to the Palette panel so clicking a template or kept snippet inserts directly here.
	createEffect(
		() => ({ group: props.group, path: props.path }),
		({ group, path }) => {
			const handle: BlocksBridgeHandle = {
				path,
				insertText: (text, asProcedure) => {
					const model = doc()?.model;
					if (!canChange(model)) return false;
					if (asProcedure) return insertProcedure(model, text);
					const target = insertionLineFor(tree.root, selectedNode(), model.getLineCount(), isCollapsed);
					return insertRawAt(target, text);
				},
				openFilter: () => {
					openWorkbenchFilter();
					return true;
				},
				moveToRegion: () => void moveToRegion(procedureAround(selectedNode())),
				wrapInRegion: () => {
					const node = selectedNode();
					node ? void wrap(node) : notify("Choose a card first, to put a region around it.");
				},
				takeKeyboard: () => {
					if (scroller?.isConnected) scroller.focus({ preventScroll: true });
					else keyboardWanted = true;
				},
			};
			registerBlocksView(group, handle);
			return () => unregisterBlocksView(group, handle);
		},
	);
	const isNonEditableCloser = (n: Node) => {
		if (!n.closer) return false;
		const p = parentOf(n);
		return !p || p.kind === "region" || p.kind === "procedure" || p.kind === "file";
	};
	const editable = (n: Node) => (n.kind === "text" && !isNonEditableCloser(n)) || n.kind === "raw";
	const onKey = (e: KeyboardEvent) => {
		if (e.isComposing || e.keyCode === 229) return;
		// An edit kept open because it could not be made yet is dropped with Escape from anywhere in the view, as
		// its notice says: the editor's own Escape only hears the key while the keyboard is in it.
		if (editing() && e.key === "Escape") return e.preventDefault(), e.stopPropagation(), shutBox();
		const target = e.target as HTMLElement | null;
		const inTextControl = Boolean(target?.closest("input, textarea"));
		const mod = e.ctrlKey || e.metaKey;
		const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
		const done = () => (e.preventDefault(), e.stopPropagation());
		// Ctrl+F opens/focuses the workbench filter from anywhere inside Blocks (including toolbar & card buttons).
		if (!editing() && mod && !e.shiftKey && !e.altKey && key === "f") return done(), openWorkbenchFilter();
		// Undo and redo are the text's own: one history for both views (blocked on read-only paths; skipped inside text inputs).
		if (!editing() && !inTextControl && mod && !e.altKey && key === "z")
			return (
				done(),
				void (isPathReadOnly(props.path)
					? notify(`“${(readOnlyFolderForPath(props.path) ?? folderForPath(props.path))?.name ?? "This folder"}” is marked read-only. Unlock the folder to edit.`)
					: inTurn(() => step(e.shiftKey ? "redo" : "undo")))
			);
		if (!editing() && !inTextControl && mod && !e.shiftKey && !e.altKey && key === "y")
			return (
				done(),
				void (isPathReadOnly(props.path)
					? notify(`“${(readOnlyFolderForPath(props.path) ?? folderForPath(props.path))?.name ?? "This folder"}” is marked read-only. Unlock the folder to edit.`)
					: inTurn(() => step("redo")))
			);
		if (!editing() && !inTextControl && mod && !e.shiftKey && !e.altKey && key === "a") return done(), inTurn(chooseAll);
		if (key === "Escape" && !inTextControl && chosen().length) return done(), chooseOne();
		// An open editor has its own keys; interactive badges & buttons handle their own Enter/Space/Arrows.
		if (editing() || target?.closest("input, textarea, button, a")) return;
		if (mod) return;
		if (!behind() && !waiting.length) return onBlockKey(key, e.altKey, done, e.shiftKey);
		if (!BLOCK_KEYS.has(key)) return;
		done();
		// Held down, Alt with an arrow moves the block as fast as its lines are read, and no further once it is let go.
		if (e.altKey && e.repeat) return;
		waiting.push(() => onBlockKey(key, e.altKey, () => {}, e.shiftKey));
		if (waiting.length === 1) waitingEnds = setTimeout(takeWaiting, READ_WITHIN_MS);
	};
	/** The keys that go by the blocks (`onBlockKey`, and `resolveBlockKeyAction` in model.ts). */
	const BLOCK_KEYS = new Set(["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End", "Enter", " ", "F2", "Delete"]);
	/**
	 * Whether the blocks are those of the text before its last change, and the new ones are on their way. Down, pressed
	 * right after an undo, went by the old ones and chose a line that was another by then.
	 */
	const behind = () => {
		const model = doc()?.model;
		return Boolean(model && !model.isDisposed() && tree.root && !isTreeFresh(model) && state.lsp.state === "running" && performance.now() - changedAt < READ_WITHIN_MS);
	};
	/** What the keys asked for that were pressed meanwhile, in their order. */
	let waiting: (() => void)[] = [];
	let waitingEnds: ReturnType<typeof setTimeout> | undefined;
	const forgetWaiting = () => (clearTimeout(waitingEnds), void (waiting = []));
	const inTurn = (act: () => void) => (waiting.length ? void waiting.push(act) : act());
	const takeWaiting = () => {
		if (blocksDisposed) return;
		while (waiting.length && !behind()) {
			const act = waiting.shift()!;
			act();
			flush();
		}
		clearTimeout(waitingEnds);
		if (waiting.length) waitingEnds = setTimeout(takeWaiting, READ_WITHIN_MS);
	};
	createEffect(
		() => read(),
		() => queueMicrotask(takeWaiting),
		{ defer: true },
	);
	createEffect(
		() => props.path,
		() => forgetWaiting,
	);
	const onBlockKey = (key: string, alt: boolean, done: () => void, shift = false) => {
		const list = visible();
		const node = selectedNode();
		const at = node ? list.indexOf(node) : -1;
		if (alt && node && (key === "ArrowUp" || key === "ArrowDown")) return done(), void move(node, key === "ArrowUp" ? -1 : 1);
		if (alt) return;
		if (shift && node?.kind === "procedure" && (key === "ArrowUp" || key === "ArrowDown")) {
			const all = shownProcedures();
			return done(), chooseTo(all[all.indexOf(node) + (key === "ArrowUp" ? -1 : 1)] ?? node);
		}
		const go = (to: Node | undefined) => (chooseOne(), to && select(to));
		if (key === "ArrowDown") return done(), go(list[Math.min(at + 1, list.length - 1)]);
		if (key === "ArrowUp") return done(), go(list[Math.max(at - 1, 0)]);
		if (key === "Home") return done(), go(list[0]);
		if (key === "End") return done(), go(list.at(-1));
		if (!node) return;
		const entry = entryByNodeKey().get(node.key);
		const action = resolveBlockKeyAction(node, key, {
			isProcOpen: node.kind === "procedure" ? isCodeOpen(procCodeKey(node)) : false,
			isClassOpen: node.kind === "block" && Boolean(node.classHead) ? isCodeOpen(`class:${node.start}`) : false,
			entry,
			isCollapsed: isFolded(entry?.key ?? node.fold),
			editable: editable(node),
			hasHeaderCond: Boolean(headerParts(node)),
		});
		if (action.type === "none") return;
		done();
		// What comes up has the keyboard: a key meant for it is not one for the blocks under it.
		if (action.type === "open-text" || action.type === "edit-node" || action.type === "edit-cond" || action.type === "delete") forgetWaiting();
		if (action.type === "toggle-proc") return toggleCodeOpen(procCodeKey(node));
		if (action.type === "toggle-class") return toggleCodeOpen(`class:${node.start}`);
		if (action.type === "toggle-entry" && entry) return toggleEntryCodeOpen(entry.key, entry.defaultOpen);
		if (action.type === "open-text" && entry) return select(entry.span, true, entry.span.start);
		if (action.type === "toggle-fold") return toggleFold(entry?.key ?? node.fold);
		if (action.type === "edit-node") return beginEdit(node.key);
		if (action.type === "edit-cond") return beginEdit(conditionKey(node));
		if (action.type === "delete") return void remove(node);
	};
	let scroller: HTMLDivElement | undefined;
	/** The keyboard was asked for while the structure was still being read. */
	let keyboardWanted = false;
	let restoredScrollForPath: string | null = null;
	createEffect(
		() => blocksResetEpoch(),
		() => {
			reqSeq++;
			treeVersionId = -1;
			clearTimeout(callsRetryTimer);
			callsRetryTimer = undefined;
			setCallsRetry(0);
			editStartVersion = -1;
			editStartEpoch = -1;
			setEditing(null);
			chooseOne();
			setFilterText("");
			setFilterOpen(false);
			setRawBannerOpen(false);
			setDraggingCard(null);
			setCardDrop(null);
			setDropAt(null);
			restoredScrollForPath = null;
			setCollapseVersion((v) => v + 1);
			setCodeOpenVersion((v) => v + 1);
		},
		{ defer: true },
	);
	// Restore saved scroll position when returning to Blocks mode (e.g. via Mouse Back / Alt+Left)
	// or switching between SSL tabs while staying in Blocks mode.
	createEffect(
		() => ({ ready: treePath() === props.path && Boolean(tree.root), path: props.path, reset: blocksResetEpoch() }),
		({ ready, path }) => {
			if (!ready || restoredScrollForPath === path) return;
			restoredScrollForPath = path;
			const savedTop = scrollTopByPath.get(path) ?? 0;
			queueMicrotask(() => {
				if (!scroller || restoredScrollForPath !== path) return;
				// Asked for before there was anything here to hold it: given now, unless it went somewhere else meanwhile.
				if (keyboardWanted && keyboardIsFree(document.activeElement)) scroller.focus({ preventScroll: true });
				keyboardWanted = false;
				scroller.scrollTop = savedTop;
				scroller.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
			});
		},
	);
	// The selected block is kept in view, whether the keys here moved it or the text cursor did.
	createEffect(
		() => selectedKeyMemo(),
		(key) => {
			if (key) queueMicrotask(() => scroller?.querySelector(".selected")?.scrollIntoView({ block: "nearest" }));
		},
	);
	// A button of a card is drawn anew with the card, and the keyboard was on it: after "Move down" or "Wrap in a
	// region…" it was on nothing, and Ctrl+Z took nothing back.
	createEffect(
		() => read(),
		() => queueMicrotask(() => scroller?.isConnected && keyboardIsLostIn(scroller) && scroller.focus({ preventScroll: true })),
		{ defer: true },
	);
	// Leaving an edit gives the keys back to the view and clears the edit start version anchor.
	createEffect(
		() => editing(),
		(now, before) => {
			if (!now) {
				editStartVersion = -1;
				editStartEpoch = -1;
			}
			if (before && !now) scroller?.focus({ preventScroll: true });
		},
		{ defer: true },
	);

	/** A block's first line: keyword, an editable condition field, and the rest as written. */
	const HeadLine = (props: { node: Node }) => (
		<Show when={headerParts(props.node)} fallback={<Code text={firstLine(props.node).trim()} />}>
			{(parts) => (
				<span class="b-head-line">
					<Code text={parts().before.trim()} />
					<Show
						when={editing() === conditionKey(props.node)}
						fallback={
							<span class="b-cond" title="Double-click, or Enter, to edit the condition" onDblClick={(e) => (e.stopPropagation(), beginEdit(conditionKey(props.node)))}>
								<Code text={parts().condition} />
							</span>
						}
					>
						<input
							class="b-cond-edit"
							ref={(el) => opened(el, untrack(() => parts().condition), (typed) => commitCondition(props.node, typed, true), true)}
							aria-label={`Condition in line ${props.node.header?.line ?? props.node.start}`}
							size={Math.max(8, parts().condition.length + 2)}
							onClick={(e) => e.stopPropagation()}
							onDblClick={(e) => e.stopPropagation()}
							onKeyDown={(e) => {
								if (e.isComposing || e.keyCode === 229) return;
								if (e.key === "Escape") {
									e.preventDefault();
									e.stopPropagation();
									shutBox();
								}
								if (e.key === "Enter") {
									e.preventDefault();
									e.stopPropagation();
									commitCondition(props.node, e.currentTarget.value);
								}
							}}
							onBlur={(e) => commitCondition(props.node, e.currentTarget.value)}
						/>
					</Show>
					<span class="b-after">
						<Code text={(parts().after + parts().rest).trim()} />
					</span>
				</span>
			)}
		</Show>
	);

	/** Reusable governance & diagnostic badges strip for region, procedure, and entry cards. */
	const GovernanceBadges = (p: { node: Node; span?: Span }) => {
		const badges = () => badgesFor(p.node);
		const diag = () => diagnosticsIn(p.span ?? { start: p.node.start, end: p.node.end });
		return (
			<>
				<Show when={badges().plans.length}>
					<button
						type="button"
						class="block-badge block-plan-badge"
						title={`Linked plan: ${badges().plans.map((pl) => pl.title).join(", ")} — click to open`}
						onClick={(e) => {
							e.stopPropagation();
							const list = badges().plans;
							if (list.length === 1) {
								leaveBlocksForNav(p.node.start);
								void openFile(list[0]!.path);
								return;
							}
							void (async () => {
								const startPath = props.path;
								const startWs = workspaceRoot();
								const startEpoch = workspaceResetEpoch();
								const items: QuickPickOption<BlockPlanBadge>[] = list.map((pl) => ({
									value: pl,
									label: pl.title,
									icon: "graph",
									badge: pl.steps ? { text: `${pl.steps} ${pl.steps === 1 ? "step" : "steps"}` } : undefined,
									detail: relativeInWorkspace(pl.path).replace(/\\/g, "/"),
								}));
								const picked = await quickPick<BlockPlanBadge>({
									title: `Open governing plan for ${p.node.name || "block"}`,
									placeholder: "Filter governing plans…",
									items,
								});
								if (!picked || blocksDisposed || untrack(() => props.path) !== startPath || untrack(() => workspaceRoot()) !== startWs || workspaceResetEpoch() !== startEpoch) return;
								leaveBlocksForNav(p.node.start);
								void openFile(picked.path);
							})();
						}}
					>
						<Icon name="graph" />
						<span>{badges().plans.length === 1 ? "Plan" : `${badges().plans.length} plans`}</span>
					</button>
				</Show>
				<Show when={badges().docs.length}>
					{(() => {
						const list = () => badges().docs;
						const drifted = () => list().some((c) => c.drifted);
						return (
							<button
								type="button"
								class={["block-badge block-doc-badge", { warn: drifted() }]}
								title={`Cited by: ${list().map((c) => `${c.docTitle} (line ${c.docLine}${c.drifted ? ", drifted" : ""})`).join(", ")} — click to open`}
								onClick={(e) => {
									e.stopPropagation();
									const cur = list();
									if (cur.length === 1) {
										const first = cur[0]!;
										leaveBlocksForNav(p.node.start);
										void openFile(first.docPath, { reveal: { line: first.docLine } });
										return;
									}
									void (async () => {
										const startPath = props.path;
										const startWs = workspaceRoot();
										const startEpoch = workspaceResetEpoch();
										const items: QuickPickOption<BlockDocCitation>[] = cur.map((c) => ({
											value: c,
											label: c.docTitle,
											icon: c.drifted ? "warning" : "references",
											description: `Line ${c.docLine}`,
											badge: c.drifted ? { text: "drifted", tone: "waiting" } : undefined,
											detail: relativeInWorkspace(c.docPath).replace(/\\/g, "/"),
										}));
										const picked = await quickPick<BlockDocCitation>({
											title: `Open citing document for ${p.node.name || "block"}`,
											placeholder: "Filter citing documents…",
											items,
										});
										if (!picked || blocksDisposed || untrack(() => props.path) !== startPath || untrack(() => workspaceRoot()) !== startWs || workspaceResetEpoch() !== startEpoch) return;
										leaveBlocksForNav(p.node.start);
										void openFile(picked.docPath, { reveal: { line: picked.docLine } });
									})();
								}}
							>
								<Icon name={drifted() ? "warning" : "references"} />
								<span>{list().length === 1 ? "Doc" : `${list().length} docs`}</span>
							</button>
						);
					})()}
				</Show>
				<Show when={diag().errors > 0}>
					<button
						type="button"
						class="block-badge err"
						title={`${diag().errors} ${diag().errors === 1 ? "error" : "errors"} — click to inspect in Text`}
						onClick={(e) => {
							e.stopPropagation();
							select({ start: diag().firstLine || p.node.start, end: diag().firstLine || p.node.start }, true);
						}}
					>
						<Icon name="error" />
						<span>{diag().errors}</span>
					</button>
				</Show>
				<Show when={diag().warnings > 0}>
					<button
						type="button"
						class="block-badge warn"
						title={`${diag().warnings} ${diag().warnings === 1 ? "warning" : "warnings"} — click to inspect in Text`}
						onClick={(e) => {
							e.stopPropagation();
							select({ start: diag().firstLine || p.node.start, end: diag().firstLine || p.node.start }, true);
						}}
					>
						<Icon name="warning" />
						<span>{diag().warnings}</span>
					</button>
				</Show>
			</>
		);
	};

	const callIconFor = (call: CardCallRef): IconName => {
		if (call.kind === "datasource") return "database";
		if (call.kind === "class" || call.kind === "inherit") return "symbol-class";
		if (call.kind === "local" || call.kind === "method") return "symbol-method";
		if (call.kind === "unresolved") return call.label.includes(".") ? "go-to-file" : "symbol-method";
		return "go-to-file";
	};

	/**
	 * Flat, line-numbered, single-indented code renderer inside expanded cards.
	 * Strips the enclosing procedure's base indentation so nested control flow renders
	 * cleanly with real 1x indentation (zero CSS staircase / double-indentation).
	 */
	function CodeNode(p: { node: Node; baseIndent: string; procCloser?: boolean }) {
		const lineIndent = () => {
			const raw = firstLine(p.node);
			const dedented = dedentForDisplay(raw, p.baseIndent);
			return /^[ \t]*/.exec(dedented)![0];
		};
		return (
			<Switch>
				<Match when={p.node.kind === "blank"}>
					<div class={["b-blank wb-code-blank", { drop: dropAt() === p.node.start }]} {...dropZone(() => p.node)} />
				</Match>
				<Match when={p.node.kind === "raw"}>
					<div
						class={["b-text b-raw wb-code-raw", { selected: selectedKey() === p.node.key, drop: dropAt() === p.node.start }]}
						{...dropZone(() => p.node)}
						title="The language server could not read this; it is kept as written. Double-click, or Enter, to edit."
						onClick={() => select(p.node)}
						onDblClick={() => beginEdit(p.node.key)}
					>
						<div class="b-raw-head">
							<span class="wb-gutter-num">{p.node.start}</span>
							<span class="b-raw-tag">
								<Icon name="warning" />
								<span>Raw · unparsed</span>
							</span>
						</div>
						<Show when={editing() === p.node.key} fallback={<Code text={dedentForDisplay(lines(p.node), p.baseIndent)} />}>
							<textarea
								class="b-edit"
								ref={(el) => opened(el, untrack(() => lines(p.node)), (typed) => commitEdit(p.node, typed, true))}
									aria-label={p.node.end > p.node.start ? `Lines ${p.node.start} to ${p.node.end}` : `Line ${p.node.start}`}
								rows={p.node.end - p.node.start + 1}
								onInput={(e) => fitEdit(e.currentTarget)}
								onKeyDown={(e) => {
									if (e.isComposing || e.keyCode === 229) return;
									if (e.key === "Escape") {
										e.preventDefault();
										e.stopPropagation();
										shutBox();
									}
									if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
										e.preventDefault();
										e.stopPropagation();
										commitEdit(p.node, e.currentTarget.value);
									}
								}}
								onBlur={(e) => commitEdit(p.node, e.currentTarget.value)}
							/>
						</Show>
					</div>
				</Match>
				<Match when={p.node.kind === "text" && p.procCloser && p.node.closer}>
					<div
						class={["wb-code-end-drop", { drop: dropAt() === p.node.start, selected: selectedKey() === p.node.key }]}
						{...dropZone(() => p.node)}
						title="Drop a template here to append to this procedure's body"
						onClick={() => select(p.node)}
					>
						<Show when={dropAt() === p.node.start}>
							<span class="b-drop-end-label">Drop at end of procedure</span>
						</Show>
					</div>
				</Match>
				<Match when={p.node.kind === "text"}>
					<div class={["wb-code-row", { selected: selectedKey() === p.node.key, drop: dropAt() === p.node.start }]} {...dropZone(() => p.node)} onClick={() => select(p.node)}>
						<button
							type="button"
							class="wb-gutter"
							tabindex={-1}
							title={`Line ${p.node.start} — click to open in Text`}
							onClick={(e) => (e.stopPropagation(), select(p.node, true))}
						>
							{p.node.start}
						</button>
						<div class="wb-code-cell" title="Double-click, or Enter, to edit" onDblClick={() => beginEdit(p.node.key)}>
							<Show when={editing() === p.node.key} fallback={<Code text={dedentForDisplay(lines(p.node), p.baseIndent)} />}>
								<textarea
									class="b-edit"
									ref={(el) => opened(el, untrack(() => lines(p.node)), (typed) => commitEdit(p.node, typed, true))}
									aria-label={p.node.end > p.node.start ? `Lines ${p.node.start} to ${p.node.end}` : `Line ${p.node.start}`}
									rows={p.node.end - p.node.start + 1}
									onInput={(e) => fitEdit(e.currentTarget)}
									onKeyDown={(e) => {
										if (e.isComposing || e.keyCode === 229) return;
										if (e.key === "Escape") {
											e.preventDefault();
											e.stopPropagation();
											shutBox();
										}
										if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
											e.preventDefault();
											e.stopPropagation();
											commitEdit(p.node, e.currentTarget.value);
										}
									}}
									onBlur={(e) => commitEdit(p.node, e.currentTarget.value)}
								/>
							</Show>
						</div>
					</div>
				</Match>
				<Match when={p.node.kind === "comment"}>
					<div class={["wb-code-row is-comment", { selected: selectedKey() === p.node.key, drop: dropAt() === p.node.start }]} {...dropZone(() => p.node)} onClick={() => select(p.node)}>
						<button
							type="button"
							class="wb-gutter"
							tabindex={-1}
							title={`Line ${p.node.start} — click to open in Text`}
							onClick={(e) => (e.stopPropagation(), select(p.node, true))}
						>
							{p.node.start}
						</button>
						<pre class="wb-code-comment">
							<TicketLinkedText text={dedentForDisplay(lines(p.node), p.baseIndent)} />
						</pre>
					</div>
				</Match>
				<Match when={p.node.kind === "block"}>
					<>
						<div class={["wb-code-row is-control", { selected: selectedKey() === p.node.key, drop: dropAt() === p.node.start }]} {...dropZone(() => p.node)} onClick={() => select(p.node)}>
							<button
								type="button"
								class="wb-gutter"
								tabindex={-1}
								title={`Line ${p.node.start} — click to open in Text`}
								onClick={(e) => (e.stopPropagation(), select(p.node, true))}
							>
								{p.node.start}
							</button>
							<div class="wb-code-cell">
								<span class="wb-code-indent">{lineIndent()}</span>
								<HeadLine node={p.node} />
							</div>
						</div>
						<For each={p.node.children}>{(child) => <CodeNode node={child} baseIndent={p.baseIndent} />}</For>
					</>
				</Match>
			</Switch>
		);
	}

	/** Vivid, zero-layout-shift insertion line + badge floating cleanly on a seam (or inline in end zones). */
	const DropSlot = (p: { label: string; position?: "top" | "bottom" | "inline" }) => (
		<div class={["wb-drop-slot", { "is-bottom": p.position === "bottom", "is-inline": p.position === "inline" }]} aria-hidden="true">
			<span class="wb-drop-dot" />
			<span class="wb-drop-line" />
			<span class="wb-drop-badge">{p.label}</span>
			<span class="wb-drop-line" />
		</div>
	);

	// A procedure is drawn with its doc block, and the annotation between them, as one card.
	const Children = (props: { node: Node }) => (
		<For each={procedureGroups(props.node.children)} keyed={(g) => (g.find((c) => c.kind === "procedure") ?? g[0]!).key}>
			{(group) => (
				<Show when={group().length > 1} fallback={<Block node={group()[0]!} />}>
					<div class={["b-proc-group", { drop: dropAt() === group()[0]!.start }]}>
						<For each={group()}>{(child) => <Block node={child} />}</For>
						<Show when={dropAt() === group()[0]!.start}>
							<DropSlot label={`Drop above ${group().find((c) => c.kind === "procedure")?.name || "procedure"}`} />
						</Show>
					</div>
				</Show>
			)}
		</For>
	);

	function FileBannerCard(p: { node: Node; span?: Span }) {
		const bannerSpan = (): Span => p.span ?? { start: p.node.start, end: p.node.end };
		const bannerText = () => lines(bannerSpan());
		const banner = () => parseBannerSummary(bannerText());
		const bannerTickets = () => {
			const seen = new Set<string>();
			const found: DocFile[] = [];
			for (const seg of ticketRefsIn(bannerText(), ticketLookup().keys)) {
				if (!seg.ticket) continue;
				const k = seg.ticket.toLowerCase();
				if (seen.has(k)) continue;
				const td = ticketLookup().byKey.get(k);
				if (td) {
					seen.add(k);
					found.push(td);
				}
			}
			return found.slice(0, 4);
		};
		const size = () => linesText(bannerSpan().end - bannerSpan().start + 1);
		const latestDate = () => banner().modifications.at(-1)?.date ?? banner().date;
		return (
			<div
				class="wb-drop-host"
				data-card-kind="banner"
				data-card-start={bannerSpan().start}
				data-card-end={bannerSpan().end}
				data-card-label={banner().title || "File header"}
			>
				<Show when={dropAt() === p.node.start}>
					<DropSlot label={`Drop above ${banner().title || "File header"}`} />
				</Show>
				<section class={["wb-card wb-banner", { selected: selectedKey() === p.node.key, drop: dropAt() === p.node.start, "drop-below": isCardDrop(bannerSpan().start, "below") }]}>
					<div class="wb-card-drop-surface" {...dropZone(() => p.node)}>
					<div class={["block-head", { drop: dropAt() === p.node.start }]} onClick={() => select(bannerSpan())} onDblClick={() => toggle(p.node)}>
						<button type="button" class="twisty" tabindex={-1} aria-label={isCollapsed(p.node) ? "Unfold" : "Fold"} aria-expanded={!isCollapsed(p.node) ? "true" : "false"} onClick={(e) => (e.stopPropagation(), toggle(p.node), toCards())}>
							<Icon name={isCollapsed(p.node) ? "chevron-right" : "chevron-down"} />
						</button>
						<span class="block-label wb-banner-title">
							<Icon name="book" class="wb-title-icon" />
							<strong>{banner().title || "File header"}</strong>
						</span>
						<For each={bannerTickets()}>
							{(td) => (
								<button
									type="button"
									class="block-badge block-ticket-pill"
									title={`${td.ticket}${td.title ? `: ${td.title}` : ""}${td.status ? ` (${td.status})` : ""} — click to open ticket`}
									onClick={(e) => {
										e.stopPropagation();
										leaveBlocksForNav(p.node.start);
										void openFile(td.path);
									}}
								>
									<Icon name="tag" />
									<span>{td.ticket}</span>
								</button>
							)}
						</For>
						<Show when={banner().modifications.length > 0}>
							<span class="wb-chip subtle" title="Modification entries in the file banner">
								{banner().modifications.length} {banner().modifications.length === 1 ? "change" : "changes"}
								{latestDate() ? ` · ${latestDate()}` : ""}
							</span>
						</Show>
						<span class="block-head-spacer" aria-hidden="true" />
						<span class="meta">{size()}</span>
						<Tools node={p.node} />
					</div>
				<Show when={banner().description}>
					<p class="wb-prose wb-banner-desc">
						<TicketLinkedText text={banner().description} />
					</p>
				</Show>
				<Show when={!isCollapsed(p.node)}>
					<div class="wb-banner-details">
						<Show when={banner().parameters}>
							<div class="wb-kv">
								<span class="wb-kv-label">Parameters</span>
								<span class="wb-kv-val">
									<TicketLinkedText text={banner().parameters!} />
								</span>
							</div>
						</Show>
						<Show when={banner().returns}>
							<div class="wb-kv">
								<span class="wb-kv-label">Returns</span>
								<span class="wb-kv-val">
									<TicketLinkedText text={banner().returns!} />
								</span>
							</div>
						</Show>
						<Show when={banner().modifications.length > 0}>
							<div class="wb-kv">
								<span class="wb-kv-label">History</span>
								<ul class="wb-mod-list">
									<For each={banner().modifications}>
										{(m) => (
											<li>
												<Show when={m.date}>
													<span class="wb-mod-date">{m.date}</span>
												</Show>
												<span>
													<TicketLinkedText text={m.summary} />
												</span>
											</li>
										)}
									</For>
								</ul>
							</div>
						</Show>
						<div class="wb-card-foot">
							<button type="button" class="wb-foot-btn" onClick={() => setRawBannerOpen((v) => !v)}>
								<Icon name="code" />
								<span>{rawBannerOpen() ? "Hide raw comment" : "View raw comment"}</span>
							</button>
							<button type="button" class="wb-foot-btn quiet" onClick={() => select(bannerSpan(), true)}>
								<Icon name="go-to-file" />
								<span>Edit in Text</span>
							</button>
						</div>
						<Show when={rawBannerOpen()}>
							<pre class="comment-text wb-raw-comment">
								<TicketLinkedText text={bannerText()} />
							</pre>
						</Show>
					</div>
				</Show>
				</div>
				</section>
				<Show when={isCardDrop(bannerSpan().start, "below")}>
					<DropSlot position="bottom" label={cardDrop()!.label} />
				</Show>
			</div>
		);
	}

	function ClassCard(p: { node: Node }) {
		const info = () => {
			read();
			const model = doc()?.model;
			return parseClassSummary(model && !model.isDisposed() ? model.getLinesContent() : [], p.node);
		};
		const inheritCall = () => scriptCalls()?.get("")?.outgoing.find((c) => c.kind === "inherit");
		const codeKey = () => `class:${p.node.start}`;
		const open = () => isCodeOpen(codeKey());
		const small = () => isCollapsed(p.node) && !open();
		return (
			<div
				class="wb-drop-host"
				data-card-kind="class"
				data-card-start={p.node.start}
				data-card-end={p.node.end}
				data-card-label={info().name || "Class"}
			>
				<Show when={isCardDrop(p.node.start, "above") || dropAt() === p.node.start}>
					<DropSlot label={cardDrop()?.label ?? `Drop above ${info().name || "Class"}`} />
				</Show>
				<section class={["wb-card wb-class", { selected: selectedKey() === p.node.key, "is-small": small(), drop: isCardDrop(p.node.start, "above") || dropAt() === p.node.start, "drop-below": isCardDrop(p.node.start, "below") }]}>
					<div class="wb-card-drop-surface" {...dropZone(() => p.node)}>
					<div class={["block-head", { drop: dropAt() === p.node.start }]} onClick={() => select(p.node)} onDblClick={() => toggleCodeOpen(codeKey())}>
						<CardTwisty fold={p.node.fold} open={open()} hideCode={() => toggleCodeOpen(codeKey())} />
						<Icon name="symbol-class" class="wb-class-icon" />
						<span class="block-label">
							<strong>{info().name}</strong>
						</span>
						<Show when={info().inherits}>
							<button
								type="button"
								class="block-badge"
								title={inheritCall()?.targetPath ? `Inherits ${info().inherits} — click to open base class` : `Inherits ${info().inherits}`}
								onClick={(e) => {
									e.stopPropagation();
									const target = inheritCall();
									if (target) openCallTarget(target);
									else select(p.node, true);
								}}
							>
								<span>inherits {info().inherits}</span>
							</button>
						</Show>
						<GovernanceBadges node={p.node} />
						<span class="block-head-spacer" aria-hidden="true" />
						<span class="meta">line {p.node.start}</span>
						<Tools node={p.node} />
					</div>
				<Show when={!small() && info().fields.length > 0}>
					<div class="wb-card-meta">
						<div class="wb-meta-row">
							<span class="wb-meta-label">Fields</span>
							<div class="wb-chips">
								<For each={info().fields}>
									{(f) => (
										<span class="wb-chip code">
											<Icon name="symbol-field" />
											<span>{f}</span>
										</span>
									)}
								</For>
							</div>
						</div>
					</div>
				</Show>
				<Show when={!small()}>
					<div class="wb-card-foot">
						<button type="button" class="wb-foot-btn" onClick={() => toggleCodeOpen(codeKey())}>
							<Icon name={open() ? "chevron-up" : "code"} />
							<span>{open() ? "Hide declaration" : `Show declaration (${linesText(p.node.end - p.node.start + 1)})`}</span>
						</button>
						<button type="button" class="wb-foot-btn quiet" onClick={() => select(p.node, true)}>
							<Icon name="go-to-file" />
							<span>Edit in Text</span>
						</button>
					</div>
				</Show>
				</div>
				<Show when={open()}>
					<div class="wb-code-frame">
						<div class="wb-code-row is-control" onClick={() => select(p.node)}>
							<button type="button" class="wb-gutter" tabindex={-1} onClick={(e) => (e.stopPropagation(), select(p.node, true))}>
								{p.node.start}
							</button>
							<div class="wb-code-cell">
								<HeadLine node={p.node} />
							</div>
						</div>
						<For each={p.node.children}>{(child) => <CodeNode node={child} baseIndent="" />}</For>
					</div>
				</Show>
				</section>
				<Show when={isCardDrop(p.node.start, "below")}>
					<DropSlot position="bottom" label={cardDrop()!.label} />
				</Show>
			</div>
		);
	}

	function EntryCard(p: { nodes: Node[]; index: number; afterStructure: boolean; hasPriorMain: boolean; multiMain: boolean }) {
		const summary = () => {
			read();
			const model = doc()?.model;
			return summarizeEntryNodes(model && !model.isDisposed() ? model.getLinesContent() : [], p.nodes);
		};
		const entryKey = () => `entry:${p.index}`;
		const span = (): Span => {
			const s = summary();
			return s ? { start: s.start, end: s.end } : { start: p.nodes[0]!.start, end: p.nodes.at(-1)!.end };
		};
		const lineCount = () => span().end - span().start + 1;
		const topCallInfo = () => scriptCalls()?.get("");
		const calls = () => {
			const all = topCallInfo()?.outgoing.filter((c) => c.kind !== "inherit") ?? [];
			if (!p.multiMain) return p.afterStructure ? [] : all;
			const sp = span();
			return all.filter((c) => (c.siteLine !== undefined ? c.siteLine >= sp.start && c.siteLine <= sp.end : !p.afterStructure));
		};
		const callers = () => (!p.afterStructure ? topCallInfo()?.callers ?? [] : []);
		const resolvedIncludes = () => {
			const map = new Map<string, CardCallRef>();
			for (const inc of topCallInfo()?.includes ?? []) map.set(inc.label.toLowerCase(), inc);
			return map;
		};
		const diag = () => diagnosticsIn(span());
		const hasRaw = () => p.nodes.some((n) => hasRawInside(n));
		const defaultOpen = () => p.afterStructure || !hasProceduresOrRegions();
		const open = () => isEntryCodeOpen(entryKey(), defaultOpen()) || hasRaw();
		const small = () => isFolded(entryKey()) && !open();
		const baseIndent = () => {
			read();
			const model = doc()?.model;
			return model && !model.isDisposed() ? baseIndentOf(model.getLinesContent(), span()) : "";
		};
		const anchorNode = () => p.nodes.find((n) => n.kind !== "blank") ?? p.nodes[0]!;
		const openInclude = (incName: string) => {
			const target = resolvedIncludes().get(incName.toLowerCase());
			if (target?.targetPath) {
				leaveBlocksForNav(span().start);
				void openFile(target.targetPath);
			} else select(anchorNode(), true, span().start);
		};
		return (
			<Show when={summary()}>
				{(s) => (
					<Switch>
						<Match when={s().kind === "includes"}>
							<div
								class="wb-drop-host"
								data-card-kind="entry"
								data-card-start={span().start}
								data-card-end={span().end}
								data-card-label="Includes"
							>
								<Show when={isCardDrop(span().start, "above") || dropAt() === span().start}>
									<DropSlot label={cardDrop()?.label ?? "Drop above Includes"} />
								</Show>
								<div class="wb-card-drop-surface" {...lineDropZone(() => span().start)}>
									<div
										class={[
											"wb-includes-bar",
											{
												selected: p.nodes.some((n) => selectedKey() === n.key),
												drop: isCardDrop(span().start, "above") || dropAt() === span().start,
												"drop-below": isCardDrop(span().start, "below"),
											},
										]}
										onClick={() => select(anchorNode())}
									>
										<span class="wb-meta-label">Includes</span>
										<div class="wb-chips">
											<For each={s().includes}>
												{(inc) => (
													<button
														type="button"
														class="wb-call-chip kind-external"
														title={`Included script: ${inc} — click to open`}
														onClick={(e) => (e.stopPropagation(), openInclude(inc))}
													>
														<Icon name="go-to-file" />
														<span>{inc}</span>
													</button>
												)}
											</For>
										</div>
										<button type="button" class="wb-foot-btn quiet" onClick={(e) => (e.stopPropagation(), select(span(), true, span().start))}>
											<Icon name="go-to-file" />
											<span>Edit in Text</span>
										</button>
									</div>
								</div>
								<Show when={isCardDrop(span().start, "below")}>
									<DropSlot position="bottom" label={cardDrop()!.label} />
								</Show>
							</div>
						</Match>
						<Match when={s().kind === "comments"}>
							<div
								class="wb-drop-host"
								data-card-kind="entry"
								data-card-start={span().start}
								data-card-end={span().end}
								data-card-label="comment"
							>
								<Show when={isCardDrop(span().start, "above")}>
									<DropSlot label={cardDrop()!.label} />
								</Show>
								<div class={["wb-code-frame wb-standalone-code", { drop: isCardDrop(span().start, "above") || dropAt() === span().start, "drop-below": isCardDrop(span().start, "below") }]}>
									<For each={p.nodes}>{(child) => <CodeNode node={child} baseIndent={baseIndent()} />}</For>
								</div>
								<Show when={isCardDrop(span().start, "below")}>
									<DropSlot position="bottom" label={cardDrop()!.label} />
								</Show>
							</div>
						</Match>
						<Match when={p.afterStructure}>
							{/* Top-level executable code interleaved after a procedure or region: open by default so it stays unmistakable in source order. */}
							<div
								class="wb-drop-host"
								data-card-kind="entry"
								data-card-start={span().start}
								data-card-end={span().end}
								data-card-label={p.hasPriorMain ? `${scriptName()} · main (continued)` : `${scriptName()} · top-level code`}
							>
								<Show when={isCardDrop(span().start, "above") || dropAt() === span().start}>
									<DropSlot label={cardDrop()?.label ?? `Drop above ${p.hasPriorMain ? `${scriptName()} · main (continued)` : `${scriptName()} · top-level code`}`} />
								</Show>
								<section
									class={[
										"wb-card wb-main-cont",
										{
											selected: p.nodes.some((n) => selectedKey() === n.key),
											"is-small": small(),
											drop: isCardDrop(span().start, "above") || dropAt() === span().start,
											"drop-below": isCardDrop(span().start, "below"),
										},
									]}
								>
									<div class="wb-card-drop-surface" {...lineDropZone(() => span().start)}>
										<div
											class={["block-head", { drop: dropAt() === span().start }]}
											onClick={() => select(anchorNode())}
											onDblClick={() => toggleEntryCodeOpen(entryKey(), true)}
										>
										<button
											type="button"
											class="twisty"
											tabindex={-1}
											aria-label={open() ? "Hide top-level code" : "Show top-level code"}
											aria-expanded={open() ? "true" : "false"}
											onClick={(e) => (e.stopPropagation(), toggleEntryCodeOpen(entryKey(), true), toCards())}
										>
											<Icon name={open() ? "chevron-down" : "chevron-right"} />
										</button>
										<span class="block-label wb-cont-label" title="Top-level script code continuing outside procedures and regions">
											<Icon name="code" class="wb-cont-icon" />
											<span>{p.hasPriorMain ? `${scriptName()} · main (continued)` : `${scriptName()} · top-level code`}</span>
										</span>
										<Show when={diag().errors > 0}>
											<button
												type="button"
												class="block-badge err"
												title={`${diag().errors} ${diag().errors === 1 ? "error" : "errors"}`}
												onClick={(e) => (e.stopPropagation(), select({ start: diag().firstLine || span().start, end: diag().firstLine || span().start }, true, span().start))}
											>
												<Icon name="error" />
												<span>{diag().errors}</span>
											</button>
										</Show>
										<Show when={diag().warnings > 0}>
											<button
												type="button"
												class="block-badge warn"
												title={`${diag().warnings} ${diag().warnings === 1 ? "warning" : "warnings"}`}
												onClick={(e) => (e.stopPropagation(), select({ start: diag().firstLine || span().start, end: diag().firstLine || span().start }, true, span().start))}
											>
												<Icon name="warning" />
												<span>{diag().warnings}</span>
											</button>
										</Show>
										<span class="block-head-spacer" aria-hidden="true" />
										<span class="meta">
											L{span().start} · {lineCount()} {lineCount() === 1 ? "line" : "lines"}
										</span>
										<button type="button" class="wb-foot-btn quiet" onClick={(e) => (e.stopPropagation(), select(span(), true, span().start))}>
											<Icon name="go-to-file" />
											<span>Edit in Text</span>
										</button>
									</div>
									<Show when={!small() && calls().length > 0}>
										<div class="wb-card-meta">
											<div class="wb-meta-row">
												<span class="wb-meta-label">Calls</span>
												<div class="wb-chips">
													<For each={calls()}>
														{(call) => (
															<button
																type="button"
																class={["wb-call-chip", `kind-${call.kind}`]}
																title={
																	call.kind === "unresolved"
																		? `${call.relation}: ${call.label} — click to view call site`
																		: `${call.relation}: ${call.label}${call.kind === "local" ? " — jump to card" : " — open target"}`
																}
																onClick={(e) => (e.stopPropagation(), openCallTarget(call, span().start))}
															>
																<Icon name={callIconFor(call)} />
																<span>{call.label}</span>
															</button>
														)}
													</For>
												</div>
											</div>
										</div>
									</Show>
									</div>
									<Show when={open()}>
										<div class="wb-code-frame">
											<For each={p.nodes}>{(child) => <CodeNode node={child} baseIndent={baseIndent()} />}</For>
										</div>
									</Show>
								</section>
								<Show when={isCardDrop(span().start, "below")}>
									<DropSlot position="bottom" label={cardDrop()!.label} />
								</Show>
							</div>
						</Match>
						<Match when={true}>
							<div
								class="wb-drop-host"
								data-card-kind="entry"
								data-card-start={span().start}
								data-card-end={span().end}
								data-card-label={`${scriptName()} (main)`}
							>
								<Show when={isCardDrop(span().start, "above") || dropAt() === span().start}>
									<DropSlot label={cardDrop()?.label ?? `Drop above ${scriptName()} (main)`} />
								</Show>
								<section
									class={[
										"wb-card wb-proc wb-main-body",
										{
											selected: p.nodes.some((n) => selectedKey() === n.key),
											"is-small": small(),
											drop: isCardDrop(span().start, "above") || dropAt() === span().start,
											"drop-below": isCardDrop(span().start, "below"),
										},
									]}
								>
									<div class="wb-card-drop-surface" {...lineDropZone(() => span().start)}>
										<div class={["block-head", { drop: dropAt() === span().start }]} onClick={() => select(anchorNode())} onDblClick={() => toggleEntryCodeOpen(entryKey(), defaultOpen())}>
										<Show when={!hasRaw()}>
											<CardTwisty fold={entryKey()} open={open()} hideCode={() => toggleEntryCodeOpen(entryKey(), defaultOpen())} />
										</Show>
										<span class="block-label">
											<Icon name="symbol-method" class="proc-icon" /> <strong>{scriptName()}</strong>
											<span class="params">({s().params.join(", ")})</span>
										</span>
										<span class="wb-vis-pill wb-main-pill" title="Top-level script body — executed when this script is called directly">
											<span>main</span>
										</span>
										<Show when={diag().errors > 0}>
											<button
												type="button"
												class="block-badge err"
												title={`${diag().errors} ${diag().errors === 1 ? "error" : "errors"}`}
												onClick={(e) => (e.stopPropagation(), select({ start: diag().firstLine || span().start, end: diag().firstLine || span().start }, true))}
											>
												<Icon name="error" />
												<span>{diag().errors}</span>
											</button>
										</Show>
										<Show when={diag().warnings > 0}>
											<button
												type="button"
												class="block-badge warn"
												title={`${diag().warnings} ${diag().warnings === 1 ? "warning" : "warnings"}`}
												onClick={(e) => (e.stopPropagation(), select({ start: diag().firstLine || span().start, end: diag().firstLine || span().start }, true))}
											>
												<Icon name="warning" />
												<span>{diag().warnings}</span>
											</button>
										</Show>
										<span class="block-head-spacer" aria-hidden="true" />
										<span class="meta">
											L{span().start} · {lineCount()} {lineCount() === 1 ? "line" : "lines"}
										</span>
									</div>
									<Show when={!small() && (s().params.length > 0 || s().includes.length > 0 || calls().length > 0 || callers().length > 0)}>
										<div class="wb-card-meta">
											<Show when={s().params.length > 0}>
												<div class="wb-meta-row">
													<span class="wb-meta-label">Params</span>
													<div class="wb-chips">
														<For each={s().params}>
															{(param) => {
																const def = () => {
																	const d = s().defaults;
																	const k = param.toLowerCase();
																	return Object.hasOwn(d, k) ? d[k] : undefined;
																};
																return (
																	<span class="wb-chip code" title={def() ? `${param} (default: ${def()})` : param}>
																		<span>{param}</span>
																		<Show when={def()}>
																			{(d) => <span class="wb-param-def">= {d()}</span>}
																		</Show>
																	</span>
																);
															}}
														</For>
													</div>
												</div>
											</Show>
											<Show when={s().includes.length > 0}>
												<div class="wb-meta-row">
													<span class="wb-meta-label">Includes</span>
													<div class="wb-chips">
														<For each={s().includes}>
															{(inc) => (
																<button
																	type="button"
																	class="wb-call-chip kind-external"
																	title={`Included script: ${inc} — click to open`}
																	onClick={(e) => (e.stopPropagation(), openInclude(inc))}
																>
																	<Icon name="go-to-file" />
																	<span>{inc}</span>
																</button>
															)}
														</For>
													</div>
												</div>
											</Show>
											<Show when={calls().length > 0 || callers().length > 0}>
												<div class="wb-meta-row">
													<span class="wb-meta-label">Calls</span>
													<div class="wb-chips">
														<For each={calls()}>
															{(call) => (
																<button
																	type="button"
																	class={["wb-call-chip", `kind-${call.kind}`]}
																	title={
																		call.kind === "unresolved"
																			? `${call.relation}: ${call.label} — click to view call site`
																			: `${call.relation}: ${call.label}${call.kind === "local" ? " — jump to card" : " — open target"}`
																	}
																	onClick={(e) => (e.stopPropagation(), openCallTarget(call, span().start))}
																>
																	<Icon name={callIconFor(call)} />
																	<span>{call.label}</span>
																</button>
															)}
														</For>
														<Show when={callers().length > 0}>
															<button
																type="button"
																class="wb-caller-chip"
																title={`Called by: ${callers().map((c) => c.name).join(", ")}`}
																onClick={(e) => (e.stopPropagation(), openCallersPicker(scriptName(), callers(), span().start))}
															>
																<Icon name="call-incoming" />
																<span>
																	{callers().length} {callers().length === 1 ? "caller" : "callers"}
																</span>
															</button>
														</Show>
													</div>
												</div>
											</Show>
										</div>
									</Show>
									<Show when={!small()}>
										<div class="wb-card-foot">
											<button type="button" class="wb-foot-btn" onClick={() => toggleEntryCodeOpen(entryKey(), defaultOpen())}>
												<Icon name={open() ? "chevron-up" : "code"} />
												<span>{open() ? "Hide code" : `Show code (${linesText(lineCount())})`}</span>
											</button>
											<button type="button" class="wb-foot-btn quiet" onClick={() => select(span(), true, span().start)}>
												<Icon name="go-to-file" />
												<span>Edit in Text</span>
											</button>
										</div>
									</Show>
									</div>
									<Show when={open()}>
										<div class="wb-code-frame">
											<For each={p.nodes}>{(child) => <CodeNode node={child} baseIndent={baseIndent()} />}</For>
										</div>
									</Show>
								</section>
								<Show when={isCardDrop(span().start, "below")}>
									<DropSlot position="bottom" label={cardDrop()!.label} />
								</Show>
							</div>
						</Match>
					</Switch>
				)}
			</Show>
		);
	}

	function ProcedureCard(p: { node: Node }) {
		const cardMeta = () => cardGroupOf(p.node);
		const docInfo = () => {
			const d = cardMeta().docNode;
			return d ? parseDocBlockSummary(lines(d)) : null;
		};
		const visibility = () => {
			const a = cardMeta().annNode;
			return a ? parseVisibilityAnnotation(lines(a)) : null;
		};
		const paramDefaults = () => {
			read();
			const model = doc()?.model;
			return parseParamDefaults(model && !model.isDisposed() ? model.getLinesContent() : [], p.node.children);
		};
		const callInfo = () => scriptCalls()?.get((p.node.name ?? "").toLowerCase());
		const codeKey = () => procCodeKey(p.node);
		const rawInside = () => hasRawInside(p.node);
		const codeOpen = () => isCodeOpen(codeKey()) || rawInside();
		const small = () => isCollapsed(p.node) && !codeOpen();
		const lineCount = () => p.node.end - p.node.start + 1;
		const paramMap = () => {
			const map = new Map<string, string>();
			for (const pi of docInfo()?.params ?? []) map.set(pi.name.toLowerCase(), pi.description);
			return map;
		};
		const params = () => {
			if (p.node.params?.length) return p.node.params;
			if (paramDefaults().params.length) return paramDefaults().params;
			return (docInfo()?.params ?? []).map((pi) => pi.name);
		};
		const bodyBaseIndent = () => {
			read();
			const model = doc()?.model;
			if (!model || model.isDisposed()) return "";
			const lastBody = [...p.node.children].reverse().find((c) => c.kind !== "blank" && !c.closer);
			if (!lastBody) return "";
			return baseIndentOf(model.getLinesContent(), { start: p.node.start + 1, end: lastBody.end });
		};
		const onCardDragStart = (e: DragEvent) => {
			if ((e.target as HTMLElement | null)?.closest("button, input, textarea, a")) {
				e.preventDefault();
				return;
			}
			const { card } = cardMeta();
			const payload: DraggedCardPayload = { path: props.path, kind: "procedure", start: card.start, end: card.end, focusStart: p.node.start, name: p.node.name };
			e.dataTransfer?.setData(CARD_DRAG_MIME, JSON.stringify(payload));
			if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
			setCardDrop(null);
			setDropAt(null);
			setDraggingCard(payload);
		};
		const onCardDragEnd = () => {
			setDraggingCard(null);
			setCardDrop(null);
			setDropAt(null);
		};
		const isDraggingThis = () => {
			const dragged = draggingCard();
			return dragged?.kind === "procedure" && (dragged.focusStart === p.node.start || (isAmongChosen(dragged.focusStart) && chosen().includes(p.node)));
		};
		const isStandaloneDrop = () => cardMeta().group.length === 1 && dropAt() === p.node.start;
		const isDropAbove = () => isCardDrop(cardMeta().card.start, "above") || isStandaloneDrop();
		const isDropBelow = () => isCardDrop(cardMeta().card.start, "below");
		const hasSummaryContent = () =>
			Boolean(
				docInfo()?.description ||
					params().length > 0 ||
					docInfo()?.returns ||
					(callInfo()?.outgoing.length ?? 0) > 0 ||
					(callInfo()?.callers.length ?? 0) > 0,
			);
		return (
			<Show when={procMatchesFilter(p.node)}>
				<div
					class="wb-drop-host"
					data-card-kind="procedure"
					data-card-start={cardMeta().card.start}
					data-card-end={cardMeta().card.end}
					data-card-label={p.node.name || "procedure"}
				>
					<Show when={isDropAbove()}>
						<DropSlot label={cardDrop()?.label ?? `Drop above ${p.node.name || "procedure"}`} />
					</Show>
					<section
						class={[
							"wb-card wb-proc is-draggable",
							{
								selected: selectedKey() === p.node.key,
								chosen: chosen().includes(p.node),
								"is-small": small(),
								dragging: isDraggingThis(),
								drop: isCardDrop(cardMeta().card.start, "above") || (cardMeta().group.length === 1 && dropAt() === p.node.start),
								"drop-below": isDropBelow(),
							},
						]}
						data-proc-name={(p.node.name ?? "").toLowerCase()}
					>
						<div class="wb-card-drop-surface" {...dropZone(() => p.node)}>
							<div
								class="block-head"
								draggable="true"
								title="Drag header to reorder or move into another region; double-click to toggle code"
								onDragStart={onCardDragStart}
								onDragEnd={onCardDragEnd}
								onClick={(e) => clickProcedure(e, p.node)}
								onDblClick={() => toggleCodeOpen(codeKey())}
							>
								<span class="wb-drag-grip" aria-label={`Drag ${p.node.name || "procedure"}`}>
									<Icon name="gripper" />
								</span>
								<Show when={!rawInside()}>
									<CardTwisty fold={p.node.fold} open={codeOpen()} hideCode={() => toggleCodeOpen(codeKey())} />
								</Show>
						<span class="block-label">
							<Icon name="symbol-method" class="proc-icon" /> <strong>{p.node.name}</strong>
							<span class="params">({params().join(", ")})</span>
						</span>
						<Show when={visibility()}>
							{(vis) => (
								<span class={["wb-vis-pill", `vis-${vis()}`]} title={`Visibility: @${vis()}`}>
									<Icon name={vis() === "private" ? "lock" : vis() === "protected" ? "shield" : "unlock"} />
									<span>{vis()}</span>
								</span>
							)}
						</Show>
						<GovernanceBadges node={p.node} span={cardMeta().card} />
						<span class="block-head-spacer" aria-hidden="true" />
						<span class="meta">
							L{p.node.start} · {lineCount()} {lineCount() === 1 ? "line" : "lines"}
						</span>
						<Tools node={p.node} />
					</div>

					<Show when={!small() && hasSummaryContent()}>
						<div class="wb-proc-body">
							<Show when={docInfo()?.description}>
								{(desc) => (
									<div class="wb-doc-callout">
										<p class="wb-prose">
											<TicketLinkedText text={desc()} />
										</p>
										<Show when={cardMeta().docNode}>
											{(dn) => (
												<button
													type="button"
													class="wb-doc-source"
													title={`From doc comment above this procedure (lines ${dn().start}–${dn().end}) — click to open in Text`}
													onClick={(e) => (e.stopPropagation(), select(dn(), true, p.node.start))}
												>
													<Icon name="note" />
													<span>
														Doc · L{dn().start}
														{dn().end > dn().start ? `–${dn().end}` : ""}
													</span>
												</button>
											)}
										</Show>
									</div>
								)}
							</Show>

							<Show when={params().length > 0 || docInfo()?.returns || (callInfo()?.outgoing.length ?? 0) > 0 || (callInfo()?.callers.length ?? 0) > 0}>
								<div class="wb-card-meta">
									<Show when={params().length > 0}>
										<div class="wb-meta-row">
											<span class="wb-meta-label">Params</span>
											<div class="wb-chips">
												<For each={params()}>
													{(param) => {
														const key = param.toLowerCase();
														const tip = () => paramMap().get(key);
														const def = () => {
															const d = paramDefaults().defaults;
															return Object.hasOwn(d, key) ? d[key] : undefined;
														};
														const title = () => {
															const bits = [param];
															if (def()) bits.push(`default: ${def()}`);
															if (tip()) bits.push(tip()!);
															return bits.join(" — ");
														};
														return (
															<span class="wb-chip code" title={title()}>
																<span>{param}</span>
																<Show when={def()}>
																	{(d) => <span class="wb-param-def">= {d()}</span>}
																</Show>
															</span>
														);
													}}
												</For>
											</div>
										</div>
									</Show>
									<Show when={docInfo()?.returns}>
										{(ret) => (
											<div class="wb-meta-row">
												<span class="wb-meta-label">Returns</span>
												<span class="wb-meta-text">
													<TicketLinkedText text={ret()} />
												</span>
											</div>
										)}
									</Show>
									<Show when={(callInfo()?.outgoing.length ?? 0) > 0 || (callInfo()?.callers.length ?? 0) > 0}>
										<div class="wb-meta-row">
											<span class="wb-meta-label">Calls</span>
											<div class="wb-chips">
												<For each={callInfo()?.outgoing ?? []}>
													{(call) => (
														<button
															type="button"
															class={["wb-call-chip", `kind-${call.kind}`]}
															title={
																call.kind === "unresolved"
																	? `${call.relation}: ${call.label} — click to view call site`
																	: `${call.relation}: ${call.label}${call.kind === "local" ? " — jump to card" : " — open target"}`
															}
															onClick={(e) => (e.stopPropagation(), openCallTarget(call, p.node.start))}
														>
															<Icon name={callIconFor(call)} />
															<span>{call.label}</span>
														</button>
													)}
												</For>
												<Show when={(callInfo()?.callers.length ?? 0) > 0}>
													<button
														type="button"
														class="wb-caller-chip"
														title={`Called by: ${(callInfo()?.callers ?? []).map((c) => c.name).join(", ")}`}
														onClick={(e) => (e.stopPropagation(), openCallersPicker(p.node.name || "procedure", callInfo()?.callers ?? [], p.node.start))}
													>
														<Icon name="call-incoming" />
														<span>
															{callInfo()!.callers.length} {callInfo()!.callers.length === 1 ? "caller" : "callers"}
														</span>
													</button>
												</Show>
											</div>
										</div>
									</Show>
								</div>
							</Show>
						</div>
					</Show>

					<Show when={!small()}>
					<div class="wb-card-foot">
						<button
							type="button"
							class="wb-foot-btn"
							aria-expanded={codeOpen() ? "true" : "false"}
							onClick={(e) => (e.stopPropagation(), toggleCodeOpen(codeKey()))}
						>
							<Icon name={codeOpen() ? "chevron-up" : "code"} />
							<span>{codeOpen() ? "Hide code" : `Show code (${linesText(lineCount())})`}</span>
						</button>
						<button type="button" class="wb-foot-btn quiet" onClick={(e) => (e.stopPropagation(), select(p.node, true, p.node.start))}>
							<Icon name="go-to-file" />
							<span>Edit in Text</span>
						</button>
						<Show when={cardMeta().docNode}>
							{(dn) => (
								<button type="button" class="wb-foot-btn quiet" title={`Edit doc block (lines ${dn().start}–${dn().end})`} onClick={(e) => (e.stopPropagation(), select(dn(), true, p.node.start))}>
									<Icon name="note" />
									<span>Edit doc</span>
								</button>
							)}
						</Show>
						<Show when={rawInside()}>
							<span class="b-raw-tag">
								<Icon name="warning" />
								<span>Unparsed code</span>
							</span>
						</Show>
						</div>
					</Show>
						</div>

						<Show when={codeOpen()}>
							<div class="wb-code-frame">
								<For each={p.node.children}>{(child) => <CodeNode node={child} baseIndent={bodyBaseIndent()} procCloser={true} />}</For>
							</div>
						</Show>
					</section>
					<Show when={isDropBelow()}>
						<DropSlot position="bottom" label={cardDrop()!.label} />
					</Show>
				</div>
			</Show>
		);
	}

	function Block(p: { node: Node }) {
		if (belongsToProcedureCard(p.node)) return null;
		const size = () => linesText(p.node.end - p.node.start + 1);
		const from = () => `line ${p.node.start}`;
		const laneEndLine = () => {
			const closer = [...p.node.children].reverse().find((c) => c.closer);
			return closer ? closer.start : p.node.end;
		};
		return (
			<Switch>
				<Match when={p.node.kind === "region"}>
					<Show when={regionMatchesFilter(p.node)}>
						{(() => {
							const isTopLevelRegion = () => parentOf(p.node)?.kind === "file";
							const isDraggingThisRegion = () => draggingCard()?.kind === "region" && draggingCard()?.start === p.node.start;
							const onRegionDragStart = (e: DragEvent) => {
								if (!isTopLevelRegion() || (e.target as HTMLElement | null)?.closest("button, input, textarea, a")) {
									e.preventDefault();
									return;
								}
								const payload: DraggedCardPayload = {
									path: props.path,
									kind: "region",
									start: p.node.start,
									end: p.node.end,
									focusStart: p.node.start,
									name: p.node.name,
								};
								e.dataTransfer?.setData(CARD_DRAG_MIME, JSON.stringify(payload));
								if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
								setCardDrop(null);
								setDropAt(null);
								setDraggingCard(payload);
							};
							const onRegionDragEnd = () => {
								setDraggingCard(null);
								setCardDrop(null);
								setDropAt(null);
							};
							const acceptProcDrop = () => draggingCard()?.kind === "procedure";
							const isEmptyLane = () => !p.node.children.some((c) => c.kind === "procedure");
							const isLaneDropAbove = () => isCardDrop(p.node.start, "above") || dropAt() === p.node.start;
							const isLaneDropBelow = () => isCardDrop(p.node.start, "below");
							const isLaneEndDrop = () => isCardDrop(laneEndLine(), "end") || dropAt() === laneEndLine();
							return (
								<section
									class={[
										"b-region wb-region",
										{
											"is-draggable": isTopLevelRegion(),
											selected: selectedKey() === p.node.key,
											dragging: isDraggingThisRegion(),
											drop: isLaneDropAbove(),
											"drop-below": isLaneDropBelow(),
										},
									]}
									style={{ "--region": regionColor(p.node.name!) }}
									data-card-kind={isTopLevelRegion() ? "region" : "nested-region"}
									data-card-start={p.node.start}
									data-card-end={p.node.end}
									data-card-label={p.node.name || "region"}
								>
									<Show when={isLaneDropAbove()}>
										<DropSlot label={cardDrop()?.label ?? `Drop above ${p.node.name || "region"}`} />
									</Show>
									<div class="wb-card-drop-surface" {...dropZone(() => p.node)}>
										<div
											class={["block-head", { drop: dropAt() === p.node.start }]}
											draggable={isTopLevelRegion() ? "true" : undefined}
											title={isTopLevelRegion() ? `Drag header to reorder region ${p.node.name || ""}; double-click to fold` : undefined}
											onDragStart={onRegionDragStart}
											onDragEnd={onRegionDragEnd}
											onClick={() => select(p.node)}
											onDblClick={() => toggle(p.node)}
										>
											<Show when={isTopLevelRegion()}>
												<span class="wb-drag-grip" aria-label={`Drag region ${p.node.name || ""}`}>
													<Icon name="gripper" />
												</span>
											</Show>
											<button type="button" class="twisty" tabindex={-1} aria-label={isCollapsed(p.node) ? "Unfold" : "Fold"} aria-expanded={!isCollapsed(p.node) ? "true" : "false"} onClick={(e) => (e.stopPropagation(), toggle(p.node), toCards())}>
												<Icon name={isCollapsed(p.node) ? "chevron-right" : "chevron-down"} />
											</button>
											<span class="block-label">
												<strong>{p.node.name}</strong>
											</span>
											<GovernanceBadges node={p.node} />
											<span class="block-head-spacer" aria-hidden="true" />
											<span class="meta">
												{proceduresText(p.node)} · {size()}
											</span>
											<Tools node={p.node} />
										</div>
									</div>
									<Show when={!isCollapsed(p.node)}>
										<div class="wb-region-body">
											<Children node={p.node} />
											<div
												class="wb-region-drop-zone"
												data-lane-end-line={laneEndLine()}
												data-lane-name={p.node.name || "region"}
												data-lane-empty={isEmptyLane() ? "true" : "false"}
												{...lineDropZone(laneEndLine)}
											>
												<div class={["wb-region-drop", { "is-empty-target": acceptProcDrop() && isEmptyLane() && !isLaneEndDrop(), drop: isLaneEndDrop() }]}>
													<Show
														when={isLaneEndDrop()}
														fallback={
															<Show when={acceptProcDrop() && isEmptyLane()}>
																<span class="b-drop-end-label">
																	{draggingCard()?.name ? `Drop ${draggingCard()!.name} into ${p.node.name}` : `Drop into ${p.node.name}`}
																</span>
															</Show>
														}
													>
														<DropSlot position="inline" label={cardDrop()?.label ?? `Drop at end of ${p.node.name}`} />
													</Show>
												</div>
											</div>
										</div>
									</Show>
									<Show when={isLaneDropBelow()}>
										<DropSlot position="bottom" label={cardDrop()!.label} />
									</Show>
								</section>
							);
						})()}
					</Show>
				</Match>
				<Match when={p.node.kind === "procedure"}>
					<ProcedureCard node={p.node} />
				</Match>
				<Match when={p.node.kind === "block" && p.node.classHead}>
					<ClassCard node={p.node} />
				</Match>
				<Match when={p.node.kind === "comment" && p.node.start === 1}>
					<FileBannerCard node={p.node} />
				</Match>
				<Match when={p.node.kind === "raw"}>
					<div
						class="wb-drop-host"
						data-card-kind={parentOf(p.node)?.kind === "file" ? "entry" : "item"}
						data-card-start={p.node.start}
						data-card-end={p.node.end}
						data-card-label="unparsed code"
					>
						<Show when={isCardDrop(p.node.start, "above")}>
							<DropSlot label={cardDrop()!.label} />
						</Show>
						<div class={["wb-card wb-raw-card", { drop: isCardDrop(p.node.start, "above"), "drop-below": isCardDrop(p.node.start, "below") }]}>
							<CodeNode node={p.node} baseIndent="" />
						</div>
						<Show when={isCardDrop(p.node.start, "below")}>
							<DropSlot position="bottom" label={cardDrop()!.label} />
						</Show>
					</div>
				</Match>
				<Match when={p.node.kind === "text" && p.node.closer}>
					{/* Region/container closing line (`/* endregion;`) is represented by the lane frame's own drop target. */}
					{null}
				</Match>
				<Match when={p.node.kind === "blank"}>
					{null}
				</Match>
				<Match when={true}>
					{/* Standalone non-procedure node inside a region (e.g. a stray comment or statement). */}
					<div
						class="wb-drop-host"
						data-card-kind="item"
						data-card-start={p.node.start}
						data-card-end={p.node.end}
						data-card-label={p.node.kind === "comment" ? "comment" : `line ${p.node.start}`}
					>
						<Show when={isCardDrop(p.node.start, "above")}>
							<DropSlot label={cardDrop()!.label} />
						</Show>
						<div class={["wb-code-frame wb-standalone-code", { drop: isCardDrop(p.node.start, "above"), "drop-below": isCardDrop(p.node.start, "below") }]} title={from()}>
							<CodeNode node={p.node} baseIndent="" />
						</div>
						<Show when={isCardDrop(p.node.start, "below")}>
							<DropSlot position="bottom" label={cardDrop()!.label} />
						</Show>
					</div>
				</Match>
			</Switch>
		);
	}

	const mainSlotCount = createMemo(() => {
		read();
		const model = doc()?.model;
		const fileLines = model && !model.isDisposed() ? model.getLinesContent() : [];
		let count = 0;
		for (const slot of topLevelSlots()) {
			if (slot.kind === "entry" && summarizeEntryNodes(fileLines, slot.nodes)?.kind === "main") count++;
		}
		return count;
	});

	const collapseAll = (all: boolean) => {
		const codeSet = codeOpenFor(props.path);
		for (const slot of topLevelSlots()) if (slot.kind === "entry") all ? collapsed().add(`entry:${slot.index}`) : collapsed().delete(`entry:${slot.index}`);
		if (all) {
			codeSet.clear();
			for (const slot of topLevelSlots()) {
				if (slot.kind === "entry" && (slot.afterStructure || !hasProceduresOrRegions())) {
					codeSet.add(`closed:entry:${slot.index}`);
				}
			}
		} else {
			for (const slot of topLevelSlots()) {
				if (slot.kind !== "entry") continue;
				if (slot.afterStructure || !hasProceduresOrRegions()) codeSet.delete(`closed:entry:${slot.index}`);
				else codeSet.add(`entry:${slot.index}`);
			}
		}
		const walk = (n: Node) =>
			n.children.forEach((c) => {
				if (c.kind === "procedure") {
					const k = procCodeKey(c);
					if (all) codeSet.delete(k);
					else codeSet.add(k);
				}
				if (c.fold) {
					if (c.kind === "comment") all ? collapsed().add(c.fold) : collapsed().delete(c.fold);
					if (c.kind === "procedure" || c.classHead) all ? collapsed().add(c.fold) : collapsed().delete(c.fold);
					if (c.kind === "region" && !all) collapsed().delete(c.fold);
				}
				walk(c);
			});
		if (tree.root) walk(tree.root);
		setCollapseVersion((v) => v + 1);
		setCodeOpenVersion((v) => v + 1);
	};

	const totalDiag = createMemo(() => {
		const model = doc()?.model;
		if (!model || model.isDisposed()) return { errors: 0, warnings: 0, firstLine: 0 };
		return diagnosticsIn({ start: 1, end: model.getLineCount() });
	});

	const statsLabel = () => {
		const st = scriptStats();
		const parts: string[] = [];
		if (st.isClass) parts.push("Class");
		if (st.regions > 0) parts.push(`${st.regions} ${st.regions === 1 ? "region" : "regions"}`);
		if (st.procedures > 0) {
			const unit = st.isClass ? (st.procedures === 1 ? "method" : "methods") : st.procedures === 1 ? "procedure" : "procedures";
			parts.push(normFilter() ? `${st.matchedProcedures}/${st.procedures} ${unit}` : `${st.procedures} ${unit}`);
		}
		if (st.totalLines > 0) parts.push(`${st.totalLines} lines`);
		return parts.join(" · ");
	};

	return (
		<div class="blocks" onKeyDown={onKey}>
			<div class="blocks-bar">
				<span class="wb-stats" title={shortcutLabels().overview}>
					{statsLabel() || "Script workbench"}
				</span>
				<span class="wb-chosen" role="status">
					{chosen().length ? `${chosen().length} chosen` : ""}
				</span>
				<Show when={totalDiag().errors > 0}>
					<button
						type="button"
						class="block-badge err"
						title={`${totalDiag().errors} ${totalDiag().errors === 1 ? "error" : "errors"} — click to open in Text`}
						onClick={() => select({ start: totalDiag().firstLine || 1, end: totalDiag().firstLine || 1 }, true)}
					>
						<Icon name="error" />
						<span>{totalDiag().errors}</span>
					</button>
				</Show>
				<Show when={totalDiag().warnings > 0}>
					<button
						type="button"
						class="block-badge warn"
						title={`${totalDiag().warnings} ${totalDiag().warnings === 1 ? "warning" : "warnings"} — click to open in Text`}
						onClick={() => select({ start: totalDiag().firstLine || 1, end: totalDiag().firstLine || 1 }, true)}
					>
						<Icon name="warning" />
						<span>{totalDiag().warnings}</span>
					</button>
				</Show>
				<div class="blocks-bar-acts">
					<Show when={filterOpen() || filterText().length > 0}>
						<div class="wb-filter-box">
							<Icon name="search" class="wb-filter-icon" />
							<input
								ref={filterInput}
								type="text"
								class="wb-filter-input"
								placeholder="Filter cards…"
								aria-label="Filter regions and procedures"
								value={filterText()}
								onInput={(e) => setFilterText(e.currentTarget.value)}
								onKeyDown={(e) => {
									if (e.isComposing || e.keyCode === 229) return;
									if (e.key === "Escape") {
										e.preventDefault();
										e.stopPropagation();
										if (filterText()) setFilterText("");
										else {
											setFilterOpen(false);
											scroller?.focus({ preventScroll: true });
										}
									}
									// Down goes from a filter into its list, as in the other panels: here to the first card that fits.
									const first = visible().find((n) => n.kind === "procedure") ?? visible()[0];
									if ((e.key === "ArrowDown" || e.key === "Enter") && first) {
										e.preventDefault();
										e.stopPropagation();
										select(first);
										scroller?.focus({ preventScroll: true });
									}
								}}
								onBlur={() => {
									if (!filterText().trim()) setFilterOpen(false);
								}}
							/>
							<Show when={filterText().length > 0}>
								<button
									type="button"
									class="wb-filter-clear"
									aria-label="Clear filter"
									title="Clear filter"
									onMouseDown={(e) => e.preventDefault()}
									onClick={() => {
										setFilterText("");
										filterInput?.focus();
									}}
								>
									<Icon name="close" />
								</button>
							</Show>
						</div>
					</Show>
					<Show when={!filterOpen() && !filterText().length}>
						<button type="button" class="blocks-bar-btn icon-only" title={shortcutLabels().filter} aria-label="Filter regions and procedures" onClick={openWorkbenchFilter}>
							<Icon name="search" />
						</button>
					</Show>
					<Menu
						floating
						label="Add to script"
						title="Add a procedure or region…"
						class="wb-add-menu"
						items={() => [
							{ label: "New Procedure (with doc block)", run: addNewProcedure },
							{ label: "New Region…", run: () => void addNewRegion() },
						]}
					>
						<Icon name="add" />
						<span class="blocks-bar-long">Add</span>
					</Menu>
					<button type="button" class="blocks-bar-btn" title="Make every card one line, and leave the regions open" aria-label="Collapse all" onClick={() => collapseAll(true)}>
						<Icon name="collapse-all" />
						<span>
							Collapse<span class="blocks-bar-long"> all</span>
						</span>
					</button>
					<button type="button" class="blocks-bar-btn" title="Expand all regions and procedure code panes" aria-label="Expand all" onClick={() => collapseAll(false)}>
						<Icon name="expand-all" />
						<span>
							Expand<span class="blocks-bar-long"> code</span>
						</span>
					</button>
				</div>
			</div>
			<Show
				when={tree.root}
				fallback={
					<Show when={failed()} fallback={<p class="hint">{state.lsp.state !== "running" ? "Blocks need the language server, which is not running. Restart it from the status bar, or switch to Text." : lspAnswering() ? "Reading the structure…" : "Blocks need the language server, which is not answering. Restart it from the status bar, or switch to Text."}</p>}>
						<div class="hint" role="alert">
							<p>The language server could not give this file's structure: {failed()}</p>
							<button class="link" onClick={() => (setFailed(null), setVersion((v) => v + 1))}>
								Try again
							</button>
						</div>
					</Show>
				}
			>
				<div
					class="blocks-scroll"
					ref={(el) => (scroller = el)}
					tabindex={0}
					role="group"
					aria-label="Script and procedure workbench. Arrow keys move between cards."
					onDragOver={updateCardDrop}
					onDragLeave={(e) => {
						if (!(e.currentTarget as HTMLElement | null)?.contains(e.relatedTarget as globalThis.Node | null)) {
							setCardDrop(null);
						}
					}}
					onScroll={(e) => {
						if (restoredScrollForPath === props.path) scrollTopByPath.set(props.path, e.currentTarget.scrollTop);
					}}
				>
					<For each={topLevelSlots()} keyed={(s) => s.key}>
						{(slot) => (
							<Switch>
								<Match when={slot().kind === "banner"}>
									<FileBannerCard
										node={(slot() as Extract<WorkbenchSlot, { kind: "banner" }>).node}
										span={(slot() as Extract<WorkbenchSlot, { kind: "banner" }>).span}
									/>
								</Match>
								<Match when={slot().kind === "entry"}>
									<Show when={!normFilter()}>
										{(() => {
											const es = () => slot() as Extract<WorkbenchSlot, { kind: "entry" }>;
											return (
												<EntryCard
													nodes={es().nodes}
													index={es().index}
													afterStructure={es().afterStructure}
													hasPriorMain={es().hasPriorMain}
													multiMain={mainSlotCount() > 1}
												/>
											);
										})()}
									</Show>
								</Match>
								<Match when={slot().kind === "group"}>
									{(() => {
										const g = () => (slot() as Extract<WorkbenchSlot, { kind: "group" }>).group;
										return (
											<div class={["b-proc-group", { drop: dropAt() === g()[0]!.start }]}>
												<Show when={dropAt() === g()[0]!.start}>
													<DropSlot label={`Drop above ${g().find((c) => c.kind === "procedure")?.name || "procedure"}`} />
												</Show>
												<For each={g()}>{(child) => <Block node={child} />}</For>
											</div>
										);
									})()}
								</Match>
								<Match when={slot().kind === "node"}>
									<Block node={(slot() as Extract<WorkbenchSlot, { kind: "node" }>).node} />
								</Match>
							</Switch>
						)}
					</For>
					<Show when={normFilter() && scriptStats().procedures > 0 && scriptStats().matchedProcedures === 0}>
						<div class="wb-empty-filter">
							<p>No procedures or regions match “{filterText().trim()}”.</p>
							<button type="button" class="blocks-bar-btn" onClick={() => setFilterText("")}>
								Clear filter
							</button>
						</div>
					</Show>
					<div class="b-drop-end-zone" {...lineDropZone(endLine)}>
						{(() => {
							const isEofDrop = () => isCardDrop(endLine(), "end") || dropAt() === endLine();
							return (
								<div class={["b-drop-end", { active: Boolean(draggingCard()) && !isEofDrop(), drop: isEofDrop() }]}>
									<Show
										when={isEofDrop()}
										fallback={
											<Show when={Boolean(draggingCard())}>
												<span class="b-drop-end-label">
													{draggingCard()?.kind === "region" ? "Drop at end of file" : "Drop at end of file (outside regions)"}
												</span>
											</Show>
										}
									>
										<DropSlot position="inline" label={cardDrop()?.label ?? "Drop at end of file"} />
									</Show>
								</div>
							);
						})()}
					</div>
				</div>
			</Show>
		</div>
	);
}
