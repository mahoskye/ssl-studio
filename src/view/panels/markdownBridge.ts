// Lightweight reactive bridge between Markdown editors (Live, Read, Source)
// and the shared right-hand Document panel (Info | Outline tabs).
// Pure helpers here have zero browser/Monaco dependencies so they can be unit-tested directly.
import { createSignal } from "solid-js";
import { alignLines, LINE_CAME, LINE_GONE, LINE_SAME } from "../../shared/lineDiff";
import { behindMarks, placeInWord } from "../../shared/markdownText";
import { dirName, isInside, resolvePath } from "../../shared/paths";
import { GOVERNANCE_PROPERTY_KEYS } from "../editor/markdownHtml";
import { recall, remember } from "../graph/canvas";

export type MarkdownPanelTab = "info" | "outline";
export type MarkdownInspectorFocus = "properties" | "yaml" | "work" | "links";
export type MarkdownLinksTab = "backlinks" | "outgoing" | "unlinked";

export type MarkdownPanelTabRequest = {
	tab: MarkdownPanelTab;
	focus?: MarkdownInspectorFocus;
	seq: number;
};

export type MarkdownLinksSummary = {
	path: string;
	backlinks: number;
	outgoing: number;
	unlinked: number;
	broken: number;
	total: number;
};

export type InspectorPropertyFact = {
	key: string;
	values: string[];
};

export type CompactHeaderMeta = {
	ticketLabel: string;
	statusLabel: string;
	hasLeftMeta: boolean;
	linksLabel: string;
	brokenCount: number;
	linksTitle: string;
};

export const MD_PANEL_TAB_KEY = "md.panel.tab";

const GOVERNANCE_KEY_SET: ReadonlySet<string> = new Set(GOVERNANCE_PROPERTY_KEYS.map((k) => k.toLowerCase()));

/** Parses a persisted Markdown panel tab value, returning null when unset or invalid. */
export function parseMarkdownPanelTab(raw: string | null | undefined): MarkdownPanelTab | null {
	if (raw === "info" || raw === "outline") return raw;
	return null;
}

/**
 * Resolves which Document panel tab should show for a Markdown file:
 * - Honors whatever tab the user explicitly chose last (`stored`).
 * - Otherwise defaults to `"info"` when the document has frontmatter or is a ticket,
 *   and `"outline"` for plain prose/reference Markdown files without frontmatter.
 */
export function defaultMarkdownPanelTab(hasMetaOrTicket: boolean, stored?: string | null): MarkdownPanelTab {
	const parsed = parseMarkdownPanelTab(stored);
	if (parsed) return parsed;
	return hasMetaOrTicket ? "info" : "outline";
}

/** Normalizes frontmatter key/value pairs for display in the Properties section (excluding `title` and empties). */
export function extractDisplayProperties(values: Record<string, string | string[]>): InspectorPropertyFact[] {
	const out: InspectorPropertyFact[] = [];
	for (const [key, raw] of Object.entries(values)) {
		if (key === "title") continue;
		const list = Array.isArray(raw) ? raw.filter((v) => v.length > 0) : raw ? [raw] : [];
		if (list.length > 0) out.push({ key, values: list });
	}
	return out;
}

/** Splits display properties into document metadata vs controlled-document governance fields. */
export function groupPropertiesForInspector(
	facts: readonly InspectorPropertyFact[],
	governanceKeys: ReadonlySet<string> = GOVERNANCE_KEY_SET,
): { primary: InspectorPropertyFact[]; governance: InspectorPropertyFact[] } {
	const primary: InspectorPropertyFact[] = [];
	const governance: InspectorPropertyFact[] = [];
	for (const fact of facts) {
		if (governanceKeys.has(fact.key.toLowerCase())) governance.push(fact);
		else primary.push(fact);
	}
	return { primary, governance };
}

