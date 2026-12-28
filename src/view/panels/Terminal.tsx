// VS Code-aligned Integrated Terminal panel: real PTY shells powered by xterm.js,
// 27-theme WCAG AA live palette sync, split New Terminal / Shell Profile header button,
// multi-terminal tabs rail, inline SearchAddon find bar, copy/paste, and context menus.
import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import {
	buildXtermTheme,
	classifyTerminalKeyAction,
	formatReadOnlyTerminalAdvisory,
	nextTerminalListboxIndex,
	parseSafeTerminalLink,
	resolveTerminalFindKeySpec,
	sanitizeTerminalTitle,
	type TerminalInfo,
	type TerminalProfile,
} from "../../shared/terminal";
import { redactSecrets } from "../../shared/redact";
import { backend, on } from "../backend";
import { ask } from "../dialogs";
import { Icon } from "../Icon";
import { displayKeyForPlatform, effectiveKeys, keysOf } from "../keys";
import { Menu, type MenuItem } from "../Menu";
import { chooseFromMenu } from "./RowMenu";
import { searchAltToggleKey } from "./searchLines";
import {
	canonical,
	isInsideWorkspace,
	isMultiRootWorkspace,
	isPathReadOnly,
	notify,
	onWorkspaceFullReset,
	readOnlyFolderForPath,
	state,
	workspaceFolders,
	workspaceKey,
} from "../state";
import { themeVersion } from "../themes/themes";
import { hideBottom } from "./registry";
import { registerTerminalBridge } from "./terminalBridge";

type TerminalRuntime = {
	id: string;
	term: XTerm;
	fit: FitAddon;
	search: SearchAddon;
	hostEl: HTMLDivElement;
	opened: boolean;
	pendingOutput: string[];
	lastCols: number;
	lastRows: number;
};

const MAX_PREOPEN_CHUNKS = 512;
const MAX_EARLY_IDS = 32;

const runtimes = new Map<string, TerminalRuntime>();
const earlyOutput = new Map<string, string[]>();
const earlyExits = new Map<string, number | null>();
const restartingIds = new Set<string>();
const [terminals, setTerminals] = createSignal<TerminalInfo[]>([]);
const [activeTerminalId, setActiveTerminalId] = createSignal<string | null>(null);
const [profiles, setProfiles] = createSignal<TerminalProfile[]>([]);
const [tabsRailOverride, setTabsRailOverride] = createSignal<boolean | null>(null);
const [findOpen, setFindOpen] = createSignal(false);
const [findQuery, setFindQuery] = createSignal("");
const [findCaseSensitive, setFindCaseSensitive] = createSignal(false);
const [findRegex, setFindRegex] = createSignal(false);
const [findNotFound, setFindNotFound] = createSignal(false);

let listenersInstalled = false;
let profilesLoaded = false;
let autoCreating = false;
let pendingCreateCount = 0;
let terminalWorkspaceEpoch = 0;
let trackedWorkspaceKey: string | null = null;
let trackedWorkspaceRoots = new Set<string>();
let findInputEl: HTMLInputElement | undefined;
let findBarOpen = false;
/**
 * Whether the keyboard is to go into the terminal when it is next drawn (ADR 0064): it was asked for (opened, started,
 * chosen), or the terminal had it when it was taken out of the page. Drawing it is not a reason of itself: the panel
 * comes back each time a script follows a document, and the script has the keyboard then. A terminal that only had it
 * has lost it once anything else in the page got it: what is typed for that script must not end up in a shell.
 */
let keyboardIsOurs: false | "asked" | "had" = false;

const isMacPlatform = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "");

/** True while an IME composition session is active (prevents hijacking CJK Escape/Enter/shortcuts; C3-D7). */
export function isImeComposing(e: { isComposing?: boolean; keyCode?: number } | null | undefined): boolean {
	return Boolean(e && (e.isComposing || e.keyCode === 229));
}

function formatExitBanner(exitCode: number | null): string {
	const codeLabel = exitCode === null ? "" : ` with code ${exitCode}`;
	return `\r\n\x1b[2m[Process exited${codeLabel} — press Enter to restart]\x1b[0m\r\n`;
}

function pushCappedChunk(list: string[], chunk: string) {
	list.push(chunk);
	if (list.length > MAX_PREOPEN_CHUNKS) list.splice(0, list.length - MAX_PREOPEN_CHUNKS);
}

function bufferEarlyOutput(id: string, chunk: string) {
	let buf = earlyOutput.get(id);
	if (!buf) {
		if (earlyOutput.size >= MAX_EARLY_IDS) {
			const oldest = earlyOutput.keys().next().value;
			if (oldest !== undefined) earlyOutput.delete(oldest);
		}
		buf = [];
		earlyOutput.set(id, buf);
	}
	pushCappedChunk(buf, chunk);
}

function bufferEarlyExit(id: string, exitCode: number | null) {
	if (!earlyExits.has(id) && earlyExits.size >= MAX_EARLY_IDS) {
		const oldest = earlyExits.keys().next().value;
		if (oldest !== undefined) earlyExits.delete(oldest);
	}
	earlyExits.set(id, exitCode);
}

export function newTerminalShortcutLabel(): string {
	const mac = isMacPlatform();
	const overrides = state.settings.keys ?? {};
	const custom = Object.entries(overrides).find(([, cmd]) => cmd === "terminal-new")?.[0]?.trim().toLowerCase();
	if (custom) return displayKeyForPlatform(custom, mac);
	const map = effectiveKeys(
		{ "ctrl+shift+`": "terminal-new", "ctrl+shift+~": "terminal-new" },
		overrides,
	);
	const first = keysOf("terminal-new", map)[0];
	return first ? displayKeyForPlatform(first, mac) : "";
}

export function findShortcutLabel(): string {
	const mac = isMacPlatform();
	const spec = resolveTerminalFindKeySpec(mac, state.settings.keys);
	return spec ? displayKeyForPlatform(spec, mac) : "";
}

function readCssToken(styles: CSSStyleDeclaration, name: string, fallback: string): string {
	const raw = styles.getPropertyValue(name).trim();
	return raw || fallback;
}

