// Search results by line: a line with two matches is one row with both
// marked, not two rows that read the same. Pure, so it can be tested.
import { byName } from "../../shared/nameOrder";
import type { SearchHit } from "../../shared/protocol";
import { tagSearchPattern } from "../../shared/tags";

export type LineHit = { path: string; line: number; text: string; textOffset?: number; matches: { column: number; length: number; /** The match's own number (searchReplacePlaces.ts). */ id?: number }[] };

/** One entry for each line, in the order the hits came, with that line's matches from left to right. */
export function byLine(hits: readonly (SearchHit & { id?: number })[]): LineHit[] {
	const lines = new Map<string, LineHit>();
	for (const hit of hits) {
		const key = `${hit.path}\n${hit.line}`;
		let line = lines.get(key);
		if (!line) {
			line = {
				path: hit.path,
				line: hit.line,
				text: hit.text,
				...(hit.textOffset ? { textOffset: hit.textOffset } : {}),
				matches: [],
			};
			lines.set(key, line);
		} else if ((hit.textOffset ?? 0) < (line.textOffset ?? 0)) {
			// Prefer the earliest window so sorted `matches[0]` falls inside `line.text`.
			line.text = hit.text;
			if (hit.textOffset) line.textOffset = hit.textOffset;
			else delete line.textOffset;
		}
		line.matches.push({ column: hit.column, length: hit.length, ...(hit.id ? { id: hit.id } : {}) });
	}
	for (const line of lines.values()) line.matches.sort((a, b) => a.column - b.column);
	return [...lines.values()];
}

/** The lines of each file. What says the same as before is given as it was then: a row that did not change is not drawn again. */
export function byFile(lines: readonly LineHit[], before: readonly [string, LineHit[]][] = []): [string, LineHit[]][] {
	const says = ({ path, line, text, textOffset = 0, matches }: LineHit) => [path, line, textOffset, ...matches.flatMap((match) => [match.id, match.column, match.length]), text].join("\n");
	const was = new Map(before.flatMap(([, list]) => list.map((line) => [says(line), line] as const)));
	const files = new Map<string, LineHit[]>();
	for (const line of lines) {
		const same = was.get(says(line)) ?? line;
		const list = files.get(line.path);
		if (list) list.push(same);
		else files.set(line.path, [same]);
	}
	const listed = new Map(before);
	return [...files].map(([path, list]) => {
		const old = listed.get(path);
		return [path, old?.length === list.length && old.every((line, i) => line === list[i]) ? old : list];
	});
}

export type Segment = { text: string; match: boolean };

/**
 * A line cut to what a row can show: a little before the first match, every
 * match marked, and some of what follows the last. Indentation is dropped,
 * and "…" stands for text cut from the front (including windowed excerpts
 * with `textOffset > 0`).
 */
export function segments(line: LineHit, before = 30, after = 80): Segment[] {
	const offset = line.textOffset ?? 0;
	const first = line.matches[0];
	if (!first) return [{ text: (offset > 0 ? "…" : "") + line.text.trim(), match: false }];
	const out: Segment[] = [];
	const firstFrom = Math.max(0, first.column - 1 - offset);
	const start = Math.max(0, Math.min(firstFrom - before, line.text.length));
	let at = start;
	for (const m of line.matches) {
		const from = m.column - 1 - offset;
		// A match inside the one before it is already marked; a match outside this excerpt window cannot be sliced here.
		if (from < at || m.length <= 0) continue;
		if (from >= line.text.length) break;
		const end = Math.min(line.text.length, from + m.length);
		if (end <= from) continue;
		if (from > at) out.push({ text: line.text.slice(at, from), match: false });
		out.push({ text: line.text.slice(from, end), match: true });
		at = end;
	}
	if (at < line.text.length) out.push({ text: line.text.slice(at, at + after), match: false });
	const cutFront = offset > 0 || start > 0;
	const lead = out[0];
	if (lead && !lead.match) {
		lead.text = (cutFront ? "…" : "") + lead.text.trimStart();
		if (!lead.text) out.shift();
	} else if (cutFront) out.unshift({ text: "…", match: false });
	return out;
}

/**
 * The columns of the matches that `segments` marks, in the order it marks
 * them: a match inside the one before it, of nothing, or outside the excerpt
 * window has no mark and no column here. For telling which mark is which match.
 */