/** Formats the whisper-quiet top metadata strip inside the Markdown editor canvas. */
export function formatCompactHeaderMeta(input: {
	ticket?: string | null;
	status?: string | null;
	totalLinks: number;
	brokenLinks: number;
}): CompactHeaderMeta {
	const ticketLabel = (input.ticket ?? "").trim();
	const statusLabel = (input.status ?? "").trim();
	const total = Math.max(0, Math.floor(input.totalLinks));
	const brokenCount = Math.max(0, Math.floor(input.brokenLinks));
	const linksLabel = `Links (${total})`;
	const linksTitle =
		brokenCount > 0
			? `Open Links inspector (${brokenCount} broken outgoing ${brokenCount === 1 ? "link" : "links"})`
			: "Open Links inspector (Backlinks, Outgoing, Unlinked mentions)";
	return {
		ticketLabel,
		statusLabel,
		hasLeftMeta: Boolean(ticketLabel || statusLabel),
		linksLabel,
		brokenCount,
		linksTitle,
	};
}

/** Picks the most helpful Links tab when jumping to the Links section from the editor. */
export function chooseDefaultLinksTab(counts: {
	backlinks: number;
	outgoing: number;
	unlinked: number;
	brokenOutgoing: number;
	backlinksLoading?: boolean;
}): MarkdownLinksTab {
	if (counts.brokenOutgoing > 0) return "outgoing";
	if (counts.backlinksLoading) return "backlinks";
	if (counts.backlinks > 0) return "backlinks";
	if (counts.outgoing > 0) return "outgoing";
	if (counts.unlinked > 0) return "unlinked";
	return "backlinks";
}

/** The first of the two UTF-16 units of a character outside the basic plane (an emoji, say). */
const opensPair = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;

/** A stretch of a text from `start` to `endPrev`, and what stands there afterwards. */
type TextChange = { start: number; endPrev: number; insert: string };

/**
 * Where a cursor is after changes made elsewhere: in the word it was in, also where the text on both sides of it was
 * written again. Where that word is gone it keeps its number, but not in the middle of a word there: it is behind that.
 * `text` is what was there before.
 */
export function cursorAfter(at: number, changes: readonly TextChange[], text: string): number {
	if (!changes.length) return at;
	const withLine = withItsLine(at, changes, text);
	if (withLine !== null) return withLine;
	// At the beginning of a line it stays with that line where whole lines come in above it.
	const above = at === 0 || text[at - 1] === "\n" ? changes.find(({ start, endPrev, insert }) => start === at && endPrev === at && insert.endsWith("\n")) : undefined;
	if (above) return placeAfter(at, changes) + above.insert.length;
	const over = changes.find(({ start, endPrev }) => start < at && at <= endPrev);
	// A change is told by the letters that differ, and may end within the cursor's word: it is looked for whole.
	const begin = (at: number) => at - /[\p{L}\p{N}_]*$/u.exec(text.slice(0, at))![0].length;
	const end = (at: number) => at + /^[\p{L}\p{N}_]*/u.exec(text.slice(at))![0].length;
	const [begins, ends] = [begin(at), end(at)];
	const nth = over ? changes.indexOf(over) : changes.findIndex(({ start, endPrev }) => (start < ends && endPrev > begins) || (start < at && endPrev >= begins));
	if (nth >= 0) {
		const { start, endPrev, insert } = changes[nth]!;
		const from = Math.max(changes[nth - 1]?.endPrev ?? 0, begin(Math.min(start, begins)));
		const to = Math.min(changes[nth + 1]?.start ?? text.length, end(Math.max(endPrev, ends)));
		const inWord = placeInWord(text.slice(from, to), text.slice(from, start) + insert + text.slice(endPrev, to), at - from);
		if (inWord !== null) return placeAfter(from, changes) + inWord;
	}
	const place = placeAfter(at, changes);
	if (!over || at === over.endPrev) return place;
	const [came, rest] = [over.insert.slice(0, at - over.start), over.insert.slice(at - over.start) + text.slice(over.endPrev)];
	return /[\p{L}\p{N}_]$/u.test(came) ? place + /^[\p{L}\p{N}_]*/u.exec(rest)![0].length : place;
}

