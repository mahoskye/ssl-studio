// Shared Output panel channel definitions, inference, ANSI stripping,
// secret redaction, bounds, filtering, and copy formatting for SSL Studio (VS Code Output precedent).
import { filterStreamedPemLinePhase, redactSecrets, scrubPemPrivateKeys, type PemStreamPhase } from "./redact";

export const MAX_OUTPUT_ENTRIES = 1500;
export const MAX_LEGACY_OUTPUT_LINES = 500;
export const MAX_OUTPUT_LINE_CHARS = 4096;
const TRUNCATED_SUFFIX = " … [truncated]";

export type OutputChannelId = "studio" | "lsp" | "agent" | "git" | "docs";
export type OutputChannelSelection = "all" | OutputChannelId;
export type OutputLevel = "info" | "warn" | "error";

export type OutputChannelMeta = {
	id: OutputChannelId;
	/** Full label shown in the VS Code-style channel dropdown. */
	label: string;
	/** Short prefix badge shown on lines when viewing All Channels. */
	shortLabel: string;
	/** Empty-channel hint text. */
	description: string;
};

export const OUTPUT_CHANNELS: readonly OutputChannelMeta[] = [
	{
		id: "studio",
		label: "SSL Studio",
		shortLabel: "Studio",
		description: "Workspace events, file reloads, recovery notices, and application errors.",
	},
	{
		id: "lsp",
		label: "STARLIMS Language Server",
		shortLabel: "LSP",
		description: "starlims-lsp lifecycle, stderr output, server log messages, and format-on-save.",
	},
	{
		id: "agent",
		label: "Agent & MCP",
		shortLabel: "Agent",
		description: "opencode server status, MCP configuration, and agent turn events.",
	},
	{
		id: "git",
		label: "Git",
		shortLabel: "Git",
		description: "Source Control status refreshes, staging, commits, and repository errors.",
	},
	{
		id: "docs",
		label: "Documents & Audit",
		shortLabel: "Docs",
		description: "Workspace document audit summaries, schema syncs, exports, and local history.",
	},
] as const;

export const OUTPUT_CHANNEL_MAP: Readonly<Record<OutputChannelId, OutputChannelMeta>> = Object.assign(
	Object.create(null),
	Object.fromEntries(OUTPUT_CHANNELS.map((c) => [c.id, c])),
) as Record<OutputChannelId, OutputChannelMeta>;

export const OUTPUT_WORD_WRAP_KEY = "output.wordWrap";
export const OUTPUT_TIMESTAMPS_KEY = "output.timestamps";

export function parseOutputBoolPref(stored: string | null, fallback = true): boolean {
	if (stored === "off" || stored === "false") return false;
	if (stored === "on" || stored === "true") return true;
	return fallback;
}

export function formatOutputBoolPref(value: boolean): "on" | "off" {
	return value ? "on" : "off";
}

export function isOutputChannelId(value: unknown): value is OutputChannelId {
	return typeof value === "string" && Object.hasOwn(OUTPUT_CHANNEL_MAP, value);
}

export function isOutputLevel(value: unknown): value is OutputLevel {
	return value === "info" || value === "warn" || value === "error";
}

export function sanitizeOutputChannel(channel: unknown, fallbackText = ""): OutputChannelId {
	return isOutputChannelId(channel) ? channel : inferOutputChannel(fallbackText);
}

export function sanitizeOutputLevel(level: unknown, fallbackText = ""): OutputLevel {
	return isOutputLevel(level) ? level : inferOutputLevel(fallbackText);
}

export type OutputEntry = {
	id: number;
	time: string;
	channel: OutputChannelId;
	level: OutputLevel;
	text: string;
};

export type OutputLevelFilter = {
	error: boolean;
	warn: boolean;
	info: boolean;
};

export const DEFAULT_OUTPUT_LEVEL_FILTER: OutputLevelFilter = {
	error: true,
	warn: true,
	info: true,
};

/** Strips ANSI CSI/OSC escape sequences so subprocess stderr renders cleanly in plain monospace. */
export function stripAnsi(text: string): string {
	return text
		.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
		.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "");
}

function sliceSurrogateSafe(text: string, maxChars: number): string {
	if (text.length <= maxChars) return text;
	let cut = maxChars;
	if (cut > 0) {
		const code = text.charCodeAt(cut - 1);
		if (code >= 0xd800 && code <= 0xdbff) cut--;
	}
	return text.slice(0, cut);
}

