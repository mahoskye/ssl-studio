// Purpose-built Markdown Info side-panel inspector (Properties, Ticket Work &
// Readiness, Linked Tickets, Schema Usages, and Links Inspector).
// Stays live-synced with the active Markdown document across Live, Read, and Source
// modes via the underlying Monaco ITextModel (ADR 0002).
import { appMade } from "../editor/appMade";
import { createEffect, createMemo, createSignal, For, onCleanup, onSettled, Show, untrack } from "solid-js";
import { Portal } from "@solidjs/web";
import { createAsyncQuery } from "../asyncQuery";
import { placeAnchoredMenu, type RectBox } from "../../shared/contextMenu";
import { localDay } from "../../shared/dates";
import { taskTally } from "../../shared/tasks";
import { evaluateTicketReadiness } from "../../shared/docExport";
import { linkLeads, withLinkFile } from "../../shared/docLinks";
import {
	addToFrontMatterList,
	formatFrontMatterInnerReplacement,
	frontMatter,
	frontMatterInnerSpan,
	isReservedFrontMatterKey,
	one,
	removeFrontMatterKey,
	removeFromFrontMatterList,
	stripEmptyFrontMatter,
	withFrontMatter,
	yamlBoxStep,
} from "../../shared/frontMatter";
import { findHeadingLine } from "../../shared/markdownEdit";
import { docByName, linkedFrom, namedLink, nameFor } from "../../shared/namedLinks";
import { baseName, dirName, isInside, joinPath, relativeTo, resolvePath } from "../../shared/paths";
import { DOC_FOLDERS, isCatalog, registryTitle, toneOf } from "../../shared/projectDocs";
import { rowsLine } from "../../shared/registryTickets";
import { filterSchemaUsageGroups, groupSchemaUsages, type SchemaUsageCategory } from "../../shared/schemaIndex";
import { tagSearchPattern, workspaceTags } from "../../shared/tags";
import { descendantTickets, docLinkedTickets, ticketWork } from "../../shared/workContext";
import { backend, inApp } from "../backend";
import { linksTo } from "../linksTo";
import { ask, browseWorkspaceFile, choose, quickPick, type QuickPickOption } from "../dialogs";
import { createTextareaCompleter, type TextareaCompleter } from "../editor/cmCompletion";
import { guardRenderedLinks } from "../editor/cmLiveShared";
import { buildHoverPreview, type HoverPreviewData } from "../editor/hoverPreview";
import { hydrateImagesInElement } from "../editor/imageResolve";
import { activeLiveEditor } from "../editor/liveBridge";
import { colourCode } from "../editor/markdownCode";
import {
	DATE_PROPERTY_KEYS,
	GOVERNANCE_PROPERTY_KEYS,
	hydrateMathInElement,
	isValidIsoDate,
	validateFrontmatterProperty,
} from "../editor/markdownHtml";
import {
	extractLineContextSnippet,
	extractOutgoingLinks,
	findUnlinkedMentions,
	linkifyMentionInText,
	mentionTermsForDoc,
	type OutgoingLinkItem,
	type UnlinkedMentionItem,
} from "../editor/markdownLinks";
import { monaco } from "../editor/monaco";
import { askRows } from "../editor/tableRows";
import { docAuditData } from "../docAudit";
import { FileMark } from "../FileMark";
import { gitStatus } from "../git";
import { Icon } from "../Icon";
import { Menu, type MenuItem } from "../Menu";
import { FilterBox, filterToggle } from "../FilterBox";
import { docs, isMarkdown, statusesFor } from "../project";
import {
	addRegistryRowForTicket,
	closeoutTicket,
	createTicketFolder,
	exportDeploymentManifest,
	exportDocAs,
	exportRtm,
	exportTicketPacket,
	generateSchemaDocFromSql,
	generateSqlFromSchemaDoc,
	generateTestExecutionProtocol,
	hidesTemplateHeader,
	isArchivedTicket,
	canExportDocx,
	linkDocumentToTicket,
	linkNonTicketToTicket,
	linkSchemaDocToSql,
	newKnowledge,
	newSpec,
	newTicket,
	newTicketFile,
	promoteQuestionToDecision,
	recordDocApproval,
	setStatus,
	unarchiveTicket,
	unlinkDocumentFromTicket,
	unlinkSchemaDocSql,
	withTitleFrontMatter,
} from "../projectDocs";
import { activePath, canonical, documents, folderForPath, historyChanged, holdsPendingEdit, isPathReadOnly, isPrimaryReadOnly, markdownMode, notify, onWorkspaceFullReset, openFile, save, setState, state, workspaceKey, workspaceResetEpoch } from "../state";
import { typedBox } from "../typedBox";
import { createWithText } from "../templater";
import {
	chooseDefaultLinksTab,
	extractDisplayProperties,
	freshResourceValue,
	groupPropertiesForInspector,
	hasUnclosedFrontMatter,
	markdownPanelTabRequest,
	resetMarkdownBridgeState,
	resolveSqlSourcePath,
	safeDecodeUriComponent,
	setMarkdownLinksSummary,
	setMarkdownYamlEditorOpen,
	type InspectorPropertyFact,
	type MarkdownLinksTab,
} from "./markdownBridge";
import { computeMinimalTextChange } from "../../shared/textChanges";
import { ReadOnlyLine } from "./Rows";
import { codeExcludeGlob, searchFor } from "./Search";

type HoverCardState = HoverPreviewData & {
	x: number;
	y: number;
	maxHeight: number;
	anchorRect: RectBox;
};

/**
 * Said when a first front-matter block has nowhere to go in a template file: its header comment is one the
 * templater reads and the front matter's reader does not, so a block under it would not be read, and one above it
 * would take the template's name and folder from it.
 */
const TEMPLATE_HEADER_IN_THE_WAY =
	"Front matter cannot be added to this template from here: its header comment (<!-- template: … -->) is not one line at the very top of the file. Write the front matter in Source mode, under the header.";

const LIST_PROP_KEYS = new Set(["tags", "tickets", "related", "blocks", "blocked-by", "specs", "plans"]);
const EDITABLE_LINK_KEYS = new Set(["parent", "ticket", "source", "supersedes", "superseded-by"]);
const QUICKPICK_SCALAR_KEYS = new Set([
	"status",
	"parent",
	"source",
	"ticket",
	"supersedes",
	"superseded-by",
	"direction",
	"type",
	"gxp-impact",
]);

const PROPERTY_DESCRIPTIONS: Record<string, string> = {
	status: "Workflow status",
	ticket: "Primary ticket key",
	tickets: "Linked ticket keys",
	parent: "Parent epic or ticket",
	related: "Related ticket keys",
	blocks: "Tickets blocked by this work",
	"blocked-by": "Tickets blocking this work",
	tags: "Categorization tags",
	specs: "Linked specification files",
	plans: "Linked process flowcharts",
	source: "External link or source schema",
	summary: "One-line document summary",
	type: "Ticket issue type",
	with: "External system partner",
	direction: "Message direction (in / out / both)",
	supersedes: "Earlier decision superseded",
	"superseded-by": "Newer decision superseding this",
	date: "Document date (YYYY-MM-DD)",
	asked: "Date question was raised (YYYY-MM-DD)",
	answered: "Date question was answered (YYYY-MM-DD)",
	created: "Creation date (YYYY-MM-DD)",
	updated: "Last updated date (YYYY-MM-DD)",
	due: "Target due date (YYYY-MM-DD)",
	version: "Controlled document version (e.g. 1.0, 1.1)",
	owner: "Document owner or author",
	reviewer: "Peer or QA reviewer",
	"approved-by": "Formal approver (ISO-17025 / GxP)",
	"approved-date": "Formal approval date (YYYY-MM-DD)",
	"effective-date": "Controlled effective date (YYYY-MM-DD)",
	"review-due": "Next periodic review due (YYYY-MM-DD)",
	"change-control": "Change control / CAPA reference ID",
	"gxp-impact": "Regulatory / GxP impact level",
};

/** Resolves a ticket key to an in-workspace file path, blocking path separators, `..`, NUL, and escapes (MD-C3-D6). */
export function resolveTicketFilePath(
	key: string,
	allDocs: readonly ReturnType<typeof docs>[number][],
	wsRoot: string | null | undefined,
	docsDir: string | null | undefined,
): string {
	const trimmed = key.trim();
	if (!trimmed || /[/\\\0]/.test(trimmed) || trimmed === "." || trimmed === ".." || trimmed.includes("..")) return "";
	const found = allDocs.find((d) => d.group === "tickets" && d.exists && d.ticket?.toLowerCase() === trimmed.toLowerCase());
	if (found) return found.path;
	if (!wsRoot || !docsDir) return "";
	const parts = docsDir.split(/[\\/]/).filter((p) => p && p !== "." && p !== "..");
	const candidate = joinPath(wsRoot, ...parts, DOC_FOLDERS.tickets, `${trimmed}.md`);
	return isInside(wsRoot, candidate) ? candidate : "";
}
/** Tracks the latest focus request sequence already acted upon across panel mounts. */
let lastConsumedFocusSeq = 0;
const [inspectorResetEpoch, setInspectorResetEpoch] = createSignal(0);
onWorkspaceFullReset(() => {
	lastConsumedFocusSeq = 0;
	resetMarkdownBridgeState();
	setInspectorResetEpoch((v) => v + 1);
});

/**
 * True only when the raw YAML textarea has no refused or uncommitted draft so `Ctrl+Z` can safely
 * delegate to Monaco's model undo; otherwise native textarea undo reverts the draft without losing it.
 */
export function shouldYamlBoxUndoModel(opts: { yamlRefusal: string | null; value: string; written: string }): boolean {
	return !opts.yamlRefusal && opts.value === opts.written;
}

/**
 * Unlinked plain-text mentions are turned into `[[wikilinks]]`, which resolve within the Primary project folder
 * (ADR 0056). Only Primary-folder documents may scan or linkify mentions, and only within Primary-owned files.
 */
export function isUnlinkedMentionInOwnerScope(
	docPath: string,
	candidatePath: string | null,
	ownerRoot: string | null | undefined,
	primaryRoot: string | null | undefined,
): boolean {
	if (!ownerRoot || !primaryRoot) return false;
	if (canonical(ownerRoot) !== canonical(primaryRoot)) return false;
	if (!isInside(primaryRoot, docPath)) return false;
	if (candidatePath !== null && !isInside(ownerRoot, candidatePath)) return false;
	return true;
}

async function readFileText(path: string): Promise<string> {
	const key = canonical(path);
	const open = documents.get(key);
	if (open) return open.model.getValue();
	try {
		return (await backend.read(path)).text;
	} catch {
		return "";
	}
}

/**
 * What the panel says of a list that a search of the workspace filled, when the search ran out of time before it
 * had read every file ("" when it read them all). Such a list is only what was found in the files the search got
 * to. It was shown as all there is: a schema object with no card at all read as used nowhere, and "No unlinked
 * plain-text mentions found" was said of documents that had not been read.
 */
export function unfinishedSearchNote(timedOut: boolean, found: number, what: "uses" | "mentions"): string {
	if (!timedOut) return "";
	const ranOut = "The search ran out of time before it had read every file";
	if (what === "uses") return found > 0 ? `${ranOut}: there may be more uses than are listed.` : `${ranOut}: it is not known whether this is used in code.`;
	return found > 0 ? `${ranOut}: there may be more mentions than are listed.` : `${ranOut}: it is not known whether other documents mention this one.`;
}