/** Where a place is when its line is in the text once, before and after, wherever that is now: moved, as in a list that was sorted, or not. Null otherwise. */
function withItsLine(at: number, changes: readonly TextChange[], text: string): number | null {
	const begins = at ? text.lastIndexOf("\n", at - 1) + 1 : 0;
	const line = text.slice(begins).split("\n", 1)[0]!;
	const like = line.replace(ITS_NUMBER, "$1#");
	/** The one line that says the same, whatever number it has as an item. */
	const only = (lines: string[]): { from: number; line: string } | null => {
		let [from, found] = [0, null as { from: number; line: string } | null];
		for (const each of lines) {
			if (each.replace(ITS_NUMBER, "$1#") === like) {
				if (found) return null;
				found = { from, line: each };
			}
			from += each.length + 1;
		}
		return found;
	};
	if (!line.trim() || !only(text.split("\n"))) return null;
	let [now, done] = ["", 0];
	for (const { start, endPrev, insert } of changes) (now += text.slice(done, start) + insert), (done = endPrev);
	const there = only((now + text.slice(done)).split("\n"));
	if (!there) return null;
	const nth = at - begins;
	// Behind its number it stays behind that, whatever this is now.
	const number = ITS_NUMBER.exec(line);
	return there.from + (number && nth > number[1]!.length ? Math.max(number[1]!.length, nth + there.line.length - line.length) : nth);
}

/** All the cursors of an editor, and what each has chosen, after somebody else's changes to its text. What comes in right before what is chosen is not chosen. */
export function cursorsAfter(ranges: readonly { anchor: number; head: number }[], changes: readonly TextChange[], text: string): { anchor: number; head: number }[] {
	return ranges.map((range) => {
		const [anchor, head] = [range.anchor, range.head].map((at) => cursorAfter(at, changes, text)) as [number, number];
		if (range.anchor === range.head) return { anchor, head };
		const [front, back] = [Math.min(range.anchor, range.head), Math.max(anchor, head)];
		const before = changes.find(({ start, endPrev }) => start === front && endPrev === front)?.insert.length ?? 0;
		const first = Math.min(back, before ? Math.max(Math.min(anchor, head), placeAfter(front, changes) + before) : Math.min(anchor, head));
		return range.anchor < range.head ? { anchor: first, head: back } : { anchor: back, head: first };
	});
}

/**
 * Where undo goes when it takes back what was not written at the cursor: behind the last change in `text`, and to the words of
 * that line, not among the marks before them. In a box to tick, the next letter made the task a line like any other.
 */
export function whereChanged(changes: readonly TextChange[], text: string): number {
	const last = changes.at(-1)!;
	const at = placeAfter(last.start, changes) + last.insert.length;
	const begins = at ? text.lastIndexOf("\n", at - 1) + 1 : 0;
	return Math.max(at, begins + behindMarks(text.slice(begins).split("\n", 1)[0]!));
}

/** Where a place in the text is after changes to it: with the text it stands in. In what was replaced it keeps its number as far as the new text goes. */
export function placeAfter(at: number, changes: readonly TextChange[]): number {
	let moved = 0;
	for (const { start, endPrev, insert } of changes) {
		if (at <= start) break;
		if (at < endPrev) return Math.min(at, start + insert.length) + moved;
		moved += insert.length - (endPrev - start);
	}
	return at + moved;
}

/**
 * Computes a minimal single-slice text diff for undo-preserving Monaco model updates (ADR 0002).
 *
 * The slice never starts or ends between the two units of one character. `status: 🔴 blocked` set to `🟢 done`
 * differs first at the second unit of the emoji (the two share their first), and Monaco, which will not cut a
 * pair, widened the range to take the first unit in while the inserted text held only the second: the document
 * was left with half a character. So the unchanged text stops short of a first unit, at either end, in either text.
 */
export function computeMinimalTextChange(
	prev: string,
	next: string,
): { start: number; endPrev: number; insert: string } | null {
	if (prev === next) return null;
	let start = 0;
	const minLen = Math.min(prev.length, next.length);
	while (start < minLen && prev.charCodeAt(start) === next.charCodeAt(start)) start++;
	while (start > 0 && opensPair(prev.charCodeAt(start - 1))) start--;
	let endPrev = prev.length;
	let endNext = next.length;
	while (endPrev > start && endNext > start && prev.charCodeAt(endPrev - 1) === next.charCodeAt(endNext - 1)) {
		endPrev--;
		endNext--;
	}
	while (endPrev < prev.length && (opensPair(prev.charCodeAt(endPrev - 1)) || opensPair(next.charCodeAt(endNext - 1)))) {
		endPrev++;
		endNext++;
	}
	return { start, endPrev, insert: next.slice(start, endNext) };
}

