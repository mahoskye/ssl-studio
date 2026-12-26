// Pure helpers for locating and replacing fenced code blocks inside Markdown
// documents so individual blocks or whole documents can format embedded SQL,
// SSL (via starlims-lsp), JavaScript/TypeScript, HTML, CSS/SCSS/Less, XML/XFD,
// JSON/JSONC, and YAML without disturbing surrounding prose or markers.

import { codeLineStart, columnAfter, isFenceClose, normalizeFenceLang, parseFenceOpen, pastRoom, scanQuotePrefix, withoutItemMark } from "./codeTokens";
import { canFormatNonSsl, type SqlDialect } from "./format";
import { frontMatter } from "./frontMatter";

const FENCE_SQL_DIALECTS: Readonly<Record<string, SqlDialect>> = {
	tsql: "tsql",
	plsql: "plsql",
	mysql: "mysql",
	pgsql: "postgresql",
	postgres: "postgresql",
	postgresql: "postgresql",
	sqlite: "sqlite",
};

export type FenceFormatTarget = {
	languageId: string;
	sqlDialectOverride?: SqlDialect;
};

/** Maps a raw SQL fence tag (e.g. "plsql", "postgres", "tsql") to its explicit dialect, or undefined for generic "sql". */
export function sqlDialectFromFenceLang(rawLang: string | null | undefined): SqlDialect | undefined {
	const token = (rawLang ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
	return token ? FENCE_SQL_DIALECTS[token] : undefined;
}

/**
 * Resolves a Markdown fence info-string language to a formattable target, or null if unsupported.
 * SSL fences (`ssl`, `srvscr`, `ds`, `starlims`) route to `starlims-lsp` (ADR 0003);
 * non-SSL languages route to Prettier / `@prettier/plugin-xml` / `sql-formatter`.
 */
export function fenceFormatTarget(rawLang: string | null | undefined): FenceFormatTarget | null {
	const token = (rawLang ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
	if (!token) return null;
	const languageId = normalizeFenceLang(token);
	if (!languageId) return null;
	if (languageId === "ssl") return { languageId: "ssl" };
	// Avoid recursively formatting markdown fences inside markdown documents.
	if (languageId === "markdown") return null;
	if (!canFormatNonSsl(languageId)) return null;
	const sqlDialectOverride = languageId === "sql" ? sqlDialectFromFenceLang(token) : undefined;
	return { languageId, sqlDialectOverride };
}

export type MarkdownCodeFence = {
	/** 1-based line number of the opening fence line. */
	openLine: number;
	/** 1-based line number of the closing fence line, or null when unclosed at EOF. */
	closeLine: number | null;
	/** 1-based first line number of the code body. */
	bodyStartLine: number;
	/** 1-based last line number of the code body (less than bodyStartLine when empty). */
	bodyEndLine: number;
	/** 0-based UTF-16 offset where the body text starts (at start of bodyStartLine). */
	bodyFrom: number;
	/** 0-based UTF-16 offset where the body text ends (end of bodyEndLine, before its newline). */
	bodyTo: number;
	/** Raw first info-string token (e.g. "ssl", "plsql", "xfd", "jsonc"). */
	rawLang: string;
	/** Canonical language id (e.g. "ssl", "sql", "xml", "json"), or "" when untagged. */
	languageId: string;
	/** Explicit SQL dialect implied by the fence tag, if any. */
	sqlDialectOverride?: SqlDialect;
	/** Leading blockquote + space indentation prefix inherited from the opening fence line. */
	linePrefix: string;
	/** Unprefixed body text joined with `\n`. */
	code: string;
};

/** Splits a document into lines while recording exact 0-based start/end offsets (excluding `\r?\n`). */
function scanLines(text: string): { text: string; from: number; to: number }[] {
	const lines: { text: string; from: number; to: number }[] = [];
	let i = 0;
	while (i <= text.length) {
		const nl = text.indexOf("\n", i);
		if (nl < 0) {
			const end = text.endsWith("\r") && text.length > i ? text.length - 1 : text.length;
			lines.push({ text: text.slice(i, end), from: i, to: end });
			break;
		}
		const end = nl > i && text[nl - 1] === "\r" ? nl - 1 : nl;
		lines.push({ text: text.slice(i, end), from: i, to: end });
		i = nl + 1;
	}
	return lines;
}

/** Extracts the leading blockquote + space/tab indentation before the opening fence delimiter. */
function openingLinePrefix(line: string, quotePrefix: string): string {
	const rest = withoutItemMark(line).slice(quotePrefix.length);
	const indentMatch = /^[ \t]*/.exec(rest);
	return quotePrefix + (indentMatch ? indentMatch[0] : "");
}

/** Strips a blockquoted or list-indented fence's prefix from one body line. */
function stripFenceLinePrefix(line: string, quoteDepth: number, indent: string): string {
	let rest = line;
	if (quoteDepth > 0) {
		const q = scanQuotePrefix(rest, quoteDepth);
		if (q.offset > 0) rest = rest.slice(q.offset);
	}
	// Of a line that begins sooner all its blanks are that room.
	return indent ? (pastRoom(rest, indent, columnAfter(line.slice(0, line.length - rest.length))) ?? rest.replace(/^[ \t]+/, "")) : rest;
}

/** What the lines of an item's code begin with: as the first of them that is long enough has it, else as the item's mark has it. */
function asWritten(lines: readonly string[], { linePrefix, quoteDepth, quotePrefix, indent }: { linePrefix: string; quoteDepth: number; quotePrefix: string; indent: string }): string {
	const end = columnAfter(indent, columnAfter(quotePrefix));
	for (const line of lines) {
		const { offset } = scanQuotePrefix(line, quoteDepth);
		for (let i = offset; line[i] === " " || line[i] === "\t"; i++) if (columnAfter(line.slice(0, i + 1)) === end) return line.slice(0, i + 1);
	}
	return linePrefix;
}

/**
 * What is written so far of the language of a block of code, with the cursor behind it on the line that begins the
 * block. `null` elsewhere: marks that close a block look the same, and a language put behind them opens it again.
 */
export function langBeingWritten(text: string, at: number): string | null {
	const from = text.lastIndexOf("\n", at - 1) + 1;
	const end = text.indexOf("\n", at);
	const typed = /(?:`{3,}|~{3,})([A-Za-z0-9_+-]*)$/.exec(text.slice(from, at))?.[1];
	if (typed === undefined || text.slice(at, end < 0 ? undefined : end).trim()) return null;
	const line = text.slice(0, from).split("\n").length;
	return findMarkdownCodeFences(text).some((fence) => fence.openLine === line) ? typed : null;
}

/** What a line of code in a quote begins with, for a line (from 1) that is one. `null` for the marks round it, and outside of quotes. */
export function codeLineInQuote(text: string, line: number): string | null {
	const block = findMarkdownCodeFences(text).find((fence) => fence.openLine < line && line <= (fence.closeLine ?? fence.bodyEndLine));
	return block && block.closeLine !== line && block.linePrefix.trimStart().startsWith(">") ? block.linePrefix : null;
}

/** Finds every fenced code block in a Markdown document, skipping YAML frontmatter. */
export function findMarkdownCodeFences(text: string): MarkdownCodeFence[] {
	const lines = scanLines(text);
	// Exclude the synthetic trailing empty line produced after a final `\n` so unclosed
	// fences at EOF never include (and on replacement, delete) the document's trailing newline.
	const lineCount = text.endsWith("\n") && lines.length > 0 ? lines.length - 1 : lines.length;
	const fm = frontMatter(text);
	const startIdx = fm.lines > 0 ? Math.min(fm.lines, lineCount) : 0;

	const out: MarkdownCodeFence[] = [];
	let active: {
		openIdx: number;
		fenceChar: "`" | "~";
		fenceLen: number;
		quotePrefix: string;
		quoteDepth: number;
		indent: string;
		linePrefix: string;
		rawLang: string;
		/** It begins on the line of a list's item, and ends with the item when it is not closed. */
		inItem: boolean;
	} | null = null;

	const finish = (closeIdx: number | null, implicitEndIdx?: number) => {
		if (!active) return;
		const bodyStartIdx = active.openIdx + 1;
		const bodyEndIdx = closeIdx !== null ? closeIdx - 1 : (implicitEndIdx ?? lineCount - 1);
		const bodyLines: string[] = [];
		for (let i = bodyStartIdx; i <= bodyEndIdx; i++) {
			bodyLines.push(stripFenceLinePrefix(lines[i]!.text, active.quoteDepth, active.indent));
		}
		const hasBody = bodyStartIdx <= bodyEndIdx;
		const bodyFrom = hasBody ? lines[bodyStartIdx]!.from : lines[active.openIdx]!.to;
		const bodyTo = hasBody ? lines[bodyEndIdx]!.to : bodyFrom;
		const target = fenceFormatTarget(active.rawLang);
		out.push({
			openLine: active.openIdx + 1,
			closeLine: closeIdx !== null ? closeIdx + 1 : null,
			bodyStartLine: bodyStartIdx + 1,
			bodyEndLine: bodyEndIdx + 1,
			bodyFrom,
			bodyTo,
			rawLang: active.rawLang,
			languageId: target?.languageId ?? normalizeFenceLang(active.rawLang),
			sqlDialectOverride: target?.sqlDialectOverride,
			linePrefix: active.inItem ? asWritten(lines.slice(bodyStartIdx, bodyEndIdx + 1).map((line) => line.text), active) : active.linePrefix,
			code: bodyLines.join("\n"),
		});
		active = null;
	};

	for (let i = startIdx; i < lineCount; i++) {
		const line = lines[i]!.text;
		if (active) {
			if (active.quoteDepth > 0 && scanQuotePrefix(line, active.quoteDepth).depth < active.quoteDepth) {
				// Leaving the enclosing blockquote closes the fence before this line without consuming it.
				finish(null, i - 1);
			} else if (active.inItem && /^\S/.test(line.slice(scanQuotePrefix(line, active.quoteDepth).offset))) {
				finish(null, i - 1);
			} else if (isFenceClose(line, active.fenceChar, active.fenceLen, active.quoteDepth, active.indent)) {
				finish(i);
				continue;
			} else {
				continue;
			}
		}
		const open = parseFenceOpen(line);
		if (open) {
			const inItem = withoutItemMark(line) !== line;
			const written = openingLinePrefix(line, open.quotePrefix);
			const linePrefix = inItem ? codeLineStart(line) : written;
			const indent = written.slice(open.quotePrefix.length);
			active = {
				openIdx: i,
				fenceChar: open.fenceChar,
				fenceLen: open.fenceLen,
				quotePrefix: open.quotePrefix,
				quoteDepth: scanQuotePrefix(open.quotePrefix).depth,
				indent,
				linePrefix,
				rawLang: open.lang,
				inItem,
			};
		}
	}
	if (active) finish(null, lineCount - 1);
	return out;
}

/**
 * Gives each fenced code block of a formatted Markdown document back the spaces at its lines' ends that the
 * formatter took away. "Format document" lays the prose out and leaves code as written (its embedded formatting is
 * off), but Prettier's printer trims every line it prints, code blocks' too: `s := "x   ` in an SSL block lost the
 * spaces of a string, a diff's empty context line ` ` became nothing, and a Markdown example's hard break went.
 *
 * Only a block that came out with the same lines, each the same but for the spaces at its end, is given them back;
 * a block the formatter changed otherwise (or a document whose blocks no longer pair up) is left as it printed it.
 * An indented code block (four spaces, no fence) is not looked at.
 */
export function keepCodeBlockSpaces(before: string, after: string): string {
	const was = findMarkdownCodeFences(before);
	const now = findMarkdownCodeFences(after);
	if (!was.length || was.length !== now.length) return after;
	const trimEnd = (line: string) => line.replace(/[ \t]+$/, "");
	const replacements = new Map<number, string>();
	now.forEach((fence, index) => {
		const old = was[index]!;
		if (old.code === fence.code || old.rawLang !== fence.rawLang) return;
		const oldLines = old.code.split(/\r?\n/);
		const newLines = fence.code.split(/\r?\n/);
		if (oldLines.length !== newLines.length || oldLines.some((line, i) => trimEnd(line) !== trimEnd(newLines[i]!))) return;
		const body = after.slice(fence.bodyFrom, fence.bodyTo);
		const eol = /\r\n/.test(body) || /\r\n/.test(after) ? "\r\n" : "\n";
		const printed = body.split(/\r?\n/);
		if (printed.length !== newLines.length) return;
		replacements.set(
			fence.openLine,
			printed
				.map((line, i) => {
					if (oldLines[i] === newLines[i]) return line;
					// What stands before the code on the printed line (a list's indent, a quote's ">"): a line of spaces
					// alone has none printed, and is given the block's own.
					const lead = newLines[i] ? line.slice(0, line.length - newLines[i]!.length) : fence.linePrefix;
					return lead + oldLines[i];
				})
				.join(eol),
		);
	});
	return replacements.size ? replaceFencesInMarkdown(after, now, replacements) : after;
}

/** Finds the fenced code block enclosing the given 1-based line number (including its fence lines). */
export function fenceAtLine(text: string, lineNumber: number): MarkdownCodeFence | null {
	for (const fence of findMarkdownCodeFences(text)) {
		const end = fence.closeLine ?? Math.max(fence.openLine, fence.bodyEndLine);
		if (lineNumber >= fence.openLine && lineNumber <= end) return fence;
	}
	return null;
}

/**
 * Formats a code block's formatted text for insertion back into its Markdown fence:
 * strips trailing blank newlines (the closing fence sits on the next line), re-applies
 * any blockquote/list prefix cleanly, and joins using the document's line ending.
 */
export function formatFenceBodyForMarkdown(formattedCode: string, linePrefix: string, eol: string): string {
	const trimmed = formattedCode.replace(/(?:\r?\n)+$/, "");
	if (!trimmed) return "";
	const hasQuote = linePrefix.includes(">");
	const emptyLinePrefix = hasQuote ? linePrefix.replace(/[ \t]+$/, "") : "";
	return trimmed
		.split(/\r?\n/)
		.map((line) => (line.length === 0 ? emptyLinePrefix : linePrefix + line))
		.join(eol);
}

/**
 * Replaces the body slices of one or more fenced code blocks in a Markdown document
 * from bottom to top in a single pass. `replacements` maps `fence.openLine` to the
 * already-prefixed body string (from `formatFenceBodyForMarkdown`).
 */
export function replaceFencesInMarkdown(text: string, fences: readonly MarkdownCodeFence[], replacements: ReadonlyMap<number, string>): string {
	const targets = fences
		.filter((f) => replacements.has(f.openLine) && f.bodyStartLine <= f.bodyEndLine)
		.sort((a, b) => b.bodyFrom - a.bodyFrom);
	let out = text;
	for (const f of targets) {
		const nextBody = replacements.get(f.openLine)!;
		out = out.slice(0, f.bodyFrom) + nextBody + out.slice(f.bodyTo);
	}
	return out;
}

/** Synthetic file name inside the Markdown document's folder so `.prettierrc` and JSONC/XML rules resolve cleanly. */
export function virtualFencePath(markdownPath: string, fence: Pick<MarkdownCodeFence, "rawLang" | "languageId">): string {
	const slash = Math.max(markdownPath.lastIndexOf("/"), markdownPath.lastIndexOf("\\"));
	const dir = slash >= 0 ? markdownPath.slice(0, slash + 1) : "";
	const raw = fence.rawLang.toLowerCase();
	const extByLang: Record<string, string> = {
		sql: "sql",
		javascript: raw === "jsx" ? "jsx" : "js",
		typescript: raw === "tsx" ? "tsx" : "ts",
		html: "html",
		css: "css",
		scss: "scss",
		less: "less",
		xml: raw === "xfd" ? "xfd" : "xml",
		json: raw === "jsonc" ? "jsonc" : "json",
		yaml: "yaml",
	};
	const ext = extByLang[fence.languageId] ?? "txt";
	return `${dir}__fence__.${ext}`;
}
