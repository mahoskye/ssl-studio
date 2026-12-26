// Pure workspace #tag extractor and aggregator for Markdown documents.
// Combines YAML frontmatter `tags:` / `tag:` with inline prose `#tags` while
// strictly skipping fenced code blocks, inline code spans, Markdown URLs, and hex colors.
import { fenced } from "./catalog";
import { frontMatter, many } from "./frontMatter";
import { isCatalog } from "./projectDocs";
import type { DocFile } from "./protocol";

const HEX_COLOR_RE = /^(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const CSS_LETTER_HEX = new Set(["fff", "eee", "ddd", "ccc", "bbb", "aaa", "ffffff", "eeeeee", "dddddd", "cccccc", "bbbbbb", "aaaaaa"]);
export const INLINE_TAG_RE = /(^|[\s([{"'.,;:])#([A-Za-z][A-Za-z0-9_/-]{0,63})(?=$|[\s)\]}"'.,;:!?])/g;

/** True when a prose `#token` looks like a CSS hex color rather than a real tag (preserves `#cab`, `#dba`, `#cda`, `#cafe`, etc.). */
export function isLikelyHexColorTag(tag: string): boolean {
	if (!HEX_COLOR_RE.test(tag)) return false;
	return /[0-9]/.test(tag) || CSS_LETTER_HEX.has(tag.toLowerCase());
}

/** Removes inline code spans (CommonMark backtick-run rules), wikilinks, HTML tags/comments, reference defs, and URLs. */
function stripInlineCodeAndUrls(line: string): string {
	// Skip reference-link definitions (`[top]: #overview`).
	if (/^[ \t]{0,3}\[[^\]]+\]:[ \t]*\S/.test(line)) return "";
	let out = "";
	let i = 0;
	while (i < line.length) {
		if (line[i] === "`") {
			let run = 0;
			while (i + run < line.length && line[i + run] === "`") run++;
			let j = i + run;
			let closed = -1;
			while (j < line.length) {
				if (line[j] !== "`") {
					j++;
					continue;
				}
				let cRun = 0;
				while (j + cRun < line.length && line[j + cRun] === "`") cRun++;
				if (cRun === run) {
					closed = j + cRun;
					break;
				}
				j += cRun;
			}
			if (closed >= 0) {
				out += " ".repeat(closed - i);
				i = closed;
				continue;
			}
			out += line.slice(i, i + run);
			i += run;
			continue;
		}
		out += line[i++];
	}
	return out
		.replace(/<!--[\s\S]*?-->/g, " ")
		.replace(/\[\[[^[\]\n]*\]\]/g, " ")
		.replace(/<[^>\n]+>/g, " ")
		.replace(/\]\([^)\n]*\)/g, "]()")
		.replace(/https?:\/\/[^\s)>]+/gi, "");
}

/** Normalizes one raw tag (strips leading `#`, whitespace, trailing punctuation). YAML frontmatter tags never get hex-filtered. */
export function normalizeTag(raw: string, options?: { fromYaml?: boolean }): string {
	const cleaned = raw.trim().replace(/^#+/, "").replace(/\/+$/, "");
	if (!cleaned || !/^[A-Za-z][A-Za-z0-9_/-]{0,63}$/.test(cleaned)) return "";
	if (!options?.fromYaml && isLikelyHexColorTag(cleaned)) return "";
	return cleaned;
}

/** Extracts all unique tags (YAML `tags:` + inline `#tag` outside code/URLs/wikilinks/HTML) from a Markdown document. */
export function extractTags(markdown: string): string[] {
	const seen = new Map<string, string>();
	const add = (raw: string, fromYaml = false) => {
		const clean = normalizeTag(raw, { fromYaml });
		if (!clean) return;
		const key = clean.toLowerCase();
		if (!seen.has(key)) seen.set(key, clean);
	};

	const fm = frontMatter(markdown);
	for (const raw of [...many(fm.values.tags), ...many(fm.values.tag)]) {
		for (const part of raw.split(/[\s,]+/)) add(part, true);
	}

	const body = fm.body;
	const fences = fenced(body);
	// Strip single-line AND multi-line HTML comments outside fenced code blocks and inline code spans
	// while preserving newlines so offsets and ATX heading checks stay exact.
	let cleanBody = "";
	let ci = 0;
	let fIdx = 0;
	while (ci < body.length) {
		while (fIdx < fences.length && fences[fIdx]![1] <= ci) fIdx++;
		const curFence = fences[fIdx];
		if (curFence && ci >= curFence[0] && ci < curFence[1]) {
			cleanBody += body.slice(ci, curFence[1]);
			ci = curFence[1];
			continue;
		}
		if (body[ci] === "`") {
			let run = 0;
			while (ci + run < body.length && body[ci + run] === "`") run++;
			let j = ci + run;
			let closed = -1;
			while (j < body.length && body[j] !== "\n" && body[j] !== "\r") {
				if (body[j] !== "`") {
					j++;
					continue;
				}
				let cRun = 0;
				while (j + cRun < body.length && body[j + cRun] === "`") cRun++;
				if (cRun === run) {
					closed = j + cRun;
					break;
				}
				j += cRun;
			}
			if (closed >= 0) {
				cleanBody += body.slice(ci, closed);
				ci = closed;
				continue;
			}
			cleanBody += body.slice(ci, ci + run);
			ci += run;
			continue;
		}
		if (body.startsWith("<!--", ci)) {
			const end = body.indexOf("-->", ci + 4);
			if (end >= 0) {
				cleanBody += body.slice(ci, end + 3).replace(/[^\r\n]/g, " ");
				ci = end + 3;
				continue;
			}
		}
		cleanBody += body[ci++];
	}

	const lines = cleanBody.split(/\r?\n/);
	let offset = 0;
	for (let idx = 0; idx < lines.length; idx++) {
		const line = lines[idx]!;
		const start = offset;
		offset += line.length + (cleanBody[start + line.length] === "\r" ? 2 : 1);
		if (!line.includes("#")) continue;
		if (fences.some(([from, to]) => start >= from && start < to)) continue;
		// Skip Markdown ATX headings (`# Title`, `## Sub`).
		if (/^[ \t]{0,3}#{1,6}[ \t]+/.test(line)) continue;
		const searchable = stripInlineCodeAndUrls(line);
		for (const m of searchable.matchAll(INLINE_TAG_RE)) {
			add(m[2]!);
		}
	}
	return [...seen.values()];
}

export type TagBucket = {
	tag: string;
	count: number;
	files: DocFile[];
};

/** Aggregates tags across all workspace documents, sorted by frequency descending then alphabetically. */
export function workspaceTags(files: readonly DocFile[]): TagBucket[] {
	const map = new Map<string, TagBucket>();
	for (const file of files) {
		if (!file.exists || isCatalog(file) || !file.tags?.length) continue;
		for (const tag of file.tags) {
			const key = tag.toLowerCase();
			let bucket = map.get(key);
			if (!bucket) {
				bucket = { tag, count: 0, files: [] };
				map.set(key, bucket);
			}
			bucket.count++;
			bucket.files.push(file);
		}
	}
	return [...map.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, undefined, { sensitivity: "base" }));
}

/**
 * The tags to choose from where one is being written, from `from` to `to`: those of the project, with how many documents
 * have each, and those of this document. What is written there is none of them yet: counted, the beginning of a word was
 * a word of its own, and Enter left it at that.
 */
export function tagsToChoose(files: readonly DocFile[], text: string, from: number, to: number): { tag: string; count: number }[] {
	const rest = /^[A-Za-z0-9_/-]*/.exec(text.slice(to))![0].length;
	const known = new Map(workspaceTags(files).map(({ tag, count }) => [tag.toLowerCase(), { tag, count }]));
	for (const tag of extractTags(text.slice(0, from) + text.slice(to + rest))) if (!known.has(tag.toLowerCase())) known.set(tag.toLowerCase(), { tag, count: 1 });
	return [...known.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, undefined, { sensitivity: "base" }));
}

/** Unified regex query string matching both inline `#tag` prose AND YAML frontmatter `tags:` list/array entries. */
export function tagSearchPattern(tag: string): string {
	const clean = tag.trim().replace(/^#+/, "");
	const esc = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return `(?:#|\\btags?:[^\\n]*\\b|\\-\\s+)${esc}(?![A-Za-z0-9_/-])`;
}