/** So many steps are gone to find which lines a change left alone; a text that differs more is one stretch. */
const MOST_STEPS = 200_000;

/** The number of an item in a list, behind what stands before it. An item that is put in above gives all those below another. */
const ITS_NUMBER = /^((?:[ \t]*>)*[ \t]*)(\d{1,9})(?=[.)](?:[ \t]|$))/;

/**
 * All that is another in `next`, stretch by stretch, in order. As one stretch, from the first that differs to the last, a
 * change above a table and below it replaced the table too: its cell was shut, and the letters typed next were lost. Lines
 * are compared whole, and an item with another number is still that item: told by the letters that differ, a new one stood
 * behind the mark of the next, and the cursor there stayed in the new one.
 */
export function textChanges(prev: string, next: string): TextChange[] {
	const all = computeMinimalTextChange(prev, next);
	if (!all) return [];
	const from = all.start ? prev.lastIndexOf("\n", all.start - 1) + 1 : 0;
	const to = prev.indexOf("\n", all.endPrev) < 0 ? prev.length : prev.indexOf("\n", all.endPrev);
	const [was, now] = [prev.slice(from, to), next.slice(from, next.length - (prev.length - to))].map((text) => text.split("\n")) as [string[], string[]];
	if (was.length === 1 && now.length === 1) return [all];
	const [wasLike, nowLike] = [was, now].map((lines) => lines.map((line) => line.replace(ITS_NUMBER, "$1#"))) as [string[], string[]];
	// Those that begin and end the stretch need no steps, however many come in between.
	let [head, tail] = [0, 0];
	const least = Math.min(was.length, now.length);
	while (tail < least && wasLike.at(-1 - tail) === nowLike.at(-1 - tail)) tail++;
	while (head < least - tail && wasLike[head] === nowLike[head]) head++;
	const between = [wasLike.slice(head, was.length - tail), nowLike.slice(head, now.length - tail)] as const;
	const some = between[0].length && between[1].length ? alignLines(...between, MOST_STEPS) : null;
	const rows = [...Array<number>(head).fill(LINE_SAME), ...(some ?? [...between[0].map(() => LINE_GONE), ...between[1].map(() => LINE_CAME)]), ...Array<number>(tail).fill(LINE_SAME)];
	const out: TextChange[] = [];
	// Up to where both texts are done with: the end of the last line that is in both, less its line's end.
	let [doneWas, doneNow] = [from, from];
	const upTo = (toWas: number, toNow: number) => {
		const change = computeMinimalTextChange(prev.slice(doneWas, toWas), next.slice(doneNow, toNow));
		if (change) out.push({ start: doneWas + change.start, endPrev: doneWas + change.endPrev, insert: change.insert });
	};
	let [atWas, atNow, w, n] = [from, from, 0, 0];
	for (const row of rows) {
		if (row === LINE_SAME) {
			upTo(atWas, atNow);
			const [before, after] = [was[w]!, now[n]!];
			if (before !== after) {
				const [{ 1: marks, 2: number }, { 2: another }] = [ITS_NUMBER.exec(before)!, ITS_NUMBER.exec(after)!];
				out.push({ start: atWas + marks!.length, endPrev: atWas + marks!.length + number!.length, insert: another! });
			}
			doneWas = atWas + before.length;
			doneNow = atNow + after.length;
		}
		if (row !== LINE_CAME) atWas += was[w++]!.length + 1;
		if (row !== LINE_GONE) atNow += now[n++]!.length + 1;
	}
	upTo(to, next.length - (prev.length - to));
	return out;
}

/** Safely decodes a URI component (e.g. a `#heading` fragment), falling back to raw text on malformed `%` escapes. */
export function safeDecodeUriComponent(raw: string): string {
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
}

/**
 * Resolves a schema doc's `source:` SQL path relative to either the document's folder
 * (`./` or `../`) or the workspace root (stripping any leading `/` or `\`), returning `""`
 * when a workspace root is active and the resolved target escapes the workspace.
 */
export function resolveSqlSourcePath(rawSource: string, docPath: string, root?: string | null): string {
	const clean = rawSource.trim().replace(/\\/g, "/");
	if (!clean) return "";
	const target =
		clean.startsWith("./") || clean.startsWith("../")
			? resolvePath(dirName(docPath), clean)
			: root
				? resolvePath(root, clean.replace(/^\/+/, ""))
				: clean;
	if (root && !isInside(root, target)) return "";
	return target;
}