function readLiveTerminalAppearance() {
	const root = document.documentElement;
	const styles = getComputedStyle(root);
	const theme = buildXtermTheme({
		panelBg: readCssToken(styles, "--panel-bg", "#1e1b18"),
		fg: readCssToken(styles, "--fg", "#ddd6cc"),
		strongFg: readCssToken(styles, "--strong-fg", "#f4efe8"),
		muted: readCssToken(styles, "--muted", "#a3998d"),
		accent: readCssToken(styles, "--accent", "#d48b4b"),
		selected: readCssToken(styles, "--selected", "#35302a"),
		error: readCssToken(styles, "--error", "#e06c6c"),
		warning: readCssToken(styles, "--warning", "#e0b050"),
		info: readCssToken(styles, "--info", "#6ca4e0"),
		ok: readCssToken(styles, "--ok", "#68b87a"),
	});
	const fontFamily = readCssToken(styles, "--code-font", "monospace");
	const { baseFont, scale } = untrack(() => ({
		baseFont: Number(state.settings.fontSize) || 13,
		scale: Number(state.settings.uiScale) || 1,
	}));
	const fontSize = Math.max(10, Math.min(28, Math.round((baseFont - 1) * scale)));
	return { theme, fontFamily, fontSize };
}

function syncAllTerminalThemes() {
	if (typeof document === "undefined" || runtimes.size === 0) return;
	const { theme, fontFamily, fontSize } = readLiveTerminalAppearance();
	for (const rt of runtimes.values()) {
		rt.term.options.theme = theme;
		rt.term.options.fontFamily = fontFamily;
		rt.term.options.fontSize = fontSize;
		if (rt.opened && rt.hostEl.isConnected && rt.hostEl.clientWidth > 0 && rt.hostEl.clientHeight > 0) {
			fitRuntime(rt);
		}
	}
}

function fitRuntime(rt: TerminalRuntime) {
	if (!rt.opened || !rt.hostEl.isConnected) return;
	if (rt.hostEl.clientWidth < 32 || rt.hostEl.clientHeight < 20) return;
	try {
		rt.fit.fit();
		const { cols, rows } = rt.term;
		if (cols > 0 && rows > 0 && (cols !== rt.lastCols || rows !== rt.lastRows)) {
			rt.lastCols = cols;
			rt.lastRows = rows;
			void backend.terminalResize(rt.id, cols, rows).catch(() => {});
		}
	} catch {
		// Fit can fail transiently while layout settles.
	}
}

function ensureBackendListeners() {
	if (listenersInstalled) return;
	listenersInstalled = true;
	document.addEventListener("focusin", (e) => {
		if (keyboardIsOurs === "had" && !(e.target as Element | null)?.closest?.(".term-xterm")) keyboardIsOurs = false;
	});
	on("terminalData", ({ id, data }) => {
		const rt = runtimes.get(id);
		if (!rt) {
			// Buffer early output arriving before backend.terminalCreate resolves (B1).
			bufferEarlyOutput(id, data);
			return;
		}
		if (rt.opened) {
			rt.term.write(data);
		} else {
			pushCappedChunk(rt.pendingOutput, data);
		}
	});
	on("terminalExit", ({ id, exitCode }) => {
		const rt = runtimes.get(id);
		if (!rt) {
			// Buffer immediate exit arriving before backend.terminalCreate resolves (B1).
			bufferEarlyExit(id, exitCode);
			return;
		}
		setTerminals((prev) =>
			prev.map((t) => (t.id === id ? { ...t, alive: false, exitCode } : t)),
		);
		const msg = formatExitBanner(exitCode);
		if (rt.opened) rt.term.write(msg);
		else pushCappedChunk(rt.pendingOutput, msg);
	});
}

async function ensureProfilesLoaded() {
	if (profilesLoaded) return;
	profilesLoaded = true;
	try {
		const list = await backend.terminalProfiles();
		setProfiles(list);
	} catch {
		profilesLoaded = false;
	}
}

async function copySelection(rt: TerminalRuntime) {
	const epoch = terminalWorkspaceEpoch;
	if (runtimes.get(rt.id) !== rt) return;
	const text = rt.term.getSelection();
	if (!text) return;
	const { copyText } = await import("../commands");
	if (epoch !== terminalWorkspaceEpoch) return;
	await copyText(text);
}

async function pasteIntoTerminal(rt: TerminalRuntime) {
	const epoch = terminalWorkspaceEpoch;
	const info = terminals().find((t) => t.id === rt.id);
	if (!info?.alive || runtimes.get(rt.id) !== rt) return;
	try {
		const text = await navigator.clipboard?.readText();
		if (epoch !== terminalWorkspaceEpoch || runtimes.get(rt.id) !== rt) return;
		const latest = terminals().find((t) => t.id === rt.id);
		if (!latest?.alive) return;
		if (text) rt.term.paste(text);
	} catch {
		if (epoch !== terminalWorkspaceEpoch || runtimes.get(rt.id) !== rt) return;
		notify(
			isMacPlatform()
				? "Could not read from clipboard. Press Cmd+V in the terminal to paste."
				: "Could not read from clipboard. Press Ctrl+V or Ctrl+Shift+V in the terminal to paste.",
			"error",
		);
	}
}

export async function pasteActiveTerminal(): Promise<void> {
	const id = activeTerminalId();
	const rt = id ? runtimes.get(id) : undefined;
	if (!rt) return;
	await pasteIntoTerminal(rt);
}