/** Caps a single Output line cleanly without splitting a UTF-16 surrogate pair. */
export function truncateOutputLine(text: string, maxChars = MAX_OUTPUT_LINE_CHARS): string {
	if (text.length <= maxChars) return text;
	return `${sliceSurrogateSafe(text, maxChars)}${TRUNCATED_SUFFIX}`;
}

const REDACT_WINDOW_CHARS = 16_384;
const STREAM_MAX_INCOMPLETE_LINE_CHARS = 16_384;

function computeRedactLookaheadGuard(extraSecrets?: readonly string[]): number {
	let extraMax = 0;
	if (extraSecrets?.length) {
		for (const raw of extraSecrets) {
			if (typeof raw !== "string" || raw.length < 4) continue;
			// Account for raw, worst-case 3x percent-encoded, and base64(`opencode:${raw}`).
			const worst = Math.max(raw.length * 3, Math.ceil((raw.length + 9) / 3) * 4);
			if (worst > extraMax) extraMax = worst;
		}
	}
	return Math.min(16_384, Math.max(1024, extraMax + 64));
}

/**
 * Redacts an artificially cut prefix `window` of a longer line, then unconditionally drops the
 * trailing `guard` characters so no secret straddling the right cut can ever leak even when
 * earlier redactions shrink `window` below `maxChars`.
 */
function redactOversizedWindowPrefix(
	window: string,
	extraSecrets: readonly string[] | undefined,
	guard: number,
	maxChars = MAX_OUTPUT_LINE_CHARS,
): string {
	const redacted = redactSecrets(window, extraSecrets);
	const safeLimit = Math.min(maxChars, Math.max(0, redacted.length - guard));
	if (safeLimit === 0) {
		return redacted.includes("[REDACTED") ? `[REDACTED]${TRUNCATED_SUFFIX}` : TRUNCATED_SUFFIX.trimStart();
	}
	return `${sliceSurrogateSafe(redacted, safeLimit)}${TRUNCATED_SUFFIX}`;
}

/** Redacts secrets (within a bounded surrogate-safe lookahead window for multi-MB lines) and caps a line cleanly. */
function redactAndBoundLine(
	line: string,
	extraSecrets?: readonly string[],
	maxChars = MAX_OUTPUT_LINE_CHARS,
): string {
	const guard = computeRedactLookaheadGuard(extraSecrets);
	if (line.length > REDACT_WINDOW_CHARS + guard) {
		const window = sliceSurrogateSafe(line, REDACT_WINDOW_CHARS + guard);
		return redactOversizedWindowPrefix(window, extraSecrets, guard, maxChars);
	}
	return truncateOutputLine(redactSecrets(line, extraSecrets), maxChars);
}

function keepPemBoundaryTail(chunk: string): string {
	const tail = chunk.slice(-80);
	const dashRun = tail.lastIndexOf("-----");
	if (dashRun >= 0) return tail.slice(dashRun);
	return tail.endsWith("-") ? tail.slice(-4) : "";
}

export type RedactedLineStreamOptions = {
	onLine?: (line: string) => void;
	getSecrets?: () => readonly string[];
	/** Maximum characters retained in `tail()` (built strictly from already PEM-filtered & redacted lines). */
	maxTailChars?: number;
	/** Maximum incomplete newline-less prefix buffered before flushing a boundary-guarded redacted head. */
	maxIncompleteLineChars?: number;
	/** Maximum emitted length per line (defaults to `MAX_OUTPUT_LINE_CHARS`). */
	maxLineChars?: number;
};

/**
 * Shared stateful stderr/log line stream redactor used by both `Agent.drainStderr()` and `LspProcess`:
 * - tracks multi-line PEM private keys across arbitrary chunk boundaries via `filterStreamedPemLine()`;
 * - strips ANSI escapes and redacts secrets BEFORE bounding lines or appending to `tail()`;
 * - guards oversized newline-less lines with a lookahead margin so secrets straddling chunk splits never leak.
 */