const TEMPLATE_HEADER_RE = /^\s*<!--\s*template\b[\s\S]*?-->\s*$/i;

/**
 * Returns true when a document opens a YAML frontmatter block (`---`) on line 1
 * (or line 2 immediately after a leading `<!-- template ... -->` header comment)
 * without a matching closing `---` or `...` delimiter.
 */
export function hasUnclosedFrontMatter(text: string): boolean {
	const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
	const start = TEMPLATE_HEADER_RE.test(lines[0] ?? "") ? 1 : 0;
	if (lines[start]?.trim() !== "---") return false;
	return lines.findIndex((line, i) => i > start && /^(---|\.\.\.)\s*$/.test(line)) < 0;
}

/**
 * Returns `data.value` only when a SolidJS `createResource` is not currently loading
 * and its tagged query key matches `expectedKey`, preventing stale cross-tab or
 * cross-workspace data from leaking while a new query is in flight.
 */
export function freshResourceValue<K, T>(
	loading: boolean,
	data: { key: K; value: T } | undefined,
	expectedKey: K | null | undefined,
): T | undefined {
	if (loading || !data || expectedKey === null || expectedKey === undefined) return undefined;
	return data.key === expectedKey ? data.value : undefined;
}

// --- Reactive bridge signals -------------------------------------------------

const initialStored = parseMarkdownPanelTab(recall(MD_PANEL_TAB_KEY));
const [activeMarkdownTab, setActiveMarkdownTab] = createSignal<MarkdownPanelTab>(initialStored ?? "info");
const [hasSavedMarkdownTab, setHasSavedMarkdownTab] = createSignal<boolean>(initialStored !== null);
const [markdownPanelTabRequest, setMarkdownPanelTabRequest] = createSignal<MarkdownPanelTabRequest | null>(null);
const [markdownYamlEditorOpen, setMarkdownYamlEditorOpen] = createSignal<boolean>(false);
const [markdownLinksSummary, setMarkdownLinksSummary] = createSignal<MarkdownLinksSummary | null>(null);

let reqSeq = 0;
let panelOpener: (() => void) | null = null;

export {
	activeMarkdownTab,
	hasSavedMarkdownTab,
	markdownLinksSummary,
	markdownPanelTabRequest,
	markdownYamlEditorOpen,
	setActiveMarkdownTab,
	setMarkdownLinksSummary,
	setMarkdownYamlEditorOpen,
};

/** Resets transient Markdown bridge signals on a full workspace switch/close. */
export function resetMarkdownBridgeState(): void {
	setMarkdownPanelTabRequest(null);
	setMarkdownYamlEditorOpen(false);
	setMarkdownLinksSummary(null);
}

/** Registers a synchronous callback to open the Document ("objects") side panel. */
export function registerMarkdownPanelOpener(opener: () => void): void {
	panelOpener = opener;
}

/** User-initiated switch between Info and Outline tabs, persisted across sessions. */
export function chooseMarkdownPanelTab(tab: MarkdownPanelTab): void {
	setActiveMarkdownTab(tab);
	setHasSavedMarkdownTab(true);
	remember(MD_PANEL_TAB_KEY, tab);
}

/** Opens the right-hand Document panel onto the Info tab and optionally focuses a section. */
export function requestMarkdownInspector(focus?: MarkdownInspectorFocus): void {
	setActiveMarkdownTab("info");
	setMarkdownPanelTabRequest({ tab: "info", focus, seq: ++reqSeq });
	if (panelOpener) {
		panelOpener();
	} else if (typeof document !== "undefined") {
		void import("./registry").then((m) => m.showPanel("objects"));
	}
}

/** Opens the right-hand Document panel onto either Markdown tab (`info` or `outline`). */
export function requestMarkdownPanelTab(tab: MarkdownPanelTab, focus?: MarkdownInspectorFocus): void {
	setActiveMarkdownTab(tab);
	setMarkdownPanelTabRequest({ tab, focus, seq: ++reqSeq });
	if (panelOpener) {
		panelOpener();
	} else if (typeof document !== "undefined") {
		void import("./registry").then((m) => m.showPanel("objects"));
	}
}