function createRuntimeFor(info: TerminalInfo): TerminalRuntime {
	const { theme, fontFamily, fontSize } = readLiveTerminalAppearance();
	const term = new XTerm({
		theme,
		fontFamily,
		fontSize,
		lineHeight: 1.25,
		cursorBlink: true,
		cursorStyle: "block",
		scrollback: 5000,
		allowProposedApi: true,
		convertEol: !info.pty,
		...(info.windowsBuild ? { windowsPty: { backend: "conpty" as const, buildNumber: info.windowsBuild } } : {}),
		macOptionIsMeta: isMacPlatform(),
		// Programs choose their colours for a dark screen: on a light theme PowerShell wrote what follows a command in white.
		minimumContrastRatio: 4.5,
	});
	const fit = new FitAddon();
	const search = new SearchAddon();
	const webLinks = new WebLinksAddon((event, uri) => {
		if (!(event.ctrlKey || event.metaKey)) return;
		const safeHref = parseSafeTerminalLink(uri);
		if (!safeHref) return;
		window.open(safeHref, "_blank", "noopener,noreferrer");
	});
	term.loadAddon(fit);
	term.loadAddon(search);
	term.loadAddon(webLinks);

	const hostEl = document.createElement("div");
	hostEl.className = "term-xterm";
	hostEl.addEventListener("focusin", () => {
		keyboardIsOurs = "had";
	});
	// Lost to something else while still in the page: given up. Lost by being taken out of the page: kept for its return.
	hostEl.addEventListener("focusout", () => {
		queueMicrotask(() => {
			if (hostEl.isConnected && !hostEl.contains(document.activeElement)) keyboardIsOurs = false;
		});
	});

	const rt: TerminalRuntime = {
		id: info.id,
		term,
		fit,
		search,
		hostEl,
		opened: false,
		pendingOutput: [],
		lastCols: 0,
		lastRows: 0,
	};

	term.attachCustomKeyEventHandler((ev) => {
		if (ev.type !== "keydown" || isImeComposing(ev)) return true;
		const action = classifyTerminalKeyAction(ev, {
			mac: isMacPlatform(),
			hasSelection: term.hasSelection(),
			overrides: state.settings.keys,
		});
		if (action === "find") {
			ev.preventDefault();
			openTerminalFind();
			return false;
		}
		if (action === "copy-and-clear") {
			ev.preventDefault();
			void copySelection(rt);
			term.clearSelection();
			return false;
		}
		if (action === "copy") {
			ev.preventDefault();
			void copySelection(rt);
			return false;
		}
		if (action === "native-paste") {
			// Q2 Option C: return false WITHOUT ev.preventDefault() so native browser paste feeds xterm's bracketed-paste handler.
			return false;
		}
		return true;
	});

	term.onData((data) => {
		const current = terminals().find((t) => t.id === info.id);
		if (!current) return;
		if (!current.alive) {
			if (data === "\r" || data === "\n") {
				void restartTerminal(info.id);
			}
			return;
		}
		void backend.terminalWrite(info.id, data).catch(() => {});
	});

	runtimes.set(info.id, rt);
	return rt;
}

function disposeRuntime(id: string) {
	const rt = runtimes.get(id);
	if (!rt) return;
	runtimes.delete(id);
	try {
		rt.term.dispose();
	} catch {
		// Already disposed.
	}
	rt.hostEl.remove();
}

export function resetAllTerminalViews() {
	terminalWorkspaceEpoch++;
	autoCreating = false;
	keyboardIsOurs = false;
	findBarOpen = false;
	findInputEl = undefined;
	trackedWorkspaceKey = null;
	trackedWorkspaceRoots = new Set<string>();
	earlyOutput.clear();
	earlyExits.clear();
	restartingIds.clear();
	for (const id of [...runtimes.keys()]) disposeRuntime(id);
	setTerminals([]);
	setActiveTerminalId(null);
	setFindOpen(false);
	setFindQuery("");
	setFindCaseSensitive(false);
	setFindRegex(false);
	setFindNotFound(false);
}

// Synchronously clear client runtimes on full workspace switch/close even when `<Terminal />` is unmounted (B2).
onWorkspaceFullReset(resetAllTerminalViews);

export const terminalCount = () => terminals().length;

/** Starts a shell. It gets the keyboard, as it was asked for; the one the panel starts by itself waits to be asked. */
export async function createTerminal(profileId?: string, title?: string, cwd?: string): Promise<TerminalInfo | null> {
	keyboardIsOurs = "asked";
	return startTerminal(profileId, title, cwd);
}

async function startTerminal(profileId?: string, title?: string, cwd?: string): Promise<TerminalInfo | null> {
	ensureBackendListeners();
	void ensureProfilesLoaded();
	const epoch = terminalWorkspaceEpoch;
	pendingCreateCount++;
	try {
		const created = await backend.terminalCreate({
			profileId,
			title,
			...(cwd ? { cwd } : {}),
			cols: 80,
			rows: 24,
		});
		if (epoch !== terminalWorkspaceEpoch) {
			earlyOutput.delete(created.id);
			earlyExits.delete(created.id);
			void backend.terminalKill(created.id).catch(() => {});
			return null;
		}
		const hadEarlyExit = earlyExits.has(created.id);
		const earlyExitCode = hadEarlyExit ? (earlyExits.get(created.id) ?? null) : null;
		earlyExits.delete(created.id);
		const finalInfo: TerminalInfo = hadEarlyExit ? { ...created, alive: false, exitCode: earlyExitCode } : created;

		const rt = createRuntimeFor(finalInfo);
		const roFolder = readOnlyFolderForPath(finalInfo.cwd, state.workspace);
		if (roFolder) {
			pushCappedChunk(rt.pendingOutput, formatReadOnlyTerminalAdvisory(roFolder.name));
		}
		const earlyChunks = earlyOutput.get(created.id);
		if (earlyChunks) {
			for (const chunk of earlyChunks) pushCappedChunk(rt.pendingOutput, chunk);
			earlyOutput.delete(created.id);
		}
		if (hadEarlyExit) {
			pushCappedChunk(rt.pendingOutput, formatExitBanner(earlyExitCode));
		}

		setTerminals((prev) => [...prev, finalInfo]);
		setActiveTerminalId(finalInfo.id);
		return finalInfo;
	} catch (err: any) {
		keyboardIsOurs = false;
		if (epoch === terminalWorkspaceEpoch) {
			notify(`Could not start terminal: ${redactSecrets(String(err?.message ?? err))}`, "error");
		}
		return null;
	} finally {
		pendingCreateCount = Math.max(0, pendingCreateCount - 1);
	}
}