export function markedColumns(line: LineHit): number[] {
	const out: number[] = [];
	const first = line.matches[0];
	if (!first) return out;
	const offset = line.textOffset ?? 0;
	let at = 0;
	for (const m of line.matches) {
		const from = m.column - 1 - offset;
		if (from < at || m.length <= 0) continue;
		if (from >= line.text.length) break;
		const end = Math.min(line.text.length, from + m.length);
		if (end <= from) continue;
		out.push(m.column);
		at = end;
	}
	return out;
}

// --- Pure doc-metadata search grammar & query resolution ----------------------

export type TokenSpan = { start: number; end: number };

export type ParsedDocFilters = {
	text: string;
	tags: string[];
	statuses: string[];
	tickets: string[];
	parents: string[];
	groups: string[];
	kinds: string[];
	headings: string[];
	tasks: ("open" | "done" | "all")[];
	props: { key: string; value: string }[];
	/** Unknown lowercase `key:val` tokens that might be custom YAML frontmatter properties. */
	customProps: { key: string; value: string; raw: string; start: number; end: number }[];
	/** Character spans in `raw` consumed as recognized doc-filter tokens. */
	consumedSpans: TokenSpan[];
};

const KNOWN_DOC_PROP_KEYS = new Set([
	"owner",
	"reviewer",
	"release",
	"priority",
	"version",
	"approved-by",
	"approvedby",
	"approved-date",
	"approveddate",
	"change-control",
	"changecontrol",
	"gxp-impact",
	"gxpimpact",
	"source",
	"blocks",
	"blocked-by",
	"blockedby",
	"supersedes",
	"superseded-by",
	"supersededby",
]);

const NON_PROP_SCHEMES = new Set(["http", "https", "file", "mailto", "data", "ftp", "ssh", "git"]);
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Strips only the consumed token spans from `raw` without disturbing untouched text,
 * literal spaces, or unmatched `key:val` token positions.
 */
export function stripTokenSpans(raw: string, spans: readonly TokenSpan[]): string {
	if (!spans.length) return raw;
	const sorted = [...spans].sort((a, b) => a.start - b.start);
	let out = "";
	let cursor = 0;
	for (const span of sorted) {
		if (span.start < cursor) continue;
		let before = raw.slice(cursor, span.start);
		let nextCursor = span.end;
		if (!out && !before.trim()) {
			before = "";
			while (nextCursor < raw.length && (raw[nextCursor] === " " || raw[nextCursor] === "\t")) nextCursor++;
		} else if (nextCursor === raw.length || !raw.slice(nextCursor).trim()) {
			if (before.trim()) before = before.replace(/[ \t]+$/, "");
			else {
				before = "";
				out = out.replace(/[ \t]+$/, "");
			}
			nextCursor = raw.length;
		} else if (raw[nextCursor] === " " || raw[nextCursor] === "\t") {
			nextCursor++;
		} else if (before.endsWith(" ") || before.endsWith("\t")) {
			before = before.slice(0, -1);
		}
		out += before;
		cursor = nextCursor;
	}
	out += raw.slice(cursor);
	return out.trim() ? out : "";
}

