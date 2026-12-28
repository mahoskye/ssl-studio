// CommonMark §4.5 fenced code block helpers shared across agent prompts,
// reply parsers, tidy extractors, work-context truncation, and plan JSON parsing.

export type FenceChar = "`" | "~";

export type FenceOpener = {
	ch: FenceChar;
	len: number;
	info: string;
	lang: string;
};

export type ScannedFenceBlock = {
	ch: FenceChar;
	len: number;
	info: string;
	lang: string;
	/** Raw lines inside the fence, joined by `\n` (preserves indentation and trailing spaces). */
	code: string;
	/** 0-based line index of the opening fence line. */
	startLine: number;
	/** 0-based line index of the closing fence line. */
	endLine: number;
};

// Per CommonMark §2.2 / §4.5, opening and closing fences may be indented by at most 3 spaces (never a tab).
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/;
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

/** Matches a CommonMark §4.5 opening fence line, ignoring inline code spans like ```` ```foo.ssl``` ````. */
export function matchFenceOpen(line: string): FenceOpener | null {
	const m = FENCE_OPEN_RE.exec(line);
	if (!m) return null;
	const ch = m[1]![0] as FenceChar;
	const rawInfo = m[2]!;
	if (ch === "`" && rawInfo.includes("`")) return null;
	const info = rawInfo.trim();
	return {
		ch,
		len: m[1]!.length,
		info,
		lang: (info.split(/\s+/)[0] ?? "").toLowerCase(),
	};
}

/**
 * The fence that a line opens for an export, and the language it names, without what else is written right behind that:
 * `js{1,3}` is `js`. An export goes line by line and knows no lists, so a fence that a tab sets in is one here.
 */
export function exportedFence(line: string): { delim: FenceChar; len: number; lang: string } | null {
	const open = matchFenceOpen(line.replace(/^[ \t]{0,3}/, ""));
	return open && { delim: open.ch, len: open.len, lang: /^[\w+#.-]*/.exec(open.lang)![0] };
}

/** True when `line` closes `open` (same fence char, at least as long, only optional trailing whitespace). */
export function isFenceClose(line: string, open: Pick<FenceOpener, "ch" | "len">): boolean {
	const m = FENCE_CLOSE_RE.exec(line);
	return Boolean(m && m[1]![0] === open.ch && m[1]!.length >= open.len);
}

/** Scans all closed CommonMark fenced code blocks in `markdown`, handling nested fences cleanly. */
export function scanFencedBlocks(markdown: string): ScannedFenceBlock[] {
	const lines = markdown.replace(/\r\n/g, "\n").split("\n");
	const blocks: ScannedFenceBlock[] = [];
	let active: { open: FenceOpener; startLine: number; lines: string[] } | null = null;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!;
		if (!active) {
			const open = matchFenceOpen(line);
			if (open) active = { open, startLine: i, lines: [] };
		} else if (isFenceClose(line, active.open)) {
			blocks.push({
				ch: active.open.ch,
				len: active.open.len,
				info: active.open.info,
				lang: active.open.lang,
				code: active.lines.join("\n"),
				startLine: active.startLine,
				endLine: i,
			});
			active = null;
		} else {
			active.lines.push(line);
		}
	}
	return blocks;
}

/** Returns only prose lines outside fenced code blocks. */
export function stripFencedBlocks(markdown: string): string {
	const lines = markdown.replace(/\r\n/g, "\n").split("\n");
	const prose: string[] = [];
	let active: FenceOpener | null = null;
	for (const line of lines) {
		if (!active) {
			const open = matchFenceOpen(line);
			if (open) {
				active = open;
				continue;
			}
			prose.push(line);
		} else if (isFenceClose(line, active)) {
			active = null;
		}
	}
	return prose.join("\n");
}

/** Returns the active unclosed fence at EOF in `markdown`, or `null` when all fences are balanced. */
export function unclosedFenceIn(markdown: string): { ch: FenceChar; len: number } | null {
	let active: FenceOpener | null = null;
	for (const line of markdown.split(/\r?\n/)) {
		if (!active) {
			const open = matchFenceOpen(line);
			if (open) active = open;
		} else if (isFenceClose(line, active)) {
			active = null;
		}
	}
	return active ? { ch: active.ch, len: active.len } : null;
}

/** Wraps `code` in a backtick fence longer than any backtick run inside `code` so embedded fences never break out. */
export function wrapInCodeFence(code: string, lang = ""): string {
	let maxTicks = 0;
	for (const m of code.matchAll(/`+/g)) {
		if (m[0].length > maxTicks) maxTicks = m[0].length;
	}
	const fence = "`".repeat(Math.max(3, maxTicks + 1));
	return `${fence}${lang}\n${code}\n${fence}`;
}
