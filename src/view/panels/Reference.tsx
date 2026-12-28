// Categorized SSL Reference panel: live built-ins, classes, obtained objects,
// keywords, operators, types, literals, and special forms from starlims-lsp
// (ADR 0003), organized by the published STARLIMS SSL Reference taxonomy
// (https://mahoskye.github.io/starlims-ssl-reference/) with direct links to
// full documentation, examples, and conceptual guides.
import { appMade } from "../editor/appMade";
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import type { DocFile } from "../../shared/protocol";
import {
	buildReferenceEntries,
	clearReferenceFilterOverrides,
	collapseAllReferenceFolds,
	createReferenceFoldState,
	filterReferenceEntries,
	flattenVisibleReferenceTree,
	groupReferenceTree,
	isFlatReferenceSection,
	isReferenceCategoryExpanded,
	isReferenceSectionExpanded,
	LISTED_LSP_COMPLETION_KINDS,
	matchingGuides,
	nearestReferenceEntries,
	REFERENCE_GUIDES,
	REFERENCE_SECTION_MAP,
	REFERENCE_SECTIONS,
	REFERENCE_SITE_URL,
	referenceUrl,
	relatedGuidesForEntry,
	stepReferenceTree,
	toggleReferenceCategory,
	toggleReferenceSection,
	type LspReferenceCompletion,
	type ReferenceEntry,
	type ReferenceFoldState,
	type ReferenceSectionId,
	type ReferenceSectionMeta,
} from "../../shared/referenceCatalog";
import { redactSecrets } from "../../shared/redact";
import { parseSafeHttpUrl } from "../../shared/safeUrl";
import { createAsyncQuery } from "../asyncQuery";
import { Icon, type IconName } from "../Icon";
import { Menu, type MenuItem } from "../Menu";
import { monaco } from "../editor/monaco";
import { activeEditor } from "../editor/EditorGroup";
import { activeLiveEditor } from "../editor/liveBridge";
import { review } from "../editor/Review";
import { lspReadyEpoch, session } from "../lsp/session";
import { docs } from "../project";
import { activeDoc, canonical, isPathReadOnly, notify, onWorkspaceFullReset, openFile, primaryFolder, state, workspaceResetEpoch } from "../state";
import { focusRowsBelow, IconButton } from "./Rows";
import { docsFolderGlob, searchFor } from "./Search";
import { SectionSplitter } from "./SectionSplitter";
import { recall, remember } from "../graph/canvas";
import { followReplyKeyDown, followReplyLink, renderReply } from "../agent/markdown";
import { serverDown, serverSilent } from "./server";

import { matchingProjectDocsForReference } from "../../shared/editorDocHelpers";
export { matchingProjectDocsForReference };

const SECTION_ICON: Readonly<Record<ReferenceSectionId, IconName>> = Object.freeze(
	Object.assign(Object.create(null), {
		functions: "symbol-method",
		classes: "symbol-class",
		returns: "symbol-structure",
		keywords: "symbol-key",
		operators: "symbol-event",
		types: "symbol-namespace",
		literals: "symbol-constant",
		"special-forms": "code",
		globals: "symbol-variable",
	}),
);

function sectionMeta(id: string): ReferenceSectionMeta | undefined {
	return Object.hasOwn(REFERENCE_SECTION_MAP, id) ? REFERENCE_SECTION_MAP[id as ReferenceSectionId] : undefined;
}

export function isImeComposing(e: Pick<KeyboardEvent, "isComposing" | "keyCode">): boolean {
	return Boolean(e.isComposing || e.keyCode === 229);
}

export function openReferenceUrl(url: string): boolean {
	const safe = parseSafeHttpUrl(url);
	if (!safe) return false;
	if (typeof window === "undefined" || typeof window.open !== "function") return false;
	window.open(safe, "_blank", "noopener,noreferrer");
	return true;
}

let refScratchSeq = 0;

/** Allocates a unique scratch document URI so concurrent Reference requests never collide or close each other's buffer. */
export function nextReferenceScratchUri(root: string): string {
	return monaco.Uri.file(`${root}/.ssl-studio/reference-scratch-${++refScratchSeq}.ssl`).toString();
}