/** Extracts structured metadata filter tokens from a search query string (supports quoted values). */
export function parseDocFilterTokens(raw: string): ParsedDocFilters {
	const tags: string[] = [];
	const statuses: string[] = [];
	const tickets: string[] = [];
	const parents: string[] = [];
	const groups: string[] = [];
	const kinds: string[] = [];
	const headings: string[] = [];
	const tasks: ("open" | "done" | "all")[] = [];
	const props: { key: string; value: string }[] = [];
	const customProps: { key: string; value: string; raw: string; start: number; end: number }[] = [];
	const consumedSpans: TokenSpan[] = [];

	const tokenRe = /(?:^|\s)([A-Za-z][A-Za-z0-9_-]{1,}):(?:"([^"]+)"|'([^']+)'|(\S+))/g;
	let m: RegExpExecArray | null;
	while ((m = tokenRe.exec(raw))) {
		const full = m[0]!;
		const rawKey = m[1]!;
		const val = (m[2] ?? m[3] ?? m[4] ?? "").trim();
		if (!val) continue;
		const key = rawKey.toLowerCase();
		if (NON_PROP_SCHEMES.has(key) || val.startsWith("//") || val.startsWith("\\")) continue;
		const leadingSpace = /^\s/.test(full) ? 1 : 0;
		const start = m.index + leadingSpace;
		const end = m.index + full.length;

		if (key === "tag") {
			const clean = val.replace(/^#+/, "");
			if (!clean) continue;
			tags.push(clean);
			consumedSpans.push({ start, end });
			continue;
		}
		if (key === "status") {
			statuses.push(val);
			consumedSpans.push({ start, end });
			continue;
		}
		if (key === "ticket") {
			tickets.push(val);
			consumedSpans.push({ start, end });
			continue;
		}
		if (key === "parent") {
			parents.push(val);
			consumedSpans.push({ start, end });
			continue;
		}
		if (key === "group") {
			groups.push(val.toLowerCase());
			consumedSpans.push({ start, end });
			continue;
		}
		if (key === "kind") {
			kinds.push(val.toLowerCase());
			consumedSpans.push({ start, end });
			continue;
		}
		if (key === "heading") {
			headings.push(val);
			consumedSpans.push({ start, end });
			continue;
		}
		if (key === "task") {
			const v = val.toLowerCase();
			if (v === "open" || v === "todo" || v === "unchecked") tasks.push("open");
			else if (v === "done" || v === "closed" || v === "checked") tasks.push("done");
			else if (v === "all" || v === "any") tasks.push("all");
			else continue;
			consumedSpans.push({ start, end });
			continue;
		}
		if (KNOWN_DOC_PROP_KEYS.has(key)) {
			props.push({ key, value: val });
			consumedSpans.push({ start, end });
			continue;
		}
		// Keep arbitrary lowercase `prop:val` as a candidate custom frontmatter property (avoid SSL `Me:sField`).
		if (rawKey === key && !/[A-Z]/.test(rawKey)) {
			customProps.push({ key, value: val, raw: raw.slice(start, end), start, end });
		}
	}

	return {
		text: stripTokenSpans(raw, consumedSpans),
		tags,
		statuses,
		tickets,
		parents,
		groups,
		kinds,
		headings,
		tasks,
		props,
		customProps,
		consumedSpans,
	};
}

export type SearchScopeKind = "all" | "code" | "docs" | "ticket" | "custom";

export type ResolvedSearchQuery = {
	parsed: ParsedDocFilters;
	activeCustomProps: { key: string; value: string }[];
	freeText: string;
	effectiveQuery: string;
	effectiveRegex: boolean;
	effectiveCase: boolean;
	effectiveWhole: boolean;
	/** True when a doc-filter-only query synthesized a preview regex; Replace All must be disabled. */
	syntheticQuery: boolean;
	hasDocMetaFilters: boolean;
	hasHeadingFilter: boolean;
	hasTaskFilter: boolean;
};

/**
 * Resolves a raw user query into its parsed doc filters, literal free-text query,
 * and (for filter-only doc queries) synthetic preview pattern.
 * - Disables doc filter parsing in `"code"` scope and in regex mode.
 * - Never mutates literal whitespace queries like `"   "` or promotes them to regex mode.
 */
