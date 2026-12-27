// Pure shared terminal types, resize guards, keyboard-yield rules, and
// 27-theme WCAG AA xterm.js palette synthesis (no DOM or Node imports).
import { contrast, luminance, TEXT } from "./contrast";
import { parseSafeHttpUrl } from "./safeUrl";

export type TerminalProfile = {
	id: string;
	label: string;
	shell: string;
	args?: string[];
	isDefault?: boolean;
};

export type TerminalInfo = {
	id: string;
	title: string;
	profileId: string;
	shell: string;
	cwd: string;
	pid?: number;
	pty: boolean;
	/** The number of the Windows that has the shell in a console of its own; the terminal draws a resize by it. */
	windowsBuild?: number;
	alive: boolean;
	exitCode?: number | null;
};

export type TerminalCreateRequest = {
	profileId?: string;
	cwd?: string;
	cols?: number;
	rows?: number;
	title?: string;
};

export type TerminalThemeInput = {
	panelBg: string;
	fg: string;
	strongFg: string;
	muted: string;
	accent: string;
	selected: string;
	error: string;
	warning: string;
	info: string;
	ok: string;
};

export type XtermPalette = {
	background: string;
	foreground: string;
	cursor: string;
	cursorAccent: string;
	selectionBackground: string;
	selectionInactiveBackground: string;
	black: string;
	red: string;
	green: string;
	yellow: string;
	blue: string;
	magenta: string;
	cyan: string;
	white: string;
	brightBlack: string;
	brightRed: string;
	brightGreen: string;
	brightYellow: string;
	brightBlue: string;
	brightMagenta: string;
	brightCyan: string;
	brightWhite: string;
};

/** Clamps terminal dimensions to safe integer ranges before sending PTY resize ioctls. */
export function clampTerminalSize(cols: number, rows: number): { cols: number; rows: number } {
	const c = Number.isFinite(cols) ? Math.round(cols) : 80;
	const r = Number.isFinite(rows) ? Math.round(rows) : 24;
	return {
		cols: Math.max(20, Math.min(400, c)),
		rows: Math.max(4, Math.min(150, r)),
	};
}

/**
 * Commands allowed to intercept keystrokes while the integrated Terminal holds keyboard focus.
 * What shows a panel or another tab is among them, as in VS Code: a shell has nothing on Ctrl+Shift+F, and what was
 * then typed for the search stood on its command line, one Enter away from being run. So did the ticket that was to
 * be chosen with Ctrl+Alt+K, and the wrong one was closed. Ctrl+B is the shell's: one letter back. Every other shortcut (Ctrl+C, Ctrl+D, Ctrl+L, Ctrl+R, Ctrl+W, Ctrl+A, Ctrl+E, Ctrl+K, Alt+B/F,
 * menu-bar Alt+F/E/V, etc.) flows directly to the running shell PTY, matching VS Code.
 *
 * Save is the app's. On Linux a shell takes Ctrl+S as "hold the output": what was typed after it ran unseen, and the
 * last output stood there as if it were new. Who presses it wants the file saved that the next command reads.
 */
const TERMINAL_ESCAPE_COMMANDS = new Set([
	"terminal",
	"terminal-new",
	"terminal-find",
	"toggle-panel",
	"toggle-panel-maximize",
	"command-palette",
	"quick-open",
	"focus-editor",
	"focus-side-panel",
	"search",
	"replace-in-files",
	"explorer",
	"docs",
	"git",
	"problems",
	"graph",
	"agent-ask",
	"recent-tab",
	"recent-tab-back",
	"next-tab",
	"previous-tab",
	"save",
	"save-as",
	"save-all",
	"switch-active-ticket",
	"open-active-ticket-side",
	"toggle-right-panel",
	"settings",
	"new-window",
	"blocks",
	"zoom-in",
	"zoom-out",
	"zoom-reset",
]);

export function shouldTerminalAllowShellCommand(commandId: string | undefined): boolean {
	return Boolean(commandId && TERMINAL_ESCAPE_COMMANDS.has(commandId));
}

function parseHexRgba(hex: string): [number, number, number, number] | null {
	if (typeof hex !== "string") return null;
	const m = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(hex.trim());
	if (!m) return null;
	const raw = m[1]!;
	if (raw.length === 3 || raw.length === 4) {
		return [
			parseInt(raw[0]! + raw[0]!, 16),
			parseInt(raw[1]! + raw[1]!, 16),
			parseInt(raw[2]! + raw[2]!, 16),
			raw.length === 4 ? parseInt(raw[3]! + raw[3]!, 16) : 255,
		];
	}
	return [
		parseInt(raw.slice(0, 2), 16),
		parseInt(raw.slice(2, 4), 16),
		parseInt(raw.slice(4, 6), 16),
		raw.length === 8 ? parseInt(raw.slice(6, 8), 16) : 255,
	];
}