export async function killTerminal(id: string) {
	const list = terminals();
	const idx = list.findIndex((t) => t.id === id);
	if (idx < 0) return;
	earlyOutput.delete(id);
	earlyExits.delete(id);
	disposeRuntime(id);
	const remaining = list.filter((t) => t.id !== id);
	setTerminals(remaining);
	if (remaining.length === 0) {
		findBarOpen = false;
		setFindOpen(false);
		setFindNotFound(false);
	}
	if (activeTerminalId() === id) {
		const next = remaining[Math.max(0, idx - 1)] ?? remaining[0] ?? null;
		setActiveTerminalId(next?.id ?? null);
	}
	await backend.terminalKill(id).catch(() => {});
}

/** Killed by hand. With none left the panel has nothing to show and goes, as in VS Code; opened again it starts a new one. */
export function closeTerminal(id: string) {
	const lastOne = terminals().length === 1 && terminals()[0]!.id === id;
	void killTerminal(id);
	if (lastOne && state.bottomView === "terminal") hideBottom();
}

export function killActiveTerminal() {
	const id = activeTerminalId();
	if (!id) return;
	closeTerminal(id);
}

export function clearActiveTerminal() {
	const id = activeTerminalId();
	if (!id) return;
	const rt = runtimes.get(id);
	if (!rt) return;
	rt.term.clear();
	rt.term.focus();
}

export async function restartTerminal(id: string) {
	if (restartingIds.has(id)) return;
	const existing = terminals().find((t) => t.id === id);
	if (!existing) return;
	const epoch = terminalWorkspaceEpoch;
	restartingIds.add(id);
	try {
		const { profileId, title, cwd } = existing;
		await killTerminal(id);
		if (epoch !== terminalWorkspaceEpoch || !state.workspace) return;
		const nextCwd = isInsideWorkspace(cwd, state.workspace) ? cwd : undefined;
		await createTerminal(profileId, title, nextCwd);
	} finally {
		restartingIds.delete(id);
	}
}

export async function renameTerminal(id: string) {
	const epoch = terminalWorkspaceEpoch;
	const existing = terminals().find((t) => t.id === id);
	if (!existing) return;
	const next = await ask("Rename terminal", existing.title);
	if (epoch !== terminalWorkspaceEpoch) return;
	const trimmed = sanitizeTerminalTitle(next, "");
	if (!trimmed) return;
	setTerminals((prev) => prev.map((t) => (t.id === id ? { ...t, title: trimmed } : t)));
}

/** Gives the keyboard to the terminal: now, or as soon as it is drawn. */
export function focusActiveTerminal() {
	const id = activeTerminalId();
	const rt = id ? runtimes.get(id) : undefined;
	if (rt?.opened && rt.hostEl.isConnected) rt.term.focus();
	else keyboardIsOurs = "asked";
}

export function clearTerminalFindDecorations() {
	// Clear across all runtimes so switching tabs before closing Find leaves zero stale highlights (P3a).
	for (const rt of runtimes.values()) {
		try {
			rt.search.clearDecorations();
		} catch {
			// Search addon may have no active decorations.
		}
	}
}

export function closeTerminalFind() {
	findBarOpen = false;
	clearTerminalFindDecorations();
	setFindOpen(false);
	setFindNotFound(false);
	focusActiveTerminal();
}

export function openTerminalFind() {
	findBarOpen = true;
	setFindOpen(true);
	setFindNotFound(false);
	queueMicrotask(() => {
		if (!findBarOpen || !findInputEl?.isConnected) return;
		findInputEl.focus();
		findInputEl.select();
	});
}

export function runTerminalFind(
	direction: "next" | "prev",
	overrides?: { query?: string; caseSensitive?: boolean; regex?: boolean },
): boolean {
	const q = overrides?.query !== undefined ? overrides.query : findQuery();
	const id = activeTerminalId();
	const rt = id ? runtimes.get(id) : undefined;
	if (!rt || !q) {
		clearTerminalFindDecorations();
		setFindNotFound(false);
		return false;
	}
	const opts = {
		caseSensitive: overrides?.caseSensitive !== undefined ? overrides.caseSensitive : findCaseSensitive(),
		regex: overrides?.regex !== undefined ? overrides.regex : findRegex(),
		incremental: false,
	};
	let found = false;
	try {
		found = direction === "next" ? rt.search.findNext(q, opts) : rt.search.findPrevious(q, opts);
	} catch {
		found = false;
	}
	setFindNotFound(!found);
	return found;
}

/** Updates Find query and immediately searches with the fresh value (avoids Solid 2.0.3 batched stale reads, D1). */
export function updateTerminalFindQuery(value: string): boolean {
	setFindQuery(value);
	setFindNotFound(false);
	if (value) return runTerminalFind("next", { query: value });
	clearTerminalFindDecorations();
	return false;
}

/** Toggles Match Case and immediately re-searches with the fresh toggle value (D1). */
export function toggleTerminalFindCaseSensitive(): boolean {
	const next = !findCaseSensitive();
	setFindCaseSensitive(next);
	return runTerminalFind("next", { caseSensitive: next });
}

/** Toggles Regex search and immediately re-searches with the fresh toggle value (D1). */
export function toggleTerminalFindRegex(): boolean {
	const next = !findRegex();
	setFindRegex(next);
	return runTerminalFind("next", { regex: next });
}

export function terminalFindState() {
	return {
		open: findOpen(),
		query: findQuery(),
		caseSensitive: findCaseSensitive(),
		regex: findRegex(),
		notFound: findNotFound(),
	};
}

const showTabsRail = createMemo(() => {
	const override = tabsRailOverride();
	if (override !== null) return override;
	return terminals().length >= 2;
});

export const showTerminalTabsRail = () => showTabsRail() && terminals().length > 0;

export function setTerminalTabsRailOverride(next: boolean | null) {
	setTabsRailOverride(next);
}

export function toggleTerminalTabsRail() {
	setTabsRailOverride(!showTabsRail());
}

/** Moves listbox selection during Arrow/Home/End navigation while preserving keyboard focus in `.term-tabs` (D2). */
export function selectTerminalFromListbox(id: string, focusTarget?: { focus(): void } | null) {
	if (id !== activeTerminalId()) setActiveTerminalId(id);
	focusTarget?.focus();
}

/** Commits a terminal tab selection (click / Enter / Space) and moves keyboard focus into xterm (D2). */
export function activateTerminalFromListbox(id: string) {
	setActiveTerminalId(id);
	queueMicrotask(() => focusActiveTerminal());
}