export function resolveSearchQuery(params: {
	rawQuery: string;
	regex: boolean;
	caseSensitive: boolean;
	wholeWord: boolean;
	scope: SearchScopeKind;
	knownCustomKeys?: ReadonlySet<string>;
	parsed?: ParsedDocFilters;
}): ResolvedSearchQuery {
	const { rawQuery, regex, caseSensitive, wholeWord, scope, knownCustomKeys } = params;
	const emptyParsed: ParsedDocFilters = {
		text: rawQuery,
		tags: [],
		statuses: [],
		tickets: [],
		parents: [],
		groups: [],
		kinds: [],
		headings: [],
		tasks: [],
		props: [],
		customProps: [],
		consumedSpans: [],
	};

	const parsed = !regex && scope !== "code" ? (params.parsed ?? parseDocFilterTokens(rawQuery)) : emptyParsed;
	const activeCustomProps: { key: string; value: string }[] = [];
	const allConsumedSpans: TokenSpan[] = [...parsed.consumedSpans];

	if (!regex && scope !== "code" && parsed.customProps.length) {
		for (const cp of parsed.customProps) {
			if (scope === "docs" || Boolean(knownCustomKeys?.has(cp.key))) {
				activeCustomProps.push({ key: cp.key, value: cp.value });
				allConsumedSpans.push({ start: cp.start, end: cp.end });
			}
		}
	}

	const freeText = allConsumedSpans.length ? stripTokenSpans(rawQuery, allConsumedSpans) : rawQuery;
	const hasKnownDocFilters = Boolean(
		parsed.tags.length ||
			parsed.statuses.length ||
			parsed.tickets.length ||
			parsed.parents.length ||
			parsed.groups.length ||
			parsed.kinds.length ||
			parsed.props.length,
	);
	const hasDocMetaFilters = hasKnownDocFilters || activeCustomProps.length > 0;
	const hasHeadingFilter = parsed.headings.length > 0;
	const hasTaskFilter = parsed.tasks.length > 0;
	const hasAnyFilter = hasDocMetaFilters || hasHeadingFilter || hasTaskFilter;

	let effectiveQuery = freeText;
	let effectiveRegex = regex;
	let effectiveCase = caseSensitive;
	let effectiveWhole = wholeWord;
	let syntheticQuery = false;

	if (!effectiveQuery && hasAnyFilter) {
		syntheticQuery = true;
		if (hasHeadingFilter) {
			const first = parsed.headings[0]!;
			effectiveQuery = first === "*" ? "^\\s{0,3}#{1,6}\\s+\\S" : `^\\s{0,3}#{1,6}\\s+.*${escapeRegex(first)}`;
			effectiveRegex = true;
			effectiveWhole = false;
		} else if (hasTaskFilter) {
			const mode = parsed.tasks[0]!;
			effectiveQuery =
				mode === "open"
					? "^\\s*(?:>\\s*)*(?:(?:[-*+]|\\d+[.)])\\s+)+\\[ \\]"
					: mode === "done"
						? "^\\s*(?:>\\s*)*(?:(?:[-*+]|\\d+[.)])\\s+)+\\[[xX]\\]"
						: "^\\s*(?:>\\s*)*(?:(?:[-*+]|\\d+[.)])\\s+)+\\[[ xX]\\]";
			effectiveRegex = true;
			effectiveWhole = false;
		} else if (parsed.tags.length) {
			effectiveQuery = tagSearchPattern(parsed.tags[0]!);
			effectiveRegex = true;
			effectiveWhole = false;
		} else if (parsed.statuses.length) {
			effectiveQuery = "^status\\s*:";
			effectiveRegex = true;
			effectiveCase = false;
			effectiveWhole = false;
		} else if (parsed.tickets.length) {
			effectiveQuery = escapeRegex(parsed.tickets[0]!);
			effectiveRegex = true;
			effectiveCase = false;
			effectiveWhole = false;
		} else if (parsed.parents.length) {
			effectiveQuery = "^parent\\s*:";
			effectiveRegex = true;
			effectiveCase = false;
			effectiveWhole = false;
		} else if (parsed.props.length || activeCustomProps.length) {
			const firstKey = (parsed.props[0] ?? activeCustomProps[0])!.key;
			effectiveQuery = `^${escapeRegex(firstKey)}\\s*:`;
			effectiveRegex = true;
			effectiveCase = false;
			effectiveWhole = false;
		} else {
			effectiveQuery = "^(?:title\\s*:|#{1,6}\\s+)";
			effectiveRegex = true;
			effectiveCase = false;
			effectiveWhole = false;
		}
	}

	return {
		parsed,
		activeCustomProps,
		freeText,
		effectiveQuery,
		effectiveRegex,
		effectiveCase,
		effectiveWhole,
		syntheticQuery,
		hasDocMetaFilters,
		hasHeadingFilter,
		hasTaskFilter,
	};
}

/**
 * How a list of results falls short of everything there is to find: "limit" when as many as are ever listed were
 * found, "time" when the scan ran out of time before every file was read. Null for a list that is whole. A list that
 * falls short is not replaced from: the matches it does not hold would be left as they were, without a word.
 */
export type Shortfall = "limit" | "time" | null;

export function searchShortfall(found: { hits: number; limit: number; truncated: boolean; timedOut: boolean }): Shortfall {
	if (found.truncated || found.hits >= found.limit) return "limit";
	return found.timedOut ? "time" : null;
}