function toHex(r: number, g: number, b: number): string {
	const byte = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
	return `#${byte(r)}${byte(g)}${byte(b)}`;
}

/** Converts 3/4/6/8-digit hex into an opaque #rrggbb color, compositing alpha over `underBg` when present. */
function resolveOpaqueHex(hex: string, underBg: string, fallback: string): string {
	const fg = parseHexRgba(hex);
	if (!fg) return fallback;
	if (fg[3] >= 255) return toHex(fg[0], fg[1], fg[2]);
	const bg = parseHexRgba(underBg);
	if (!bg) return toHex(fg[0], fg[1], fg[2]);
	const a = fg[3] / 255;
	return toHex(
		fg[0] * a + bg[0] * (1 - a),
		fg[1] * a + bg[1] * (1 - a),
		fg[2] * a + bg[2] * (1 - a),
	);
}

function blendHex(a: string, b: string, weightA: number): string {
	const ca = parseHexRgba(a);
	const cb = parseHexRgba(b);
	if (!ca || !cb) return a;
	const w = Math.max(0, Math.min(1, weightA));
	return toHex(
		ca[0] * w + cb[0] * (1 - w),
		ca[1] * w + cb[1] * (1 - w),
		ca[2] * w + cb[2] * (1 - w),
	);
}

/** Gently pushes `color` toward `target` until it clears `minContrast` against `bg`. */
function ensureContrast(color: string, bg: string, target: string, minContrast = TEXT): string {
	const opaque = resolveOpaqueHex(color, bg, target);
	const cur = contrast(opaque, bg);
	if (Number.isNaN(cur) || cur >= minContrast) return opaque;
	for (let step = 1; step <= 20; step++) {
		const candidate = blendHex(target, opaque, step / 20);
		if (contrast(candidate, bg) >= minContrast) return candidate;
	}
	return target;
}

/**
 * Builds a complete 16-color xterm.js theme harmonized with SSL Studio's active theme tokens.
 * Ensures primary text and ANSI semantic colors maintain WCAG AA contrast (>= 4.5:1) against
 * `--panel-bg` in both dark and light themes across all 27 built-in themes and imported VS Code themes
 * (including 4/8-digit alpha hex tokens).
 */
export function buildXtermTheme(tokens: TerminalThemeInput): XtermPalette {
	const bg = resolveOpaqueHex(tokens.panelBg || "#1e1b18", "#1e1b18", "#1e1b18");
	const bgLum = luminance(bg);
	const isDark = Number.isNaN(bgLum) ? true : bgLum < 0.32;
	const liftTarget = isDark ? "#f6f4f0" : "#151311";

	const fg = ensureContrast(tokens.fg, bg, liftTarget, TEXT);
	const strong = ensureContrast(tokens.strongFg, bg, liftTarget, TEXT);
	const muted = ensureContrast(tokens.muted, bg, liftTarget, TEXT);

	const red = ensureContrast(tokens.error, bg, liftTarget, TEXT);
	const green = ensureContrast(tokens.ok, bg, liftTarget, TEXT);
	const yellow = ensureContrast(tokens.warning, bg, liftTarget, TEXT);
	const blue = ensureContrast(tokens.info, bg, liftTarget, TEXT);
	const magentaBase = isDark ? "#d09ce8" : "#7c3f9e";
	const cyanBase = isDark ? "#68c7c4" : "#0e6f73";
	const magenta = ensureContrast(magentaBase, bg, liftTarget, TEXT);
	const cyan = ensureContrast(cyanBase, bg, liftTarget, TEXT);

	const brightRed = ensureContrast(blendHex(red, liftTarget, 0.8), bg, liftTarget, TEXT);
	const brightGreen = ensureContrast(blendHex(green, liftTarget, 0.8), bg, liftTarget, TEXT);
	const brightYellow = ensureContrast(blendHex(yellow, liftTarget, 0.8), bg, liftTarget, TEXT);
	const brightBlue = ensureContrast(blendHex(blue, liftTarget, 0.8), bg, liftTarget, TEXT);
	const brightMagenta = ensureContrast(blendHex(magenta, liftTarget, 0.8), bg, liftTarget, TEXT);
	const brightCyan = ensureContrast(blendHex(cyan, liftTarget, 0.8), bg, liftTarget, TEXT);

	// ANSI black / brightBlack / white / brightWhite preserve terminal color semantics while
	// keeping secondary (brightBlack) comments/prompts readable on both dark and light surfaces.
	const black = isDark ? blendHex(bg, "#000000", 0.55) : strong;
	const brightBlack = muted;
	const white = isDark ? fg : blendHex(bg, "#ffffff", 0.65);
	const brightWhite = isDark ? strong : blendHex(bg, "#ffffff", 0.35);

	const accentOpaque = resolveOpaqueHex(tokens.accent, bg, liftTarget);
	const selectedOpaque = resolveOpaqueHex(tokens.selected, bg, isDark ? "#35302a" : "#d8d3cb");
	const cursor = ensureContrast(accentOpaque, bg, liftTarget, 3.0);
	const selectionBg = ensureContrast(blendHex(selectedOpaque, accentOpaque, 0.72), fg, bg, TEXT);
	const selectionInactiveBg = ensureContrast(blendHex(selectedOpaque, bg, 0.65), fg, bg, TEXT);

	return {
		background: bg,
		foreground: fg,
		cursor,
		cursorAccent: bg,
		selectionBackground: selectionBg,
		selectionInactiveBackground: selectionInactiveBg,
		black,
		red,
		green,
		yellow,
		blue,
		magenta,
		cyan,
		white,
		brightBlack,
		brightRed,
		brightGreen,
		brightYellow,
		brightBlue,
		brightMagenta,
		brightCyan,
		brightWhite,
	};
}