/**
 * Handles keyboard events on `.term-find-bar` (C3-D7 IME guard, C3-D8 Alt+C / Alt+R toggles, Escape close).
 */
export function handleTerminalFindBarKeyDown(e: {
	key: string;
	code?: string;
	altKey?: boolean;
	ctrlKey?: boolean;
	metaKey?: boolean;
	shiftKey?: boolean;
	isComposing?: boolean;
	keyCode?: number;
	getModifierState?: (key: string) => boolean;
	preventDefault: () => void;
	stopPropagation: () => void;
}): boolean {
	if (isImeComposing(e)) return false;
	if (e.key === "Escape") {
		e.preventDefault();
		e.stopPropagation();
		closeTerminalFind();
		return true;
	}
	const altKey = searchAltToggleKey({
		altKey: Boolean(e.altKey),
		ctrlKey: Boolean(e.ctrlKey),
		metaKey: Boolean(e.metaKey),
		shiftKey: Boolean(e.shiftKey),
		key: e.key,
		code: e.code,
		getModifierState: typeof e.getModifierState === "function" ? (k) => e.getModifierState!(k) : undefined,
	});
	if (altKey === "c") {
		e.preventDefault();
		e.stopPropagation();
		toggleTerminalFindCaseSensitive();
		return true;
	}
	if (altKey === "r") {
		e.preventDefault();
		e.stopPropagation();
		toggleTerminalFindRegex();
		return true;
	}
	return false;
}

/** Handles keyboard events on `.term-find-input` (C3-D7 IME guard + Enter / Shift+Enter navigation). */
export function handleTerminalFindInputKeyDown(e: {
	key: string;
	shiftKey?: boolean;
	isComposing?: boolean;
	keyCode?: number;
	preventDefault: () => void;
	stopPropagation: () => void;
}): boolean {
	if (isImeComposing(e)) return false;
	if (e.key === "Enter") {
		e.preventDefault();
		e.stopPropagation();
		runTerminalFind(e.shiftKey ? "prev" : "next");
		return true;
	}
	return false;
}

/**
 * Handles keyboard events on `.term-tab-row` `[role="option"]` (D2, N1, ADR 0010, C3-D7).
 * Ignores IME composition and events bubbled from child controls (such as inline Kill / Restart `<button>`s)
 * so keyboard `Enter`/`Space` activates the focused child button natively instead of being swallowed.
 */
export function handleTerminalTabRowKeyDown(
	item: TerminalInfo,
	e: {
		key: string;
		isComposing?: boolean;
		keyCode?: number;
		target: unknown;
		currentTarget: { parentElement: { querySelectorAll: <T extends Element = Element>(sel: string) => ArrayLike<T> } | null } | null;
		preventDefault: () => void;
	},
): boolean {
	if (isImeComposing(e)) return false;
	if (!e.currentTarget || e.target !== e.currentTarget) return false;
	const list = terminals();
	const curIdx = list.findIndex((t) => t.id === item.id);
	const nextIdx = nextTerminalListboxIndex(curIdx, e.key, list.length);
	if (nextIdx !== null) {
		e.preventDefault();
		const nextTerm = list[nextIdx];
		if (nextTerm) {
			const parent = e.currentTarget?.parentElement;
			const targetEl = parent?.querySelectorAll<HTMLElement>('[role="option"]')[nextIdx];
			selectTerminalFromListbox(nextTerm.id, targetEl);
		}
		return true;
	}
	if (e.key === "Enter" || e.key === " ") {
		e.preventDefault();
		activateTerminalFromListbox(item.id);
		return true;
	}
	if (e.key === "Delete") {
		e.preventDefault();
		closeTerminal(item.id);
		return true;
	}
	return false;
}

/** Label for a workspace folder entry in the Terminal profile launcher (inherits ancestor RO via isPathReadOnly; C2-D10). */
export function terminalFolderMenuLabel(folder: { path: string; name: string }): string {
	return isPathReadOnly(folder.path) ? `New Terminal in ${folder.name} (Read-Only)` : `New Terminal in ${folder.name}`;
}

// Register lightweight bridge for MenuBar Edit / Selection actions while focus sits in Terminal (ADR 0032, I-2 Option A).
registerTerminalBridge({
	hasActiveTerminal: () => {
		const id = activeTerminalId();
		return Boolean(id && runtimes.has(id));
	},
	activeTerminalAlive: () => {
		const id = activeTerminalId();
		if (!id || !runtimes.has(id)) return false;
		return Boolean(terminals().find((t) => t.id === id)?.alive);
	},
	activeTerminalHasSelection: () => {
		const id = activeTerminalId();
		return Boolean(id && runtimes.get(id)?.term.hasSelection());
	},
	copyKeys: () => (isMacPlatform() ? "Cmd+C" : "Ctrl+Shift+C"),
	pasteKeys: () => (isMacPlatform() ? "Cmd+V" : "Ctrl+V"),
	findKeys: () => findShortcutLabel(),
	copySelection: async () => {
		const id = activeTerminalId();
		const rt = id ? runtimes.get(id) : undefined;
		if (rt) await copySelection(rt);
	},
	paste: () => pasteActiveTerminal(),
	openFind: () => openTerminalFind(),
	selectAll: () => {
		const id = activeTerminalId();
		const rt = id ? runtimes.get(id) : undefined;
		rt?.term.selectAll();
	},
});

/** Builds the split `+ ⌄` launcher / profile / multi-root folder menu items. */
export function buildTerminalProfileMenuItems(): MenuItem[] {
	const list = terminals();
	const profs = profiles();
	const items: MenuItem[] = [];
	if (list.length > 0) {
		for (const t of list) {
			items.push({
				label: t.alive ? t.title : `${t.title} (exited)`,
				checked: t.id === activeTerminalId(),
				run: () => {
					setActiveTerminalId(t.id);
					queueMicrotask(() => focusActiveTerminal());
				},
			});
		}
		items.push("separator");
	}
	if (profs.length > 0) {
		for (const p of profs) {
			items.push({
				label: p.isDefault ? `New ${p.label} (Default)` : `New ${p.label}`,
				run: () => void createTerminal(p.id),
			});
		}
	} else {
		items.push({
			label: "New Default Terminal",
			run: () => void createTerminal(),
		});
	}
	if (isMultiRootWorkspace()) {
		items.push("separator");
		for (const folder of workspaceFolders()) {
			items.push({
				label: terminalFolderMenuLabel(folder),
				run: () => void createTerminal(undefined, folder.name, folder.path),
			});
		}
	}
	return items;
}