export function createRedactedLineStream(options: RedactedLineStreamOptions = {}): {
	push: (text: string) => void;
	flush: () => void;
	tail: () => string;
} {
	const maxTailChars = options.maxTailChars ?? 8 * 1024;
	const maxIncomplete = options.maxIncompleteLineChars ?? STREAM_MAX_INCOMPLETE_LINE_CHARS;
	const maxLineChars = options.maxLineChars ?? MAX_OUTPUT_LINE_CHARS;

	let tailBuf = "";
	let lineBuf = "";
	let pemPhase: PemStreamPhase = "none";
	let discardUntilNl = false;
	let discardPemTail = "";

	const appendTail = (safeLine: string) => {
		tailBuf = tailBuf ? `${tailBuf}\n${safeLine}` : safeLine;
		if (tailBuf.length > maxTailChars) {
			tailBuf = tailBuf.slice(tailBuf.length - maxTailChars);
			if (tailBuf.length > 0) {
				const lead = tailBuf.charCodeAt(0);
				if (lead >= 0xdc00 && lead <= 0xdfff) tailBuf = tailBuf.slice(1);
			}
		}
	};

	const emitSafe = (safe: string) => {
		if (!safe.trim()) return;
		appendTail(safe);
		options.onLine?.(safe);
	};

	const processCompleteLine = (rawLine: string, secrets: readonly string[] | undefined) => {
		const clean = stripAnsi(rawLine).replace(/\r$/, "").replace(/\r/g, " ").trimEnd();
		const res = filterStreamedPemLinePhase(clean, pemPhase, true);
		pemPhase = res.nextPhase;
		if (res.output === null) return;
		emitSafe(redactAndBoundLine(res.output, secrets, maxLineChars));
	};

	const processOversizedIncompleteHead = (
		rawHead: string,
		secrets: readonly string[] | undefined,
		guard: number,
	): string => {
		const clean = stripAnsi(rawHead).replace(/\r/g, " ");
		const res = filterStreamedPemLinePhase(clean, pemPhase, false, true);
		pemPhase = res.nextPhase;
		if (res.output !== null) {
			const headWindow = sliceSurrogateSafe(res.output, maxIncomplete + guard);
			emitSafe(redactOversizedWindowPrefix(headWindow, secrets, guard, maxLineChars));
		}
		return keepPemBoundaryTail(clean.slice(res.consumedEnd));
	};

	const drain = (isFlush: boolean) => {
		const secrets = options.getSecrets?.();
		let start = 0;
		for (;;) {
			const nl = lineBuf.indexOf("\n", start);
			if (nl < 0) break;
			const line = lineBuf.slice(start, nl);
			start = nl + 1;
			if (discardUntilNl) {
				const cleanTail = stripAnsi(line).replace(/\r$/, "");
				pemPhase = filterStreamedPemLinePhase(discardPemTail + cleanTail, pemPhase, false, false).nextPhase;
				discardUntilNl = false;
				discardPemTail = "";
				continue;
			}
			processCompleteLine(line, secrets);
		}
		lineBuf = lineBuf.slice(start);
		if (isFlush) {
			if (lineBuf) {
				if (discardUntilNl) {
					const cleanTail = stripAnsi(lineBuf).replace(/\r$/, "");
					pemPhase = filterStreamedPemLinePhase(discardPemTail + cleanTail, pemPhase, false, false).nextPhase;
				} else {
					processCompleteLine(lineBuf, secrets);
				}
			}
			lineBuf = "";
			discardUntilNl = false;
			discardPemTail = "";
			return;
		}
		const guard = computeRedactLookaheadGuard(secrets);
		if (lineBuf.length > maxIncomplete + guard) {
			if (!discardUntilNl) {
				discardPemTail = processOversizedIncompleteHead(lineBuf, secrets, guard);
				discardUntilNl = true;
			} else {
				const probe = discardPemTail + stripAnsi(lineBuf).replace(/\r/g, " ");
				const res = filterStreamedPemLinePhase(probe, pemPhase, false, false);
				pemPhase = res.nextPhase;
				discardPemTail = keepPemBoundaryTail(probe.slice(res.consumedEnd));
			}
			lineBuf = "";
		}
	};

	return {
		push(text: string) {
			if (!text) return;
			lineBuf += text;
			drain(false);
		},
		flush() {
			drain(true);
		},
		tail() {
			return tailBuf;
		},
	};
}

/** Strips ANSI, normalizes line endings, redacts secrets, and bounds a single Output line. */
export function sanitizeOutputLine(line: string, extraSecrets?: readonly string[]): string {
	const clean = stripAnsi(line).replace(/\r\n/g, "\n").replace(/\r/g, "\n").trimEnd();
	if (!clean.trim()) return "";
	return redactAndBoundLine(clean, extraSecrets);
}