/** Extracts a concise shell display name from a POSIX or Windows executable path. */
export function shortShellName(shellPath: string): string {
	const cleaned = shellPath.replace(/\\/g, "/").replace(/\/+$/, "");
	const base = cleaned.slice(cleaned.lastIndexOf("/") + 1);
	return base.replace(/\.(exe|cmd|bat)$/i, "") || "shell";
}

/** Normalizes line endings for piped (non-PTY) shell input so CRLF never becomes double LF (`\n\n`). */
export function normalizePipedTerminalInput(data: string): string {
	return data.replace(/\r\n|\r/g, "\n");
}

/** Maximum length of a terminal display title after stripping C0/C1 controls (C3-D5). */
export const MAX_TERMINAL_TITLE_CHARS = 120;

/** Strips C0/DEL/C1 control characters and caps terminal titles to safe printable text (C3-D5). */
export function sanitizeTerminalTitle(title: unknown, fallback: string): string {
	if (typeof title !== "string") return fallback;
	const cleaned = title.replace(/[\x00-\x1f\x7f-\x9f]/g, "").trim().slice(0, MAX_TERMINAL_TITLE_CHARS);
	return cleaned || fallback;
}

/** Builds a clean shell environment: preserves user env, case-insensitively strips OPENCODE_* / SSL_STUDIO_* secrets & flags (C3-D2), and sets terminal metadata. */
export function sanitizeTerminalEnv(
	rawEnv: Record<string, string | undefined>,
	platform: NodeJS.Platform = typeof process !== "undefined" ? process.platform : "linux",
): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [k, v] of Object.entries(rawEnv)) {
		if (typeof v !== "string" || k === "__proto__") continue;
		const upper = k.toUpperCase();
		if (upper.startsWith("OPENCODE_") || upper.startsWith("SSL_STUDIO_") || upper.startsWith("ELECTROBUN_") || upper.startsWith("HUTCH_")) continue;
		env[k] = v;
	}
	env.TERM = "xterm-256color";
	env.COLORTERM = "truecolor";
	env.TERM_PROGRAM = "SSL Studio";
	if (!Object.hasOwn(env, "LANG") && platform !== "win32") env.LANG = "en_US.UTF-8";
	return env;
}

/** Builds the Windows process-tree termination command for a shell PID (shell-free argv). */
export function windowsKillTreeCommand(pid: number): string[] {
	return ["taskkill", "/PID", String(Math.trunc(pid)), "/T", "/F"];
}

/** Strict HTTP(S) URL validator/normalizer for xterm WebLinksAddon clicks (delegates to parseSafeHttpUrl; C3-D3). */
export function parseSafeTerminalLink(uri: string): string | null {
	return parseSafeHttpUrl(uri);
}