/** Builds the More Terminal Actions menu items for the active terminal. */
export function buildTerminalMoreMenuItems(): MenuItem[] {
	const id = activeTerminalId();
	const info = terminals().find((t) => t.id === id) ?? null;
	const rt = id ? runtimes.get(id) : undefined;
	const hasSel = Boolean(rt?.term.hasSelection());
	const hasTerm = Boolean(rt);
	const isAlive = Boolean(info?.alive && rt);
	const findKey = findShortcutLabel();
	return [
		{
			label: "Find in Terminal…",
			...(findKey ? { keys: findKey } : {}),
			disabled: !hasTerm,
			why: "Open a terminal first",
			run: openTerminalFind,
		},
		"separator",
		{
			label: "Copy Selection",
			keys: isMacPlatform() ? "Cmd+C" : "Ctrl+Shift+C",
			disabled: !hasSel,
			why: "Select text in the terminal first",
			run: () => {
				if (rt) void copySelection(rt);
			},
		},
		{
			label: "Paste",
			keys: isMacPlatform() ? "Cmd+V" : "Ctrl+V",
			disabled: !isAlive,
			why: hasTerm ? "Terminal has exited" : "Open a terminal first",
			run: () => void pasteActiveTerminal(),
		},
		{
			label: "Select All",
			disabled: !hasTerm,
			why: "Open a terminal first",
			run: () => rt?.term.selectAll(),
		},
		"separator",
		{
			label: "Restart Terminal",
			disabled: !id,
			why: "Open a terminal first",
			run: () => {
				if (id) void restartTerminal(id);
			},
		},
		{
			label: "Rename Terminal…",
			disabled: !id,
			why: "Open a terminal first",
			run: () => {
				if (id) void renameTerminal(id);
			},
		},
		{
			label: "Show Terminal Tabs",
			checked: showTabsRail(),
			run: toggleTerminalTabsRail,
		},
	];
}

/**
 * VS Code-style Terminal controls mounted directly in `.bottom-tabs` when Terminal is active:
 * Joined `+ ⌄` New Terminal / Launch Profile split button, Kill, Clear, and More Actions menu.
 */
export function TerminalHeaderActions() {
	createEffect(
		() => true,
		() => {
			ensureBackendListeners();
			void ensureProfilesLoaded();
		},
	);

	const activeInfo = createMemo(() => terminals().find((t) => t.id === activeTerminalId()) ?? null);

	const profileMenuItems = () => buildTerminalProfileMenuItems();
	const moreMenuItems = () => buildTerminalMoreMenuItems();

	return (
		<div class="bottom-terminal-acts">
			<div class="term-split-btn">
				<button
					type="button"
					class="bottom-action term-new-btn"
					data-terminal-new="true"
					title={newTerminalShortcutLabel() ? `New Terminal (${newTerminalShortcutLabel()})` : "New Terminal"}
					aria-label="New Terminal"
					onClick={() => void createTerminal()}
				>
					<Icon name="add" />
				</button>
				<Menu
					floating
					class="bottom-action term-profile-menu"
					label="Launch Terminal Profile or Switch Terminal"
					title="Launch profile or switch active terminal"
					items={profileMenuItems}
				>
					<Icon name="chevron-down" />
				</Menu>
			</div>
			<button
				type="button"
				class="bottom-action"
				data-terminal-kill="true"
				disabled={!activeInfo()}
				title={activeInfo() ? `Kill Terminal (${activeInfo()!.title})` : "Kill Terminal"}
				aria-label="Kill active terminal"
				onClick={killActiveTerminal}
			>
				<Icon name="trash" />
			</button>
			<button
				type="button"
				class="bottom-action"
				data-terminal-clear="true"
				disabled={!activeInfo()}
				title="Clear Terminal"
				aria-label="Clear active terminal"
				onClick={clearActiveTerminal}
			>
				<Icon name="clear-all" />
			</button>
			<Menu
				floating
				class="bottom-action term-more-menu"
				label="More Terminal Actions"
				title="Find, copy, paste, restart, or toggle terminal tabs"
				items={moreMenuItems}
			>
				<Icon name="ellipsis" />
			</Menu>
			<span class="bottom-tab-sep" aria-hidden="true" />
		</div>
	);
}

/** Mounts the terminal runtime for `id` into `el`, opening xterm once and draining any pre-open buffered output. */
export function mountTerminalIntoStage(el: HTMLDivElement, id: string | null): boolean {
	el.replaceChildren();
	if (!id) return false;
	const rt = runtimes.get(id);
	if (!rt) return false;
	el.appendChild(rt.hostEl);
	if (!rt.opened) {
		rt.term.open(rt.hostEl);
		rt.opened = true;
		if (rt.pendingOutput.length) {
			for (const chunk of rt.pendingOutput) rt.term.write(chunk);
			rt.pendingOutput.length = 0;
		}
	}
	syncAllTerminalThemes();
	return true;
}