/** Why "Replace all" is refused on a list that falls short; "" for a whole one. */
export function shortfallBlocksReplace(shortfall: Shortfall, limit: number): string {
	if (shortfall === "limit") return `There are ${limit} results or more, and only the first are listed: narrow the search before replacing`;
	if (shortfall === "time") return "The search ran out of time before every file was read, and only part of what is there is listed: narrow the search before replacing";
	return "";
}

/** The summary's count: `shown` ("12 results") for a whole list, and for one that falls short, that it does and why. */
export function shortfallCount(shortfall: Shortfall, shown: string, hits: number, limit: number): string {
	if (hits >= limit) return `The first ${limit} results`;
	if (shortfall === "limit") return `Partial results (${shown} shown; hit ${limit}-match limit)`;
	if (shortfall === "time") return `Partial results (${shown} shown; the search ran out of time before every file was read)`;
	return shown;
}

/**
 * The summary of a scan that ran out of time with nothing to show: nothing in the files it read, which is not
 * nothing in the workspace. `where` is the summary's own tail (the filters in force).
 */
export const timedOutEmpty = (asked: string, where = "") =>
	`Nothing found for “${asked}”${where} in the files read before the search ran out of time: it did not get to every file. Look in fewer files, and search again.`;

// --- VS Code-style result presentation: filename-first split, trail formatting, compacted folder tree, F4 stepping ---

/** Orders two paths, each as its folders and its name, as a search walks them: name by name from the top. */
export function byParts(a: readonly string[], b: readonly string[]): number {
	for (let i = 0; i < a.length && i < b.length; i++) {
		const order = byName(a[i]!, b[i]!);
		if (order) return order;
	}
	return 0;
}

/** Splits a workspace-relative path into its filename (shown first) and quiet parent directory. */
export function splitResultPath(relPath: string): { name: string; dir: string } {
	const norm = relPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
	const slash = norm.lastIndexOf("/");
	if (slash < 0) return { name: norm || relPath, dir: "" };
	return { name: norm.slice(slash + 1), dir: norm.slice(0, slash) };
}

/**
 * Formats a breadcrumb trail (Markdown headings or SSL region › procedure) for a narrow panel.
 * When `dropRootTitle` is set (Markdown H1 document title) and deeper headings exist, the redundant
 * document title is dropped so subsections stay legible instead of truncating to the same H1 twice.
 */
export function formatPlaceTrail(trail: readonly string[], options: { dropRootTitle?: boolean } = {}): string {
	const clean = trail.map((s) => s.trim()).filter(Boolean);
	if (!clean.length) return "";
	const shown = options.dropRootTitle && clean.length > 1 ? clean.slice(1) : clean;
	return shown.join(" › ");
}

export type SearchFileGroup = {
	path: string;
	relPath: string;
	lines: LineHit[];
	matchCount: number;
};

export type SearchTreeFolder = {
	kind: "folder";
	key: string;
	name: string;
	relDir: string;
	children: SearchTreeNode[];
	filePaths: string[];
	fileCount: number;
	matchCount: number;
};

export type SearchTreeFile = {
	kind: "file";
	key: string;
	name: string;
	file: SearchFileGroup;
};

export type SearchTreeNode = SearchTreeFolder | SearchTreeFile;

type MutableDir = {
	segment: string;
	relDir: string;
	dirs: Map<string, MutableDir>;
	files: SearchFileGroup[];
};

/**
 * Builds a VS Code-style compacted folder tree from flat file result groups:
 * single-child folder chains (e.g. `src` containing only `DueDates`) compact into `src/DueDates`,
 * folders sort before files, and each folder rolls up its descendant file paths and match counts.
 */