/** Defense-in-depth URL scheme & authority allowlist for xterm WebLinksAddon clicks (C3-D3). */
export function isSafeTerminalLink(uri: string): boolean {
	return parseSafeTerminalLink(uri) !== null;
}

/** Formats a quiet one-line ANSI startup advisory when opening a shell inside a Read-Only workspace folder (ADR 0056, C3-D6). */
export function formatReadOnlyTerminalAdvisory(folderName: string): string {
	const safeName = (typeof folderName === "string" ? folderName : "").replace(/[\x00-\x1f\x7f-\x9f]/g, "").trim() || "this folder";
	return `\x1b[2m[Note: "${safeName}" is marked Read-Only in SSL Studio; OS shell commands are not restricted.]\x1b[0m\r\n`;
}

export type TerminalKeyEventLike = {
	key: string;
	ctrlKey: boolean;
	metaKey: boolean;
	altKey: boolean;
	shiftKey: boolean;
};

/**
 * Resolves the effective shortcut string shown for `Terminal: Find` under Q4:
 * default is `Ctrl+F` (Win/Linux) or `Cmd+F` (Mac) unless overridden or unbound in `state.settings.keys`.
 */
export function resolveTerminalFindKeySpec(mac: boolean, overrides?: Record<string, string>): string | null {
	const entries = overrides ? Object.entries(overrides) : [];
	const customBind = entries.find(([, cmd]) => cmd === "terminal-find")?.[0]?.trim().toLowerCase();
	if (customBind) return customBind;
	const defaultKeys = mac ? ["cmd+f", "ctrl+f"] : ["ctrl+f"];
	const defaultTouched = entries.some(([k, v]) => defaultKeys.includes(k.trim().toLowerCase()) && v !== "terminal-find");
	if (defaultTouched) return null;
	return mac ? "cmd+f" : "ctrl+f";
}

/** Returns true when `ev` matches the default `Ctrl+F` / `Cmd+F` Terminal Find binding and the user has not remapped or unbound it. */
export function shouldHandleTerminalFindKey(
	ev: TerminalKeyEventLike,
	mac: boolean,
	overrides?: Record<string, string>,
): boolean {
	const mod = mac ? ev.metaKey && !ev.ctrlKey : ev.ctrlKey && !ev.metaKey;
	if (!mod || ev.altKey || ev.shiftKey || ev.key.toLowerCase() !== "f") return false;
	const expected = mac ? "cmd+f" : "ctrl+f";
	return resolveTerminalFindKeySpec(mac, overrides) === expected;
}

export type TerminalKeyAction = "find" | "copy-and-clear" | "copy" | "native-paste" | "pass";

/**
 * Classifies terminal-local keyboard shortcuts (Q2 Option C & Q4 Option A):
 * - Find: `Ctrl+F` / `Cmd+F` unless remapped or unbound in user `keys`
 * - Copy: `Cmd+C` (Mac), `Ctrl+Shift+C` (Linux/Win), or `Ctrl+C` when text is selected (clears selection so next `Ctrl+C` sends SIGINT)
 * - Paste: `Cmd+V` (Mac), `Ctrl+Shift+V` (Linux/Win), and `Ctrl+V` (Linux/Win) yield to browser native `paste` without `preventDefault()`
 */
export function classifyTerminalKeyAction(
	ev: TerminalKeyEventLike,
	opts: { mac: boolean; hasSelection: boolean; overrides?: Record<string, string> },
): TerminalKeyAction {
	const key = ev.key.toLowerCase();
	if (shouldHandleTerminalFindKey(ev, opts.mac, opts.overrides)) return "find";

	if (opts.mac) {
		if (ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && key === "c") return "copy";
		if (ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && key === "v") return "native-paste";
		return "pass";
	}

	if (ev.ctrlKey && ev.shiftKey && !ev.altKey && !ev.metaKey && key === "c") return "copy";
	if (ev.ctrlKey && !ev.shiftKey && !ev.altKey && !ev.metaKey && key === "c" && opts.hasSelection) return "copy-and-clear";
	if (ev.ctrlKey && !ev.altKey && !ev.metaKey && key === "v") return "native-paste";
	return "pass";
}

/** WAI-ARIA listbox navigation index helper for the terminal tabs rail (ADR 0010). */
export function nextTerminalListboxIndex(current: number, key: string, count: number): number | null {
	if (count <= 0) return null;
	if (key === "Home") return 0;
	if (key === "End") return count - 1;
	if (key === "ArrowDown") return (current + 1) % count;
	if (key === "ArrowUp") return (current - 1 + count) % count;
	return null;
}