/** Clamps a recalled splitter height into `[min, max]`, falling back when missing or non-numeric. */
export function clampReferenceHeight(raw: string | null, min = 100, max = 520, fallback = 220): number {
	if (raw === null || raw.trim() === "") return fallback;
	const n = Number(raw);
	return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

/** Formats the completion-provided summary used when LSP hover is absent, skipped, or silent. */
export function formatReferenceFallback(entry: Pick<ReferenceEntry, "detail" | "doc">): string {
	const detail = typeof entry.detail === "string" ? entry.detail : "";
	const doc = typeof entry.doc === "string" ? entry.doc : "";
	return [detail ? `\`${detail}\`` : "", doc].filter(Boolean).join("\n\n");
}

/** Resolves what the Reference detail body displays across loading, LSP silence fallback, and resolved hover states. */
export function resolveReferenceDetailContent(opts: {
	entry: Pick<ReferenceEntry, "detail" | "doc"> | null;
	loading: boolean;
	detailText: string | undefined;
	silent: boolean;
}): { silentFallback: boolean; markdown: string | undefined } {
	if (!opts.entry) return { silentFallback: false, markdown: undefined };
	if (opts.loading && opts.silent) {
		return { silentFallback: true, markdown: formatReferenceFallback(opts.entry) };
	}
	if (opts.loading) return { silentFallback: false, markdown: undefined };
	return { silentFallback: false, markdown: opts.detailText ?? "" };
}

/** Formats the no-match message for Reference when entries exist but none match the active query/section. */
export function formatReferenceNoMatchText(filter: string, section: ReferenceSectionId | "all"): string {
	const label = filter.trim() || (section !== "all" ? sectionMeta(section)?.label : "") || "";
	return `No entry matches “${label}”.`;
}

/** Returns true when a Reference scratch document should be closed on the same live LSP epoch. */
export function shouldCloseReferenceScratch(
	uri: string | null,
	startEpoch: number,
	currentEpoch: number,
	lspState: string,
): boolean {
	return Boolean(uri && startEpoch > 0 && currentEpoch === startEpoch && lspState === "running");
}

/** Focuses a `[data-row]` inside a connected Reference tree container; returns false when detached or absent. */
export function focusConnectedTreeRow(
	container: { isConnected?: boolean; querySelectorAll: <E extends Element = Element>(selector: string) => Iterable<E> } | undefined,
	rowKey: string,
): boolean {
	if (!container || !container.isConnected) return false;
	for (const el of container.querySelectorAll<HTMLElement>("[data-row]")) {
		if (el.dataset.row === rowKey && el.isConnected) {
			el.focus();
			el.scrollIntoView?.({ block: "nearest" });
			return true;
		}
	}
	return false;
}

/** Returns true when a panel-level key event should dismiss an open Reference detail pane. */
export function shouldCloseReferenceDetailOnPanelKey(
	e: Pick<KeyboardEvent, "key" | "defaultPrevented"> & Partial<Pick<KeyboardEvent, "isComposing" | "keyCode">>,
	hasOpenDetail: boolean,
): boolean {
	return !isImeComposing({ isComposing: Boolean(e.isComposing), keyCode: e.keyCode ?? 0 }) && e.key === "Escape" && !e.defaultPrevented && hasOpenDetail;
}

/** Handles keyboard navigation and Escape dismissal inside the Reference lookup input with IME composition guards. */
export function handleReferenceFilterKeyDown(
	e: Pick<KeyboardEvent, "key" | "isComposing" | "keyCode" | "preventDefault"> & { currentTarget: Element },
	opts: {
		filter: () => string;
		setFilter: (next: string) => void;
		hasOpenDetail: () => boolean;
		closeDetail: (restoreFocus?: boolean) => void;
		focusBelow?: (from: Element) => boolean;
	},
): boolean {
	if (isImeComposing(e)) return false;
	if (e.key === "ArrowDown" && (opts.focusBelow ?? focusRowsBelow)(e.currentTarget)) {
		e.preventDefault();
		return true;
	}
	if (e.key === "Escape") {
		if (opts.filter()) {
			e.preventDefault();
			opts.setFilter("");
			return true;
		}
		if (opts.hasOpenDetail()) {
			e.preventDefault();
			opts.closeDetail(false);
			return true;
		}
	}
	return false;
}

/** Restores keyboard focus cleanly after closing the Reference detail pane, never dropping focus onto `document.body`. */
export function restoreFocusAfterDetailClose(
	entryRowKey: string,
	tryFocusKey: (key: string) => boolean,
	fallbackKey: string | null,
	focusFilter: () => void,
): "entry" | "fallback" | "filter" {
	if (tryFocusKey(entryRowKey)) return "entry";
	if (fallbackKey && fallbackKey !== entryRowKey && tryFocusKey(fallbackKey)) return "fallback";
	focusFilter();
	return "filter";
}

/** Resolves the `[data-row]` element governing a keyboard/focus target inside `.ref-tree` (including `.ref-sec-web` siblings). */
export function resolveTreeRowElement(
	target: { closest?: <E extends Element = Element>(selector: string) => E | null } | null | undefined,
): HTMLElement | null {
	const direct = target?.closest?.<HTMLElement>("[data-row]");
	if (direct) return direct;
	return target?.closest?.<HTMLElement>(".ref-sec-head-wrap")?.querySelector?.<HTMLElement>("[data-row]") ?? null;
}

/** Inserts a reference identifier into the active visible editable text editor, refusing Read-Only folders and non-text views. */
export function insertReferenceText(label: string): boolean {
	if (state.centerView !== "editors" || review()) {
		notify(`Switch to an editable text view to insert ${label}.`);
		return false;
	}
	const doc = activeDoc();
	if (!doc || doc.binary || !doc.model || doc.model.isDisposed()) {
		notify(`Open an editable text file to insert ${label}.`);
		return false;
	}
	if (isPathReadOnly(doc.path)) {
		notify("Cannot edit a file inside a read-only workspace folder.", "error");
		return false;
	}
	const live = activeLiveEditor();
	if (live) {
		if (isPathReadOnly(live.path)) {
			notify("Cannot edit a file inside a read-only workspace folder.", "error");
			return false;
		}
		if (canonical(live.path) !== canonical(doc.path)) {
			notify(`Switch to an editable text view to insert ${label}.`);
			return false;
		}
		return live.insertText(label);
	}
	const editor = activeEditor();
	const model = editor?.getModel();
	if (!editor || !model || model.isDisposed() || model !== doc.model || !editor.getDomNode()?.offsetParent) {
		notify(`Switch to an editable text view to insert ${label}.`);
		return false;
	}
	if (model.uri?.fsPath && isPathReadOnly(model.uri.fsPath)) {
		notify("Cannot edit a file inside a read-only workspace folder.", "error");
		return false;
	}
	editor.focus();
	editor.trigger("reference", "type", { text: label });
	return true;
}

async function loadReference(root: string): Promise<ReferenceEntry[]> {
	const startWsEpoch = workspaceResetEpoch();
	await session.waitReady();
	if (workspaceResetEpoch() !== startWsEpoch) return [];
	const epoch = lspReadyEpoch();
	const uri = nextReferenceScratchUri(root);
	session.client.notify("textDocument/didOpen", { textDocument: { uri, languageId: "ssl", version: 1, text: "\n" } });
	try {
		const result = await session.request("textDocument/completion", { textDocument: { uri }, position: { line: 0, character: 0 } });
		if (workspaceResetEpoch() !== startWsEpoch) return [];
		const items = Array.isArray(result) ? result : Array.isArray(result?.items) ? result.items : [];
		const lspItems: LspReferenceCompletion[] = [];
		for (const i of items) {
			if (!i || typeof i !== "object") continue;
			if (typeof i.label !== "string" || !i.label.trim()) continue;
			if (typeof i.kind !== "number" || !LISTED_LSP_COMPLETION_KINDS.has(i.kind)) continue;
			const doc =
				typeof i.documentation === "string"
					? i.documentation
					: typeof i.documentation?.value === "string"
						? i.documentation.value
						: undefined;
			lspItems.push({
				label: i.label,
				kind: i.kind,
				detail: typeof i.detail === "string" ? i.detail : undefined,
				doc,
			});
		}
		return buildReferenceEntries(lspItems);
	} finally {
		if (workspaceResetEpoch() === startWsEpoch && shouldCloseReferenceScratch(uri, epoch, lspReadyEpoch(), state.lsp.state)) {
			session.client.notify("textDocument/didClose", { textDocument: { uri } });
		}
	}
}

/**
 * The server's full words on an entry: its hover, which has the signature, each
 * parameter, what it returns, the errors it raises and its caveats. Entries
 * without a `hoverProbe` resolve immediately from their summary without hitting
 * `starlims-lsp`, and the summary stands in when hover is empty or fails.
 */
async function describe(
	entry: Pick<ReferenceEntry, "label" | "detail" | "doc" | "hoverProbe">,
	root: string,
	getEpoch: () => number = lspReadyEpoch,
): Promise<string> {
	const short = () => formatReferenceFallback(entry);
	if (!entry.hoverProbe) return short();
	const probe = entry.hoverProbe;
	const startWsEpoch = workspaceResetEpoch();
	let uri: string | null = null;
	let epoch = 0;
	try {
		await session.waitReady();
		if (workspaceResetEpoch() !== startWsEpoch) return short();
		epoch = getEpoch();
		uri = nextReferenceScratchUri(root);
		session.client.notify("textDocument/didOpen", {
			textDocument: { uri, languageId: "ssl", version: 1, text: probe.text },
		});
		const hover = await session.request("textDocument/hover", {
			textDocument: { uri },
			position: { line: probe.line, character: probe.character },
		});
		if (workspaceResetEpoch() !== startWsEpoch) return short();
		const contents = hover?.contents;
		const parts = Array.isArray(contents) ? contents : contents != null ? [contents] : [];
		const full = parts
			.map((c: any) => (typeof c === "string" ? c : typeof c?.value === "string" ? c.value : ""))
			.filter((s) => s.length > 0)
			.join("\n\n");
		return full.trim() ? full : short();
	} catch {
		return short();
	} finally {
		if (workspaceResetEpoch() === startWsEpoch && shouldCloseReferenceScratch(uri, epoch, getEpoch(), state.lsp.state)) {
			session.client.notify("textDocument/didClose", { textDocument: { uri } });
		}
	}
}

/** The server's words on a Reference entry (exported for deterministic view-assurance tests). */
export const describeReferenceEntry = describe;

/** The server's words on a built-in, for an agent that asked. */
export const describeElement = (name: string, root: string) => {
	const trimmed = name.trim();
	if (!trimmed) return Promise.resolve("");
	return describe(
		{ label: trimmed, hoverProbe: { text: trimmed, line: 0, character: Math.min(1, Math.max(0, trimmed.length - 1)) } },
		root,
	);
};

/** The entries an agent looks through, kept while the language server and the project are the same. */
let looked: { key: string; entries: Promise<ReferenceEntry[]> } | undefined;
const MOST_NAMED = 16;
const MOST_ABOUT = 12;
/** So many words that mean something make a sentence, and so much of it an entry must have to be about it. */
const SENTENCE = 4;
const ABOUT_IT = 0.45;
const bare = (name: string) => name.trim().replace(/^:|\s*(?:\(.*\)|\{.*\});?$/g, "").toLowerCase();

/**
 * What the reference has on what an agent asks (ADR 0078): the server's full words on each entry it names, or else a
 * line on each entry that is about it. A model that could not ask this looked for DoProc in the user's project, and
 * then made files there to find out what SSL is.
 */
export async function referenceSaid(sought: string, root: string, most: number): Promise<{ text: string; found: number }> {
	await session.waitReady();
	const key = `${root}\0${lspReadyEpoch()}\0${workspaceResetEpoch()}`;
	if (looked?.key !== key) looked = { key, entries: loadReference(root) };
	const entries = await looked.entries.catch(() => []);
	// None came: that was the server's trouble, and the next question asks again.
	if (!entries.length) {
		looked = undefined;
		return { text: "The language server did not give its reference. Go by what you were told of SSL, and check the file when it is written.", found: 0 };
	}
	const listed = sought.split(/[,;\n]+/).map((n) => n.trim()).filter(Boolean);
	const names = listed.map(bare).filter(Boolean);
	// Within a sentence a word is a name only when it is written as one: "for rounding" does not ask for `:FOR`, and
	// "round a number" not for the type `number`, whose name is a plain word.
	const words = [...new Set(sought.split(/[\s,;]+/).filter(Boolean))];
	const named = entries.filter((e) => names.includes(bare(e.label)) || (/[^a-z]/.test(e.label) && words.some((w) => w.replace(/\(.*$|[?.]+$/g, "") === e.label))).slice(0, MOST_NAMED);
	if (named.length) {
		const said = await Promise.all(named.map((e) => describe(e, root)));
		const each = Math.floor(most / named.length);
		const none = listed.length > 1 ? listed.filter((n) => /^:?\w+/.test(n) && !/\s/.test(n) && !entries.some((e) => bare(e.label) === bare(n))) : [];
		return { text: [...named.map((e, n) => `${e.label}:\n${said[n]!.trim().slice(0, each)}`), ...(none.length ? [`SSL has no ${none.join(", ")}.`] : [])].join("\n\n"), found: named.length };
	}
	const plain = words.map((w) => w.toLowerCase()).filter((w) => w.length > 2);
	let about = plain.length ? filterReferenceEntries(entries, { query: plain.join(" "), section: "all" }) : [];
	// No entry has every word: those that come nearest. A sentence of which they have little is about none of them, and
	// that is said: given a list it did not ask for, a model asks again in other words, and again.
	if (!about.length) {
		const { near, share, words: count } = nearestReferenceEntries(entries, sought);
		if (!near.length) return { text: `SSL has nothing by that name or about that: ${sought.slice(0, 80)}. Try one plain word on what it is for.`, found: 0 };
		if (count >= SENTENCE && share < ABOUT_IT)
			return {
				text: `The reference has nothing on that, and asking in other words will not change it. It has one entry for each function, class, keyword and operator, and nothing on how a script is put together or run: for that go by what you were told, and by what the check of the file says. Nearest by their words, if one of them is what you mean: ${near.slice(0, 3).map((e) => e.label).join(", ")}.`,
				found: 0,
			};
		about = near.slice(0, MOST_ABOUT);
	}
	const lines = about.slice(0, MOST_ABOUT).map((e) => `- ${e.label}${e.detail && e.detail !== e.label ? `  ${e.detail}` : ""}: ${(e.doc ?? "").split("\n").find((l) => l.trim())?.trim().slice(0, 160) ?? ""}`);
	return { text: [...lines, ...(about.length > MOST_ABOUT ? [`and ${about.length - MOST_ABOUT} more: ask by a name, or with one more word`] : [])].join("\n"), found: about.length };
}

/** Reactive Reference panel controller shared by `Reference()` and deterministic Solid 2.0.3 assurance tests. */
export function createReferencePanelState(refs?: {
	treeEl?: () => { isConnected?: boolean; querySelectorAll: <E extends Element = Element>(selector: string) => Iterable<E> } | undefined;
	filterEl?: () => { isConnected?: boolean; focus: () => void } | undefined;
}) {
	let disposed = false;
	onCleanup(() => {
		disposed = true;
	});

	const [filter, setFilter] = createSignal("");
	const [sectionFilter, setSectionFilter] = createSignal<ReferenceSectionId | "all">("all");
	const [open, setOpen] = createSignal<ReferenceEntry | null>(null);
	// At rest, keep Functions expanded so its 17 domain categories are immediately scannable while other sections stay compact.
	const [folds, setFolds] = createSignal<ReferenceFoldState>(createReferenceFoldState());
	const [activeTreeKey, setActiveTreeKey] = createSignal<string | null>(null);
	const [wsResetTick, setWsResetTick] = createSignal(workspaceResetEpoch());

	const clearOpen = () => setOpen(null);
	const wsRoot = createMemo(() => primaryFolder()?.path ?? state.workspace?.root ?? "");
	onCleanup(
		onWorkspaceFullReset(() => {
			setWsResetTick(workspaceResetEpoch());
			clearOpen();
			setActiveTreeKey(null);
		}),
	);
	createEffect(
		() => wsRoot(),
		() => {
			clearOpen();
			setActiveTreeKey(null);
		},
		{ defer: true },
	);

	// Clear manual collapse overrides whenever the query or section filter changes so new matches auto-expand cleanly.
	createEffect(
		() => `${filter().trim()}\0${sectionFilter()}`,
		() => {
			setFolds((prev) => clearReferenceFilterOverrides(prev));
		},
		{ defer: true },
	);

	const [detailH, setDetailH] = createSignal(clampReferenceHeight(recall("reference.detail.h"), 100, 520, 220));
	const resizeDetail = (delta: number) => {
		const next = Math.max(100, Math.min(520, detailH() + delta));
		setDetailH(next);
		remember("reference.detail.h", String(Math.round(next)));
	};
	const resetDetail = () => {
		setDetailH(220);
		remember("reference.detail.h", "220");
	};

	const activeReadOnly = createMemo(() => {
		void state.kindVersion;
		const doc = activeDoc();
		return Boolean(doc && !doc.binary && isPathReadOnly(doc.path));
	});

	const [reference, { refetch }] = createAsyncQuery(
		() => {
			const epoch = lspReadyEpoch();
			const root = wsRoot();
			const reset = wsResetTick();
			return state.lsp.state === "running" && epoch > 0 && root ? `${root}\0${epoch}\0${reset}` : false;
		},
		(key) => {
			const root = key.slice(0, key.indexOf("\0"));
			return loadReference(root).then(
				(entries) => ({ entries, error: "" }),
				(e) => ({ entries: [] as ReferenceEntry[], error: redactSecrets(String(e?.message ?? e)) }),
			);
		},
	);

	const entries = () => reference()?.entries ?? [];
	const hasQuery = () => Boolean(filter().trim());
	const isFiltering = () => hasQuery() || sectionFilter() !== "all";

	const detailKey = createMemo(() => {
		const cur = open();
		const root = wsRoot();
		const reset = wsResetTick();
		if (!cur || !root) return false as const;
		const epoch = lspReadyEpoch();
		if (!cur.hoverProbe || state.lsp.state !== "running" || epoch <= 0) return `local\0${reset}\0${cur.key}`;
		return `${root}\0${epoch}\0${reset}\0${cur.key}`;
	});

	const [details] = createAsyncQuery(detailKey, (key) => {
		const cur = untrack(open);
		const root = untrack(wsRoot);
		if (!cur || !root) return "";
		if (key.startsWith("local\0")) return formatReferenceFallback(cur);
		return describe(cur, root).catch(() => formatReferenceFallback(cur));
	});

	const detailView = createMemo(() =>
		resolveReferenceDetailContent({
			entry: open(),
			loading: details.loading,
			detailText: details(),
			silent: Boolean(serverSilent()),
		}),
	);
	const silentDetailFallback = () => detailView().silentFallback;
	const shownDetailMarkdown = () => detailView().markdown;

	const sectionCounts = createMemo(() => {
		const counts = Object.assign(Object.create(null), {
			functions: 0,
			classes: 0,
			returns: 0,
			keywords: 0,
			operators: 0,
			types: 0,
			literals: 0,
			"special-forms": 0,
			globals: 0,
		}) as Record<ReferenceSectionId, number>;
		for (const e of entries()) {
			if (Object.hasOwn(counts, e.section)) counts[e.section]++;
		}
		return counts;
	});

	const shown = createMemo(() =>
		filterReferenceEntries(entries(), {
			query: filter(),
			section: sectionFilter(),
		}),
	);

	const tree = createMemo(() => groupReferenceTree(shown(), filter()));

	const visibleGuides = createMemo(() => {
		if (sectionFilter() !== "all") return [];
		return matchingGuides(filter());
	});

	const relatedDocs = createMemo(() => {
		const cur = open();
		return cur ? matchingProjectDocsForReference(cur.label, docs()) : { snippets: [] as DocFile[], notes: [] as DocFile[] };
	});

	const relatedGuides = createMemo(() => {
		const cur = open();
		return cur ? relatedGuidesForEntry(cur) : [];
	});

	const isSectionExpanded = (id: string) => isReferenceSectionExpanded(folds(), id, isFiltering());
	const isCategoryExpanded = (key: string) => isReferenceCategoryExpanded(folds(), key, hasQuery());

	const toggleSection = (id: string) => {
		setFolds((prev) => toggleReferenceSection(prev, id, isFiltering()));
	};

	const toggleCategory = (key: string) => {
		setFolds((prev) => toggleReferenceCategory(prev, key, hasQuery()));
	};

	const collapseAll = () => {
		const secIds = [...tree().map((s) => s.meta.id), ...(visibleGuides().length > 0 ? ["guides"] : [])];
		const catKeys = tree().flatMap((s) => s.categories.map((c) => c.key));
		setFolds(collapseAllReferenceFolds(secIds, catKeys, isFiltering(), hasQuery()));
	};

	const visibleTreeItems = createMemo(() =>
		flattenVisibleReferenceTree(tree(), visibleGuides(), isSectionExpanded, isCategoryExpanded),
	);

	const effectiveActiveTreeKey = createMemo(() => {
		const items = visibleTreeItems();
		if (!items.length) return null;
		const cur = activeTreeKey();
		if (cur && items.some((it) => it.key === cur)) return cur;
		return items[0]!.key;
	});

	const focusTreeKey = (rowKey: string): boolean => {
		if (!focusConnectedTreeRow(refs?.treeEl?.(), rowKey)) return false;
		setActiveTreeKey(rowKey);
		return true;
	};

	const closeDetail = (restoreFocus = false) => {
		const prev = open();
		setOpen(null);
		if (restoreFocus && prev) {
			queueMicrotask(() => {
				if (disposed) return;
				restoreFocusAfterDetailClose(
					`entry:${prev.key}`,
					focusTreeKey,
					untrack(effectiveActiveTreeKey),
					() => {
						const filterInput = refs?.filterEl?.();
						if (filterInput?.isConnected) filterInput.focus();
					},
				);
			});
		}
	};

	const onTreeKeyDown = (e: KeyboardEvent) => {
		if (isImeComposing(e)) return;
		if (e.key === "Escape" && !e.defaultPrevented && open()) {
			e.preventDefault();
			closeDetail(true);
			return;
		}
		if (e.ctrlKey || e.metaKey || e.altKey) return;
		const target = e.target as HTMLElement | null;
		const rowEl = resolveTreeRowElement(target);
		if (!rowEl) return;
		const inNestedControl = target !== rowEl;
		if (inNestedControl && e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
		const rowKey = rowEl.dataset.row ?? "";
		const items = visibleTreeItems();
		const idx = items.findIndex((it) => it.key === rowKey);
		if (idx < 0) return;
		const step = stepReferenceTree(items, idx, e.key);
		if (step.action === "none") return;
		e.preventDefault();
		if (step.action === "toggle") {
			const item = items[step.index]!;
			if (item.kind === "section" && item.sectionId) toggleSection(item.sectionId);
			else if (item.kind === "category" && item.categoryKey) toggleCategory(item.categoryKey);
			return;
		}
		const nextItem = items[step.index];
		if (nextItem) focusTreeKey(nextItem.key);
	};

	return {
		filter,
		setFilter,
		sectionFilter,
		setSectionFilter,
		open,
		setOpen,
		folds,
		activeTreeKey,
		setActiveTreeKey,
		detailH,
		resizeDetail,
		resetDetail,
		activeReadOnly,
		reference,
		refetch,
		entries,
		hasQuery,
		isFiltering,
		details,
		silentDetailFallback,
		shownDetailMarkdown,
		sectionCounts,
		shown,
		tree,
		visibleGuides,
		relatedDocs,
		relatedGuides,
		isSectionExpanded,
		isCategoryExpanded,
		toggleSection,
		toggleCategory,
		collapseAll,
		visibleTreeItems,
		effectiveActiveTreeKey,
		focusTreeKey,
		closeDetail,
		onTreeKeyDown,
	};
}

export function Reference() {
	let treeEl: HTMLDivElement | undefined;
	let filterEl: HTMLInputElement | undefined;
	const {
		filter,
		setFilter,
		sectionFilter,
		setSectionFilter,
		open,
		setOpen,
		setActiveTreeKey,
		detailH,
		resizeDetail,
		resetDetail,
		activeReadOnly,
		reference,
		refetch,
		entries,
		isFiltering,
		silentDetailFallback,
		shownDetailMarkdown,
		sectionCounts,
		tree,
		visibleGuides,
		relatedDocs,
		relatedGuides,
		isSectionExpanded,
		isCategoryExpanded,
		toggleSection,
		toggleCategory,
		collapseAll,
		effectiveActiveTreeKey,
		closeDetail,
		onTreeKeyDown,
	} = createReferencePanelState({
		treeEl: () => treeEl,
		filterEl: () => filterEl,
	});

	const findInDocs = (label: string) => {
		searchFor(label, { include: docsFolderGlob(), exclude: "" });
	};
	const findUsages = (label: string) => {
		searchFor(label, { wholeWord: true, include: "", exclude: "" });
	};
	const insert = (label: string) => {
		insertReferenceText(label);
	};

	const sectionFilterMenuItems = (): MenuItem[] => {
		const counts = sectionCounts();
		const active = sectionFilter();
		const items: MenuItem[] = [
			{
				label: "All Sections",
				keys: entries().length ? String(entries().length) : undefined,
				checked: active === "all",
				run: () => setSectionFilter("all"),
			},
			"separator",
			...REFERENCE_SECTIONS.map((sec) => ({
				label: sec.label,
				keys: counts[sec.id] ? String(counts[sec.id]) : undefined,
				checked: active === sec.id,
				run: () => setSectionFilter(sec.id),
			})),
		];
		if (active !== "all") {
			items.push("separator", { label: "Clear Section Filter", run: () => setSectionFilter("all") });
		}
		return items;
	};

	const guidesMenuItems = (): MenuItem[] => [
		...REFERENCE_GUIDES.map((g) => ({
			label: g.title,
			run: () => openReferenceUrl(g.url),
		})),
		"separator",
		{
			label: "Open SSL Reference Home",
			run: () => openReferenceUrl(REFERENCE_SITE_URL),
		},
	];

	const breadcrumbOf = (entry: ReferenceEntry) => {
		const secLabel = sectionMeta(entry.section)?.label ?? "";
		const parts = secLabel ? [secLabel] : [];
		if (entry.category && entry.category !== secLabel && entry.category !== "Core Types") {
			parts.push(entry.category);
		}
		if (entry.subcategory) parts.push(entry.subcategory);
		return parts.join(" › ");
	};

	/** Why the list is empty, and whether trying again can help. */
	const empty = (): { text: string; retry?: boolean } => {
		if (serverDown()) return { text: `${serverDown()} The reference comes from it.` };
		if (serverSilent() && !entries().length) return { text: `${serverSilent()} The reference comes from it.` };
		if ((reference.loading || (state.lsp.state === "running" && lspReadyEpoch() === 0)) && !entries().length) {
			return { text: "Loading the reference…" };
		}
		if (reference()?.error) return { text: `The reference could not be loaded: ${redactSecrets(reference()!.error)}`, retry: true };
		if (!entries().length) return { text: "The language server sent no reference entries.", retry: true };
		return { text: formatReferenceNoMatchText(filter(), sectionFilter()) };
	};

	const renderEntryRow = (e: ReferenceEntry, level: 2 | 3) => {
		const rowKey = `entry:${e.key}`;
		const selected = () => open()?.key === e.key;
		return (
			<div
				class={`ref-row${selected() ? " selected" : ""}`}
				role="treeitem"
				aria-level={level}
				aria-selected={selected() ? "true" : "false"}
				data-row={rowKey}
				tabindex={effectiveActiveTreeKey() === rowKey ? 0 : -1}
				title={e.secondary ? `${e.label} — ${e.secondary}` : e.detail ? `${e.label}: ${e.detail}` : e.label}
				onClick={() => {
					setActiveTreeKey(rowKey);
					setOpen(e);
				}}
				onKeyDown={(ev) => {
					if (isImeComposing(ev) || ev.target !== ev.currentTarget) return;
					if (ev.key === "Enter" || ev.key === " ") {
						ev.preventDefault();
						setOpen(e);
					}
				}}
			>
				<Icon name={SECTION_ICON[e.section] ?? "code"} class="ref-row-icon" />
				<span class="ref-row-label">{e.label}</span>
				<Show when={e.secondary}>
					<span class="ref-row-meta">{e.secondary}</span>
				</Show>
				<div class="ref-row-acts">
					<button
						type="button"
						class="ref-row-act"
						title={`Open ${e.label} on SSL Reference`}
						aria-label={`Open ${e.label} documentation online`}
						onClick={(ev) => {
							ev.stopPropagation();
							openReferenceUrl(e.docUrl);
						}}
					>
						<Icon name="globe" />
					</button>
				</div>
			</div>
		);
	};

	return (
		<div
			class="panel-body"
			data-panel="reference"
			onKeyDown={(e) => {
				if (shouldCloseReferenceDetailOnPanelKey(e, Boolean(open()))) {
					e.preventDefault();
					closeDetail(true);
				}
			}}
		>
			<div class="panel-title">
				<span>Reference</span>
				<span class="spacer" />
				<div class="ref-head-acts">
					<Menu
						floating
						class="docs-filter-menu"
						label="SSL Reference Guides and Online Site"
						title="Open SSL Reference Guides & GitHub Pages site"
						items={guidesMenuItems}
					>
						<Icon name="book" />
					</Menu>
					<button
						type="button"
						class="ref-head-btn"
						data-ref-collapse-all="true"
						title="Collapse all sections"
						aria-label="Collapse all reference sections"
						onClick={collapseAll}
					>
						<Icon name="collapse-all" />
					</button>
					<Menu
						floating
						class={sectionFilter() !== "all" ? "docs-filter-menu on" : "docs-filter-menu"}
						label={sectionFilter() !== "all" && sectionMeta(sectionFilter()) ? `Filter section: ${sectionMeta(sectionFilter())!.label}` : "Filter by section"}
						title="Filter Reference by language section"
						items={sectionFilterMenuItems}
					>
						<Icon name={sectionFilter() !== "all" ? "filter-filled" : "filter"} />
					</Menu>
				</div>
			</div>

			<input
				class="filter"
				ref={filterEl}
				data-autofocus=""
				autocomplete="off"
				spellcheck="false"
				aria-label="Filter the reference"
				placeholder={entries().length ? `Filter ${entries().length} entries, categories, or guides…` : "Filter reference…"}
				value={filter()}
				onInput={(e) => setFilter(e.currentTarget.value)}
				onKeyDown={(e) => {
					handleReferenceFilterKeyDown(e, {
						filter,
						setFilter,
						hasOpenDetail: () => Boolean(open()),
						closeDetail,
					});
				}}
			/>

			<Show when={sectionFilter() !== "all" ? sectionMeta(sectionFilter()) : undefined}>
				{(sec) => (
					<div class="docs-filter-chips ref-filter-chips" role="group" aria-label="Active Reference section filter">
						<button
							type="button"
							class="docs-tag-active"
							title="Clear section filter"
							onClick={() => setSectionFilter("all")}
						>
							<span>{sec().label}</span>
							<Icon name="close" />
						</button>
					</div>
				)}
			</Show>

			<Show when={open()}>
				{(entry) => (
					<>
						<div
							class="reference-detail"
							role="region"
							aria-label={`About ${entry().label}`}
							style={{ height: `${detailH()}px` }}
							onKeyDown={(ev) => {
								if (!isImeComposing(ev) && ev.key === "Escape" && !ev.defaultPrevented) {
									ev.preventDefault();
									closeDetail(true);
								}
							}}
						>
							<div class="reference-head">
								<Icon name={SECTION_ICON[entry().section] ?? "code"} class="ref-detail-icon" />
								<strong class="ref-detail-title">{entry().label}</strong>
								<span class="spacer" />
								<Show when={entry().insertText}>
									<button
										type="button"
										class="ref-insert-btn"
										disabled={activeReadOnly()}
										title={activeReadOnly() ? "Unlock this read-only folder to insert into the active file" : "Insert at the cursor"}
										onClick={() => insert(entry().insertText!)}
									>
										Insert
									</button>
								</Show>
								<IconButton label="Close the description" icon="close" onClick={() => closeDetail(true)} />
							</div>

							<div class="ref-breadcrumb">
								<span class="ref-crumb-pill">{breadcrumbOf(entry())}</span>
								<Show when={entry().secondary}>
									<span class="ref-crumb-meta">{entry().secondary}</span>
								</Show>
							</div>

							<div class="reference-actions">
								<button
									type="button"
									class="agent-ctx-chip"
									title={`Search project docs for ${entry().label}`}
									onClick={() => findInDocs(entry().label)}
								>
									<Icon name="search" />
									<span>Find in Docs</span>
								</button>
								<button
									type="button"
									class="agent-ctx-chip"
									title={`Find usages of ${entry().label} across the workspace`}
									onClick={() => findUsages(entry().label)}
								>
									<Icon name="references" />
									<span>Find usages</span>
								</button>
								<button
									type="button"
									class="agent-ctx-chip ref-docs-chip"
									data-ref-open-docs="true"
									title={`Open ${entry().docUrl}`}
									onClick={() => openReferenceUrl(entry().docUrl)}
								>
									<Icon name="globe" />
									<span>Full docs</span>
								</button>
							</div>

							<Show when={silentDetailFallback()}>
								<p class="hint ref-silent-note" data-ref-silent-note="true">
									Showing summary — language server is not answering.
								</p>
							</Show>

							<Show when={shownDetailMarkdown() !== undefined} fallback={<p class="hint">Loading the description…</p>}>
								<Show
									when={shownDetailMarkdown()?.trim()}
									fallback={
										<p class="hint">
											See full details, type behavior, and examples for <strong>{entry().label}</strong> on the{" "}
											<button type="button" class="link" onClick={() => openReferenceUrl(entry().docUrl)}>
												SSL Reference site
											</button>
											.
										</p>
									}
								>
									{(md) => (
										/* The server's own Markdown, cleaned like any other: lists of parameters and errors read as lists. */
										<div
											ref={appMade}
											class="md reference-doc"
											innerHTML={renderReply(md())}
											onClick={(e) => void followReplyLink(e)}
											onKeyDown={followReplyKeyDown}
										/>
									)}
								</Show>
							</Show>

							<Show when={relatedGuides().length > 0}>
								<div class="ref-related-block">
									<span class="ref-related-heading">Related guides</span>
									<div class="ref-related-list">
										<For each={relatedGuides()}>
											{(g) => (
												<button
													type="button"
													class="link ref-related-link"
													title={g.summary}
													onClick={() => openReferenceUrl(g.url)}
												>
													<Icon name="book" />
													<span>{g.title}</span>
												</button>
											)}
										</For>
									</div>
								</div>
							</Show>

							<Show when={relatedDocs().snippets.length || relatedDocs().notes.length}>
								<div class="reference-project-links">
									<Show when={relatedDocs().snippets.length}>
										<div class="ref-related-group">
											<span class="ref-related-heading">Kept snippets</span>
											<For each={relatedDocs().snippets.slice(0, 6)}>
												{(doc) => (
													<button
														type="button"
														class="link ref-related-link"
														title={doc.summary ? `${doc.title || doc.name} — ${doc.summary}` : doc.name}
														onClick={() => void openFile(doc.path)}
													>
														<Icon name="notebook-template" />
														<span>{doc.title || doc.name}</span>
													</button>
												)}
											</For>
										</div>
									</Show>
									<Show when={relatedDocs().notes.length}>
										<div class="ref-related-group">
											<span class="ref-related-heading">Decisions &amp; reference notes</span>
											<For each={relatedDocs().notes.slice(0, 6)}>
												{(doc) => (
													<button
														type="button"
														class="link ref-related-link"
														title={doc.summary ? `${doc.title || doc.name} — ${doc.summary}` : doc.name}
														onClick={() => void openFile(doc.path)}
													>
														<Icon name={doc.kind === "decisions" ? "lightbulb" : "note"} />
														<span>
															{doc.title || doc.name}
															{doc.status ? ` (${doc.status})` : ""}
														</span>
													</button>
												)}
											</For>
										</div>
									</Show>
								</div>
							</Show>
						</div>
						<SectionSplitter
							label="Height of the reference description"
							value={detailH()}
							min={100}
							max={520}
							onDrag={resizeDetail}
							onReset={resetDetail}
						/>
					</>
				)}
			</Show>

			<Show when={tree().length === 0}>
				<div class="ref-empty">
					<p class="hint">
						{empty().text}{" "}
						<Show when={empty().retry}>
							<button type="button" class="link" onClick={() => void refetch()}>
								Try again
							</button>
						</Show>
						<Show when={isFiltering() && entries().length > 0}>
							<button
								type="button"
								class="link"
								data-clears-filter=""
								onClick={() => {
									setFilter("");
									setSectionFilter("all");
								}}
							>
								Clear filter
							</button>
						</Show>
					</p>
					<Show when={visibleGuides().length === 0}>
						<button type="button" class="link ref-empty-web" onClick={() => openReferenceUrl(REFERENCE_SITE_URL)}>
							<Icon name="globe" />
							<span>Browse SSL Reference online</span>
						</button>
					</Show>
				</div>
			</Show>

			<Show when={tree().length > 0 || visibleGuides().length > 0}>
				<div
					ref={treeEl}
					class="ref-tree"
					role="tree"
					data-rows=""
					aria-label="SSL Reference catalog"
					onFocusIn={(ev) => {
						const row = resolveTreeRowElement(ev.target as HTMLElement | null);
						if (row?.dataset.row) setActiveTreeKey(row.dataset.row);
					}}
					onKeyDown={onTreeKeyDown}
				>
					<For each={tree()}>
						{(sec) => {
							const secRowKey = `sec:${sec.meta.id}`;
							const expanded = () => isSectionExpanded(sec.meta.id);
							const singleFlatCategory = () => isFlatReferenceSection(sec);
							return (
								<div class="ref-sec" data-ref-section={sec.meta.id}>
									<div class="ref-sec-head-wrap">
										<button
											type="button"
											class="ref-sec-head"
											role="treeitem"
											aria-level={1}
											aria-expanded={expanded() ? "true" : "false"}
											data-row={secRowKey}
											tabindex={effectiveActiveTreeKey() === secRowKey ? 0 : -1}
											title={sec.meta.description}
											onClick={() => {
												setActiveTreeKey(secRowKey);
												toggleSection(sec.meta.id);
											}}
										>
											<Icon name={expanded() ? "chevron-down" : "chevron-right"} class="ref-chev" />
											<Icon name={SECTION_ICON[sec.meta.id] ?? "code"} class="ref-sec-icon" />
											<span class="ref-sec-label">{sec.meta.label}</span>
											<span class="ref-count">{sec.total}</span>
										</button>
										<button
											type="button"
											class="ref-sec-web"
											title={`Open ${sec.meta.label} index on SSL Reference`}
											aria-label={`Open ${sec.meta.label} index online`}
											onClick={(ev) => {
												ev.stopPropagation();
												openReferenceUrl(referenceUrl(sec.meta.path));
											}}
										>
											<Icon name="globe" />
										</button>
									</div>

									<Show when={expanded()}>
										<div class="ref-sec-body" role="group">
											<Show
												when={!singleFlatCategory()}
												fallback={
													<For each={sec.categories[0]!.entries}>
														{(e) => renderEntryRow(e, 2)}
													</For>
												}
											>
												<For each={sec.categories}>
													{(cat) => {
														const catRowKey = `cat:${cat.key}`;
														const catOpen = () => isCategoryExpanded(cat.key);
														return (
															<div class="ref-cat" data-ref-category={cat.key}>
																<button
																	type="button"
																	class="ref-cat-head"
																	role="treeitem"
																	aria-level={2}
																	aria-expanded={catOpen() ? "true" : "false"}
																	data-row={catRowKey}
																	tabindex={effectiveActiveTreeKey() === catRowKey ? 0 : -1}
																	onClick={() => {
																		setActiveTreeKey(catRowKey);
																		toggleCategory(cat.key);
																	}}
																>
																	<Icon name={catOpen() ? "chevron-down" : "chevron-right"} class="ref-chev" />
																	<span class="ref-cat-label">{cat.label}</span>
																	<span class="ref-count subtle">{cat.total}</span>
																</button>
																<Show when={catOpen()}>
																	<div class="ref-cat-body" role="group">
																		<Show
																			when={cat.subcategories.length > 0}
																			fallback={
																				<For each={cat.entries}>
																					{(e) => renderEntryRow(e, 3)}
																				</For>
																			}
																		>
																			<For each={cat.subcategories}>
																				{(sub) => (
																					<div class="ref-subcat">
																						<div class="ref-subcat-head">
																							<span>{sub.label}</span>
																							<span class="ref-count subtle">{sub.entries.length}</span>
																						</div>
																						<For each={sub.entries}>
																							{(e) => renderEntryRow(e, 3)}
																						</For>
																					</div>
																				)}
																			</For>
																		</Show>
																	</div>
																</Show>
															</div>
														);
													}}
												</For>
											</Show>
											<Show when={sec.meta.id === "globals" && !filter().trim()}>
												<div class="ref-globals-note" data-ref-globals-note="true">
													<p>
														Only <code>Request</code> and <code>Response</code> here are platform objects; the rest are base v12{" "}
														<code>SystemInit</code> <code>:PUBLIC</code>s (customized installs may differ — check uncertain names
														with <code>IsDefined()</code>).
													</p>
													<p>
														<button
															type="button"
															class="link ref-note-link"
															onClick={() => openReferenceUrl(referenceUrl("guides/predefined-globals/#status-names"))}
														>
															Status names
														</button>{" "}
														(<code>Done</code>, <code>Logged</code>, <code>Released</code>, …) are installation-specific{" "}
														<code>:PUBLIC</code>s whose values may differ from their variable names.
													</p>
													<p>
														<button
															type="button"
															class="link ref-note-link"
															onClick={() => openReferenceUrl(referenceUrl("guides/predefined-globals/#names-that-are-not-predefined"))}
														>
															Not predefined on base v12:
														</button>{" "}
														<code>CR</code>, <code>LF</code>, <code>TAB</code>, <code>sTab</code>, <code>sDQ</code>,{" "}
														<code>sSQ</code>, <code>MYUSERID</code>, <code>MYLANGID</code>, <code>MYDEPT</code>,{" "}
														<code>MYSITE</code>.
													</p>
												</div>
											</Show>
										</div>
									</Show>
								</div>
							);
						}}
					</For>

					<Show when={visibleGuides().length > 0}>
						<div class="ref-sec" data-ref-section="guides">
							<div class="ref-sec-head-wrap">
								<button
									type="button"
									class="ref-sec-head"
									role="treeitem"
									aria-level={1}
									aria-expanded={isSectionExpanded("guides") ? "true" : "false"}
									data-row="sec:guides"
									tabindex={effectiveActiveTreeKey() === "sec:guides" ? 0 : -1}
									title="Conceptual guides on the STARLIMS SSL Reference site"
									onClick={() => {
										setActiveTreeKey("sec:guides");
										toggleSection("guides");
									}}
								>
									<Icon name={isSectionExpanded("guides") ? "chevron-down" : "chevron-right"} class="ref-chev" />
									<Icon name="book" class="ref-sec-icon" />
									<span class="ref-sec-label">Guides</span>
									<span class="ref-count">{visibleGuides().length}</span>
								</button>
								<button
									type="button"
									class="ref-sec-web"
									title="Open STARLIMS SSL Reference home"
									aria-label="Open STARLIMS SSL Reference website"
									onClick={(ev) => {
										ev.stopPropagation();
										openReferenceUrl(REFERENCE_SITE_URL);
									}}
								>
									<Icon name="globe" />
								</button>
							</div>
							<Show when={isSectionExpanded("guides")}>
								<div class="ref-sec-body" role="group">
									<For each={visibleGuides()}>
										{(g) => {
											const guideKey = `guide:${g.id}`;
											return (
												<button
													type="button"
													class="ref-row ref-guide-row"
													role="treeitem"
													aria-level={2}
													data-row={guideKey}
													tabindex={effectiveActiveTreeKey() === guideKey ? 0 : -1}
													title={`${g.title} — ${g.summary}`}
													onClick={() => {
														setActiveTreeKey(guideKey);
														openReferenceUrl(g.url);
													}}
												>
													<Icon name="book" class="ref-row-icon" />
													<span class="ref-row-label">{g.title}</span>
													<Icon name="globe" class="ref-guide-ext" />
												</button>
											);
										}}
									</For>
								</div>
							</Show>
						</div>
					</Show>

					<div class="ref-site-foot">
						<button
							type="button"
							class="link ref-site-link"
							data-ref-site-link="true"
							title={REFERENCE_SITE_URL}
							onClick={() => openReferenceUrl(REFERENCE_SITE_URL)}
						>
							<Icon name="globe" />
							<span>STARLIMS SSL Reference (v11 / v12)</span>
						</button>
					</div>
				</div>
			</Show>
		</div>
	);
}