export function buildSearchTree(files: readonly SearchFileGroup[]): SearchTreeNode[] {
	const root: MutableDir = { segment: "", relDir: "", dirs: new Map(), files: [] };
	for (const file of files) {
		const norm = file.relPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
		const parts = norm.split("/").filter(Boolean);
		if (parts.length <= 1) {
			root.files.push(file);
			continue;
		}
		let cur = root;
		let rel = "";
		for (let i = 0; i < parts.length - 1; i++) {
			const seg = parts[i]!;
			rel = rel ? `${rel}/${seg}` : seg;
			let next = cur.dirs.get(seg);
			if (!next) {
				next = { segment: seg, relDir: rel, dirs: new Map(), files: [] };
				cur.dirs.set(seg, next);
			}
			cur = next;
		}
		cur.files.push(file);
	}

	const buildDir = (dir: MutableDir): SearchTreeFolder => {
		let cur = dir;
		let name = cur.segment;
		while (cur.files.length === 0 && cur.dirs.size === 1) {
			const only = cur.dirs.values().next().value!;
			name = `${name}/${only.segment}`;
			cur = only;
		}
		const folderChildren = [...cur.dirs.values()].sort((a, b) => byName(a.segment, b.segment)).map(buildDir);
		const fileChildren: SearchTreeFile[] = [...cur.files]
			.sort((a, b) => byName(splitResultPath(a.relPath).name, splitResultPath(b.relPath).name))
			.map((file) => ({
				kind: "file",
				key: `file:${file.path}`,
				name: splitResultPath(file.relPath).name,
				file,
			}));
		const children: SearchTreeNode[] = [...folderChildren, ...fileChildren];
		const filePaths: string[] = [];
		let matchCount = 0;
		for (const child of children) {
			if (child.kind === "folder") {
				filePaths.push(...child.filePaths);
				matchCount += child.matchCount;
			} else {
				filePaths.push(child.file.path);
				matchCount += child.file.matchCount;
			}
		}
		return {
			kind: "folder",
			key: `dir:${cur.relDir}`,
			name,
			relDir: cur.relDir,
			children,
			filePaths,
			fileCount: filePaths.length,
			matchCount,
		};
	};

	const topFolders = [...root.dirs.values()].sort((a, b) => byName(a.segment, b.segment)).map(buildDir);
	const topFiles: SearchTreeFile[] = [...root.files]
		.sort((a, b) => byName(splitResultPath(a.relPath).name, splitResultPath(b.relPath).name))
		.map((file) => ({
			kind: "file",
			key: `file:${file.path}`,
			name: splitResultPath(file.relPath).name,
			file,
		}));
	return [...topFolders, ...topFiles];
}

/** Collects every collapsible folder key in a built search tree. */
export function collectTreeFolderKeys(nodes: readonly SearchTreeNode[]): string[] {
	const keys: string[] = [];
	const walk = (list: readonly SearchTreeNode[]) => {
		for (const node of list) {
			if (node.kind === "folder") {
				keys.push(node.key);
				walk(node.children);
			}
		}
	};
	walk(nodes);
	return keys;
}

/** Steps forward (`+1`, F4) or backward (`-1`, Shift+F4) through visible search result keys, wrapping around. */
export function stepResultKey(keys: readonly string[], current: string | null, step: 1 | -1): string | null {
	if (!keys.length) return null;
	if (!current) return step === 1 ? keys[0]! : keys[keys.length - 1]!;
	const idx = keys.indexOf(current);
	if (idx < 0) return step === 1 ? keys[0]! : keys[keys.length - 1]!;
	return keys[(idx + step + keys.length) % keys.length]!;
}

/**
 * Returns the Search inline match-switch letter (`"c" | "w" | "r" | "p"`) for an
 * `Alt+<letter>` keypress, supporting macOS `Option+C/W/R/P` where `e.key` is a
 * composed character (`"ç"`, `"∑"`, `"®"`, `"π"`) while `e.code` preserves `"KeyC"`–`"KeyP"`,
 * without hijacking plain ASCII letters on non-QWERTY layouts or `AltGraph` typing (`C3-D8`).
 */
export function searchAltToggleKey(
	e: {
		altKey: boolean;
		ctrlKey: boolean;
		metaKey: boolean;
		shiftKey: boolean;
		key: string;
		code?: string;
		getModifierState?: (key: string) => boolean;
	},
): "c" | "w" | "r" | "p" | null {
	if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.getModifierState?.("AltGraph")) return null;
	const k = e.key.toLowerCase();
	if (k === "c" || k === "w" || k === "r" || k === "p") return k;
	if (!/^[a-z]$/i.test(e.key)) {
		const codeLetter = /^Key([A-Z])$/.exec(e.code ?? "")?.[1]?.toLowerCase();
		if (codeLetter === "c" || codeLetter === "w" || codeLetter === "r" || codeLetter === "p") return codeLetter;
	}
	return null;
}