/** Splits an arbitrary stderr/log chunk into trimmed non-empty redacted & length-bounded lines. */
export function splitLogLines(chunk: string, extraSecrets?: readonly string[], maxLines = MAX_OUTPUT_ENTRIES): string[] {
	const normalized = scrubPemPrivateKeys(stripAnsi(chunk).replace(/\r\n/g, "\n").replace(/\r/g, "\n"));
	const raw = normalized
		.split("\n")
		.map((l) => l.trimEnd())
		.filter((l) => l.trim().length > 0);
	const tail = Number.isFinite(maxLines) && raw.length > maxLines ? raw.slice(-maxLines) : raw;
	return tail.map((l) => redactAndBoundLine(l, extraSecrets));
}

/** Infers the best Output channel when legacy `log(line)` callers omit an explicit channel. */
export function inferOutputChannel(text: string): OutputChannelId {
	const t = text.toLowerCase();
	if (
		t.includes("starlims-lsp") ||
		t.includes("language server") ||
		t.includes("format on save") ||
		/\blsp\b/.test(t)
	) {
		return "lsp";
	}
	if (t.includes("opencode") || /\bagent\b/.test(t) || /\bmcp\b/.test(t)) {
		return "agent";
	}
	if (/\bgit\b/.test(t) || t.includes("repository")) {
		return "git";
	}
	if (
		t.includes("local history") ||
		t.includes("document audit") ||
		t.includes("catalog") ||
		t.includes("schema")
	) {
		return "docs";
	}
	return "studio";
}

/** Infers a log line's severity level from explicit prefixes or common error/warning wording. */
export function inferOutputLevel(text: string): OutputLevel {
	const t = text.trimStart().toLowerCase();
	if (
		t.startsWith("error:") ||
		t.startsWith("[error]") ||
		t.startsWith("uncaught:") ||
		t.startsWith("display error") ||
		/\b(failed|fatal|panic|exception|eacces|enoent)\b/.test(t)
	) {
		return "error";
	}
	if (
		t.startsWith("warn:") ||
		t.startsWith("warning:") ||
		t.startsWith("[warn]") ||
		/\b(skipped|restarting|did not answer|timed out|warning)\b/.test(t)
	) {
		return "warn";
	}
	return "info";
}

export function isOutputLevelFiltered(filter: OutputLevelFilter): boolean {
	return !(filter.error && filter.warn && filter.info);
}

/** Counts entries per channel plus total across all channels for dropdown badges. */
export function countOutputByChannel(entries: readonly OutputEntry[]): Record<OutputChannelSelection, number> {
	const counts: Record<OutputChannelSelection, number> = {
		all: entries.length,
		studio: 0,
		lsp: 0,
		agent: 0,
		git: 0,
		docs: 0,
	};
	for (const e of entries) {
		const ch = isOutputChannelId(e.channel) ? e.channel : "studio";
		counts[ch]++;
	}
	return counts;
}

/** Filters Output entries by selected channel, severity checkboxes, and multi-word query. */
export function filterOutputEntries(
	entries: readonly OutputEntry[],
	opts: {
		channel: OutputChannelSelection;
		levels: OutputLevelFilter;
		query: string;
	},
): OutputEntry[] {
	const q = opts.query.trim().toLowerCase();
	const words = q ? q.split(/\s+/) : [];
	return entries.filter((e) => {
		const ch = isOutputChannelId(e.channel) ? e.channel : "studio";
		const lvl = isOutputLevel(e.level) ? e.level : "info";
		if (opts.channel !== "all" && ch !== opts.channel) return false;
		if (!opts.levels[lvl]) return false;
		if (words.length) {
			const meta = OUTPUT_CHANNEL_MAP[ch];
			const hay = `${e.time} ${meta.label} ${meta.shortLabel} ${lvl} ${e.text}`.toLowerCase();
			if (!words.every((w) => hay.includes(w))) return false;
		}
		return true;
	});
}

/** Formats visible Output entries as plain text for "Copy Output", redacting any sensitive values. */
export function formatOutputForCopy(
	entries: readonly OutputEntry[],
	opts: { showTimestamps: boolean; showChannelTag: boolean },
): string {
	return entries
		.map((e) => {
			const parts: string[] = [];
			const ch = isOutputChannelId(e.channel) ? e.channel : "studio";
			if (opts.showTimestamps && e.time) parts.push(e.time);
			if (opts.showChannelTag) parts.push(`[${OUTPUT_CHANNEL_MAP[ch].shortLabel}]`);
			parts.push(redactSecrets(e.text));
			return parts.join("  ");
		})
		.join("\n");
}