export function Terminal(props?: { initialStageEl?: HTMLDivElement | null; initialFindInputEl?: HTMLInputElement | null }) {
	const [stageEl, setStageEl] = createSignal<HTMLDivElement | null>(props?.initialStageEl ?? null);
	const [findInputRef, setFindInputRef] = createSignal<HTMLInputElement | null>(props?.initialFindInputEl ?? null);
	if (props?.initialFindInputEl) findInputEl = props.initialFindInputEl;
	let fitRaf = 0;

	const scheduleFit = () => {
		if (fitRaf) cancelAnimationFrame(fitRaf);
		fitRaf = requestAnimationFrame(() => {
			fitRaf = 0;
			const id = activeTerminalId();
			const rt = id ? runtimes.get(id) : undefined;
			if (rt) fitRuntime(rt);
		});
	};

	// Fallback workspace-key guard when state.workspace is replaced directly:
	// keeps live shells across saved AND unsaved multi-root Primary switches (overlapping roots),
	// while resetting cleanly on unrelated workspace switches or close (B2, ADR 0056).
	createEffect(
		() => {
			const key = workspaceKey(state.workspace) || null;
			const roots = workspaceFolders(state.workspace).map((f) => canonical(f.path));
			return [key, roots] as const;
		},
		([key, roots]) => {
			const overlaps =
				trackedWorkspaceRoots.size > 0 &&
				roots.some((r) => trackedWorkspaceRoots.has(r));
			if (trackedWorkspaceKey !== null && key !== trackedWorkspaceKey && !overlaps) {
				resetAllTerminalViews();
			}
			trackedWorkspaceKey = key;
			trackedWorkspaceRoots = new Set(roots);
		},
	);

	// Synchronize live 27-theme palette, material, custom themes, codeFont, fontSize, and uiScale into all active xterm instances (B7).
	createEffect(
		() =>
			[
				themeVersion(),
				state.settings.theme,
				state.settings.themeMaterial,
				state.settings.codeFont,
				state.settings.fontSize,
				state.settings.uiScale,
			] as const,
		() => {
			const raf = requestAnimationFrame(syncAllTerminalThemes);
			return () => cancelAnimationFrame(raf);
		},
	);

	// Observe `.term-stage` geometry whenever it is mounted.
	createEffect(
		() => stageEl(),
		(el) => {
			if (!el || typeof ResizeObserver === "undefined") return;
			const observer = new ResizeObserver(scheduleFit);
			observer.observe(el);
			return () => observer.disconnect();
		},
	);

	// Focus & select the Find input whenever Terminal Find opens and its input is mounted (C2-D4).
	createEffect(
		() => [findOpen(), findInputRef()] as const,
		([open, el]) => {
			if (!open || !el) return;
			queueMicrotask(() => {
				if (!findBarOpen || !el.isConnected) return;
				el.focus();
				el.select();
			});
		},
	);

	// Mount the active terminal's persistent xterm hostEl into `.term-stage`.
	createEffect(
		() => [stageEl(), activeTerminalId()] as const,
		([el, id]) => {
			if (!el) return;
			if (!mountTerminalIntoStage(el, id)) return;
			const rt = id ? runtimes.get(id) : undefined;
			scheduleFit();
			if (!rt || !keyboardIsOurs) return;
			keyboardIsOurs = false;
			// The Find box keeps the keyboard while it is open (C2-D4), and gives it to the terminal when it closes.
			queueMicrotask(() => {
				if (!findBarOpen) rt.term.focus();
			});
		},
	);

	createEffect(
		() => true,
		() => {
			ensureBackendListeners();
			void ensureProfilesLoaded();

			let schemeRaf = 0;
			const mq = typeof window !== "undefined" ? window.matchMedia?.("(prefers-color-scheme: dark)") : undefined;
			const onScheme = () => {
				if (schemeRaf) cancelAnimationFrame(schemeRaf);
				schemeRaf = requestAnimationFrame(() => {
					schemeRaf = 0;
					syncAllTerminalThemes();
				});
			};
			mq?.addEventListener?.("change", onScheme);

			// Auto-spawn the first terminal on open unless a spawn is already in flight (`terminal-new`, B6).
			const initial = untrack(() => ({ empty: terminals().length === 0, hasWorkspace: Boolean(state.workspace) }));
			if (initial.empty && !autoCreating && pendingCreateCount === 0 && initial.hasWorkspace) {
				const spawnEpoch = terminalWorkspaceEpoch;
				autoCreating = true;
				void startTerminal().finally(() => {
					if (spawnEpoch === terminalWorkspaceEpoch) autoCreating = false;
				});
			} else {
				scheduleFit();
			}

			return () => {
				if (fitRaf) cancelAnimationFrame(fitRaf);
				if (schemeRaf) cancelAnimationFrame(schemeRaf);
				mq?.removeEventListener?.("change", onScheme);
				findInputEl = undefined;
				setFindInputRef(null);
				setStageEl(null);
			};
		},
	);

	const openStageContextMenu = async (e: MouseEvent) => {
		e.preventDefault();
		const epoch = terminalWorkspaceEpoch;
		const id = activeTerminalId();
		const info = terminals().find((t) => t.id === id) ?? null;
		const rt = id ? runtimes.get(id) : undefined;
		const hasSel = Boolean(rt?.term.hasSelection());
		const isAlive = Boolean(info?.alive && rt);
		const findKey = findShortcutLabel();
		const choice = await chooseFromMenu(
			"Terminal actions",
			[
				{ label: "Copy", value: "copy", keys: isMacPlatform() ? "Cmd+C" : "Ctrl+Shift+C", disabled: !hasSel },
				{ label: "Paste", value: "paste", keys: isMacPlatform() ? "Cmd+V" : "Ctrl+V", disabled: !isAlive },
				{ label: "Select All", value: "select-all", disabled: !rt },
				"separator",
				{ label: "Find…", value: "find", ...(findKey ? { keys: findKey } : {}), disabled: !rt },
				{ label: "Clear", value: "clear", disabled: !rt },
				"separator",
				{ label: "New Terminal", value: "new" },
				{ label: "Restart Terminal", value: "restart", disabled: !id },
				{ label: "Kill Terminal", value: "kill", danger: true, disabled: !id },
			],
			{ x: e.clientX, y: e.clientY },
		);
		if (!choice || epoch !== terminalWorkspaceEpoch) return;
		const liveRt = id ? runtimes.get(id) : undefined;
		const liveInfo = id ? (terminals().find((t) => t.id === id) ?? null) : null;
		const sameRuntime = Boolean(rt && liveRt === rt);
		if (choice === "copy" && sameRuntime && liveRt) void copySelection(liveRt);
		else if (choice === "paste" && sameRuntime && liveRt && liveInfo?.alive) void pasteIntoTerminal(liveRt);
		else if (choice === "select-all" && sameRuntime && liveRt) liveRt.term.selectAll();
		else if (choice === "find" && sameRuntime) openTerminalFind();
		else if (choice === "clear" && sameRuntime && liveRt) {
			liveRt.term.clear();
			liveRt.term.focus();
		} else if (choice === "new" && state.workspace) void createTerminal();
		else if (choice === "restart" && id && liveInfo) void restartTerminal(id);
		else if (choice === "kill" && id && liveInfo) closeTerminal(id);
	};

	const openTabContextMenu = async (info: TerminalInfo, e: MouseEvent) => {
		e.preventDefault();
		e.stopPropagation();
		const epoch = terminalWorkspaceEpoch;
		const choice = await chooseFromMenu(
			`${info.title} terminal actions`,
			[
				{ label: "Rename…", value: "rename" },
				{ label: "Restart", value: "restart" },
				"separator",
				{ label: "Kill Terminal", value: "kill", danger: true },
			],
			{ x: e.clientX, y: e.clientY },
		);
		if (!choice || epoch !== terminalWorkspaceEpoch) return;
		if (!terminals().some((t) => t.id === info.id)) return;
		if (choice === "rename") void renameTerminal(info.id);
		else if (choice === "restart") void restartTerminal(info.id);
		else if (choice === "kill") closeTerminal(info.id);
	};

	return (
		<div class="term-panel" data-panel="terminal">
			<Show when={findOpen()}>
				<div
					class="term-find-bar"
					role="search"
					aria-label="Find in terminal"
					onKeyDown={(e) => handleTerminalFindBarKeyDown(e)}
				>
					<input
						ref={(el) => {
							findInputEl = el;
							setFindInputRef(el);
						}}
						type="search"
						class={`term-find-input${findNotFound() ? " not-found" : ""}`}
						placeholder="Find in terminal…"
						aria-label="Find in terminal"
						spellcheck="false"
						value={findQuery()}
						onInput={(e) => {
							updateTerminalFindQuery(e.currentTarget.value);
						}}
						onKeyDown={(e) => handleTerminalFindInputKeyDown(e)}
					/>
					<button
						type="button"
						class={`term-find-btn${findCaseSensitive() ? " active" : ""}`}
						title={`Match Case (${isMacPlatform() ? "Option+C" : "Alt+C"})`}
						aria-label="Match Case"
						aria-pressed={findCaseSensitive() ? "true" : "false"}
						onClick={toggleTerminalFindCaseSensitive}
					>
						<Icon name="case-sensitive" />
					</button>
					<button
						type="button"
						class={`term-find-btn${findRegex() ? " active" : ""}`}
						title={`Use Regular Expression (${isMacPlatform() ? "Option+R" : "Alt+R"})`}
						aria-label="Use Regular Expression"
						aria-pressed={findRegex() ? "true" : "false"}
						onClick={toggleTerminalFindRegex}
					>
						<Icon name="regex" />
					</button>
					<button
						type="button"
						class="term-find-btn"
						title="Previous Match (Shift+Enter)"
						aria-label="Previous Match"
						onClick={() => runTerminalFind("prev")}
					>
						<Icon name="arrow-up" />
					</button>
					<button
						type="button"
						class="term-find-btn"
						title="Next Match (Enter)"
						aria-label="Next Match"
						onClick={() => runTerminalFind("next")}
					>
						<Icon name="arrow-down" />
					</button>
					<button
						type="button"
						class="term-find-btn"
						title="Close Find (Escape)"
						aria-label="Close Find"
						onClick={closeTerminalFind}
					>
						<Icon name="close" />
					</button>
				</div>
			</Show>

			<div class="term-body">
				<div
					class="term-stage-wrap"
					onContextMenu={(e) => void openStageContextMenu(e)}
					onMouseDown={(e) => {
						if (e.button === 0 && activeTerminalId()) focusActiveTerminal();
					}}
				>
					<Show
						when={terminals().length > 0}
						fallback={
							<div class="term-empty">
								<span class="term-empty-text">No open terminals.</span>
								<button type="button" class="link term-empty-btn" onClick={() => void createTerminal()}>
									New Terminal
								</button>
							</div>
						}
					>
						<div class="term-stage" ref={(el) => setStageEl(el)} />
					</Show>
				</div>

				<Show when={showTerminalTabsRail()}>
					<aside class="term-tabs" role="listbox" aria-label="Open terminals">
						<For each={terminals()} keyed={(t) => t.id}>
							{(item) => {
								const isSelected = () => item().id === activeTerminalId();
								const isReadOnly = () => isPathReadOnly(item().cwd);
								return (
									<div
										role="option"
										tabindex={isSelected() ? 0 : -1}
										aria-selected={isSelected() ? "true" : "false"}
										class={`term-tab-row${isSelected() ? " selected" : ""}${item().alive ? "" : " exited"}`}
										title={`${item().title} — ${item().cwd}${isReadOnly() ? " (Read-Only)" : ""}`}
										onClick={() => activateTerminalFromListbox(item().id)}
										onDblClick={(e) => {
											if ((e.target as Element | null)?.closest?.("button")) return;
											void renameTerminal(item().id);
										}}
										onContextMenu={(e) => void openTabContextMenu(item(), e)}
										onKeyDown={(e) => handleTerminalTabRowKeyDown(item(), e)}
									>
										<Icon name="terminal" class="term-tab-icon" />
										<span class="term-tab-name">{item().title}</span>
										<Show when={!item().alive}>
											<span class="term-tab-exit" title={`Exited (${item().exitCode ?? 0})`}>
												{item().exitCode ?? 0}
											</span>
										</Show>
										<div class="term-tab-acts">
											<Show when={!item().alive}>
												<button
													type="button"
													class="term-tab-act"
													title="Restart Terminal"
													aria-label={`Restart ${item().title}`}
													onClick={(e) => {
														e.stopPropagation();
														void restartTerminal(item().id);
													}}
												>
													<Icon name="refresh" />
												</button>
											</Show>
											<button
												type="button"
												class="term-tab-act"
												title="Kill Terminal"
												aria-label={`Kill ${item().title}`}
												onClick={(e) => {
													e.stopPropagation();
													closeTerminal(item().id);
												}}
											>
												<Icon name="trash" />
											</button>
										</div>
									</div>
								);
							}}
						</For>
					</aside>
				</Show>
			</div>
		</div>
	);
}