/**
 * True when an `Alt+<letter>` keypress inside the Search panel belongs to Search's
 * inline match switches (`Alt+C` case, `Alt+W` whole word, `Alt+R` regex, `Alt+P`
 * preserve case) and must NOT be hijacked by the Menu Bar's Alt-letter accelerators
 * (notably `Alt+R` -> `Run` menu).
 */
export function shouldLetSearchHandleAltKey(
	e: {
		altKey: boolean;
		ctrlKey: boolean;
		metaKey: boolean;
		shiftKey: boolean;
		key: string;
		code?: string;
		getModifierState?: (key: string) => boolean;
	},
	inSearchPanel: boolean,
): boolean {
	return inSearchPanel && searchAltToggleKey(e) !== null;
}

export type SearchScopeSnapshot = {
	choosing: boolean;
	include: string;
	exclude: string;
};

/**
 * Refusal text when the active `files to include` / `files to exclude` scope
 * has changed since the current results were fetched (e.g. during live typing
 * debounce or after `Find in folder…`), or `""` when scope matches.
 */
export function searchScopeMoved(searchedScope: SearchScopeSnapshot, currentScope: SearchScopeSnapshot): string {
	const effIncA = searchedScope.choosing ? searchedScope.include.trim() : "";
	const effExcA = searchedScope.choosing ? searchedScope.exclude.trim() : "";
	const effIncB = currentScope.choosing ? currentScope.include.trim() : "";
	const effExcB = currentScope.choosing ? currentScope.exclude.trim() : "";
	if (effIncA === effIncB && effExcA === effExcB) return "";
	return "The files to include or exclude have changed since the search: press Enter to search again first";
}

/**
 * Formats an upfront read-only skip disclosure sentence for Replace confirmation
 * prompts and Replace Preview summaries (Q5). Returns `""` when `skippedReadOnly <= 0`.
 */
export function formatReadOnlySkipNote(skippedReadOnly: number, style: "sentence" | "detail" = "sentence"): string {
	if (skippedReadOnly <= 0) return "";
	const noun = skippedReadOnly === 1 ? "read-only file" : "read-only files";
	return style === "detail" ? `${skippedReadOnly} ${noun} skipped` : `${skippedReadOnly} ${noun} will be skipped.`;
}

/**
 * Prunes Search hits and marks to paths still belonging to the open workspace
 * (used when a secondary folder is removed in place in a multi-root workspace, B9).
 */
export function pruneSearchHitsToWorkspace<T extends SearchHit>(
	hits: readonly T[],
	marks: Readonly<Record<string, string>>,
	keepPath: (path: string) => boolean,
): { hits: T[]; marks: Record<string, string>; pruned: boolean } {
	const nextHits = hits.filter((h) => keepPath(h.path));
	const nextMarks: Record<string, string> = {};
	let markPruned = false;
	for (const [p, m] of Object.entries(marks)) {
		if (keepPath(p)) nextMarks[p] = m;
		else markPruned = true;
	}
	return { hits: nextHits, marks: nextMarks, pruned: nextHits.length !== hits.length || markPruned };
}

/**
 * True when a Search result line should render inline `<del>`/`<ins>` replacement diffs (C2-D7):
 * requires the Replace drawer to be open, a non-synthetic query, a writable (non-read-only) path,
 * and an untruncated line shorter than `lineWindow`.
 */
export function canPreviewReplaceLine(params: {
	replacing: boolean;
	syntheticQuery?: boolean;
	readOnly: boolean;
	textOffset?: number;
	textLength: number;
	lineWindow: number;
}): boolean {
	return (
		params.replacing &&
		!params.syntheticQuery &&
		!params.readOnly &&
		!params.textOffset &&
		params.textLength < params.lineWindow
	);
}

/**
 * True when keyboard focus was held by a transient control inside the Search panel
 * that unmounted or became disabled and dropped focus to `document.body`, so Search
 * should restore focus to `#search-input` instead of leaking keys to the Menu Bar (C2-P2-D1).
 */
export function shouldRecoverSearchFocus(params: {
	wasInSearch: boolean;
	prevConnected: boolean;
	activeIsBodyOrNull: boolean;
	inputConnected: boolean;
}): boolean {
	return params.wasInSearch && params.inputConnected && params.activeIsBodyOrNull;
}