export function MarkdownInspector() {
	const path = createMemo(() => {
		const p = activePath();
		return p && isMarkdown(p) ? canonical(p) : "";
	});
	const activeMdDoc = createMemo(() => {
		void state.kindVersion;
		const p = path();
		if (!p) return undefined;
		const d = documents.get(p);
		return d && !d.binary ? d : undefined;
	});
	const isFileReadOnly = createMemo(() => {
		const p = path();
		return Boolean(p && isPathReadOnly(p));
	});
	const isRead = createMemo(() => {
		const p = path();
		return Boolean(p && (markdownMode(p) === "read" || isFileReadOnly()));
	});
	const owningRoot = (targetPath?: string) => (targetPath ? folderForPath(targetPath)?.path : undefined) ?? state.workspace?.root;

	const [text, setText] = createSignal("");
	const [propsOpen, setPropsOpen] = createSignal(true);
	const [editYaml, setEditYaml] = createSignal(false);
	const [workOpen, setWorkOpen] = createSignal(true);
	const [workGuideOpen, setWorkGuideOpen] = createSignal(false);
	const [readinessOpen, setReadinessOpen] = createSignal(false);
	const [linkedTicketsOpen, setLinkedTicketsOpen] = createSignal(true);
	const [sqlSourceOpen, setSqlSourceOpen] = createSignal(true);
	const [schemaUsagesOpen, setSchemaUsagesOpen] = createSignal(false);
	const [usageFilter, setUsageFilter] = createSignal("");
	// The usages' filter is out of sight until its button asks for it (ADR 0050).
	const usageFilterBox = filterToggle(usageFilter, setUsageFilter);
	const [usageGroupFold, setUsageGroupFold] = createSignal<Partial<Record<SchemaUsageCategory, boolean>>>({});
	const [usageGroupShowAll, setUsageGroupShowAll] = createSignal<Partial<Record<SchemaUsageCategory, boolean>>>({});
	const [usageExpandedFiles, setUsageExpandedFiles] = createSignal<Record<string, boolean>>({});
	const [linksOpen, setLinksOpen] = createSignal(false);
	const [linksTab, setLinksTab] = createSignal<MarkdownLinksTab>("backlinks");
	const [linksRefresh, setLinksRefresh] = createSignal(0);
	const [editingProp, setEditingProp] = createSignal<{ key: string; value: string; draft: string; isDate: boolean } | null>(null);
	const [hoverCard, setHoverCard] = createSignal<HoverCardState | null>(null);

	/** The status's own button is made anew with its value: the keyboard goes back to it, unless it went elsewhere since. */
	const focusStatus = () =>
		requestAnimationFrame(() => {
			const at = document.activeElement;
			if (at && at !== document.body && at.isConnected) return;
			propsSectionEl?.querySelector<HTMLElement>(".md-status > button")?.focus();
		});

	let propsSectionEl: HTMLElement | undefined;
	let workSectionEl: HTMLElement | undefined;
	let linksSectionEl: HTMLElement | undefined;
	let yamlInputEl: HTMLTextAreaElement | undefined;
	let yamlEditBtnEl: HTMLButtonElement | undefined;
	let yamlCompleter: TextareaCompleter | undefined;
	let hoverCardEl: HTMLDivElement | undefined;
	let hoverBodyEl: HTMLDivElement | undefined;
	let lastYamlEditAt = 0;
	// The raw YAML box (see `yamlBoxStep`): the text it had after its last step, what the document has of it (the
	// text it last wrote, or showed), the document it writes to, and what it says under itself while it holds a line
	// that cannot be written. That was a notice, and an error notice stays until it is dismissed: it went on saying
	// the box was not written after the line had been mended.
	let yamlBoxText = "";
	let yamlBoxWritten = "";
	let yamlBoxDoc: ReturnType<typeof activeMdDoc>;
	const [yamlRefusal, setYamlRefusal] = createSignal<string | null>(null);
	let hoverTimer: ReturnType<typeof setTimeout> | undefined;
	let hideTimer: ReturnType<typeof setTimeout> | undefined;
	let hoverSeq = 0;
	let cardHovered = false;

	const cancelHover = () => {
		hoverSeq++;
		clearTimeout(hoverTimer);
		clearTimeout(hideTimer);
	};

	// Sync live text with the open Monaco model across Live, Read, and Source modes.
	createEffect(
		() => activeMdDoc(),
		(d) => {
			if (!d) {
				setText("");
				return;
			}
			setText(d.model.getValue());
			const sub = d.model.onDidChangeContent(() => {
				setText(d.model.getValue());
			});
			return () => sub.dispose();
		},
	);

	const yamlSpan = createMemo(() => frontMatterInnerSpan(text()), {
		equals: (a, b) =>
			a === b ||
			(Boolean(a && b) && a!.start === b!.start && a!.end === b!.end && a!.inner === b!.inner && a!.eol === b!.eol),
	});
	const frontRaw = createMemo(() => {
		const t = text();
		const span = yamlSpan();
		if (!span) return "";
		const closeNl = t.indexOf("\n", span.end);
		const closeEnd = closeNl < 0 ? t.length : t[closeNl - 1] === "\r" ? closeNl - 1 : closeNl;
		return t.slice(0, closeEnd);
	});
	const front = createMemo(() => frontMatter(frontRaw()));
	const facts = createMemo(() => extractDisplayProperties(front().values));
	const groupedFacts = createMemo(() => groupPropertiesForInspector(facts()));

	// Publish YAML editor open state so Live-mode Replace All knows whether frontmatter is being edited.
	const yamlOpenForEdit = createMemo(() => !isRead() && propsOpen() && editYaml() && Boolean(yamlSpan()));
	createEffect(
		() => yamlOpenForEdit(),
		(open) => {
			setMarkdownYamlEditorOpen(open);
		},
	);
	onCleanup(() => {
		setMarkdownYamlEditorOpen(false);
		setMarkdownLinksSummary(null);
		cancelHover();
		yamlCompleter?.dispose();
		yamlCompleter = undefined;
	});

	// Reset transient editing states when switching files or entering Read mode.
	createEffect(
		() => path(),
		(p) => {
			yamlCompleter?.dispose();
			yamlCompleter = undefined;
			setEditYaml(false);
			setEditingProp(null);
			setWorkGuideOpen(false);
			cancelHover();
			setHoverCard(null);
			if (!p) return;
			const cur = documents.get(p)?.model.getValue() ?? "";
			const hasFm = Boolean(frontMatterInnerSpan(cur)) || extractDisplayProperties(frontMatter(cur).values).length > 0;
			setPropsOpen(hasFm);
			setWorkOpen(true);
			setReadinessOpen(false);
			setLinkedTicketsOpen(true);
			setSqlSourceOpen(true);
			setSchemaUsagesOpen(false);
			usageFilterBox.clear();
			setUsageGroupFold({});
			setUsageGroupShowAll({});
			setUsageExpandedFiles({});
		},
	);

	createEffect(
		() => isRead(),
		(read) => {
			if (!read) return;
			setEditingProp(null);
			if (untrack(editYaml)) {
				yamlCompleter?.dispose();
				yamlCompleter = undefined;
				setEditYaml(false);
			}
		},
	);

	// --- Model Editing (ADR 0002: single source of truth via Monaco model) ---
	const applyDocTextUpdate = (nextText: string, coalesceUndo = false, d = activeMdDoc()) => {
		if (!d || isPathReadOnly(d.path)) return;
		const prev = d.model.getValue();
		const diff = computeMinimalTextChange(prev, nextText);
		if (!diff) return;
		const from = d.model.getPositionAt(diff.start);
		const to = d.model.getPositionAt(diff.endPrev);
		const range = new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column);
		if (!coalesceUndo) d.model.pushStackElement();
		d.model.pushEditOperations([], [{ range, text: diff.insert, forceMoveMarkers: true }], () => null);
		if (!coalesceUndo) d.model.pushStackElement();
	};

	const resizeYamlInput = (el: HTMLTextAreaElement | undefined) => {
		if (!el) return;
		el.style.height = "auto";
		el.style.height = `${Math.max(48, el.scrollHeight)}px`;
	};

	const yamlSync = createMemo(() => (yamlOpenForEdit() ? (yamlSpan()?.inner ?? "") : null));
	createEffect(
		() => yamlSync(),
		(inner) => {
			if (inner === null) return;
			queueMicrotask(() => {
				if (!yamlInputEl) return;
				// The document has what the box itself last wrote: there is nothing to show again, and what the box
				// holds back since (a line being typed, or one it cannot write) stays in it.
				if (inner !== yamlBoxWritten) {
					if (yamlInputEl.value !== inner) {
						// The front matter was changed from elsewhere (an undo, a property set in the list above), and the
						// box shows the document again. What it held and could not write is gone with that, and is said.
						const lost = yamlBoxStep(yamlBoxWritten, yamlInputEl.value, yamlInputEl.value, "close").lost;
						if (lost) notify(lost, "error");
						yamlInputEl.value = inner;
					}
					// The box shows the document again: nothing in it is held back.
					yamlBoxText = inner;
					yamlBoxWritten = inner;
					setYamlRefusal(null);
				}
				resizeYamlInput(yamlInputEl);
			});
		},
	);

	createEffect(
		() => yamlOpenForEdit(),
		(open) => {
			if (!open || typeof ResizeObserver === "undefined") return;
			let ro: ResizeObserver | undefined;
			const frame = requestAnimationFrame(() => {
				if (!yamlInputEl) return;
				resizeYamlInput(yamlInputEl);
				ro = new ResizeObserver(() => resizeYamlInput(yamlInputEl));
				ro.observe(yamlInputEl);
			});
			return () => {
				cancelAnimationFrame(frame);
				ro?.disconnect();
			};
		},
	);

	/**
	 * Writes the box's text between the two fences of its document; true when the document then has it. With
	 * `over`, only where the document still has that text there: what the box held back is not written over a
	 * front matter that has been changed from elsewhere since.
	 */
	const writeYamlInner = (d: NonNullable<typeof yamlBoxDoc>, nextInner: string, over?: string): boolean => {
		if (d.model.isDisposed()) return false;
		const cur = d.model.getValue();
		const span = frontMatterInnerSpan(cur);
		if (!span || (over !== undefined && span.inner !== over)) return false;
		const replacement = formatFrontMatterInnerReplacement(nextInner, span.eol);
		if (cur.slice(span.start, span.end) === replacement) return true;
		const now = Date.now();
		const coalesce = now - lastYamlEditAt < 450;
		lastYamlEditAt = now;
		const nextDoc = `${cur.slice(0, span.start)}${replacement}${cur.slice(span.end)}`;
		applyDocTextUpdate(nextDoc, coalesce, d);
		return true;
	};

	/**
	 * One step of the raw YAML box, for the text it now has: after an input, and when it is left ("leave": focus
	 * goes, or a save or a change of tab asks for what is pending). What is written, what is held back and what is
	 * said is `yamlBoxStep`'s to say: three dashes or dots on a line of their own end the front matter where they
	 * stand, no spelling keeps such a line inside the block, and the box is not written while it holds one (written
	 * in, the lines typed under it became the document's text, and the box was emptied of them).
	 */
	const stepYamlBox = (boxText: string, event: "input" | "leave" = "input") => {
		// An input is for the document shown. What is pending when the box is left belongs to the document it was
		// typed for, which is no longer the one shown when a change of tab asks for it.
		if (event === "input") yamlBoxDoc = activeMdDoc() ?? yamlBoxDoc;
		const step = yamlBoxStep(yamlBoxWritten, yamlBoxText, boxText, event);
		yamlBoxText = boxText;
		// Leaving the box changes nothing of what is said under it, and a blur may come while the box is being taken
		// away, inside an update: nothing of the view's own state is written then.
		if (event === "input") setYamlRefusal(step.say);
		if (step.write !== null && yamlBoxDoc && writeYamlInner(yamlBoxDoc, step.write, event === "input" ? undefined : yamlBoxWritten)) yamlBoxWritten = step.write;
	};

	/**
	 * The box is taken away with the text it has (Escape, the YAML button, another file, Read mode, the section
	 * folded): what it had not yet written is written where it can be, and said where it cannot. Before, the lines
	 * held back went with the box without a word.
	 */
	const closeYamlBox = (boxText: string, written: string, d: typeof yamlBoxDoc) => {
		const step = yamlBoxStep(written, boxText, boxText, "close");
		setYamlRefusal(null);
		if (step.lost) notify(step.lost, "error");
		if (step.write !== null && d) writeYamlInner(d, step.write, written);
	};

	const focusYamlInput = (quiet = false) => {
		queueMicrotask(() => {
			if (!yamlInputEl) return;
			if (!quiet) yamlInputEl.focus();
			yamlInputEl.scrollIntoView({ block: "nearest" });
		});
	};

	const ensureFrontmatterAndOpenYaml = (quiet = false) => {
		if (isRead()) return;
		const p = path();
		const d = activeMdDoc();
		if (!p || !d) return;
		const cur = d.model.getValue();
		if (!frontMatterInnerSpan(cur)) {
			// A look alone changes nothing.
			if (quiet) return;
			if (hasUnclosedFrontMatter(cur)) {
				notify("Fix the unclosed YAML frontmatter block (missing closing ---) in Source mode first.", "error");
				return;
			}
			const stem = baseName(p).replace(/\.(md|markdown)$/i, "");
			// Under a template's header comment, not above it (`withTitleFrontMatter`); the line ends are the
			// document's own, and one with no line end yet takes the model's when the edit is made.
			const next = withTitleFrontMatter(cur, stem);
			if (next === null) {
				notify(TEMPLATE_HEADER_IN_THE_WAY, "error");
				return;
			}
			applyDocTextUpdate(next);
		}
		setPropsOpen(true);
		setEditYaml(true);
		focusYamlInput(quiet);
	};

	const toggleEditYaml = () => {
		if (isRead()) return;
		if (editYaml()) {
			yamlCompleter?.dispose();
			yamlCompleter = undefined;
			setEditYaml(false);
			yamlEditBtnEl?.focus();
			return;
		}
		ensureFrontmatterAndOpenYaml();
	};

	// --- Document Metadata, Ticket Work, Readiness, Schema Usages & Links ----
	const listed = createMemo(() => {
		const p = path();
		return p ? docs().find((d) => canonical(d.path) === p) : undefined;
	});
	const ticket = createMemo(() => {
		const p = path();
		if (!p) return "";
		const file = docs().find((d) => d.group === "tickets" && d.ticket && canonical(d.path) === p);
		return file?.ticket ?? "";
	});
	const work = createMemo(() => (ticket() ? ticketWork(docs(), ticket()) : []));
	const totalWorkItems = createMemo(() => {
		const items = work().reduce((sum, g) => sum + g.items.length, 0);
		return items + (listed()?.ticketFolder ? 1 : 0);
	});
	const readiness = createMemo(() =>
		ticket() ? evaluateTicketReadiness(docs(), ticket(), { gitFiles: gitStatus()?.files, root: state.workspace?.root }) : null,
	);
	const linkedTickets = createMemo(() => {
		const p = path();
		return p && !ticket() ? docLinkedTickets(docs(), p) : [];
	});

	const workRollup = createMemo(() => {
		const me = listed();
		const groups = work();
		if (!ticket() || !me) return [];
		const allDocs = docs();
		const parts: string[] = [];
		const descendants = descendantTickets(allDocs, ticket());
		const activeSubs = descendants.filter((s) => toneOf(s.status) !== "off");
		if (activeSubs.length) {
			const done = activeSubs.filter((s) => toneOf(s.status) === "done").length;
			parts.push(`${done}/${activeSubs.length} sub-tickets done`);
		}
		const scopeDocs = [me, ...activeSubs];
		// Of the document in front, as it is written now: the status bar counts it so, beside this.
		const written = activeMdDoc() ? taskTally(text()) : null;
		const tallies = scopeDocs.map((d) => (d === me && activeMdDoc() ? written : d.tasks));
		const taskTotal = tallies.reduce((sum, t) => sum + (t?.total ?? 0), 0);
		const taskDone = tallies.reduce((sum, t) => sum + (t?.done ?? 0), 0);
		if (taskTotal > 0) parts.push(`${taskDone}/${taskTotal} tasks`);
		const openQs = groups.find((g) => g.kind === "question")?.files.length ?? 0;
		if (openQs > 0) parts.push(`${openQs} open ${openQs === 1 ? "question" : "questions"}`);
		const scopeKeySet = new Set(scopeDocs.map((d) => d.ticket?.toLowerCase()).filter(Boolean) as string[]);
		const regRows = allDocs
			.filter((d) => d.exists && d.group === "registries" && !isCatalog(d) && d.forTickets?.length)
			.reduce(
				(acc, reg) => {
					for (const hit of reg.forTickets ?? []) {
						if (scopeKeySet.has(hit.key.toLowerCase())) {
							acc.total += hit.rows;
							acc.done += hit.done ?? 0;
						}
					}
					return acc;
				},
				{ total: 0, done: 0 },
			);
		if (regRows.total > 0) parts.push(`${regRows.done}/${regRows.total} registry rows`);
		return parts;
	});

	const knownTicketsSet = createMemo(() => {
		const out = new Set<string>();
		for (const d of docs()) {
			if (d.exists && d.group === "tickets" && d.ticket) out.add(d.ticket.toLowerCase());
		}
		return out;
	});

	const wsScopeKey = createMemo(() => {
		const root = state.workspace?.root;
		if (!root) return null;
		return `${workspaceKey() ?? root}\0${inspectorResetEpoch()}`;
	});

	const [allWorkspaceFiles] = createAsyncQuery(
		() => {
			const wsKey = wsScopeKey();
			const root = state.workspace?.root;
			return wsKey && root ? { wsKey, root, ver: state.treeVersion } : null;
		},
		async ({ wsKey, root }) => ({
			key: wsKey,
			root,
			value: await backend.files().catch(() => [] as string[]),
		}),
	);

	const currentWorkspaceFiles = createMemo(
		() => freshResourceValue(allWorkspaceFiles.loading, allWorkspaceFiles(), wsScopeKey()) ?? [],
	);

	const workspaceFilesSet = createMemo(() => {
		const out = new Set<string>();
		for (const d of docs()) {
			if (d.exists) out.add(d.path.replace(/\\/g, "/").toLowerCase());
		}
		for (const f of currentWorkspaceFiles()) {
			out.add(f.replace(/\\/g, "/").toLowerCase());
		}
		return out;
	});

	// Reverse Schema -> Code & Registries usages card for documented `schema/` files.
	const schemaIdent = createMemo(() => {
		const doc = listed();
		if (!doc || doc.group !== "schema" || isCatalog(doc)) return "";
		return baseName(doc.path).replace(/\.(md|markdown)$/i, "").trim();
	});

	// Explicit SQL DDL source state for database schema Markdown docs (no invisible frontmatter magic).
	const sqlSourceInfo = createMemo(() => {
		const doc = listed();
		const p = path();
		if (!doc || !p || doc.group !== "schema" || isCatalog(doc)) return null;
		const rawSource = one(front().values.source)?.trim() ?? "";
		const isSql = Boolean(rawSource && !/^https?:\/\//i.test(rawSource) && /\.(sql|ddl|pks|pkb)$/i.test(rawSource));
		if (doc.kind !== "database" && !isSql) return null;
		const root = owningRoot(p) ?? "";
		const resolvedPath = isSql ? resolveSqlSourcePath(rawSource, p, root) : "";
		const exists = Boolean(resolvedPath && workspaceFilesSet().has(resolvedPath.replace(/\\/g, "/").toLowerCase()));
		const drifts = (docAuditData().schemaDrift ?? []).filter((d) => canonical(d.schemaPath) === p);
		const sharedCount = isSql
			? docs().filter(
					(d) =>
						d.exists &&
						d.group === "schema" &&
						canonical(d.path) !== p &&
						d.source?.trim().toLowerCase() === rawSource.toLowerCase(),
				).length
			: 0;
		const stem = baseName(p).replace(/\.(md|markdown)$/i, "");
		return {
			stem,
			rawSource: isSql ? rawSource : "",
			resolvedPath,
			exists,
			missing: isSql && !exists,
			drifts,
			sharedCount,
		};
	});
	const schemaUsageKey = createMemo(() => {
		const ident = schemaIdent();
		const wsKey = wsScopeKey();
		return ident && wsKey ? `${wsKey}\0${ident}` : null;
	});
	const [schemaUsages] = createAsyncQuery(
		() => {
			const ident = schemaIdent();
			const wsKey = wsScopeKey();
			const root = state.workspace?.root;
			return ident && wsKey && root ? { ident, wsKey, root, version: state.treeVersion } : null;
		},
		async ({ ident, wsKey, root }) => {
			const exclude = codeExcludeGlob();
			// Asked for with whether the scan read every file: the hits of one that ran out of time are not all the uses.
			// A search that fails is, as before, one that found nothing.
			const scan = await backend.searchScan(ident, { wholeWord: true, exclude }).catch(() => null);
			const timedOut = Boolean(scan?.timedOut);
			const codeHits = (scan?.hits ?? []).map((h) => ({
				path: h.path,
				rel: relativeTo(folderForPath(h.path)?.path ?? root, h.path).replace(/\\/g, "/"),
				line: h.line,
				text: h.text,
			}));
			const regHits = untrack(docs)
				.filter(
					(d) =>
						d.exists &&
						d.group === "registries" &&
						!isCatalog(d) &&
						d.codeRefs?.some((ref) => ref.toLowerCase() === ident.toLowerCase() || ref.toLowerCase().endsWith(`.${ident.toLowerCase()}`)),
				)
				.map((d) => ({
					path: d.path,
					title: registryTitle(d.name),
					fileName: baseName(d.path),
					rel: relativeTo(root, d.path).replace(/\\/g, "/"),
				}));
			const groups = groupSchemaUsages(codeHits, regHits, {
				testsFolder: untrack(() => state.project?.tests),
				canonicalize: canonical,
			});
			const totalFiles = groups.reduce((sum, g) => sum + g.items.length, 0);
			const totalRefs = groups.reduce((sum, g) => sum + g.totalHits, 0);
			return {
				key: `${wsKey}\0${ident}`,
				ident,
				root,
				value: { ident, exclude, groups, totalFiles, totalRefs, timedOut },
			};
		},
	);
	const currentSchemaUsages = createMemo(
		() => freshResourceValue(schemaUsages.loading, schemaUsages(), schemaUsageKey()) ?? null,
	);

	// Workspace Backlinks, Outgoing Links, and Unlinked Mentions.
	const docsFingerprint = createMemo(() => {
		const list = docs();
		return `${list.length}:${list.map((d) => `${d.path}|${d.title ?? ""}|${d.broken?.length ?? 0}`).join("\n")}`;
	});
	const linksResourceKey = createMemo(() => {
		const p = path();
		const wsKey = wsScopeKey();
		return p && wsKey ? `${wsKey}\0${p}` : null;
	});

	const linkedQuerySource = createMemo(
		() => {
			const p = path();
			const wsKey = wsScopeKey();
			const root = state.workspace?.root;
			return p && wsKey && root ? { path: p, sig: docsFingerprint(), wsKey, root, rev: linksRefresh() } : null;
		},
		{
			equals: (a, b) =>
				a === b ||
				(Boolean(a && b) && a!.path === b!.path && a!.sig === b!.sig && a!.wsKey === b!.wsKey && a!.root === b!.root && a!.rev === b!.rev),
		},
	);

	const [linked] = createAsyncQuery(
		linkedQuerySource,
		async (src) => {
			if (!src) return { key: "", wsKey: "", path: "", root: "", value: [] as (ReturnType<typeof linkedFrom>[number] & { snippet: string })[] };
			const key = `${src.wsKey}\0${src.path}`;
			const files = untrack(docs);
			try {
				const [byPath, byName] = await Promise.all([linksTo(src.path), backend.namesIn()]);
				const hits = linkedFrom(
					canonical(src.path),
					byPath.map((link) => ({ path: canonical(link.path), line: link.line })),
					byName.map((place) => ({ ...place, path: canonical(place.path) })),
					files.map((file) => ({ ...file, path: canonical(file.path) })),
					src.root,
				);
				const items = await Promise.all(
					hits.map(async (item) => {
						const content = await readFileText(item.path);
						return { ...item, snippet: extractLineContextSnippet(content, item.line) };
					}),
				);
				return { key, wsKey: src.wsKey, path: src.path, root: src.root, value: items };
			} catch {
				return { key, wsKey: src.wsKey, path: src.path, root: src.root, value: [] };
			}
		},
	);
	const currentBacklinks = createMemo(
		() => freshResourceValue(linked.loading, linked(), linksResourceKey()) ?? [],
	);

	const outgoingLinks = createMemo<OutgoingLinkItem[]>(() => {
		const p = path();
		if (!p) return [];
		return extractOutgoingLinks(text(), p, docs(), {
			root: owningRoot(p),
			broken: listed()?.broken,
		});
	});
	const brokenOutgoingCount = createMemo(() => outgoingLinks().filter((o) => o.broken).length);

	const unlinkedQuerySource = createMemo(
		() => {
			const p = path();
			const wsKey = wsScopeKey();
			const root = state.workspace?.root;
			const owner = owningRoot(p);
			if (!p || !wsKey || !root || !isUnlinkedMentionInOwnerScope(p, null, owner, root)) return null;
			const backlinksRes = linked();
			if (linked.loading || !backlinksRes || backlinksRes.path !== p || backlinksRes.wsKey !== wsKey) return null;
			const me = listed();
			const title = me?.title || one(front().values.title) || "";
			const tKey = ticket();
			const stem = baseName(p).replace(/\.(md|markdown)$/i, "");
			const linkedPaths = backlinksRes.value.map((b) => canonical(b.path));
			return {
				path: p,
				wsKey,
				root,
				owner,
				title,
				ticket: tKey,
				stem,
				sig: docsFingerprint(),
				linkedPaths,
				linkedKey: linkedPaths.join("\0"),
				rev: linksRefresh(),
			};
		},
		{
			equals: (a, b) =>
				a === b ||
				(Boolean(a && b) &&
					a!.path === b!.path &&
					a!.wsKey === b!.wsKey &&
					a!.root === b!.root &&
					a!.owner === b!.owner &&
					a!.title === b!.title &&
					a!.ticket === b!.ticket &&
					a!.stem === b!.stem &&
					a!.sig === b!.sig &&
					a!.linkedKey === b!.linkedKey &&
					a!.rev === b!.rev),
		},
	);

	const [unlinkedMentions] = createAsyncQuery(
		unlinkedQuerySource,
		async (src) => {
			if (!src) return { key: "", path: "", root: "", value: [] as UnlinkedMentionItem[], timedOut: false };
			const key = `${src.wsKey}\0${src.path}`;
			const owner = src.owner;
			if (!isUnlinkedMentionInOwnerScope(src.path, null, owner, src.root)) {
				return { key, path: src.path, root: src.root, value: [] as UnlinkedMentionItem[], timedOut: false };
			}
			const terms = mentionTermsForDoc({ title: src.title, ticket: src.ticket, stem: src.stem });
			if (!terms.length) return { key, path: src.path, root: src.root, value: [] as UnlinkedMentionItem[], timedOut: false };
			const linkedSet = new Set(src.linkedPaths.map((p) => canonical(p)));
			const allMd = new Map<string, { path: string; name: string; title?: string }>();
			for (const d of untrack(docs)) {
				if (!d.exists || !/\.(md|markdown)$/i.test(d.path)) continue;
				if (!isUnlinkedMentionInOwnerScope(src.path, d.path, owner, src.root)) continue;
				const k = canonical(d.path);
				if (k === canonical(src.path) || linkedSet.has(k)) continue;
				allMd.set(k, { path: d.path, name: d.name, title: d.title });
			}
			if (!allMd.size) return { key, path: src.path, root: src.root, value: [] as UnlinkedMentionItem[], timedOut: false };
			const candidatePaths = new Set<string>();
			// Whether a scan ran out of time before it had read every file: the documents it did not get to were not
			// looked at, and "no mentions found" is not said of them (`unfinishedSearchNote`).
			let timedOut = false;
			for (const term of terms.slice(0, 2)) {
				const scan = await backend.searchScan(term, { wholeWord: true, caseSensitive: false }).catch(() => null);
				if (scan?.timedOut) timedOut = true;
				for (const h of scan?.hits ?? []) {
					const k = canonical(h.path);
					if (allMd.has(k)) candidatePaths.add(k);
					if (candidatePaths.size >= 24) break;
				}
				if (candidatePaths.size >= 24) break;
			}
			if (!candidatePaths.size) return { key, path: src.path, root: src.root, value: [] as UnlinkedMentionItem[], timedOut };
			const candidates = await Promise.all(
				[...candidatePaths].map(async (k) => {
					const info = allMd.get(k)!;
					return { ...info, text: await readFileText(info.path) };
				}),
			);
			const items = findUnlinkedMentions(
				{ path: src.path, title: src.title, ticket: src.ticket, stem: src.stem },
				candidates,
				linkedSet,
			);
			return { key, path: src.path, root: src.root, value: items, timedOut };
		},
	);
	const currentUnlinkedState = createMemo(() => {
		const p = path();
		const key = linksResourceKey();
		const items = freshResourceValue(unlinkedMentions.loading, unlinkedMentions(), key);
		return p && items ? { path: p, items, timedOut: Boolean(unlinkedMentions()?.timedOut) } : { path: "", items: [] as UnlinkedMentionItem[], timedOut: false };
	});
	const currentUnlinked = () => currentUnlinkedState().items;

	/** The rows of the open list of links, by what each stands for. */
	const linkRows = createMemo(() => ({
		of: path(),
		rows:
			linksTab() === "outgoing"
				? outgoingLinks().map((o) => `${o.kind} ${o.line} ${o.target}`)
				: (linksTab() === "unlinked" ? currentUnlinked() : currentBacklinks()).map((m) => `${canonical(m.path)} ${m.line}`),
	}));
	// Whenever its text or the project changes the list is drawn anew, by "Fix" and "Link" as well, and a row that had the
	// keyboard is gone. The keyboard goes back to it, else to the next one that is still there, and is at the list's head
	// as long as there is none.
	let rowsFrom: ReturnType<typeof linkRows> | null = null;
	const noteRow = (e: Event) => {
		const row = e.target instanceof Element && linksSectionEl?.contains(e.target) ? e.target.closest("li") : null;
		const { of, rows } = untrack(linkRows);
		rowsFrom = row && { of, rows: rows.slice([...linksSectionEl!.querySelectorAll("li")].indexOf(row)) };
	};
	onSettled(() => {
		for (const told of ["focusin", "pointerdown"]) document.addEventListener(told, noteRow, true);
		return () => {
			for (const told of ["focusin", "pointerdown"]) document.removeEventListener(told, noteRow, true);
		};
	});
	createEffect(linkRows, ({ of, rows }) => {
		const from = rowsFrom?.of === of ? rowsFrom : null;
		const head = linksSectionEl?.querySelector<HTMLElement>("[role='tab'][aria-selected='true']");
		if (!from || !head || ![null, document.body, head].includes(document.activeElement as HTMLElement | null)) return;
		const next = rows.findIndex((row) => from.rows.includes(row));
		(linksSectionEl!.querySelectorAll("li")[next]?.querySelector("button") ?? head).focus();
		if (next < 0) rowsFrom = from;
	});

	/** Somebody chose which of the links are listed. Until then those that lead nowhere come first. */
	let partChosen = false;
	const choosePart = (tab: MarkdownLinksTab) => {
		partChosen = true;
		setLinksTab(tab);
	};
	// Which links are broken is known only when the files have been looked for: the list that is open by then goes to them,
	// but not when the keyboard is in one of its rows, or waits for that while they are read again.
	createEffect(
		() => ({ of: path(), broken: linksOpen() && brokenOutgoingCount() > 0 }),
		({ of, broken }) => {
			if (broken && !partChosen && rowsFrom?.of !== of) setLinksTab("outgoing");
		},
	);

	const totalLinksCount = createMemo(
		() => currentBacklinks().length + outgoingLinks().length + currentUnlinked().length,
	);

	// Publish live link counts back to the compact editor strip & Objects tab badge.
	createEffect(
		() => {
			const p = path();
			if (!p) return null;
			const key = linksResourceKey();
			const backlinksFresh = key ? freshResourceValue(linked.loading, linked(), key) : [];
			const inUnlinkedScope = isUnlinkedMentionInOwnerScope(p, null, owningRoot(p), state.workspace?.root);
			const unlinkedFresh = key && inUnlinkedScope ? freshResourceValue(unlinkedMentions.loading, unlinkedMentions(), key) : [];
			if (key && (backlinksFresh === undefined || unlinkedFresh === undefined)) return null;
			const backlinks = backlinksFresh?.length ?? 0;
			const outgoing = outgoingLinks().length;
			const unlinked = unlinkedFresh?.length ?? 0;
			const broken = brokenOutgoingCount();
			return {
				path: p,
				backlinks,
				outgoing,
				unlinked,
				broken,
				total: backlinks + outgoing + unlinked,
			};
		},
		(summary) => {
			setMarkdownLinksSummary(summary);
		},
	);

	// Respond to editor focus requests (`properties`, `yaml`, `work`, `links`).
	createEffect(
		() => markdownPanelTabRequest(),
		(req) => {
			if (!req || req.tab !== "info" || !req.focus || req.seq <= lastConsumedFocusSeq) return;
			lastConsumedFocusSeq = req.seq;
			if (req.path && canonical(req.path) !== untrack(path)) return;
			const target = req.focus;
			untrack(() => {
				if (target === "properties") {
					setPropsOpen(true);
					requestAnimationFrame(() => propsSectionEl?.scrollIntoView({ behavior: "smooth", block: "start" }));
				} else if (target === "yaml") {
					if (!isRead()) ensureFrontmatterAndOpenYaml(req.quiet);
					else setPropsOpen(true);
					requestAnimationFrame(() => propsSectionEl?.scrollIntoView({ behavior: "smooth", block: "start" }));
				} else if (target === "work") {
					setWorkOpen(true);
					requestAnimationFrame(() => workSectionEl?.scrollIntoView({ behavior: "smooth", block: "start" }));
				} else if (target === "links") {
					setLinksOpen(true);
					partChosen = false;
					const key = linksResourceKey();
					setLinksTab(
						chooseDefaultLinksTab({
							backlinks: currentBacklinks().length,
							outgoing: outgoingLinks().length,
							unlinked: currentUnlinked().length,
							brokenOutgoing: brokenOutgoingCount(),
							backlinksLoading: Boolean(key && (linked.loading || linked()?.key !== key)),
						}),
					);
					requestAnimationFrame(() => linksSectionEl?.scrollIntoView({ behavior: "smooth", block: "start" }));
				}
			});
		},
	);

	// --- Navigation, Property Pickers & Link Actions -------------------------
	const called = (targetPath: string) => {
		const key = canonical(targetPath);
		const file = docs().find((d) => canonical(d.path) === key);
		if (!file) return relativeTo(owningRoot(targetPath), targetPath);
		const title = file.title || file.name;
		return file.ticket && !title.toLowerCase().startsWith(file.ticket.toLowerCase()) ? `${file.ticket}: ${title}` : title;
	};

	const jumpToLine = (line: number, column = 1) => {
		const p = path();
		if (!p) return;
		const live = activeLiveEditor();
		if (live && canonical(live.path) === p) {
			live.reveal({ line, column });
			return;
		}
		void openFile(p, { reveal: { line, column } });
	};

	const followHeadingInFile = async (targetPath: string, heading: string) => {
		const startEpoch = workspaceResetEpoch();
		const content = await readFileText(targetPath);
		if (workspaceResetEpoch() !== startEpoch) return;
		const line = findHeadingLine(content, heading);
		if (canonical(targetPath) === path() && line) {
			jumpToLine(line);
			return;
		}
		await openFile(targetPath, line ? { reveal: { line } } : {});
	};

	const followLink = async (href: string) => {
		const p = path();
		if (!p) return;
		const leads = linkLeads(href, p, owningRoot(p));
		if (!leads) return;
		if ("web" in leads) return void window.open(leads.web, "_blank", "noopener");
		if ("heading" in leads) {
			const line = findHeadingLine(text(), leads.heading);
			if (line) jumpToLine(line);
			return;
		}
		if (!leads.lines && href.includes("#")) {
			const hash = safeDecodeUriComponent(href.slice(href.indexOf("#") + 1));
			if (hash) return void followHeadingInFile(leads.file, hash);
		}
		await openFile(leads.file, leads.lines ? { reveal: leads.lines } : {});
	};

	const followWiki = async (innerRaw: string) => {
		const p = path();
		if (!p) return;
		const bar = innerRaw.indexOf("|");
		const targetPart = (bar < 0 ? innerRaw : innerRaw.slice(0, bar)).trim();
		if (targetPart.startsWith("#")) {
			const heading = targetPart.slice(1).trim();
			const line = findHeadingLine(text(), heading);
			if (line) jumpToLine(line);
			return;
		}
		const parsed = namedLink(innerRaw.replace(/\\\|/g, "|"));
		if (!parsed) return;
		const primaryRoot = state.workspace?.root;
		const ownerRoot = owningRoot(p);
		const found = docByName(parsed.name, docs(), primaryRoot);
		if (found) {
			if (parsed.heading) return void followHeadingInFile(found.path, parsed.heading);
			await openFile(found.path);
			return;
		}
		if (!ownerRoot) return;
		const safeName = parsed.name.replace(/[\\/:*?"<>|]+/g, "-").trim();
		if (!safeName) return;
		const fileName = /\.md$/i.test(safeName) ? safeName : `${safeName}.md`;
		const dest = joinPath(dirName(p), fileName);
		if (!isInside(ownerRoot, dest)) return;
		if (isPathReadOnly(dest)) {
			notify("Cannot create a note inside a read-only workspace folder.", "error");
			return;
		}
		const startWs = workspaceKey();
		const startEpoch = workspaceResetEpoch();
		const picked = await choose(`No note named "${parsed.name}" exists yet. Create ${relativeTo(ownerRoot, dest)}?`, ["Create note"]);
		if (picked !== "Create note" || workspaceKey() !== startWs || workspaceResetEpoch() !== startEpoch) return;
		if (isPathReadOnly(dest)) {
			notify("Cannot create a note inside a read-only workspace folder.", "error");
			return;
		}
		try {
			await createWithText(backend, dest, `# ${parsed.name.replace(/\.md$/i, "")}\n\n`);
			if (workspaceKey() !== startWs || workspaceResetEpoch() !== startEpoch) return;
			setState((s) => {
				s.treeVersion += 1;
			});
			await openFile(dest);
		} catch (e: any) {
			notify(`Could not create note: ${e?.message ?? e}`, "error");
		}
	};

	const ticketFile = (key: string) => resolveTicketFilePath(key, docs(), state.workspace?.root, state.project?.docs);

	const targetOf = (key: string, value: string): { file?: string; web?: string; display?: string } => {
		if (/^https?:\/\//i.test(value)) return { web: value };
		const wiki = /^\[\[([^[\]]+)\]\]$/.exec(value.trim());
		if (wiki && state.workspace) {
			const parsed = namedLink(wiki[1]!);
			const found = parsed ? docByName(parsed.name, docs(), state.workspace.root) : null;
			if (found) return { file: found.path, display: parsed?.words || parsed?.name || value };
		}
		if (["ticket", "tickets", "related", "parent", "blocks", "blocked-by"].includes(key)) return { file: ticketFile(value) };
		if (["supersedes", "superseded-by"].includes(key) && state.workspace) {
			const found = docByName(value.trim(), docs(), state.workspace.root);
			if (found) return { file: found.path, display: found.title || value };
		}
		if (["specs", "spec", "plan", "plans", "source"].includes(key) && path()) {
			const root = owningRoot(path());
			if (!root) return {};
			const clean = value.trim().replace(/\\/g, "/");
			if (!clean) return {};
			const resolved =
				clean.startsWith("./") || clean.startsWith("../")
					? resolvePath(dirName(path()), clean)
					: resolvePath(root, clean.replace(/^\/+/, ""));
			return isInside(root, resolved) ? { file: resolved } : {};
		}
		return {};
	};

	const go = (target: { file?: string; web?: string }) =>
		target.web ? void window.open(target.web, "_blank", "noopener") : target.file ? void openFile(target.file) : undefined;

	/** The status is picked from the same list the command and the Docs panel open. */
	const changeStatus = async () => {
		const at = path();
		const picked = await pickValueForProperty("status");
		if (!picked || path() !== at || picked.toLowerCase() === one(front().values.status).toLowerCase()) return;
		await setStatus(at, picked);
		focusStatus();
	};

	const isListProperty = (key: string) => {
		const lower = key.toLowerCase();
		const vals = front().values;
		return LIST_PROP_KEYS.has(lower) || (Object.hasOwn(vals, lower) && Array.isArray(vals[lower]));
	};

	const pickValueForProperty = async (key: string): Promise<string | null> => {
		const p = path();
		const root = owningRoot(p) ?? state.workspace?.root;
		const all = docs().filter((d) => d.exists && !isCatalog(d));
		const CUSTOM = "__custom__";
		// What was typed in a list that has it not goes along into the box.
		let typed = "";
		const further = (words: string) => void (typed = words);
		if (key === "status") {
			const choices = statusesFor(listed());
			const curStatus = one(front().values.status).toLowerCase();
			return await quickPick<string>({
				title: "Choose status",
				placeholder: "Filter statuses…",
				items: choices.map((s) => ({
					label: s,
					value: s,
					checked: s.toLowerCase() === curStatus,
					badge: { text: s, tone: toneOf(s) },
				})),
			});
		}
		if (key === "direction") {
			return await quickPick<string>({
				title: "Message direction",
				searchable: false,
				items: [
					{ label: "in", value: "in", icon: "arrow-left", detail: "Inbound into STARLIMS" },
					{ label: "out", value: "out", icon: "arrow-right", detail: "Outbound to external system" },
					{ label: "both", value: "both", icon: "sync", detail: "Bidirectional interface" },
				],
			});
		}
		if (key === "type") {
			const picked = await quickPick<string>({
				title: "Ticket type",
				placeholder: "Filter ticket types…",
				items: [
					{ label: "Task", value: "Task", icon: "checklist" },
					{ label: "Story", value: "Story", icon: "note" },
					{ label: "Bug", value: "Bug", icon: "bug" },
					{ label: "Epic", value: "Epic", icon: "layers" },
					{ label: "Sub-task", value: "Sub-task", icon: "list-tree" },
					{ label: "Enter custom value…", value: CUSTOM, icon: "edit", divide: true, further },
				],
			});
			if (!picked) return null;
			return picked === CUSTOM ? (await ask("Custom ticket type:", typed))?.trim() || null : picked;
		}
		if (key === "gxp-impact") {
			const picked = await quickPick<string>({
				title: "GxP / regulatory impact",
				searchable: false,
				items: [
					{ label: "high", value: "high", badge: { text: "high", tone: "blocked" }, detail: "Direct impact on validated lab data or patient safety" },
					{ label: "medium", value: "medium", badge: { text: "medium", tone: "waiting" }, detail: "Indirect GxP workflow or configuration impact" },
					{ label: "low", value: "low", badge: { text: "low", tone: "active" }, detail: "Minimal regulatory impact" },
					{ label: "none", value: "none", badge: { text: "none", tone: "off" }, detail: "No GxP impact" },
					{ label: "Enter custom value…", value: CUSTOM, icon: "edit", divide: true },
				],
			});
			if (!picked) return null;
			return picked === CUSTOM ? (await ask("Custom gxp-impact value:"))?.trim() || null : picked;
		}
		if (DATE_PROPERTY_KEYS.has(key)) {
			return (await ask(`Value for ${key} (YYYY-MM-DD):`, localDay()))?.trim() || null;
		}
		if (["ticket", "tickets", "parent", "related", "blocks", "blocked-by"].includes(key)) {
			const ticketDocs = all.filter((d) => d.group === "tickets" && d.ticket);
			if (ticketDocs.length) {
				const picked = await quickPick<string>({
					title: `Choose ticket for ${key}`,
					placeholder: "Search by ticket key, title, or status…",
					items: [
						...ticketDocs.map(
							(d): QuickPickOption<string> => ({
								label: d.ticket!,
								value: d.ticket!,
								icon: "checklist",
								detail: d.title && !d.title.toLowerCase().startsWith(d.ticket!.toLowerCase()) ? d.title : undefined,
								badge: d.status ? { text: d.status, tone: toneOf(d.status) } : undefined,
								keywords: `${d.ticket} ${d.title ?? ""} ${d.status ?? ""}`,
							}),
						),
						{ label: "Enter custom ticket key…", value: CUSTOM, icon: "edit", divide: true, further },
					],
				});
				if (!picked) return null;
				if (picked !== CUSTOM) return picked;
			}
			return (await ask(`Value for ${key}:`, typed))?.trim() || null;
		}
		if (key === "supersedes" || key === "superseded-by") {
			const decisions = all.filter((d) => d.group === "knowledge" && d.kind === "decisions" && canonical(d.path) !== p);
			if (decisions.length) {
				const picked = await quickPick<string>({
					title: `Choose decision for ${key}`,
					placeholder: "Search decisions…",
					items: [
						...decisions.map((d): QuickPickOption<string> => {
							const stem = baseName(d.path).replace(/\.(md|markdown)$/i, "");
							return {
								label: stem,
								value: stem,
								icon: "note",
								detail: d.title || d.name,
								badge: d.status ? { text: d.status, tone: toneOf(d.status) } : undefined,
							};
						}),
						{ label: "Enter custom decision stem…", value: CUSTOM, icon: "edit", divide: true, further },
					],
				});
				if (!picked) return null;
				if (picked !== CUSTOM) return picked;
			}
			return (await ask(`Decision stem for ${key}:`, typed))?.trim() || null;
		}
		if (key === "tags") {
			const existingTags = workspaceTags(all);
			if (existingTags.length) {
				const picked = await quickPick<string>({
					title: "Choose tag",
					placeholder: "Filter workspace tags…",
					items: [
						...existingTags.map(
							(t): QuickPickOption<string> => ({
								label: `#${t.tag}`,
								value: t.tag,
								icon: "tag",
								detail: `${t.count} ${t.count === 1 ? "doc" : "docs"}`,
							}),
						),
						{ label: "Enter new tag…", value: CUSTOM, icon: "add", divide: true, further },
					],
				});
				if (!picked) return null;
				if (picked !== CUSTOM) return picked;
			}
			return (await ask("New tag name (without #)", typed))?.trim().replace(/^#+/, "") || null;
		}
		if ((key === "specs" || key === "plans") && root) {
			const grp = key === "specs" ? "specs" : "plans";
			const pinned = all
				.filter((d) => d.group === grp && isInside(root, d.path))
				.map((d) => ({
					path: d.path,
					rel: relativeTo(root, d.path).replace(/\\/g, "/"),
					detail: d.title || undefined,
				}));
			const initialSub =
				grp === "plans"
					? state.project?.plans ?? "design"
					: joinPath(state.project?.docs ?? "docs", DOC_FOLDERS.specs);
			const initialDir = resolvePath(root, initialSub);
			const picked = await browseWorkspaceFile({
				title: grp === "specs" ? "Select specification file" : "Select plan file",
				root,
				initialDir: isInside(root, initialDir) ? initialDir : root,
				pinned,
				pinnedLabel: grp === "specs" ? "Spec" : "Plan",
				exclude: p ? [p] : [],
			});
			return picked ? picked.rel : null;
		}
		if (key === "source") {
			const grp = listed()?.group;
			if (grp === "tickets") {
				return (await ask("Ticket URL (https://…):", one(front().values.source) || "https://"))?.trim() || null;
			}
			if (grp === "schema" && root) {
				const pinned = all
					.filter((d) => d.group === "schema" && isInside(root, d.path) && /\.(sql|ddl|pks|pkb|json|xml|xsd)$/i.test(d.name))
					.map((d) => ({
						path: d.path,
						rel: relativeTo(root, d.path).replace(/\\/g, "/"),
						detail: d.title || undefined,
					}));
				const schemaDir = resolvePath(root, state.project?.schema ?? "schema");
				const picked = await browseWorkspaceFile({
					title: "Select source schema file",
					root,
					initialDir: isInside(root, schemaDir) ? schemaDir : root,
					pinned,
					pinnedLabel: "Schema",
					exclude: p ? [p] : [],
				});
				return picked ? picked.rel : null;
			}
			return (await ask("Value for source:", one(front().values.source)))?.trim() || null;
		}
		return (await ask(`Value for ${key}:`))?.trim() || null;
	};

	/**
	 * Says a property was left as it is. Its value goes on under its key's line (a block scalar, a nested map, a
	 * list broken over lines), and a change to the one line would break the YAML: only the raw block edits it.
	 */
	const sayNotEditedHere = (key: string) =>
		notify(`"${key}" is written over several lines and was not changed - click YAML to edit its raw block.`, "error");

	/** `d`: the document the box was opened on, which may not be the one shown by the time it is left. */
	const commitInlinePropertyEdit = (key: string, origVal: string, nextRaw: string, isDate: boolean, d = activeMdDoc()) => {
		const trimmed = nextRaw.trim();
		setEditingProp(null);
		if (isRead() || !trimmed || trimmed === origVal) return;
		if (isDate && !isValidIsoDate(trimmed)) return;
		const cur = d?.model.getValue() ?? text();
		const next = withFrontMatter(cur, key, trimmed);
		if (next === null) sayNotEditedHere(key);
		else if (next !== cur) applyDocTextUpdate(next, false, d);
	};

	const startInlinePropertyEdit = (key: string, currentVal: string) => {
		if (isRead()) return;
		const isDate = DATE_PROPERTY_KEYS.has(key.toLowerCase());
		const initialDraft = isDate ? (isValidIsoDate(currentVal) ? currentVal.trim() : "") : currentVal;
		setEditingProp({ key, value: currentVal, draft: initialDraft, isDate });
	};

	const editScalarPropertyInteractive = async (key: string, currentVal: string) => {
		if (isRead()) return;
		const origPath = path();
		const startEpoch = workspaceResetEpoch();
		if (!origPath) return;
		if (!QUICKPICK_SCALAR_KEYS.has(key)) {
			startInlinePropertyEdit(key, currentVal);
			return;
		}
		const nextVal = await pickValueForProperty(key);
		if (workspaceResetEpoch() !== startEpoch || path() !== origPath || isRead()) return;
		if (!nextVal || nextVal === currentVal) return;
		const d = activeMdDoc();
		if (!d) return;
		const cur = d.model.getValue();
		const next = withFrontMatter(cur, key, nextVal);
		if (next === null) sayNotEditedHere(key);
		else if (next !== cur) applyDocTextUpdate(next);
	};

	const commonKeysForDoc = (): { group: string; keys: readonly string[] }[] => {
		const doc = listed();
		let primary: string[];
		if (doc?.group === "knowledge" && doc.kind === "decisions") {
			primary = ["status", "ticket", "tickets", "supersedes", "superseded-by", "date", "summary", "tags"];
		} else if (doc?.group === "knowledge" && doc.kind === "questions") {
			primary = ["status", "ticket", "tickets", "asked", "answered", "summary", "tags"];
		} else if (doc?.group === "schema" && doc.kind === "interfaces") {
			primary = ["status", "with", "direction", "source", "ticket", "summary", "tags"];
		} else if (doc?.group === "tickets") {
			primary = ["status", "type", "summary", "source", "parent", "blocks", "blocked-by", "related", "specs", "plans", "tags", "due"];
		} else {
			primary = ["status", "ticket", "tickets", "parent", "related", "blocks", "blocked-by", "tags", "specs", "plans", "source", "summary", "created", "updated"];
		}
		return [
			{ group: "Document", keys: primary },
			{ group: "Governance", keys: GOVERNANCE_PROPERTY_KEYS },
		];
	};

	const addPropertyValueInteractive = async (explicitKey?: string) => {
		if (isRead()) return;
		const origPath = path();
		const startEpoch = workspaceResetEpoch();
		if (!origPath) return;
		let key = explicitKey;
		if (!key) {
			const CUSTOM_KEY = "__custom_prop__";
			const APPROVAL_ACTION = "__record_approval__";
			let typed = "";
			const groups = commonKeysForDoc();
			const existing = new Set(Object.keys(front().values).map((k) => k.toLowerCase()));
			const items: QuickPickOption<string>[] = [];
			for (let gIdx = 0; gIdx < groups.length; gIdx++) {
				const grp = groups[gIdx]!;
				grp.keys.forEach((k, idx) => {
					items.push({
						label: k,
						value: k,
						icon: grp.group === "Governance" ? "pass" : DATE_PROPERTY_KEYS.has(k) ? "checklist" : k === "tags" ? "tag" : "symbol-key",
						detail: grp.group,
						description: PROPERTY_DESCRIPTIONS[k],
						checked: existing.has(k.toLowerCase()),
						divide: gIdx > 0 && idx === 0,
						keywords: `${grp.group} ${k} ${PROPERTY_DESCRIPTIONS[k] ?? ""}`,
					});
				});
			}
			items.push(
				{
					label: "Record Approval / Bump Version…",
					value: APPROVAL_ACTION,
					icon: "pass-filled",
					detail: "Governance",
					description: "Record formal approval metadata or increment controlled version",
					divide: true,
				},
				{
					label: "Custom property…",
					value: CUSTOM_KEY,
					icon: "add",
					detail: "Enter any YAML key",
					further: (words) => void (typed = words),
				},
			);
			const picked = await quickPick<string>({
				title: "Add or update YAML property",
				placeholder: "Filter document or governance properties…",
				items,
			});
			if (!picked || workspaceResetEpoch() !== startEpoch || path() !== origPath || isRead()) return;
			if (picked === APPROVAL_ACTION) {
				await recordDocApproval(origPath);
				return;
			}
			if (picked === CUSTOM_KEY) {
				key = (await ask("Property name (e.g. owner, version, system)", typed))?.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
				if (!key || workspaceResetEpoch() !== startEpoch || path() !== origPath || isRead()) return;
				if (isReservedFrontMatterKey(key)) {
					notify(`"${key}" is a reserved key name and cannot be added as a YAML property.`, "error");
					return;
				}
			} else {
				key = picked;
			}
		}
		if (isReservedFrontMatterKey(key)) {
			notify(`"${key}" is a reserved key name and cannot be added as a YAML property.`, "error");
			return;
		}
		const val = await pickValueForProperty(key);
		if (!val || workspaceResetEpoch() !== startEpoch || path() !== origPath || isRead()) return;
		const d = activeMdDoc();
		if (!d) return;
		const cur = d.model.getValue();
		if (hasUnclosedFrontMatter(cur)) {
			notify("Fix the unclosed YAML frontmatter block (missing closing ---) before adding properties.", "error");
			return;
		}
		const next = isListProperty(key) ? addToFrontMatterList(cur, key, val) : withFrontMatter(cur, key, val);
		if (next && next !== cur) {
			// A first property makes the block, as the YAML button does: not above a template's header comment.
			if (hidesTemplateHeader(cur, next)) return void notify(TEMPLATE_HEADER_IN_THE_WAY, "error");
			applyDocTextUpdate(next);
			setPropsOpen(true);
		} else if (next === null) {
			notify(`Could not update property "${key}" - click YAML to edit its raw block.`, "error");
		}
	};

	const removePropertyValue = (key: string, value: string, totalValues: number) => {
		if (isRead()) return;
		const cur = activeMdDoc()?.model.getValue() ?? text();
		if (totalValues > 1 || isListProperty(key)) {
			const next = removeFromFrontMatterList(cur, key, value);
			// Null says the one value could not be taken out of a list laid out over several lines: the whole
			// property is not removed in its place.
			if (next === null) return void sayNotEditedHere(key);
			if (next !== cur) {
				const cleaned = stripEmptyFrontMatter(next);
				applyDocTextUpdate(cleaned);
				if (!frontMatterInnerSpan(cleaned)) setEditYaml(false);
				return;
			}
		}
		const nextDoc = removeFrontMatterKey(cur, key);
		if (nextDoc !== cur) {
			applyDocTextUpdate(nextDoc);
			if (!frontMatterInnerSpan(nextDoc)) setEditYaml(false);
		}
	};

	const linkifyUnlinkedMention = async (mention: UnlinkedMentionItem, forPath?: string) => {
		const origPath = path();
		const startWs = workspaceKey();
		const startEpoch = workspaceResetEpoch();
		if (!origPath) return;
		if (!forPath || canonical(forPath) !== origPath) return;
		const root = state.workspace?.root;
		const owner = owningRoot(origPath);
		if (!isUnlinkedMentionInOwnerScope(origPath, mention.path, owner, root)) return;
		if (isPathReadOnly(mention.path)) {
			notify("Cannot edit a file inside a read-only workspace folder.", "error");
			return;
		}
		const res = unlinkedMentions();
		if (unlinkedMentions.loading || !res || res.path !== origPath) return;
		const me = listed();
		const wikiName = (me ? nameFor(me, docs(), root) : null) ?? baseName(origPath).replace(/\.(md|markdown)$/i, "");
		if (!wikiName) return;
		const key = canonical(mention.path);
		const openDoc = documents.get(key);
		const curText = openDoc ? openDoc.model.getValue() : await readFileText(mention.path);
		if (path() !== origPath || workspaceKey() !== startWs || workspaceResetEpoch() !== startEpoch) return;
		if (!isUnlinkedMentionInOwnerScope(origPath, mention.path, owningRoot(origPath), state.workspace?.root)) return;
		if (isPathReadOnly(mention.path)) {
			notify("Cannot edit a file inside a read-only workspace folder.", "error");
			return;
		}
		const next = linkifyMentionInText(curText, mention.line, mention.column, mention.matchedText, wikiName);
		if (!next || next === curText) {
			notify("That mention moved or was already updated.");
			setLinksRefresh((v) => v + 1);
			return;
		}
		try {
			const liveOpen = documents.get(key);
			if (liveOpen) {
				const liveText = liveOpen.model.getValue();
				const liveNext =
					liveOpen === openDoc
						? next
						: linkifyMentionInText(liveText, mention.line, mention.column, mention.matchedText, wikiName);
				if (!liveNext || liveNext === liveText) {
					notify("That mention moved or was already updated.");
					setLinksRefresh((v) => v + 1);
					return;
				}
				const diff = computeMinimalTextChange(liveText, liveNext);
				if (!diff) return;
				const wasDirty = Boolean(state.dirty[key]);
				const from = liveOpen.model.getPositionAt(diff.start);
				const to = liveOpen.model.getPositionAt(diff.endPrev);
				const range = new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column);
				liveOpen.model.pushStackElement();
				liveOpen.model.pushEditOperations([], [{ range, text: diff.insert, forceMoveMarkers: true }], () => null);
				liveOpen.model.pushStackElement();
				if (!wasDirty) await save(key);
			} else {
				await backend.historyKeep(mention.path).catch(() => {});
				if (workspaceKey() !== startWs || workspaceResetEpoch() !== startEpoch || isPathReadOnly(mention.path)) return;
				await backend.write(mention.path, next);
				historyChanged.fire(key);
			}
			if (workspaceKey() !== startWs || workspaceResetEpoch() !== startEpoch) return;
			setState((s) => {
				s.treeVersion += 1;
			});
			setLinksRefresh((v) => v + 1);
			notify(`Linked mention in ${called(key)}.`);
		} catch (err: any) {
			notify(`Could not link mention: ${err?.message ?? err}`, "error");
		}
	};

	const exportMenuItems = (): MenuItem[] => {
		const p = path();
		if (!p) return [];
		const t = ticket();
		const me = listed();
		const ticketPacketItems: MenuItem[] = [
			{ label: `Export ${t} packet (HTML)…`, run: () => void exportTicketPacket(p, t!, "html") },
			...(canExportDocx() ? [{ label: `Export ${t} packet (Word .docx)…`, run: () => void exportTicketPacket(p, t!, "docx") }] : []),
			{ label: `Export ${t} packet (Markdown)…`, run: () => void exportTicketPacket(p, t!, "markdown") },
		];
		const ticketManifestItems: MenuItem[] = [
			{ label: "Deployment manifest (Markdown)…", run: () => void exportDeploymentManifest(p, t!, "markdown") },
			{ label: "Deployment manifest (CSV)…", run: () => void exportDeploymentManifest(p, t!, "csv") },
			{ label: "Deployment manifest (HTML)…", run: () => void exportDeploymentManifest(p, t!, "html") },
			...(canExportDocx() ? [{ label: "Deployment manifest (Word .docx)…", run: () => void exportDeploymentManifest(p, t!, "docx") }] : []),
		];
		const ticketAuditItems: MenuItem[] = [
			{ label: `Requirements Traceability Matrix (RTM)…`, run: () => void exportRtm(undefined, me ? { tickets: [me] } : undefined) },
			...(!isPrimaryReadOnly()
				? [{ label: "Generate Test Execution Protocol…", run: () => void generateTestExecutionProtocol(p) }]
				: []),
		];
		return [
			{ label: "Copy as rich HTML", run: () => void exportDocAs(p, "html-copy") },
			{ label: "Copy as Jira / Confluence markup", run: () => void exportDocAs(p, "jira-copy") },
			"separator",
			{ label: "Print / Save as PDF…", run: () => void exportDocAs(p, "print") },
			{ label: "Export standalone HTML…", run: () => void exportDocAs(p, "html-download") },
			...(canExportDocx() ? [{ label: "Export as Word (.docx)…", run: () => void exportDocAs(p, "docx") }] : []),
			...(!isRead()
				? [
						"separator" as const,
						{ label: "Record Approval…", run: () => void recordDocApproval(p) },
					]
				: []),
			...(t
				? [
						...(ticketPacketItems.length ? (["separator" as const, ...ticketPacketItems] as MenuItem[]) : []),
						...(ticketManifestItems.length ? (["separator" as const, ...ticketManifestItems] as MenuItem[]) : []),
						...(ticketAuditItems.length ? (["separator" as const, ...ticketAuditItems] as MenuItem[]) : []),
					]
				: []),
		];
	};

	// --- Obsidian Hover Page Preview for sidebar links -----------------------
	const scheduleHideHover = () => {
		hoverSeq++;
		clearTimeout(hoverTimer);
		clearTimeout(hideTimer);
		hideTimer = setTimeout(() => {
			if (!cardHovered) setHoverCard(null);
		}, 180);
	};

	const clampHoverCard = () => {
		const card = hoverCard();
		if (!card || !hoverCardEl) return;
		const box = hoverCardEl.getBoundingClientRect();
		const width = box.width > 0 ? box.width : Math.min(440, window.innerWidth - 24);
		const height = box.height > 0 ? box.height : 220;
		const placed = placeAnchoredMenu(card.anchorRect, { width, height }, { width: window.innerWidth, height: window.innerHeight }, 12, 8);
		hoverCardEl.style.left = `${Math.round(placed.left)}px`;
		hoverCardEl.style.top = `${Math.round(placed.top)}px`;
		hoverCardEl.style.maxHeight = `${Math.round(Math.min(360, placed.maxHeight))}px`;
	};

	const hoverFileButton = (targetPath: string | undefined, anchor: HTMLElement, extra: { line?: number; ticket?: string } = {}) => {
		if (!targetPath) return;
		const seq = ++hoverSeq;
		const startEpoch = workspaceResetEpoch();
		clearTimeout(hideTimer);
		clearTimeout(hoverTimer);
		const rect = anchor.getBoundingClientRect();
		hoverTimer = setTimeout(async () => {
			if (seq !== hoverSeq || workspaceResetEpoch() !== startEpoch) return;
			const preview = await buildHoverPreview(targetPath, { line: extra.line, ticket: extra.ticket });
			if (seq !== hoverSeq || workspaceResetEpoch() !== startEpoch || !preview) return;
			const anchorRect: RectBox = { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
			const estW = Math.min(440, Math.max(220, window.innerWidth - 24));
			const placed = placeAnchoredMenu(anchorRect, { width: estW, height: 220 }, { width: window.innerWidth, height: window.innerHeight }, 12, 8);
			setHoverCard({
				...preview,
				x: Math.round(placed.left),
				y: Math.round(placed.top),
				maxHeight: Math.min(360, Math.round(placed.maxHeight)),
				anchorRect,
			});
			requestAnimationFrame(() => {
				if (seq !== hoverSeq || workspaceResetEpoch() !== startEpoch) return;
				if (hoverBodyEl) {
					hydrateImagesInElement(hoverBodyEl, targetPath);
					hydrateMathInElement(hoverBodyEl);
					void colourCode(hoverBodyEl).then(() => {
						if (workspaceResetEpoch() === startEpoch && hoverCard()?.path === preview.path) requestAnimationFrame(clampHoverCard);
					});
				}
				clampHoverCard();
			});
		}, 320);
	};

	// --- Reusable Inline Property Input & Property Row Renderer --------------
	const InlinePropInput = (inputProps: { propKey: string }) => {
		let cancelled = false;
		const isDate = untrack(() => Boolean(editingProp()?.isDate));
		const openedOn = untrack(() => activeMdDoc());
		const commit = (typed: string) => {
			cancelled = true;
			box.done();
			const cur = editingProp();
			if (cur) commitInlinePropertyEdit(cur.key, cur.value, typed, cur.isDate, openedOn);
		};
		const box = typedBox(holdsPendingEdit, { of: () => openedOn?.path });
		onCleanup(box.release);
		return (
			<input
				ref={(el) => {
					box.show(el, untrack(() => editingProp()?.draft ?? ""), commit);
					queueMicrotask(() => {
						if (!el.isConnected) return;
						el.focus();
						if (el.type === "text") el.select();
					});
				}}
				type={isDate ? "date" : "text"}
				class="cm-md-prop-inline-input"
				aria-label={`Edit ${inputProps.propKey}`}
				value={editingProp()?.draft ?? ""}
				onInput={(e) => {
					const v = e.currentTarget.value;
					setEditingProp((cur) => (cur ? { ...cur, draft: v } : null));
				}}
				onKeyDown={(e) => {
					if (e.isComposing || e.keyCode === 229) return;
					if (e.key === "Escape") {
						cancelled = true;
						e.preventDefault();
						e.stopPropagation();
						setEditingProp(null);
					} else if (e.key === "Enter") {
						e.preventDefault();
						e.stopPropagation();
						commit(e.currentTarget.value);
					}
				}}
				onBlur={(e) => {
					if (!cancelled) commit(e.currentTarget.value);
				}}
			/>
		);
	};

	const PropertyRow = (rowProps: { fact: InspectorPropertyFact }) => (
		<div class="md-insp-prop-row">
			<dt class="md-insp-prop-key">{rowProps.fact.key}</dt>
			<dd class="md-insp-prop-val">
				<For each={rowProps.fact.values}>
					{(value) => {
						const target = () => targetOf(rowProps.fact.key, value);
						const isEditingThis = () => {
							const ed = editingProp();
							return Boolean(ed && ed.key === rowProps.fact.key && ed.value === value);
						};
						const issue = createMemo(() =>
							validateFrontmatterProperty(rowProps.fact.key, value, {
								knownTickets: knownTicketsSet(),
								existingFiles: workspaceFilesSet(),
								workspaceRoot: owningRoot(path()),
								docPath: path(),
							}),
						);
						return (
							<span class="cm-md-prop-chip">
								<Show
									when={target().file || target().web}
									fallback={
										<Show
											when={rowProps.fact.key === "tags" || rowProps.fact.key === "tag"}
											fallback={
												<Show
													when={rowProps.fact.key === "status" && listed() && !isFileReadOnly()}
													fallback={
														<Show
															when={!isRead() && !isListProperty(rowProps.fact.key)}
															fallback={
																<span class={{ "doc-status": rowProps.fact.key === "status", [`tone-${toneOf(value)}`]: rowProps.fact.key === "status" }}>
																	{value}
																</span>
															}
														>
															<Show
																when={isEditingThis()}
																fallback={
																	<button
																		type="button"
																		class={["cm-md-prop-scalar-btn", { "doc-status": rowProps.fact.key === "status", [`tone-${toneOf(value)}`]: rowProps.fact.key === "status" }]}
																		title={`Click to edit ${rowProps.fact.key}`}
																		onClick={() => void editScalarPropertyInteractive(rowProps.fact.key, value)}
																	>
																		{value}
																	</button>
																}
															>
																<InlinePropInput propKey={rowProps.fact.key} />
															</Show>
														</Show>
													}
												>
													<span class="md-status">
														<button
															type="button"
															aria-label={`Status: ${value}. Change it`}
															aria-haspopup="dialog"
															title="Change the status"
															onClick={() => void changeStatus()}
														>
															<span class={`doc-status tone-${toneOf(value)}`}>{value}</span>
															<Icon name="chevron-down" />
														</button>
													</span>
												</Show>
											}
										>
											<button
												type="button"
												class="cm-md-prop-tag"
												title={`Search workspace for #${value.replace(/^#+/, "")}`}
												onClick={() => searchFor(tagSearchPattern(value), { regex: true })}
											>
												#{value.replace(/^#+/, "")}
											</button>
										</Show>
									}
								>
									<button
										type="button"
										class="link"
										title={target().web ?? target().file}
										onClick={() => go(target())}
										onMouseEnter={(e) => hoverFileButton(target().file, e.currentTarget, { ticket: ticket() || undefined })}
										onMouseLeave={scheduleHideHover}
									>
										{target().display ?? value}
									</button>
									<Show
										when={
											!isRead() &&
											EDITABLE_LINK_KEYS.has(rowProps.fact.key) &&
											!(rowProps.fact.key === "ticket" && listed()?.group === "tickets")
										}
									>
										<button
											type="button"
											class="cm-md-prop-edit"
											title={`Edit ${rowProps.fact.key}`}
											aria-label={`Edit ${rowProps.fact.key}`}
											onClick={() => void editScalarPropertyInteractive(rowProps.fact.key, value)}
										>
											<Icon name="edit" />
										</button>
									</Show>
								</Show>
								<Show when={issue()}>
									{(warn) => (
										<span class="cm-md-prop-issue" title={warn().message} role="status">
											<Icon name="warning" />
											<span>{warn().label}</span>
										</span>
									)}
								</Show>
								<Show when={!isRead() && !(rowProps.fact.key === "status" && listed()) && rowProps.fact.key !== "title" && !(rowProps.fact.key === "ticket" && listed()?.group === "tickets")}>
									<button
										type="button"
										class="cm-md-prop-rm"
										title={`Remove ${value} from ${rowProps.fact.key}`}
										aria-label={`Remove ${value} from ${rowProps.fact.key}`}
										onClick={() => removePropertyValue(rowProps.fact.key, value, rowProps.fact.values.length)}
									>
										<Icon name="close" />
									</button>
								</Show>
							</span>
						);
					}}
				</For>
				<Show when={!isRead() && isListProperty(rowProps.fact.key)}>
					<button
						type="button"
						class="cm-md-prop-add"
						title={`Add another value to ${rowProps.fact.key}`}
						aria-label={`Add value to ${rowProps.fact.key}`}
						onClick={() => void addPropertyValueInteractive(rowProps.fact.key)}
					>
						<Icon name="add" />
					</button>
				</Show>
			</dd>
		</div>
	);

	const showLinkedTicketsSection = createMemo(
		() =>
			linkedTickets().length > 0 ||
			Boolean(!ticket() && listed() && !isCatalog(listed()!) && ["specs", "knowledge", "schema"].includes(listed()!.group)),
	);

	const isPromotableQuestion = createMemo(
		() => Boolean(listed()?.group === "knowledge" && listed()?.kind === "questions" && toneOf(listed()?.status) === "done"),
	);

	return (
		<div class="md-inspector" aria-label="Markdown document information">
			<Show when={path() && isPathReadOnly(path()!)}>
				<ReadOnlyLine what="file" off="Its properties can be read, and not changed." />
			</Show>
			{/* Compact Action Strip */}
			<div class="md-insp-toolbar" role="toolbar" aria-label="Document actions">
				<Show when={!isRead()}>
					<button
						type="button"
						class="md-insp-btn"
						title="Add or update a YAML property without editing raw YAML"
						onClick={() => void addPropertyValueInteractive()}
					>
						<Icon name="add" />
						<span>Property</span>
					</button>
				</Show>
				<Menu
					floating
					class="md-insp-menu"
					label="Copy or export this document"
					title="Copy as HTML or Jira markup, print to PDF, export Word/HTML, record approval, or export ticket artifacts"
					items={exportMenuItems}
				>
					<span>Export</span>
					<Icon name="chevron-down" />
				</Menu>
				<Show when={!isRead()}>
					<button
						ref={yamlEditBtnEl}
						type="button"
						class={["md-insp-btn", { active: editYaml() }]}
						aria-expanded={editYaml() ? "true" : "false"}
						title={editYaml() ? "Hide raw YAML frontmatter (Esc)" : "Edit raw YAML frontmatter"}
						onClick={toggleEditYaml}
					>
						<span>YAML</span>
					</button>
				</Show>
				<Show when={isPromotableQuestion() && !isFileReadOnly() && !isPrimaryReadOnly()}>
					<button
						type="button"
						class="md-insp-btn md-insp-btn-accent"
						title="Create a numbered Decision ADR pre-filled with this question and answer"
						onClick={() => void promoteQuestionToDecision(path())}
					>
						<Icon name="pass" />
						<span>Promote</span>
					</button>
				</Show>
			</div>

			{/* Section 1: Properties */}
			<section ref={propsSectionEl} class="md-insp-section cm-md-props" aria-label="Document properties">
				<div class="md-insp-sec-head">
					<button
						type="button"
						class="md-insp-sec-toggle"
						aria-expanded={propsOpen() ? "true" : "false"}
						onClick={() => setPropsOpen((v) => !v)}
					>
						<Icon name={propsOpen() ? "chevron-down" : "chevron-right"} />
						<span>Properties</span>
						<Show when={facts().length > 0}>
							<span class="md-insp-count">{facts().length}</span>
						</Show>
					</button>
				</div>
				<Show when={propsOpen()}>
					<Show
						when={facts().length > 0}
						fallback={
							<Show when={!editYaml()}>
								<p class="md-insp-empty">No YAML properties yet.</p>
							</Show>
						}
					>
						<dl class="md-insp-props-list">
							<For each={groupedFacts().primary} keyed={(f) => f.key}>
								{(fact) => <PropertyRow fact={fact()} />}
							</For>
							<Show when={groupedFacts().governance.length > 0}>
								<Show when={groupedFacts().primary.length > 0}>
									<div class="md-insp-subkicker">Governance</div>
								</Show>
								<For each={groupedFacts().governance} keyed={(f) => f.key}>
									{(fact) => <PropertyRow fact={fact()} />}
								</For>
							</Show>
						</dl>
					</Show>
					<Show when={!isRead() && editYaml() && yamlSpan()}>
						{(span) => {
							onCleanup(() => {
								yamlCompleter?.dispose();
								yamlCompleter = undefined;
								yamlInputEl = undefined;
							});
							// What the box holds and has not written is put in its document before a save, a close and a change
							// of tab (state.ts): Ctrl+S is the app's key before it is the box's, and saved the file without it.
							let box: HTMLTextAreaElement | undefined;
							const release = holdsPendingEdit(
								() => {
									if (box) stepYamlBox(box.value, "leave");
								},
								// Only while the box has text the document does not: an open box with nothing held keeps no window open.
								() => Boolean(box && box.value !== yamlBoxWritten),
								{ of: () => yamlBoxDoc?.path, open: () => Boolean(box) && document.activeElement === box && document.hasFocus() },
							);
							// And when the box itself is taken away. A microtask later, because that is inside an update; and
							// for the document the box was open on, which may not be the one shown by then.
							onCleanup(() => {
								release();
								const el = box;
								const written = yamlBoxWritten;
								const d = yamlBoxDoc;
								if (el) queueMicrotask(() => closeYamlBox(el.value, written, d));
							});
							return (
								<div class="cm-md-props-yaml-wrap">
									<div class="cm-md-props-yaml-fence" aria-hidden="true">---</div>
									<textarea
										ref={(el) => {
											yamlCompleter?.dispose();
											yamlInputEl = el;
											box = el;
											el.value = untrack(() => span().inner);
											yamlBoxText = el.value;
											yamlBoxWritten = el.value;
											yamlBoxDoc = untrack(() => activeMdDoc());
											yamlCompleter = createTextareaCompleter(el, {
												mode: "yaml",
												filePath: () => path(),
												getListedDoc: () => listed(),
												onApply: () => {
													resizeYamlInput(el);
													stepYamlBox(el.value);
												},
											});
											queueMicrotask(() => resizeYamlInput(el));
										}}
										class="cm-md-props-yaml"
										aria-label="Raw YAML frontmatter"
										aria-invalid={yamlRefusal() ? "true" : "false"}
										spellcheck="false"
										rows={3}
										onInput={(e) => {
											const el = e.currentTarget;
											resizeYamlInput(el);
											stepYamlBox(el.value);
											yamlCompleter?.update();
										}}
										onBlur={(e) => {
											yamlCompleter?.close();
											// A line that was held while it might yet become three dashes is a line like any other once
											// the box is left: it is written then. (A box that is being taken away is seen to by its
											// own cleanup, a moment later and outside the update that removes it.)
											if (e.currentTarget.isConnected) stepYamlBox(e.currentTarget.value, "leave");
										}}
										onKeyDown={(e) => {
											if (e.isComposing || e.keyCode === 229) return;
											if (yamlCompleter?.handleKeyDown(e)) return;
											if (e.key === "Escape") {
												e.preventDefault();
												e.stopPropagation();
												yamlCompleter?.dispose();
												yamlCompleter = undefined;
												setEditYaml(false);
												yamlEditBtnEl?.focus();
											} else if (e.key === "Tab" && !e.shiftKey) {
												e.preventDefault();
												const el = e.currentTarget;
												const s = el.selectionStart;
												const end = el.selectionEnd;
												const next = `${el.value.slice(0, s)}  ${el.value.slice(end)}`;
												el.value = next;
												el.setSelectionRange(s + 2, s + 2);
												resizeYamlInput(el);
												stepYamlBox(next);
											} else if ((e.ctrlKey || e.metaKey) && !e.altKey) {
												const k = e.key.toLowerCase();
												const model = activeMdDoc()?.model;
												if (k === "z" && !e.shiftKey) {
													e.stopPropagation();
													if (shouldYamlBoxUndoModel({ yamlRefusal: yamlRefusal(), value: e.currentTarget.value, written: yamlBoxWritten })) {
														e.preventDefault();
														model?.undo();
													}
												} else if (k === "y" || (k === "z" && e.shiftKey)) {
													e.stopPropagation();
													if (shouldYamlBoxUndoModel({ yamlRefusal: yamlRefusal(), value: e.currentTarget.value, written: yamlBoxWritten })) {
														e.preventDefault();
														model?.redo();
													}
												}
											}
										}}
									/>
									<div class="cm-md-props-yaml-fence" aria-hidden="true">---</div>
									<Show when={yamlRefusal()}>
										{(said) => (
											<p class="cm-md-props-yaml-refused" role="alert">
												{said()}
											</p>
										)}
									</Show>
								</div>
							);
						}}
					</Show>
				</Show>
			</section>

			{/* Section 2: Ticket Work & Readiness */}
			<Show when={ticket()}>
				<section ref={workSectionEl} class="md-insp-section md-work" aria-label={`The work for ${ticket()}`}>
					<div class="md-insp-sec-head">
						<button
							type="button"
							class="md-insp-sec-toggle"
							aria-expanded={workOpen() ? "true" : "false"}
							onClick={() => setWorkOpen((v) => !v)}
						>
							<Icon name={workOpen() ? "chevron-down" : "chevron-right"} />
							<span>Work for {ticket()}</span>
							<Show when={totalWorkItems() > 0}>
								<span class="md-insp-count">{totalWorkItems()}</span>
							</Show>
						</button>
					</div>
					<Show when={workOpen()}>
						<Show when={workRollup().length > 0}>
							<div class="md-work-rollup" aria-label="Work progress summary">
								<For each={workRollup()}>{(part) => <span class="md-insp-rollup-item">{part}</span>}</For>
							</div>
						</Show>
						<Show when={readiness()}>
							{(rep) => (
								<div class="md-readiness">
									<button
										type="button"
										class="md-readiness-toggle"
										aria-expanded={readinessOpen() ? "true" : "false"}
										title="STARLIMS transport & release readiness checklist for this ticket"
										onClick={() => setReadinessOpen((v) => !v)}
									>
										<Icon name={readinessOpen() ? "chevron-down" : "chevron-right"} />
										<span>Release readiness</span>
										<span class={`md-readiness-badge ${rep().ready ? "ready" : "pending"}`}>
											{rep().pass}/{rep().total} {rep().ready ? "ready" : "checks"}
										</span>
									</button>
									<Show when={readinessOpen()}>
										<ul class="md-readiness-list">
											<For each={[...rep().checks, ...rep().after.map((left) => ({ ...left, label: `After the turnover, ${left.label}`, level: "note" as const, ok: false }))]}>
												{(chk) => (
													<li class={`md-readiness-row level-${chk.level}`}>
														<Icon name={chk.level === "pass" ? "check" : chk.level === "warn" ? "warning" : "info"} />
														<div class="md-insp-readiness-text">
															<strong>{chk.label}: </strong>
															<Show
																when={chk.path && !chk.ok}
																fallback={<span class="md-readiness-detail">{chk.detail}</span>}
															>
																<button
																	type="button"
																	class="link"
																	title="Open referenced document"
																	onClick={() => void openFile(chk.path!)}
																>
																	{chk.detail}
																</button>
															</Show>
														</div>
													</li>
												)}
											</For>
										</ul>
									</Show>
								</div>
							)}
						</Show>
						<div class="md-work-actions">
							<Show when={!isPrimaryReadOnly()}>
								<button
									type="button"
									class="md-work-btn"
									title={`Create a new spec for ${ticket()}`}
									onClick={() => void newSpec()}
								>
									<Icon name="add" />
									<span>Spec</span>
								</button>
								<button
									type="button"
									class="md-work-btn"
									title={`Create a new plan for ${ticket()}`}
									onClick={() => void import("../commands").then((m) => m.runCommand("new-plan"))}
								>
									<Icon name="add" />
									<span>Plan</span>
								</button>
							</Show>
							<Show when={!isFileReadOnly()}>
								<button
									type="button"
									class="md-work-btn"
									title={`Link an existing spec, plan, ticket, decision, or question to ${ticket()}`}
									onClick={() => void linkDocumentToTicket(path(), ticket())}
								>
									<Icon name="references" />
									<span>Link…</span>
								</button>
								<Show
									when={listed()?.ticketFolder}
									fallback={
										<Show when={!isPrimaryReadOnly()}>
											<button
												type="button"
												class="md-work-btn"
												title={`Move ${ticket()} into its own folder (docs/tickets/${ticket()}/) for reference docs, code samples, and fixtures`}
												onClick={() => void createTicketFolder(path())}
											>
												<Icon name="new-folder" />
												<span>Folder</span>
											</button>
										</Show>
									}
								>
									{(folder) => (
										<Show when={!isPathReadOnly(folder())}>
											<button
												type="button"
												class="md-work-btn"
												title={`Create a new reference note, sample, or fixture inside ${relativeTo(state.workspace?.root, folder())}/`}
												onClick={() => void newTicketFile(folder(), ticket())}
											>
												<Icon name="new-file" />
												<span>File</span>
											</button>
										</Show>
									)}
								</Show>
							</Show>
							<Show when={!isPrimaryReadOnly() || !inApp}>
								<Menu
									floating
									class="md-insp-work-menu"
									label={`More work items for ${ticket()}`}
									title={`Create a sub-ticket, decision, question, registry row, or export for ${ticket()}`}
									items={() => {
										const p = path();
										const t = ticket();
										const me = listed();
										const canCreateInPrimary = !isPrimaryReadOnly();
										const canEditTicket = !isFileReadOnly();
										const exportItems: MenuItem[] = [
											{ label: "Deployment manifest (Markdown)…", run: () => void exportDeploymentManifest(p, t, "markdown") },
											{ label: "Deployment manifest (CSV)…", run: () => void exportDeploymentManifest(p, t, "csv") },
											...(canExportDocx() ? [{ label: "Deployment manifest (Word .docx)…", run: () => void exportDeploymentManifest(p, t, "docx") }] : []),
											{ label: "Release packet (HTML)…", run: () => void exportTicketPacket(p, t, "html") },
											...(canExportDocx() ? [{ label: "Release packet (Word .docx)…", run: () => void exportTicketPacket(p, t, "docx") }] : []),
											{ label: "Requirements Traceability Matrix (RTM)…", run: () => void exportRtm(undefined, me ? { tickets: [me] } : undefined) },
										];
										return [
											...(canCreateInPrimary
												? ([
														{ label: "New sub-ticket…", run: () => void newTicket(undefined, undefined, { parent: t }) },
														{ label: "New decision…", run: () => void newKnowledge("decisions", { ticket: t }) },
														{ label: "New question…", run: () => void newKnowledge("questions", { ticket: t }) },
														{ label: "Add registry row…", run: () => void addRegistryRowForTicket(t) },
														...(exportItems.length ? (["separator"] as MenuItem[]) : []),
													] as MenuItem[])
												: []),
											...exportItems,
											...(canCreateInPrimary
												? [{ label: "Generate Test Execution Protocol…", run: () => void generateTestExecutionProtocol(p) }]
												: []),
											...(canEditTicket && canCreateInPrimary
												? ([
														"separator",
														{ label: "Close out ticket…", run: () => void closeoutTicket(p, t) },
														...(me && isArchivedTicket(me)
															? [{ label: "Unarchive ticket…", run: () => void unarchiveTicket(me) }]
															: []),
													] as MenuItem[])
												: []),
										];
									}}
								>
									<span>More</span>
									<Icon name="chevron-down" />
								</Menu>
							</Show>
							<button
								type="button"
								class={["md-work-btn md-insp-icon-only", { active: workGuideOpen() }]}
								aria-expanded={workGuideOpen() ? "true" : "false"}
								aria-label="How ticket links work"
								title="How documents and plans associate with a ticket"
								onClick={() => setWorkGuideOpen((v) => !v)}
							>
								<Icon name="question" />
							</button>
						</div>

						<Show when={workGuideOpen()}>
							<div class="md-work-guide">
								<p class="md-work-guide-intro">
									Everything under <strong>{ticket()}</strong> comes straight from the files:
								</p>
								<dl class="md-work-guide-list">
									<div>
										<dt>Specs</dt>
										<dd>
											Add <code>specs: [docs/specs/Name.md]</code> here or <code>ticket: {ticket()}</code> in the spec for behavior and design specifics.
										</dd>
									</div>
									<div>
										<dt>Plans</dt>
										<dd>
											Set <code>&quot;ticket&quot;: &quot;{ticket()}&quot;</code> on the plan or add <code>plans: [design/Name.plan.json]</code> here. A companion <code>design/Name.plan.md</code> attaches automatically as its plan doc.
										</dd>
									</div>
									<div>
										<dt>Decisions &amp; Questions</dt>
										<dd>
											Add <code>ticket: {ticket()}</code> (or <code>tickets: [{ticket()}]</code>) in frontmatter.
										</dd>
									</div>
									<div>
										<dt>Tickets</dt>
										<dd>
											Use <code>parent: {ticket()}</code> on a sub-ticket or <code>related: [KEY]</code> on either ticket.
										</dd>
									</div>
									<div>
										<dt>Registries</dt>
										<dd>
											Any CSV row whose <code>Ticket</code> column lists <code>{ticket()}</code> opens filtered to those rows.
										</dd>
									</div>
									<div>
										<dt>Ticket folder</dt>
										<dd>
											Place reference docs and fixtures inside <code>docs/tickets/{ticket()}/</code>.
										</dd>
									</div>
								</dl>
							</div>
						</Show>

						<Show
							when={work().length > 0 || Boolean(listed()?.ticketFolder)}
							fallback={
								<p class="md-insp-empty">
									No specs, plans, or notes linked yet. Use <strong>Spec</strong>, <strong>Plan</strong>, <strong>Link…</strong>, or <strong>Folder</strong> above.
								</p>
							}
						>
							<For each={work()}>
								{(group) => (
									<div class="md-work-group">
										<h3>{group.name}</h3>
										<ul>
											<For each={group.items}>
												{(item) => {
													const file = item.file;
													const registryRows = () =>
														group.kind === "registry"
															? file.forTickets?.find((rows) => rows.key.toLowerCase() === ticket().toLowerCase())
															: undefined;
													return (
														<li>
															<div class="md-insp-work-row-top">
																<button
																	type="button"
																	class="link"
																	title={[file.path, `Linked via: ${item.detail}`, group.kind === "registry" ? `Opens the table at the rows for ${ticket()}.` : ""].filter(Boolean).join("\n")}
																	onClick={() => {
																		if (group.kind === "registry") askRows(file.path, ticket());
																		void openFile(file.path);
																	}}
																	onMouseEnter={(e) =>
																		hoverFileButton(file.path, e.currentTarget, {
																			ticket: group.kind === "registry" ? ticket() : undefined,
																		})
																	}
																	onMouseLeave={scheduleHideHover}
																>
																	{file.ticket && !file.title?.startsWith(file.ticket) ? `${file.ticket}: ` : ""}
																	{group.kind === "registry" ? registryTitle(file.name) : file.title || file.name.replace(/\.plan\.(json|md)$/i, "")}
																</button>
																<Show when={group.kind !== "registry" && !isFileReadOnly() && !isPathReadOnly(file.path)}>
																	<button
																		type="button"
																		class="md-work-unlink"
																		title={`Unlink ${file.ticket ?? file.title ?? file.name} from ${ticket()}`}
																		aria-label={`Unlink ${file.ticket ?? file.title ?? file.name}`}
																		onClick={() => void unlinkDocumentFromTicket(path(), ticket(), file)}
																	>
																		<Icon name="close" />
																	</button>
																</Show>
															</div>
															<div class="md-insp-work-row-meta">
																<Show when={file.status}>
																	<span class={`doc-status tone-${toneOf(file.status)}`}>{file.status}</span>
																</Show>
																<Show when={registryRows()}>
																	{(rows) => <span class="md-work-note">{rowsLine(rows())}</span>}
																</Show>
																<span class="md-work-via" title={item.detail}>
																	{item.reason}
																</span>
															</div>
														</li>
													);
												}}
											</For>
										</ul>
									</div>
								)}
							</For>

							<Show when={listed()?.ticketFolder}>
								{(folder) => {
									const count = () => listed()?.ticketFileCount ?? listed()?.ticketFiles?.length ?? 0;
									const relFolder = () => relativeTo(state.workspace?.root, folder()).split("\\").join("/");
									const openScoped = () =>
										void import("./Explorer").then((m) => m.browseFolderInExplorer(folder(), `${ticket()} files`));
									return (
										<div class="md-work-group md-work-files">
											<h3>Ticket files</h3>
											<ul>
												<li>
													<div class="md-insp-work-row-top">
														<button
															type="button"
															class="link md-work-folder-link"
															title={`Browse ${relFolder()}/ in a focused Explorer view`}
															onClick={openScoped}
														>
															<Icon name="folder" />
															<span>{relFolder()}/</span>
														</button>
													</div>
													<div class="md-insp-work-row-meta">
														<span class="md-work-note">
															{count() === 0 ? "No extra files" : `${count()} ${count() === 1 ? "file" : "files"}`}
														</span>
														<span class="md-work-via" title="Opens this ticket's folder in a focused Explorer view">
															Explorer
														</span>
													</div>
												</li>
											</ul>
										</div>
									);
								}}
							</Show>
						</Show>
					</Show>
				</section>
			</Show>

			{/* Section 3: Linked Tickets (for non-ticket specs, decisions, questions, schema) */}
			<Show when={showLinkedTicketsSection()}>
				<section class="md-insp-section md-linked-tickets" aria-label="Linked tickets">
					<div class="md-insp-sec-head">
						<button
							type="button"
							class="md-insp-sec-toggle"
							aria-expanded={linkedTicketsOpen() ? "true" : "false"}
							onClick={() => setLinkedTicketsOpen((v) => !v)}
						>
							<Icon name={linkedTicketsOpen() ? "chevron-down" : "chevron-right"} />
							<span>Linked tickets</span>
							<Show when={linkedTickets().length > 0}>
								<span class="md-insp-count">{linkedTickets().length}</span>
							</Show>
						</button>
						<Show when={!isFileReadOnly()}>
							<button
								type="button"
								class="md-work-btn"
								title="Link this document to a ticket"
								onClick={() => void linkNonTicketToTicket(path())}
							>
								<Icon name="references" />
								<span>Link…</span>
							</button>
						</Show>
					</div>
					<Show when={linkedTicketsOpen()}>
						<Show
							when={linkedTickets().length > 0}
							fallback={<p class="md-insp-empty">Not linked to a ticket yet.</p>}
						>
							<ul class="md-insp-item-list">
								<For each={linkedTickets()}>
									{(entry) => (
										<li>
											<div class="md-insp-work-row-top">
												<button
													type="button"
													class="link"
													title={[entry.ticket.path, `Linked via: ${entry.detail}`].join("\n")}
													onClick={() => void openFile(entry.ticket.path)}
													onMouseEnter={(e) => hoverFileButton(entry.ticket.path, e.currentTarget)}
													onMouseLeave={scheduleHideHover}
												>
													<strong>{entry.key}</strong>
													<Show when={entry.ticket.title && !entry.ticket.title.toLowerCase().startsWith(entry.key.toLowerCase())}>
														{`: ${entry.ticket.title}`}
													</Show>
												</button>
												<Show when={entry.reason !== "in ticket folder" && listed() && !isFileReadOnly() && !isPathReadOnly(entry.ticket.path)}>
													<button
														type="button"
														class="md-work-unlink"
														title={`Unlink from ${entry.key}`}
														aria-label={`Unlink from ${entry.key}`}
														onClick={() => void unlinkDocumentFromTicket(entry.ticket.path, entry.key, listed()!)}
													>
														<Icon name="close" />
													</button>
												</Show>
											</div>
											<div class="md-insp-work-row-meta">
												<Show when={entry.ticket.status}>
													<span class={`doc-status tone-${toneOf(entry.ticket.status)}`}>{entry.ticket.status}</span>
												</Show>
												<span class="md-work-via" title={entry.detail}>
													{entry.reason}
												</span>
											</div>
										</li>
									)}
								</For>
							</ul>
						</Show>
					</Show>
				</section>
			</Show>

			{/* Section 3.5: Explicit SQL DDL Source (for schema/database docs) */}
			<Show when={sqlSourceInfo()}>
				{(info) => {
					const statusKind = () =>
						!info().rawSource ? "none" : info().missing ? "missing" : info().drifts.length > 0 ? "drift" : "sync";
					const statusLabel = () =>
						statusKind() === "none"
							? "Standalone"
							: statusKind() === "missing"
								? "Missing"
								: statusKind() === "drift"
									? "Drift"
									: "In sync";
					return (
						<section class="md-insp-section md-sql-source" aria-label="SQL source">
							<div class="md-insp-sec-head">
								<button
									type="button"
									class="md-insp-sec-toggle"
									aria-expanded={sqlSourceOpen() ? "true" : "false"}
									onClick={() => setSqlSourceOpen((v) => !v)}
								>
									<Icon name={sqlSourceOpen() ? "chevron-down" : "chevron-right"} />
									<span>SQL source</span>
									<span class={`md-sql-pill ${statusKind()}`}>{statusLabel()}</span>
								</button>
							</div>
							<Show when={sqlSourceOpen()}>
								<div class="md-sql-body">
									<Show
										when={info().rawSource}
										fallback={
											<p class="md-insp-empty">
												No SQL file linked. Link an existing DDL script for drift checks, or generate a 1:1{" "}
												<code>{info().stem}.sql</code> from this table.
											</p>
										}
									>
										<div class="md-sql-link-row">
											<Icon name="database" />
											<Show
												when={info().exists}
												fallback={<span class="md-sql-missing">{info().rawSource} (not found)</span>}
											>
												<button
													type="button"
													class="link md-sql-link"
													title={`Open ${info().rawSource}`}
													onClick={() => void openFile(info().resolvedPath)}
												>
													{info().rawSource}
												</button>
											</Show>
										</div>
										<Show when={info().sharedCount > 0}>
											<p class="md-insp-empty">
												Shared with {info().sharedCount} other {info().sharedCount === 1 ? "doc" : "docs"} (drift checks this doc's table only).
											</p>
										</Show>
										<Show when={info().drifts.length > 0}>
											<ul class="md-sql-drift-list">
												<For each={info().drifts}>
													{(d) => (
														<li>
															<strong>{d.table}</strong>:{" "}
															{[
																d.added.length ? `+${d.added.length} added` : "",
																d.modified.length ? `~${d.modified.length} modified` : "",
																d.dropped.length ? `-${d.dropped.length} dropped` : "",
															]
																.filter(Boolean)
																.join(", ")}
														</li>
													)}
												</For>
											</ul>
										</Show>
									</Show>
									<Show when={!isFileReadOnly()}>
										<div class="md-sql-actions">
											<Show when={info().drifts.length > 0 && info().exists}>
												<button
													type="button"
													class="md-insp-mini-btn"
													title="Update this Markdown table from the linked SQL DDL"
													onClick={() => void generateSchemaDocFromSql(info().resolvedPath, path())}
												>
													Sync from SQL
												</button>
											</Show>
											<Show when={!info().resolvedPath || !isPathReadOnly(info().resolvedPath)}>
												<button
													type="button"
													class="md-insp-mini-btn"
													title={info().rawSource ? "Generate or update SQL DDL from this Markdown table" : `Create ${info().stem}.sql from this Markdown table`}
													onClick={() => void generateSqlFromSchemaDoc(path())}
												>
													{info().rawSource ? "Update SQL" : `Generate ${info().stem}.sql`}
												</button>
											</Show>
											<button
												type="button"
												class="md-insp-mini-btn"
												title="Choose or change the linked SQL file"
												onClick={() => void linkSchemaDocToSql(path())}
											>
												{info().rawSource ? "Change…" : "Link SQL…"}
											</button>
											<Show when={info().rawSource}>
												<button
													type="button"
													class="md-insp-mini-btn"
													title="Remove source: link and make this a standalone table doc"
													onClick={() => void unlinkSchemaDocSql(path())}
												>
													Unlink
												</button>
											</Show>
										</div>
									</Show>
								</div>
							</Show>
						</section>
					);
				}}
			</Show>

			{/* Section 4: Used in Code & Registries (for schema/ docs) */}
			{/* A search that ran out of time is shown too, though it found nothing: no card at all read as "used nowhere". */}
			<Show when={(currentSchemaUsages()?.totalFiles ?? 0) > 0 || currentSchemaUsages()?.timedOut ? currentSchemaUsages() : undefined}>
				{(usages) => {
					const USAGE_GROUP_CAP = 8;
					const filteredGroups = createMemo(() => filterSchemaUsageGroups(usages().groups, usageFilter()));
					const isFiltering = () => usageFilter().trim().length > 0;
					const hasProdUsages = () => usages().groups.some((g) => g.id !== "tests");
					const isGroupOpen = (id: SchemaUsageCategory) => {
						if (isFiltering()) return true;
						const explicit = usageGroupFold()[id];
						if (explicit !== undefined) return !explicit;
						// Fold Tests by default when production code or registries are also present so key usages stay above the fold.
						return !(id === "tests" && hasProdUsages());
					};
					const toggleGroup = (id: SchemaUsageCategory) => {
						const currentlyOpen = isGroupOpen(id);
						setUsageGroupFold((prev) => ({ ...prev, [id]: currentlyOpen }));
					};
					const toggleFileHits = (filePath: string) => {
						const key = canonical(filePath);
						setUsageExpandedFiles((prev) => ({ ...prev, [key]: !prev[key] }));
					};
					const isFileExpanded = (filePath: string) => Boolean(usageExpandedFiles()[canonical(filePath)]);
					return (
						<section class="md-insp-section md-schema-usages" aria-label="Used in code and registries">
							<div class="md-insp-sec-head">
								<button
									type="button"
									class="md-insp-sec-toggle"
									aria-expanded={schemaUsagesOpen() ? "true" : "false"}
									onClick={() => setSchemaUsagesOpen((v) => !v)}
								>
									<Icon name={schemaUsagesOpen() ? "chevron-down" : "chevron-right"} />
									<span>Used in code &amp; registries</span>
									<span
										class="md-insp-count"
										title={`${usages().timedOut ? "At least " : ""}${usages().totalFiles} files · ${usages().totalRefs} references`}
									>
										{usages().totalFiles}
										{usages().timedOut ? "+" : ""}
									</span>
								</button>
								<Show when={usages().totalFiles > 4 || usages().groups.length > 1}>
									<button
										type="button"
										class={["md-insp-mini-btn", { on: usageFilterBox.shown() }]}
										title="Filter these uses by file or snippet"
										aria-label="Filter the uses"
										aria-pressed={usageFilterBox.shown() ? "true" : "false"}
										onClick={() => {
											setSchemaUsagesOpen(true);
											usageFilterBox.open();
										}}
									>
										<Icon name={usageFilter() ? "filter-filled" : "filter"} />
									</button>
								</Show>
								<button
									type="button"
									class="md-insp-mini-btn"
									title={`Open all references to ${usages().ident} in Search`}
									aria-label={`Search workspace for ${usages().ident}`}
									onClick={() => searchFor(usages().ident, { wholeWord: true, exclude: usages().exclude })}
								>
									<Icon name="search" />
								</button>
							</div>
							<Show when={schemaUsagesOpen()}>
								<Show when={usages().timedOut}>
									<p class="md-insp-empty">{unfinishedSearchNote(true, usages().totalFiles, "uses")}</p>
								</Show>
								<Show when={(usages().totalFiles > 4 || usages().groups.length > 1) && usageFilterBox.shown()}>
									<div class="md-usage-filter">
										<Icon name="search" class="md-usage-filter-icon" />
										<FilterBox
											toggle={usageFilterBox}
											class=""
											value={usageFilter()}
											placeholder="Filter files or snippets…"
											label="Filter code and registry usages"
											onInput={setUsageFilter}
										/>
										<Show when={isFiltering()}>
											<button
												type="button"
												class="md-usage-filter-clear"
												data-clears-filter=""
												title="Clear filter"
												aria-label="Clear filter"
												onClick={() => setUsageFilter("")}
											>
												<Icon name="close" />
											</button>
										</Show>
									</div>
								</Show>
								<Show
									when={filteredGroups().length > 0}
									fallback={
										// Nothing is listed without a filter only when the search ran out of time, which is said above.
										<Show when={isFiltering()}>
											<p class="md-insp-empty">No usages match "{usageFilter().trim()}".</p>
										</Show>
									}
								>
									<div class="md-usage-groups">
										<For each={filteredGroups()}>
											{(group) => {
												const open = () => isGroupOpen(group.id);
												const showingAll = () => isFiltering() || Boolean(usageGroupShowAll()[group.id]);
												const visibleItems = () => (showingAll() ? group.items : group.items.slice(0, USAGE_GROUP_CAP));
												const hiddenCount = () => Math.max(0, group.items.length - visibleItems().length);
												return (
													<div class="md-usage-group">
														<button
															type="button"
															class="md-usage-group-head"
															aria-expanded={open() ? "true" : "false"}
															onClick={() => toggleGroup(group.id)}
														>
															<Icon name={open() ? "chevron-down" : "chevron-right"} class="md-usage-twisty" />
															<span class="md-usage-group-label">{group.label}</span>
															<span class="md-usage-group-count">{group.items.length}</span>
														</button>
														<Show when={open()}>
															<ul class="md-usage-list">
																<For each={visibleItems()}>
																	{(item) => {
																		const firstHit = () => item.hits[0];
																		const hasMultiple = () => item.hits.length > 1;
																		const expanded = () => hasMultiple() && (isFileExpanded(item.path) || isFiltering());
																		const openTarget = (line?: number) =>
																			void openFile(item.path, line ? { reveal: { line } } : {});
																		return (
																			<li class="md-usage-row">
																				<div class="md-usage-row-head">
																					<FileMark name={item.fileName} />
																					<button
																						type="button"
																						class="link md-usage-name"
																						title={firstHit() ? `${item.rel}:${firstHit()!.line}` : item.rel}
																						onClick={() => openTarget(firstHit()?.line)}
																						onMouseEnter={(e) =>
																							hoverFileButton(item.path, e.currentTarget, firstHit() ? { line: firstHit()!.line } : undefined)
																						}
																						onMouseLeave={scheduleHideHover}
																					>
																						{item.name}
																					</button>
																					<Show
																						when={item.category !== "registries"}
																						fallback={<span class="md-usage-meta-pill">{item.fileName}</span>}
																					>
																						<Show
																							when={hasMultiple()}
																							fallback={
																								<Show when={firstHit()}>
																									{(hit) => (
																										<button
																											type="button"
																											class="md-usage-line-pill"
																											title={`Jump to line ${hit().line}`}
																											onClick={() => openTarget(hit().line)}
																										>
																											L{hit().line}
																										</button>
																									)}
																								</Show>
																							}
																						>
																							<button
																								type="button"
																								class={["md-usage-refs-btn", { open: expanded() }]}
																								aria-expanded={expanded() ? "true" : "false"}
																								title={`${expanded() ? "Hide" : "Show"} all ${item.hits.length} matching lines in ${item.name}`}
																								onClick={() => toggleFileHits(item.path)}
																							>
																								<span>{item.count} refs</span>
																								<Icon name={expanded() ? "chevron-down" : "chevron-right"} />
																							</button>
																						</Show>
																					</Show>
																				</div>
																				<Show when={item.category !== "registries" && item.dir}>
																					<div class="md-usage-dir" title={item.dir}>
																						{item.dir}
																					</div>
																				</Show>
																				<Show when={!expanded() && firstHit()?.text}>
																					<button
																						type="button"
																						class="md-usage-snippet"
																						title={`Line ${firstHit()!.line}: ${firstHit()!.text}`}
																						onClick={() => openTarget(firstHit()!.line)}
																					>
																						{firstHit()!.text}
																					</button>
																				</Show>
																				<Show when={expanded()}>
																					<ul class="md-usage-hits">
																						<For each={item.hits}>
																							{(hit) => (
																								<li>
																									<button
																										type="button"
																										class="md-usage-hit-btn"
																										title={`${item.rel}:${hit.line} — ${hit.text}`}
																										onClick={() => openTarget(hit.line)}
																									>
																										<span class="md-usage-hit-line">L{hit.line}</span>
																										<span class="md-usage-hit-text">{hit.text || "(match)"}</span>
																									</button>
																								</li>
																							)}
																						</For>
																					</ul>
																				</Show>
																			</li>
																		);
																	}}
																</For>
															</ul>
															<Show when={hiddenCount() > 0}>
																<button
																	type="button"
																	class="md-usage-more"
																	onClick={() => setUsageGroupShowAll((prev) => ({ ...prev, [group.id]: true }))}
																>
																	Show {hiddenCount()} more…
																</button>
															</Show>
														</Show>
													</div>
												);
											}}
										</For>
									</div>
								</Show>
							</Show>
						</section>
					);
				}}
			</Show>

			{/* Section 5: Links Inspector (Backlinks · Outgoing · Unlinked) */}
			<section ref={linksSectionEl} class="md-insp-section cm-md-backlinks cm-md-links-inspector" aria-label="Document links inspector">
				<div class="md-insp-sec-head">
					<button
						type="button"
						class="md-insp-sec-toggle"
						aria-expanded={linksOpen() ? "true" : "false"}
						onClick={() => setLinksOpen((v) => !v)}
					>
						<Icon name={linksOpen() ? "chevron-down" : "chevron-right"} />
						<span>Links</span>
						<span class="md-insp-count">{totalLinksCount()}</span>
					</button>
					<Show when={brokenOutgoingCount() > 0}>
						<button
							type="button"
							class="md-insp-warn-pill"
							title={`${brokenOutgoingCount()} broken outgoing ${brokenOutgoingCount() === 1 ? "link" : "links"}`}
							onClick={() => {
								setLinksOpen(true);
								choosePart("outgoing");
							}}
						>
							<Icon name="warning" />
							<span>{brokenOutgoingCount()}</span>
						</button>
					</Show>
				</div>

				<Show when={linksOpen()}>
					<div class="md-insp-links-tabs" role="tablist" aria-label="Links inspector tabs">
						<button
							type="button"
							role="tab"
							class={{ active: linksTab() === "backlinks" }}
							aria-selected={linksTab() === "backlinks" ? "true" : "false"}
							onClick={() => choosePart("backlinks")}
						>
							<span>Backlinks ({currentBacklinks().length})</span>
						</button>
						<button
							type="button"
							role="tab"
							class={{ active: linksTab() === "outgoing" }}
							aria-selected={linksTab() === "outgoing" ? "true" : "false"}
							onClick={() => choosePart("outgoing")}
						>
							<span>Outgoing ({outgoingLinks().length})</span>
							<Show when={brokenOutgoingCount() > 0}>
								<span class="md-insp-inline-err" title={`${brokenOutgoingCount()} broken outgoing`}>
									<Icon name="warning" />
									<span>{brokenOutgoingCount()}</span>
								</span>
							</Show>
						</button>
						<button
							type="button"
							role="tab"
							class={{ active: linksTab() === "unlinked" }}
							aria-selected={linksTab() === "unlinked" ? "true" : "false"}
							onClick={() => choosePart("unlinked")}
						>
							<span>
								Unlinked ({currentUnlinked().length}
								{currentUnlinkedState().timedOut ? "+" : ""})
							</span>
						</button>
					</div>

					<Show when={linksTab() === "backlinks"}>
						<Show
							when={currentBacklinks().length > 0}
							fallback={<p class="md-insp-empty">No other workspace documents link here yet.</p>}
						>
							<ul>
								<For each={currentBacklinks()}>
									{(from) => (
										<li>
											<div class="md-insp-link-row-head">
												<button
													type="button"
													class="link"
													title={relativeTo(owningRoot(from.path), from.path)}
													onClick={() => void openFile(from.path, { reveal: { line: from.line } })}
													onMouseEnter={(e) => hoverFileButton(from.path, e.currentTarget, { line: from.line })}
													onMouseLeave={scheduleHideHover}
												>
													{called(from.path)}
												</button>
												<span class="md-work-via">L{from.line}</span>
												<Show when={from.places > 1}>
													<span class="md-work-note">{from.places} places</span>
												</Show>
											</div>
											<Show when={from.snippet}>
												<div class="cm-md-link-snippet">{from.snippet}</div>
											</Show>
										</li>
									)}
								</For>
							</ul>
						</Show>
					</Show>

					<Show when={linksTab() === "outgoing"}>
						<Show
							when={outgoingLinks().length > 0}
							fallback={<p class="md-insp-empty">No outgoing links, embeds, or ticket references in this document.</p>}
						>
							<ul>
								<For each={outgoingLinks()}>
									{(item) => (
										<li>
											<div class="md-insp-link-row-head">
												<button
													type="button"
													class="link"
													title={
														item.broken
															? `Broken link on line ${item.line}: ${item.target}`
															: item.resolvedPath
																? relativeTo(owningRoot(item.resolvedPath), item.resolvedPath)
																: item.target
													}
													onClick={() => {
														if (item.kind === "web") {
															void window.open(item.target, "_blank", "noopener");
														} else if (item.broken) {
															jumpToLine(item.line);
														} else if (item.resolvedPath) {
															if (item.heading) void followHeadingInFile(item.resolvedPath, item.heading);
															else void openFile(item.resolvedPath, item.targetLine ? { reveal: { line: item.targetLine } } : {});
														} else if (item.kind === "wiki" || item.kind === "embed") {
															void followWiki(item.target);
														} else {
															void followLink(item.target);
														}
													}}
													onMouseEnter={(e) => {
														if (item.resolvedPath && !item.broken) {
															hoverFileButton(item.resolvedPath, e.currentTarget, { line: item.targetLine });
														}
													}}
													onMouseLeave={scheduleHideHover}
												>
													{item.label}
												</button>
											</div>
											<div class="md-insp-work-row-meta">
												<span class="md-work-via">{item.kind}</span>
												<button
													type="button"
													class="md-insp-mini-btn"
													title={`Jump to line ${item.line} in this document`}
													onClick={() => jumpToLine(item.line)}
												>
													L{item.line}
												</button>
												<Show when={item.broken}>
													<span class="md-insp-broken-pill">
														<Icon name="warning" />
														<span>Broken</span>
													</span>
												</Show>
												<Show when={item.broken && item.instead && !isRead()}>
													<button
														type="button"
														class="md-insp-mini-btn"
														title={`Update broken link to ${item.instead}`}
														onClick={() => {
															if (!item.instead) return;
															const cur = activeMdDoc()?.model.getValue() ?? text();
															const fixed = withLinkFile(cur, item.line, item.target, item.instead);
															if (fixed !== null && fixed !== cur) {
																applyDocTextUpdate(fixed);
																notify(`Fixed broken link to ${item.instead}.`);
															}
														}}
													>
														<Icon name="wand" />
														<span>Fix</span>
													</button>
												</Show>
											</div>
										</li>
									)}
								</For>
							</ul>
						</Show>
					</Show>

					<Show when={linksTab() === "unlinked"}>
						<Show when={currentUnlinkedState().timedOut}>
							<p class="md-insp-empty">{unfinishedSearchNote(true, currentUnlinked().length, "mentions")}</p>
						</Show>
						<Show
							when={currentUnlinked().length > 0}
							fallback={
								// Said only of a search that read every file.
								<Show when={!currentUnlinkedState().timedOut}>
									<p class="md-insp-empty">No unlinked plain-text mentions found in other workspace docs.</p>
								</Show>
							}
						>
							<ul>
								<For each={currentUnlinked()}>
									{(m) => {
										const ownerPath = untrack(() => currentUnlinkedState().path);
										return (
											<li>
												<div class="md-insp-link-row-head">
													<button
														type="button"
														class="link"
														title={`Open ${relativeTo(owningRoot(m.path), m.path)} at line ${m.line}`}
														onClick={() => void openFile(m.path, { reveal: { line: m.line, column: m.column + 1 } })}
														onMouseEnter={(e) => hoverFileButton(m.path, e.currentTarget, { line: m.line })}
														onMouseLeave={scheduleHideHover}
													>
														{called(canonical(m.path))}
													</button>
													<span class="md-work-via">L{m.line}</span>
													<button
														type="button"
														class="md-insp-mini-btn"
														disabled={isPathReadOnly(m.path)}
														title={
															isPathReadOnly(m.path)
																? "Read-only folder — unlock to link this mention"
																: `Convert "${m.matchedText}" into a [[wikilink]] in ${called(canonical(m.path))}`
														}
														onClick={() => void linkifyUnlinkedMention(m, ownerPath)}
													>
														<Icon name="references" />
														<span>Link</span>
													</button>
												</div>
												<Show when={m.snippet}>
													<div class="cm-md-link-snippet">{m.snippet}</div>
												</Show>
											</li>
										);
									}}
								</For>
							</ul>
						</Show>
					</Show>
				</Show>
			</section>

			{/* Portaled Hover Page Preview popover */}
			<Show when={hoverCard()}>
				{(card) => (
					<Portal>
						<div
							ref={hoverCardEl}
							class="md-hover-card"
							style={{ left: `${card().x}px`, top: `${card().y}px`, "max-height": `${card().maxHeight}px` }}
							onMouseEnter={() => {
								cardHovered = true;
								clearTimeout(hideTimer);
							}}
							onMouseLeave={() => {
								cardHovered = false;
								scheduleHideHover();
							}}
						>
							<div class="md-hover-head">
								<button
									type="button"
									class="md-hover-title"
									title={`Open ${card().relPath}`}
									onClick={() => {
										const target = card();
										cancelHover();
										setHoverCard(null);
										if (canonical(target.path) === path() && target.line) {
											jumpToLine(target.line);
											return;
										}
										void openFile(target.path, target.line ? { reveal: { line: target.line } } : {});
									}}
								>
									{card().title}
								</button>
								<Show when={card().status}>
									<span class={`doc-status tone-${card().statusTone ?? "active"}`}>{card().status}</span>
								</Show>
								<Show when={card().badge}>
									<span class="md-hover-badge">{card().badge}</span>
								</Show>
								<span class="md-hover-path">{card().relPath}</span>
							</div>
							<div
								ref={(el: HTMLDivElement) => {
									hoverBodyEl = appMade(el);
									// The card stands outside the editor's host, so it carries the rendered-link guard itself (CTR-03).
									guardRenderedLinks(el);
								}}
								class="md-hover-body md"
								innerHTML={card().html}
								onClick={(e) => {
									const a = (e.target as HTMLElement | null)?.closest?.("a");
									if (!a) return;
									e.preventDefault();
									const href = a.getAttribute("href");
									const basePath = card().path;
									cancelHover();
									setHoverCard(null);
									if (a.dataset.mdTicket) {
										const dest = ticketFile(a.dataset.mdTicket);
										if (dest) void openFile(dest);
										return;
									}
									if (a.dataset.mdWiki) return void followWiki(a.dataset.mdWiki);
									if (!href) return;
									const leads = linkLeads(href, basePath, owningRoot(basePath));
									if (!leads) return;
									if ("web" in leads) return void window.open(leads.web, "_blank", "noopener");
									if ("heading" in leads) return void followHeadingInFile(basePath, leads.heading);
									if (!leads.lines && href.includes("#")) {
										const h = safeDecodeUriComponent(href.slice(href.indexOf("#") + 1));
										if (h) return void followHeadingInFile(leads.file, h);
									}
									void openFile(leads.file, leads.lines ? { reveal: leads.lines } : {});
								}}
							/>
						</div>
					</Portal>
				)}
			</Show>
		</div>
	);
}
