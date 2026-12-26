// Comprehensive deterministic backend, shared-policy, browser-host, system-integration,
// and selftest-runner assurance tests for Integrated Terminal & Self-Test
// (docs/features/integrated-terminal-and-selftest.md).
// Cross-platform CI safe (Linux, macOS, Windows): cleans up all processes before rmSync.
import { removeFolder } from "./removeFolder";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BOUNDARY, contrast, TEXT } from "../src/shared/contrast";
import { allOklchThemes } from "../src/shared/oklchTheme";
import {
	buildXtermTheme,
	clampTerminalSize,
	classifyTerminalKeyAction,
	formatReadOnlyTerminalAdvisory,
	isSafeTerminalLink,
	nextTerminalListboxIndex,
	normalizePipedTerminalInput,
	resolveTerminalFindKeySpec,
	sanitizeTerminalEnv,
	shortShellName,
	shouldHandleTerminalFindKey,
	shouldTerminalAllowShellCommand,
	windowsKillTreeCommand,
} from "../src/shared/terminal";
import { createBackend, type Host } from "../src/bun/backend";
import {
	explorerSelectArgument,
	fileUriForDbus,
	openFileCommand,
	portalScheme,
	resetSystemDarkCache,
	revealFileCommand,
	SYSTEM_DARK_CACHE_TTL_MS,
	systemPrefersDark,
} from "../src/bun/system";
import {
	collectPosixDescendantTargets,
	detectShellProfiles,
	FLUSH_INTERVAL_MS,
	FLUSH_MAX_CHARS,
	MAX_TERMINALS,
	parsePosixProcessTable,
	TerminalManager,
} from "../src/bun/terminal";
import { startWebHost } from "../src/bun/web";
import { SELFTEST_XDG_DIRS, selftestEnv, stopLeftoverAppCommand, wipeSelftestScratch } from "../scripts/selftest";
import { CLIPBOARD_NOTE, consoleNotes, passOn, readErrBlock, UNEXPLAINED_NOTE } from "../scripts/selftestConsole";
import { closeUnsupported, escapeWindowTitleRegex, requestClose, windowsTitledCommand } from "../scripts/window-close";
import darkClassic from "../src/view/themes/studio-dark.json";
import lightClassic from "../src/view/themes/studio-light.json";
import { windows } from "./machine";

const REPO_ROOT = resolve(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8").replace(/\r\n/g, "\n");

function makeTempDir(prefix: string): string {
	return realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
}

function safeRmDir(dir: string): void {
	try {
		removeFolder(dir);
	} catch {
		// Windows shell child processes may briefly hold cwd handles after async SIGTERM/taskkill.
	}
}

function makeFakeHost(opts: { onQuit?: () => void; restrictPaths?: boolean } = {}) {
	const events: { event: string; payload: unknown }[] = [];
	let quits = 0;
	const host: Host = {
		app: "0.1.0-test",
		kind: opts.restrictPaths ? "browser" : "app",
		restrictPaths: opts.restrictPaths,
		quit: () => {
			quits++;
			opts.onQuit?.();
		},
		emit: (event, payload) => {
			events.push({ event, payload });
		},
		pick: async () => null,
		trash: async () => {},
		clipboard: () => {},
	};
	return { host, events, quits: () => quits };
}

async function waitFor(pred: () => boolean, timeoutMs = 15_000, stepMs = 40): Promise<boolean> {
	const end = Date.now() + timeoutMs;
	while (Date.now() < end) {
		if (pred()) return true;
		await Bun.sleep(stepMs);
	}
	return pred();
}

// ============================================================================
// 1. Pure Shared Terminal Contracts, Keyboard Policies & 27-Theme WCAG AA
// ============================================================================
describe("Integrated Terminal — Pure Shared Contracts (src/shared/terminal.ts)", () => {
	// Generated via pairwise.py (36 rows covering 60/60 pairs across cols x rows x mode)
	const CLAMP_PAIRWISE: { cols: number; rows: number; mode: "pty" | "pipe" }[] = [
		{ cols: 400, rows: 24, mode: "pty" },
		{ cols: 10, rows: 150, mode: "pipe" },
		{ cols: 80, rows: 999, mode: "pipe" },
		{ cols: Number.NaN, rows: 4, mode: "pty" },
		{ cols: 20, rows: Number.POSITIVE_INFINITY, mode: "pty" },
		{ cols: 999, rows: 1, mode: "pipe" },
		{ cols: Number.NaN, rows: Number.POSITIVE_INFINITY, mode: "pipe" },
		{ cols: 400, rows: 1, mode: "pty" },
		{ cols: 80, rows: 24, mode: "pty" },
		{ cols: 20, rows: 4, mode: "pipe" },
		{ cols: 999, rows: 999, mode: "pty" },
		{ cols: 10, rows: 24, mode: "pipe" },
		{ cols: 400, rows: 150, mode: "pty" },
		{ cols: 10, rows: Number.POSITIVE_INFINITY, mode: "pty" },
		{ cols: Number.NaN, rows: 999, mode: "pipe" },
		{ cols: 400, rows: 4, mode: "pipe" },
		{ cols: 80, rows: 150, mode: "pipe" },
		{ cols: 20, rows: 1, mode: "pipe" },
		{ cols: 999, rows: 24, mode: "pty" },
		{ cols: Number.NaN, rows: 150, mode: "pty" },
		{ cols: 999, rows: Number.POSITIVE_INFINITY, mode: "pipe" },
		{ cols: 20, rows: 999, mode: "pty" },
		{ cols: 10, rows: 1, mode: "pipe" },
		{ cols: 80, rows: 4, mode: "pipe" },
		{ cols: Number.NaN, rows: 24, mode: "pipe" },
		{ cols: 999, rows: 150, mode: "pty" },
		{ cols: 80, rows: Number.POSITIVE_INFINITY, mode: "pipe" },
		{ cols: 10, rows: 4, mode: "pty" },
		{ cols: 400, rows: 999, mode: "pipe" },
		{ cols: 80, rows: 1, mode: "pipe" },
		{ cols: 20, rows: 150, mode: "pty" },
		{ cols: 20, rows: 24, mode: "pipe" },
		{ cols: 10, rows: 999, mode: "pipe" },
		{ cols: 400, rows: Number.POSITIVE_INFINITY, mode: "pty" },
		{ cols: 999, rows: 4, mode: "pipe" },
		{ cols: Number.NaN, rows: 1, mode: "pty" },
	];

	test("[KNOB-03][CTR-04] pairwise 36-row clampTerminalSize matrix enforces [20..400] x [4..150] integer bounds", () => {
		for (const row of CLAMP_PAIRWISE) {
			const res = clampTerminalSize(row.cols, row.rows);
			expect(Number.isInteger(res.cols)).toBe(true);
			expect(Number.isInteger(res.rows)).toBe(true);
			expect(res.cols).toBeGreaterThanOrEqual(20);
			expect(res.cols).toBeLessThanOrEqual(400);
			expect(res.rows).toBeGreaterThanOrEqual(4);
			expect(res.rows).toBeLessThanOrEqual(150);
			if (!Number.isFinite(row.cols)) expect(res.cols).toBe(80);
			if (!Number.isFinite(row.rows)) expect(res.rows).toBe(24);
		}
		expect(shortShellName("")).toBe("shell");
		expect(shortShellName("///")).toBe("shell");
		expect(shortShellName("C:\\Program Files\\PowerShell\\7\\pwsh.exe")).toBe("pwsh");
		expect(shortShellName("C:\\Windows\\System32\\script.BAT")).toBe("script");
		expect(shortShellName("/opt/homebrew/bin/fish/")).toBe("fish");
	});

	test("[REQ-06][CTR-04] shouldTerminalAllowShellCommand enforces the exact list of commands that skip the shell", () => {
		const allowed = [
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
			"explorer",
			"git",
			"save",
			"zoom-in",
			"zoom-out",
			"zoom-reset",
		];
		for (const cmd of allowed) expect(shouldTerminalAllowShellCommand(cmd), cmd).toBe(true);
		for (const denied of [
			undefined,
			"",
			"close",
			"debug-continue",
			"debug-step-over",
			"copy-designer",
			"toggle-sidebar",
			"menu-bar",
		]) {
			expect(shouldTerminalAllowShellCommand(denied), String(denied)).toBe(false);
		}
	});

	test("[REQ-07][REQ-08][KNOB-07][CTR-06] Q2 Option C & Q4 Option A: key classification for Ctrl+C/V/Shift+V/Cmd+C/V and overrideable Ctrl+F", () => {
		const mk = (key: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({
			key,
			ctrlKey: Boolean(mods.ctrlKey),
			metaKey: Boolean(mods.metaKey),
			altKey: Boolean(mods.altKey),
			shiftKey: Boolean(mods.shiftKey),
		});

		// Linux/Win copy: Ctrl+C with selection copies AND clears selection so next Ctrl+C sends SIGINT
		expect(classifyTerminalKeyAction(mk("c", { ctrlKey: true }), { mac: false, hasSelection: true })).toBe("copy-and-clear");
		expect(classifyTerminalKeyAction(mk("c", { ctrlKey: true }), { mac: false, hasSelection: false })).toBe("pass");
		expect(classifyTerminalKeyAction(mk("C", { ctrlKey: true, shiftKey: true }), { mac: false, hasSelection: false })).toBe("copy");
		expect(classifyTerminalKeyAction(mk("C", { ctrlKey: true, shiftKey: true }), { mac: false, hasSelection: true })).toBe("copy");

		// Linux/Win paste (Q2 Option C): BOTH Ctrl+V and Ctrl+Shift+V yield to native paste
		expect(classifyTerminalKeyAction(mk("v", { ctrlKey: true }), { mac: false, hasSelection: false })).toBe("native-paste");
		expect(classifyTerminalKeyAction(mk("V", { ctrlKey: true, shiftKey: true }), { mac: false, hasSelection: false })).toBe("native-paste");
		// Alt+Ctrl+V is NOT paste (passes through)
		expect(classifyTerminalKeyAction(mk("v", { ctrlKey: true, altKey: true }), { mac: false, hasSelection: false })).toBe("pass");

		// macOS: Cmd+C copies, Cmd+V native-pastes, physical Ctrl+C ALWAYS passes through as SIGINT even with selection
		expect(classifyTerminalKeyAction(mk("c", { metaKey: true }), { mac: true, hasSelection: true })).toBe("copy");
		expect(classifyTerminalKeyAction(mk("v", { metaKey: true }), { mac: true, hasSelection: false })).toBe("native-paste");
		expect(classifyTerminalKeyAction(mk("c", { ctrlKey: true }), { mac: true, hasSelection: true })).toBe("pass");
		expect(classifyTerminalKeyAction(mk("v", { ctrlKey: true }), { mac: true, hasSelection: false })).toBe("pass");

		// Q4 Option A: Ctrl+F (Linux/Win) / Cmd+F (Mac) opens Terminal Find unless remapped or unbound
		expect(shouldHandleTerminalFindKey(mk("f", { ctrlKey: true }), false, {})).toBe(true);
		expect(classifyTerminalKeyAction(mk("f", { ctrlKey: true }), { mac: false, hasSelection: false, overrides: {} })).toBe("find");
		expect(resolveTerminalFindKeySpec(false, {})).toBe("ctrl+f");
		expect(shouldHandleTerminalFindKey(mk("f", { metaKey: true }), true, {})).toBe(true);
		expect(resolveTerminalFindKeySpec(true, {})).toBe("cmd+f");

		// Unbinding ctrl+f reclaims readline Ctrl+F
		expect(shouldHandleTerminalFindKey(mk("f", { ctrlKey: true }), false, { "ctrl+f": "" })).toBe(false);
		expect(classifyTerminalKeyAction(mk("f", { ctrlKey: true }), { mac: false, hasSelection: false, overrides: { "ctrl+f": "" } })).toBe("pass");
		expect(resolveTerminalFindKeySpec(false, { "ctrl+f": "" })).toBeNull();

		// Remapping terminal-find to another chord releases bare Ctrl+F and reports custom key label
		const remapped = { "ctrl+shift+k": "terminal-find" };
		expect(shouldHandleTerminalFindKey(mk("f", { ctrlKey: true }), false, remapped)).toBe(false);
		expect(resolveTerminalFindKeySpec(false, remapped)).toBe("ctrl+shift+k");
		expect(shouldHandleTerminalFindKey(mk("f", { metaKey: true }), true, { "cmd+f": "" })).toBe(false);
		expect(resolveTerminalFindKeySpec(true, { "cmd+f": "" })).toBeNull();
	});

	test("[ERR-05][CTR-02][CTR-03][CTR-06][REQ-03][REQ-18] pure helpers: CRLF input, env stripping, taskkill argv, link safety, RO advisory, listbox nav", () => {
		// B4b: CRLF never doubles into \n\n in piped fallback
		expect(normalizePipedTerminalInput("echo a\r\necho b\r\n")).toBe("echo a\necho b\n");
		expect(normalizePipedTerminalInput("ls\rpwd\n")).toBe("ls\npwd\n");
		expect(normalizePipedTerminalInput("a\r\n\r\nb")).toBe("a\n\nb");

		// B4c: sensitive IDE env vars stripped, terminal env vars set
		const cleanLinux = sanitizeTerminalEnv(
			{
				PATH: "/usr/bin",
				OPENCODE_SERVER_PASSWORD: "secret-password",
				OPENCODE_PASSWORD: "secret-password-2",
				OPENCODE_CONFIG_CONTENT: '{"apiKey":"x"}',
				SSL_STUDIO_SELFTEST: "/tmp/report.json",
				SSL_STUDIO_SELFTEST_CYCLE: "1",
				SSL_STUDIO_SELFTEST_CLOSE: "1",
				USER: "dev",
			},
			"linux",
		);
		expect(cleanLinux.PATH).toBe("/usr/bin");
		expect(cleanLinux.USER).toBe("dev");
		expect(cleanLinux.OPENCODE_SERVER_PASSWORD).toBeUndefined();
		expect(cleanLinux.OPENCODE_PASSWORD).toBeUndefined();
		expect(cleanLinux.OPENCODE_CONFIG_CONTENT).toBeUndefined();
		expect(cleanLinux.SSL_STUDIO_SELFTEST).toBeUndefined();
		expect(cleanLinux.SSL_STUDIO_SELFTEST_CYCLE).toBeUndefined();
		expect(cleanLinux.SSL_STUDIO_SELFTEST_CLOSE).toBeUndefined();
		expect(cleanLinux.TERM).toBe("xterm-256color");
		expect(cleanLinux.COLORTERM).toBe("truecolor");
		expect(cleanLinux.TERM_PROGRAM).toBe("SSL Studio");
		expect(cleanLinux.LANG).toBe("en_US.UTF-8");

		const cleanWin = sanitizeTerminalEnv({ PATH: "C:\\Windows" }, "win32");
		expect(cleanWin.LANG).toBeUndefined();

		// Windows tree kill argv
		expect(windowsKillTreeCommand(4321)).toEqual(["taskkill", "/PID", "4321", "/T", "/F"]);

		// WebLinks scheme allowlist
		expect(isSafeTerminalLink("https://example.com/docs")).toBe(true);
		expect(isSafeTerminalLink("http://127.0.0.1:5190")).toBe(true);
		expect(isSafeTerminalLink("HTTPS://EXAMPLE.COM")).toBe(true);
		expect(isSafeTerminalLink("javascript:alert(1)")).toBe(false);
		expect(isSafeTerminalLink("file:///etc/passwd")).toBe(false);
		expect(isSafeTerminalLink("data:text/html,<h1>x</h1>")).toBe(false);
		expect(isSafeTerminalLink("")).toBe(false);

		// Q1: Read-Only startup advisory
		const adv = formatReadOnlyTerminalAdvisory("RefLib\x1b[31m\n");
		expect(adv).toContain('Note: "RefLib[31m" is marked Read-Only in SSL Studio; OS shell commands are not restricted.');
		expect(adv.endsWith("\r\n")).toBe(true);
		expect(formatReadOnlyTerminalAdvisory("   ")).toContain('"this folder"');

		// B8: WAI-ARIA listbox nav
		expect(nextTerminalListboxIndex(0, "ArrowDown", 3)).toBe(1);
		expect(nextTerminalListboxIndex(2, "ArrowDown", 3)).toBe(0);
		expect(nextTerminalListboxIndex(0, "ArrowUp", 3)).toBe(2);
		expect(nextTerminalListboxIndex(2, "Home", 3)).toBe(0);
		expect(nextTerminalListboxIndex(0, "End", 3)).toBe(2);
		expect(nextTerminalListboxIndex(0, "Tab", 3)).toBeNull();
		expect(nextTerminalListboxIndex(0, "ArrowDown", 0)).toBeNull();
	});

	test("[REQ-10][CTR-05] buildXtermTheme meets WCAG AA across all 27 built-in themes (incl. Split Warm) AND 4/8-digit alpha hex imported themes", () => {
		const allThemes = [
			...allOklchThemes().map((t) => ({
				name: t.name,
				tokens: {
					panelBg: t.studio.panelBg,
					fg: t.studio.fg,
					strongFg: t.studio.strongFg,
					muted: t.studio.muted,
					accent: t.studio.accent,
					selected: t.studio.selected,
					error: t.studio.error,
					warning: t.studio.warning,
					info: t.studio.info,
					ok: t.studio.ok,
				},
			})),
			{
				name: "classic-dark",
				tokens: {
					panelBg: darkClassic.colors["panel.background"] ?? darkClassic.colors["sideBar.background"]!,
					fg: darkClassic.colors["sideBar.foreground"]!,
					strongFg: darkClassic.colors["tab.activeForeground"]!,
					muted: darkClassic.colors["descriptionForeground"]!,
					accent: darkClassic.colors["focusBorder"]!,
					selected: darkClassic.colors["list.activeSelectionBackground"]!,
					error: darkClassic.colors["editorError.foreground"]!,
					warning: darkClassic.colors["editorWarning.foreground"]!,
					info: darkClassic.colors["editorInfo.foreground"] ?? darkClassic.colors["focusBorder"]!,
					ok: darkClassic.colors["testing.iconPassed"]!,
				},
			},
			{
				name: "classic-light",
				tokens: {
					panelBg: lightClassic.colors["panel.background"] ?? lightClassic.colors["sideBar.background"]!,
					fg: lightClassic.colors["sideBar.foreground"]!,
					strongFg: lightClassic.colors["tab.activeForeground"]!,
					muted: lightClassic.colors["descriptionForeground"]!,
					accent: lightClassic.colors["focusBorder"]!,
					selected: lightClassic.colors["list.activeSelectionBackground"]!,
					error: lightClassic.colors["editorError.foreground"]!,
					warning: lightClassic.colors["editorWarning.foreground"]!,
					info: lightClassic.colors["editorInfo.foreground"] ?? lightClassic.colors["focusBorder"]!,
					ok: lightClassic.colors["testing.iconPassed"]!,
				},
			},
		];
		expect(allThemes.length).toBe(27);
		expect(allThemes.some((t) => /split warm/i.test(t.name))).toBe(true);

		const readableKeys = [
			"foreground",
			"red",
			"green",
			"yellow",
			"blue",
			"magenta",
			"cyan",
			"brightBlack",
			"brightRed",
			"brightGreen",
			"brightYellow",
			"brightBlue",
			"brightMagenta",
			"brightCyan",
		] as const;

		for (const { name, tokens } of allThemes) {
			const pal = buildXtermTheme(tokens);
			for (const k of readableKeys) {
				expect(contrast(pal[k], pal.background), `${name}.${k}`).toBeGreaterThanOrEqual(TEXT);
			}
			expect(contrast(pal.cursor, pal.background), `${name}.cursor`).toBeGreaterThanOrEqual(BOUNDARY);
			expect(contrast(pal.foreground, pal.selectionBackground), `${name}.selection`).toBeGreaterThanOrEqual(TEXT);
		}

		// B7 ratchet: 4-digit (#rgba) and 8-digit (#rrggbbaa) alpha hex tokens from imported VS Code themes
		// must composite cleanly to opaque #rrggbb and clear WCAG AA (no NaN bypass!)
		for (const imported of [
			{
				label: "dark-8hex",
				tokens: {
					panelBg: "#1b1d23ff",
					fg: "#99999988",
					strongFg: "#ffffffcc",
					muted: "#77777799",
					accent: "#5566ffaa",
					selected: "#264f7888",
					error: "#cc333399",
					warning: "#bb992299",
					info: "#3377cc99",
					ok: "#33aa5599",
				},
			},
			{
				label: "light-4hex",
				tokens: {
					panelBg: "#f8f6f2",
					fg: "#5558",
					strongFg: "#111e",
					muted: "#888a",
					accent: "#44fb",
					selected: "#cde8",
					error: "#c44a",
					warning: "#970a",
					info: "#26ca",
					ok: "#284a",
				},
			},
			// C2-D6: hostile imported themes with bright selection on dark bg or dark selection on light bg
			{
				label: "dark-hostile-bright-sel",
				tokens: {
					panelBg: "#1b1d23ff",
					fg: "#e6e2daff",
					strongFg: "#ffffff",
					muted: "#9a958d",
					accent: "#60a5fa",
					selected: "#d8e8ffdd",
					error: "#f87171",
					warning: "#facc15",
					info: "#60a5fa",
					ok: "#4ade80",
				},
			},
			{
				label: "light-hostile-dark-sel",
				tokens: {
					panelBg: "#f8f6f2",
					fg: "#1f1d1a",
					strongFg: "#0f0d0a",
					muted: "#57524b",
					accent: "#1d4ed8",
					selected: "#1a2030dd",
					error: "#b91c1c",
					warning: "#a16207",
					info: "#1d4ed8",
					ok: "#15803d",
				},
			},
		]) {
			const pal = buildXtermTheme(imported.tokens);
			expect(pal.background).toMatch(/^#[0-9a-f]{6}$/);
			expect(pal.selectionBackground).toMatch(/^#[0-9a-f]{6}$/);
			expect(pal.selectionInactiveBackground).toMatch(/^#[0-9a-f]{6}$/);
			for (const k of readableKeys) {
				expect(pal[k], `${imported.label}.${k}`).toMatch(/^#[0-9a-f]{6}$/);
				expect(contrast(pal[k], pal.background), `${imported.label}.${k}`).toBeGreaterThanOrEqual(TEXT);
			}
			expect(contrast(pal.cursor, pal.background), `${imported.label}.cursor`).toBeGreaterThanOrEqual(BOUNDARY);
			expect(contrast(pal.foreground, pal.selectionBackground), `${imported.label}.selection`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(pal.foreground, pal.selectionInactiveBackground), `${imported.label}.selectionInactive`).toBeGreaterThanOrEqual(TEXT);
		}
	});
});

// ============================================================================
// 2. Real Backend TerminalManager (PTY, Pipe, Teardown, Flood, State Machine)
// ============================================================================
describe("Integrated Terminal — Backend TerminalManager (src/bun/terminal.ts)", () => {
	test("[REQ-01] detectShellProfiles finds valid host shells and ignores directory $SHELL on POSIX", () => {
		const profiles = detectShellProfiles();
		expect(profiles.length).toBeGreaterThanOrEqual(1);
		expect(profiles.filter((p) => p.isDefault).length).toBe(1);
		for (const p of profiles) {
			expect(p.id.length).toBeGreaterThan(0);
			expect(p.shell.length).toBeGreaterThan(0);
		}
		if (process.platform !== "win32") {
			const prevShell = process.env.SHELL;
			const dir = makeTempDir("ssl-term-shell-dir-");
			try {
				process.env.SHELL = dir;
				const detected = detectShellProfiles();
				expect(detected.some((p) => p.shell === dir)).toBe(false);
				expect(detected.length).toBeGreaterThanOrEqual(1);
			} finally {
				if (prevShell === undefined) delete process.env.SHELL;
				else process.env.SHELL = prevShell;
				safeRmDir(dir);
			}
		}
	});

	test("[REQ-02][CTR-02][STATE-03] PTY/shell strips sensitive env vars, executes commands, and removes exited session from list() (Q5)", async () => {
		const prevPass = process.env.OPENCODE_SERVER_PASSWORD;
		const prevSelf = process.env.SSL_STUDIO_SELFTEST;
		process.env.OPENCODE_SERVER_PASSWORD = "SUPER_SECRET_DO_NOT_LEAK";
		process.env.SSL_STUDIO_SELFTEST = "/tmp/fake-selftest.json";

		const dir = makeTempDir("ssl-term-env-");
		let out = "";
		let exited: { id: string; code: number | null } | null = null;
		const manager = new TerminalManager({
			onData: (_id, d) => {
				out += d;
			},
			onExit: (id, code) => {
				exited = { id, code };
			},
		});
		try {
			const info = manager.create({ cols: 90, rows: 26, title: "EnvCheck" }, dir);
			expect(info.title).toBe("EnvCheck");
			expect(info.cwd).toBe(dir);
			expect(manager.list().map((t) => t.id)).toEqual([info.id]);

			if (info.profileId === "pwsh" || info.profileId === "powershell") {
				manager.write(info.id, 'Write-Output "PASS=[$env:OPENCODE_SERVER_PASSWORD] SELF=[$env:SSL_STUDIO_SELFTEST] PROG=[$env:TERM_PROGRAM]"; exit 0\r\n');
			} else if (info.profileId === "cmd") {
				manager.write(info.id, "echo PASS=[%OPENCODE_SERVER_PASSWORD%] SELF=[%SSL_STUDIO_SELFTEST%] PROG=[%TERM_PROGRAM%]\r\nexit 0\r\n");
			} else {
				manager.write(info.id, 'printf "PASS=[%s] SELF=[%s] PROG=[%s]\\n" "$OPENCODE_SERVER_PASSWORD" "$SSL_STUDIO_SELFTEST" "$TERM_PROGRAM"; exit 0\r');
			}

			expect(await waitFor(() => exited !== null, 60_000)).toBe(true);
			expect(exited!.code).toBe(0);
			expect(out).not.toContain("SUPER_SECRET_DO_NOT_LEAK");
			expect(out).toContain("SSL Studio");
			expect(out).toContain("PASS=[] SELF=[] PROG=[SSL Studio]");
			// Q5: dead session removed from TerminalManager.sessions immediately after exit
			expect(manager.list()).toEqual([]);
		} finally {
			manager.disposeAll();
			if (prevPass === undefined) delete process.env.OPENCODE_SERVER_PASSWORD;
			else process.env.OPENCODE_SERVER_PASSWORD = prevPass;
			if (prevSelf === undefined) delete process.env.SSL_STUDIO_SELFTEST;
			else process.env.SSL_STUDIO_SELFTEST = prevSelf;
			safeRmDir(dir);
		}
	}, 70_000);

	test("[ERR-05][REQ-02] piped fallback (forcePipe) normalizes CRLF input without double newlines and emits CRLF output", async () => {
		const dir = makeTempDir("ssl-term-pipe-");
		let out = "";
		let exitCode: number | null | undefined;
		const manager = new TerminalManager(
			{
				onData: (_id, d) => {
					out += d;
				},
				onExit: (_id, code) => {
					exitCode = code;
				},
			},
			{ forcePipe: true },
		);
		try {
			const info = manager.create({ cols: 80, rows: 24 }, dir);
			expect(info.pty).toBe(false);
			// Send CRLF commands; must not turn \r\n into \n\n
			manager.write(info.id, "echo PIPE_LINE_1\r\necho PIPE_LINE_2\r\nexit 0\r\n");
			expect(await waitFor(() => exitCode !== undefined, 60_000)).toBe(true);
			expect(exitCode).toBe(0);
			expect(out).toContain("PIPE_LINE_1");
			expect(out).toContain("PIPE_LINE_2");
			expect(out).toContain("\r\n");
		} finally {
			manager.disposeAll();
			safeRmDir(dir);
		}
	}, 70_000);

	test("[ERR-02][KNOB-01][ERR-01] TerminalManager rejects file/missing cwd and enforces MAX_TERMINALS = 12 with recovery", () => {
		expect(MAX_TERMINALS).toBe(12);
		expect(FLUSH_INTERVAL_MS).toBe(6);
		expect(FLUSH_MAX_CHARS).toBe(16 * 1024);

		const dir = makeTempDir("ssl-term-cap-");
		const filePath = join(dir, "sample.ssl");
		writeFileSync(filePath, ":RETURN 1;\n");
		const manager = new TerminalManager({ onData: () => {}, onExit: () => {} }, { forcePipe: true });
		try {
			// B5: file path and non-existent path rejected cleanly before Bun.spawn
			expect(() => manager.create({ cwd: filePath })).toThrow(/not a directory/i);
			expect(() => manager.create({ cwd: join(dir, "does-not-exist") })).toThrow(/not a directory/i);

			const ids: string[] = [];
			for (let i = 0; i < MAX_TERMINALS; i++) {
				ids.push(manager.create({ title: `T${i}` }, dir).id);
			}
			expect(manager.list().length).toBe(MAX_TERMINALS);
			expect(() => manager.create({}, dir)).toThrow(/Maximum of 12 active terminals reached/);

			// Killing one releases a slot immediately
			manager.kill(ids[0]!);
			expect(manager.list().length).toBe(MAX_TERMINALS - 1);
			const replacement = manager.create({ title: "Recovered" }, dir);
			expect(replacement.alive).toBe(true);
			expect(manager.list().length).toBe(MAX_TERMINALS);
		} finally {
			manager.disposeAll();
			safeRmDir(dir);
		}
	}, 25_000);

	test("[ERR-06][KNOB-02] output burst coalescing and throwing onData callback do not crash pump or block exit", async () => {
		const dir = makeTempDir("ssl-term-burst-");
		let calls = 0;
		let totalChars = 0;
		let sawAfterThrow = false;
		let exited = false;
		const manager = new TerminalManager(
			{
				onData: (_id, d) => {
					calls++;
					totalChars += d.length;
					if (d.includes("AFTER_THROW_MARKER")) sawAfterThrow = true;
					if (calls === 1) throw new Error("transient listener boom");
				},
				onExit: () => {
					exited = true;
				},
			},
			{ forcePipe: true },
		);
		try {
			const info = manager.create({}, dir);
			if (info.profileId === "pwsh" || info.profileId === "powershell") {
				manager.write(info.id, '1..500 | ForEach-Object { "BURST_LINE_${_}_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ" }; Start-Sleep -Milliseconds 60; "AFTER_THROW_MARKER"; exit 0\r\n');
			} else if (info.profileId === "cmd") {
				manager.write(info.id, 'for /L %i in (1,1,400) do @echo LINE_%i_0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF\r\nping -n 2 127.0.0.1 >nul\r\necho AFTER_THROW_MARKER\r\nexit 0\r\n');
			} else {
				manager.write(info.id, 'i=0; while [ $i -lt 500 ]; do echo "BURST_LINE_${i}_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"; i=$((i+1)); done; sleep 0.06; echo "AFTER_THROW_MARKER"; exit 0\n');
			}
			expect(await waitFor(() => exited, 20_000)).toBe(true);
			expect(totalChars).toBeGreaterThan(20_000);
			expect(sawAfterThrow).toBe(true);
			expect(calls).toBeGreaterThanOrEqual(2);
			expect(manager.list()).toEqual([]);
		} finally {
			manager.disposeAll();
			safeRmDir(dir);
		}
	}, 25_000);

	test("[ERR-04][CTR-03] the terminal ends a program that ignores SIGHUP/SIGTERM with it, with zero orphans", async () => {
		const dir = makeTempDir("ssl-term-pgid-");
		let out = "";
		const manager = new TerminalManager({
			onData: (_id, d) => {
				out += d;
			},
			onExit: () => {},
		});
		try {
			const info = manager.create({ cols: 80, rows: 24 }, dir);
			expect(info.pty).toBe(true); // Needs python3 on Linux and macOS.
			// Ignore SIGHUP and SIGTERM, print child PID, then sleep
			const stubborn = `for (const signal of ["SIGHUP", "SIGTERM", "SIGINT", "SIGBREAK"]) process.on(signal, () => {}); console.log("STUBBORN_PID=" + process.pid); setInterval(() => {}, 1000)`;
			writeFileSync(join(dir, "stubborn.js"), stubborn);
			manager.write(info.id, windows ? `& '${process.execPath}' stubborn.js\r` : "trap '' HUP TERM; echo STUBBORN_PID=$$; sleep 30\r");
			expect(await waitFor(() => /STUBBORN_PID=\d+/.test(out), 10_000)).toBe(true);
			const childPid = Number(/STUBBORN_PID=(\d+)/.exec(out)![1]);
			expect(childPid).toBeGreaterThan(1);

			manager.kill(info.id);
			expect(manager.list()).toEqual([]);

			// Bridge escalates child PGID to SIGKILL within ~0.6s
			const dead = await waitFor(() => {
				try {
					process.kill(childPid, 0);
					return false;
				} catch (err: any) {
					return err?.code === "ESRCH";
				}
			}, 5_000, 80);
			expect(dead).toBe(true);
		} finally {
			manager.disposeAll();
			safeRmDir(dir);
		}
	}, 20_000);

	test("[REQ-02][CTR-03][ERR-04][ERR-06] C2-D1: the terminal never deadlocks or leaves <defunct> zombies on >16KB paste while foreground command is busy", async () => {
		const dir = makeTempDir("ssl-term-paste-deadlock-");
		let out = "";
		let exitCode: number | null | undefined;
		const manager = new TerminalManager({
			onData: (_id, d) => {
				out += d;
			},
			onExit: (_id, code) => {
				exitCode = code;
			},
		});
		try {
			const info = manager.create({ cols: 80, rows: 24 }, dir);
			expect(info.pty).toBe(true); // Needs python3 on Linux and macOS.
			// Windows' shell takes a second to come up; what is pasted has to find the command busy.
			if (windows) expect(await waitFor(() => /PS [^>]*> /.test(out), 20_000)).toBe(true);
			manager.write(info.id, windows ? "Start-Sleep -Milliseconds 400; echo AFTER_SLEEP_OK; exit 0\r" : "sleep 0.2; echo AFTER_SLEEP_OK; exit 0\r");
			await Bun.sleep(80);
			// Exceed Linux N_TTY canonical buffer (~4KB) while foreground `sleep` is not reading stdin
			manager.write(info.id, `# ${"B".repeat(20 * 1024)}\r`);

			const exited = await waitFor(() => exitCode !== undefined, 8_000, 50);
			expect(exited).toBe(true);
			expect(exitCode).toBe(0);
			expect(out).toContain("AFTER_SLEEP_OK");
			expect(manager.list()).toEqual([]);

			// Confirm the bridge process itself exited (no wedged bridge / <defunct> child)
			if (info.pid) {
				const bridgeGone = await waitFor(() => {
					try {
						process.kill(info.pid!, 0);
						return false;
					} catch (err: any) {
						return err?.code === "ESRCH";
					}
				}, 3_000, 50);
				expect(bridgeGone).toBe(true);
			}
		} finally {
			manager.disposeAll();
			safeRmDir(dir);
		}
	}, 15_000);

	test("[CTR-03][STATE-02] seeded deterministic state machine over TerminalManager create/write/resize/kill/disposeAll invariants", () => {
		const dir = makeTempDir("ssl-term-fsm-");
		const manager = new TerminalManager({ onData: () => {}, onExit: () => {} }, { forcePipe: true });
		// Mulberry32 deterministic PRNG (seed = 0x5517e4)
		let seed = 0x5517e4;
		const nextRand = () => {
			seed = (seed + 0x6d2b79f5) | 0;
			let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
		const expectedIds = new Set<string>();
		try {
			for (let step = 0; step < 24; step++) {
				const r = nextRand();
				if (r < 0.4 && expectedIds.size < 4) {
					const created = manager.create({ title: `S${step}`, cols: Math.round(nextRand() * 500), rows: Math.round(nextRand() * 200) }, dir);
					expectedIds.add(created.id);
				} else if (r < 0.65 && expectedIds.size > 0) {
					const id = [...expectedIds][Math.floor(nextRand() * expectedIds.size)]!;
					manager.write(id, `echo fsm_${step}\r\n`);
					manager.resize(id, Math.round(nextRand() * 450), Math.round(nextRand() * 180));
				} else if (r < 0.9 && expectedIds.size > 0) {
					const id = [...expectedIds][Math.floor(nextRand() * expectedIds.size)]!;
					manager.kill(id);
					expectedIds.delete(id);
				} else {
					manager.disposeAll();
					expectedIds.clear();
				}
				const liveIds = new Set(manager.list().map((t) => t.id));
				for (const id of liveIds) expect(expectedIds.has(id)).toBe(true);
				expect(liveIds.size).toBeLessThanOrEqual(MAX_TERMINALS);
			}
		} finally {
			manager.disposeAll();
			expect(manager.list()).toEqual([]);
			safeRmDir(dir);
		}
	}, 25_000);
});

// ============================================================================
// 3. Backend RPC, Multi-Root CWD/RO, Browser Host Tab Scoping & Atomic Selftest
// ============================================================================
describe("Integrated Terminal & Selftest — Backend RPC & Browser Web Host", () => {
	// Generated via pairwise.py (10 rows covering 44/44 pairs across profile x cwd x title x workspace)
	const SPAWN_PAIRWISE: {
		profile: "default" | "explicit" | "unknown";
		cwd: "primary" | "secondary" | "readonly";
		title: "default" | "custom" | "blank";
		workspace: "single" | "multi";
	}[] = [
		{ profile: "explicit", cwd: "primary", title: "blank", workspace: "multi" },
		{ profile: "default", cwd: "readonly", title: "default", workspace: "single" },
		{ profile: "unknown", cwd: "secondary", title: "custom", workspace: "multi" },
		{ profile: "unknown", cwd: "primary", title: "default", workspace: "single" },
		{ profile: "explicit", cwd: "readonly", title: "custom", workspace: "multi" },
		{ profile: "default", cwd: "secondary", title: "blank", workspace: "multi" },
		{ profile: "explicit", cwd: "secondary", title: "default", workspace: "multi" },
		{ profile: "unknown", cwd: "readonly", title: "blank", workspace: "single" },
		{ profile: "default", cwd: "primary", title: "custom", workspace: "single" },
		{ profile: "explicit", cwd: "readonly", title: "custom", workspace: "single" },
	];

	test("[REQ-03][KNOB-04][CTR-01][CTR-02][ERR-02][STATE-04] backend terminalCreate enforces open workspace, directory cwd, multi-root pairwise matrix, and live vs full-switch teardown", async () => {
		const sandbox = makeTempDir("ssl-term-rpc-");
		const primary = join(sandbox, "primary");
		const secondary = join(sandbox, "secondary");
		const roDir = join(sandbox, "readonly-lib");
		const otherWs = join(sandbox, "other-ws");
		mkdirSync(primary, { recursive: true });
		mkdirSync(secondary, { recursive: true });
		mkdirSync(roDir, { recursive: true });
		mkdirSync(otherWs, { recursive: true });
		const sampleFile = join(primary, "Unit01.ssl");
		writeFileSync(sampleFile, ":RETURN 1;\n");

		const { host, events } = makeFakeHost();
		const be = createBackend(host);
		try {
			// Q3: no workspace open -> terminalCreate MUST reject
			await expect(be.api.terminalCreate()).rejects.toThrow(/no workspace open/i);
			await expect(be.api.terminalCreate({ cwd: primary })).rejects.toThrow(/no workspace open/i);

			// Open primary workspace
			await be.api.openFolder(primary);
			const profs = await be.api.terminalProfiles();
			expect(profs.length).toBeGreaterThanOrEqual(1);
			const defaultProf = profs[0]!;

			// B5: file path, missing path, and outside-workspace path rejected cleanly
			await expect(be.api.terminalCreate({ cwd: sampleFile })).rejects.toThrow(/not a directory/i);
			await expect(be.api.terminalCreate({ cwd: join(primary, "missing-dir") })).rejects.toThrow(/not a directory/i);
			await expect(be.api.terminalCreate({ cwd: otherWs })).rejects.toThrow(/outside the workspace/i);

			// Pairwise 10-row matrix across single & multi-root (including RO folder)
			for (const row of SPAWN_PAIRWISE) {
				if (row.workspace === "single") {
					const targetRoot = row.cwd === "readonly" ? roDir : primary;
					await be.api.openFolder(targetRoot);
					if (row.cwd === "readonly") {
						await be.api.setWorkspaceFolderOptions(roDir, { readOnly: true });
					}
				} else {
					await be.api.openFolder(primary);
					// From the second time on the folder brings the two along (ADR 0093).
					const { folders } = (await be.api.workspace())!;
					if (folders!.length === 1) {
						await be.api.addWorkspaceFolder(secondary);
						await be.api.addWorkspaceFolder(roDir, { readOnly: true });
					}
				}
				const reqCwd =
					row.cwd === "primary"
						? undefined
						: row.cwd === "secondary"
							? secondary
							: roDir;
				const reqProfile =
					row.profile === "default"
						? undefined
						: row.profile === "explicit"
							? defaultProf.id
							: "nonexistent-shell-id";
				const reqTitle =
					row.title === "default"
						? undefined
						: row.title === "custom"
							? "Bench Shell"
							: "   ";
				const created = await be.api.terminalCreate({
					...(reqProfile ? { profileId: reqProfile } : {}),
					...(reqCwd ? { cwd: reqCwd } : {}),
					...(reqTitle !== undefined ? { title: reqTitle } : {}),
				});
				expect(created.alive).toBe(true);
				expect(created.profileId).toBe(defaultProf.id);
				expect(created.title).toBe(row.title === "custom" ? "Bench Shell" : defaultProf.label);
				if (reqCwd) expect(created.cwd).toBe(reqCwd);
				await be.api.terminalKill(created.id);
			}

			// Live multi-root mutation (Primary switch) preserves active terminals; closeWorkspace disposes them
			// The folder brings the other one along: it was added to it above (ADR 0093).
			await be.api.openFolder(primary);
			expect((await be.api.workspace())!.folders!.map((each) => each.path)).toContain(secondary);
			const live = await be.api.terminalCreate({ title: "SurvivesPrimarySwitch" });
			await be.api.setWorkspaceFolderOptions(secondary, { primary: true });
			expect((await be.api.terminalList()).some((t) => t.id === live.id)).toBe(true);

			// Full workspace switch disposes all terminals
			await be.api.openFolder(otherWs);
			expect(await be.api.terminalList()).toEqual([]);

			// Cycle 2 multi-root checks: Primary at index 1+ defaults cwd to true Primary, and [A, B] -> [A, C] full reset disposes terminals
			const folderA = join(sandbox, "ws-a");
			const folderB = join(sandbox, "ws-b");
			const folderC = join(sandbox, "ws-c");
			const nestedRo = join(folderB, "locked-sub");
			mkdirSync(folderA, { recursive: true });
			mkdirSync(nestedRo, { recursive: true });
			mkdirSync(folderC, { recursive: true });
			const wsFileAB = join(sandbox, "ab.ssl-workspace");
			const wsFileAC = join(sandbox, "ac.ssl-workspace");
			writeFileSync(
				wsFileAB,
				JSON.stringify({
					folders: [
						{ path: folderA, name: "FolderA" },
						{ path: folderB, name: "FolderB", primary: true },
						{ path: nestedRo, name: "LockedSub", readOnly: true },
					],
				}),
			);
			writeFileSync(
				wsFileAC,
				JSON.stringify({
					folders: [
						{ path: folderA, name: "FolderA", primary: true },
						{ path: folderC, name: "FolderC" },
					],
				}),
			);
			await be.api.openWorkspace(wsFileAB);
			const primaryIdx1Term = await be.api.terminalCreate({ title: "PrimaryAtIndex1" });
			expect(primaryIdx1Term.cwd).toBe(folderB);
			const nestedRoTerm = await be.api.terminalCreate({ title: "NestedRoShell", cwd: nestedRo });
			expect(nestedRoTerm.cwd).toBe(nestedRo);
			expect((await be.api.terminalList()).length).toBe(2);

			// Same folder A present, different workspace [A, B] -> [A, C]: full reset MUST dispose all terminals & emit reason: "reset"
			const eventsBeforeSwitch = events.length;
			await be.api.openWorkspace(wsFileAC);
			expect(await be.api.terminalList()).toEqual([]);
			const resetEvents = events
				.slice(eventsBeforeSwitch)
				.filter((e) => e.event === "workspaceChanged" && (e.payload as any)?.reason === "reset");
			expect(resetEvents.length).toBeGreaterThanOrEqual(1);

			// Output channel logs terminal start line
			expect(events.some((e) => e.event === "output" && String((e.payload as any)?.text).includes("Terminal started: SurvivesPrimarySwitch"))).toBe(true);

			// closeWorkspace disposes active terminals
			const beforeClose = await be.api.terminalCreate({ title: "BeforeClose" });
			expect((await be.api.terminalList()).some((t) => t.id === beforeClose.id)).toBe(true);
			await be.api.closeWorkspace();
			expect(await be.api.terminalList()).toEqual([]);
		} finally {
			be.dispose();
			safeRmDir(sandbox);
		}
	}, 30_000);

	test("[REQ-12][ERR-08] openExternal and revealInFileManager reject missing and outside-workspace paths", async () => {
		const sandbox = makeTempDir("ssl-sys-rpc-");
		const wsDir = join(sandbox, "ws");
		const outsideFile = join(sandbox, "outside.txt");
		mkdirSync(wsDir, { recursive: true });
		writeFileSync(outsideFile, "outside");

		const { host } = makeFakeHost();
		const be = createBackend(host);
		try {
			await be.api.openFolder(wsDir);
			await expect(be.api.openExternal(join(wsDir, "does-not-exist.ssl"))).rejects.toThrow(/does not exist/i);
			await expect(be.api.revealInFileManager(join(wsDir, "does-not-exist.ssl"))).rejects.toThrow(/does not exist/i);
			await expect(be.api.openExternal(outsideFile)).rejects.toThrow(/outside the workspace/i);
			await expect(be.api.revealInFileManager(outsideFile)).rejects.toThrow(/outside the workspace/i);
		} finally {
			be.dispose();
			safeRmDir(sandbox);
		}
	});

	test("[CTR-09][REQ-15][STATE-07][ERR-09] selftestNote and selftestDone write atomically without leftover temp files and cancel quit timer on dispose()", async () => {
		const sandbox = makeTempDir("ssl-selftest-atomic-");
		const reportPath = join(sandbox, "selftest.json");
		const prevEnv = process.env.SSL_STUDIO_SELFTEST;
		process.env.SSL_STUDIO_SELFTEST = reportPath;
		const { host, quits } = makeFakeHost();
		const be = createBackend(host);
		try {
			await be.api.selftestNote({ stage: "unsaved", count: 2 });
			expect(JSON.parse(readFileSync(reportPath, "utf8"))).toEqual({ stage: "unsaved", count: 2 });
			expect(readdirSync(sandbox)).toEqual(["selftest.json"]);

			// selftestDone followed immediately by dispose() must NOT fire a ghost quit after 300ms
			await be.api.selftestDone({ ok: true, stage: "done" });
			expect(JSON.parse(readFileSync(reportPath, "utf8"))).toEqual({ ok: true, stage: "done" });
			expect(readdirSync(sandbox)).toEqual(["selftest.json"]);
			expect(be.mayClose()).toBe(true);
			be.dispose();
			await Bun.sleep(400);
			expect(quits()).toBe(0);
		} finally {
			be.dispose();
			if (prevEnv === undefined) delete process.env.SSL_STUDIO_SELFTEST;
			else process.env.SSL_STUDIO_SELFTEST = prevEnv;
			safeRmDir(sandbox);
		}
	});

	test("[STATE-05][CTR-03] Q3/B3: browser web host scopes terminalData/terminalExit to creator tab and reaps owned shells on tab close/reload", async () => {
		const sandbox = makeTempDir("ssl-web-term-");
		const distDir = join(sandbox, "dist");
		const wsDir = join(sandbox, "ws");
		mkdirSync(distDir, { recursive: true });
		mkdirSync(wsDir, { recursive: true });
		writeFileSync(join(distDir, "index.html"), "<!doctype html><head></head><body>ok</body>");

		const host = startWebHost({ port: 0, dist: distDir, folder: wsDir, token: "test-tok-123" });
		const port = host.server.port;
		await host.backend.ready;

		const connectTab = () =>
			new Promise<{
				ws: WebSocket;
				call: (method: string, args?: unknown[]) => Promise<any>;
				events: { event: string; payload: any }[];
				close: () => Promise<void>;
			}>((resolveTab, rejectTab) => {
				const ws = new WebSocket(`ws://127.0.0.1:${port}/backend?token=test-tok-123`, {
					headers: { Origin: `http://127.0.0.1:${port}` },
				} as any);
				let nextId = 1;
				const pending = new Map<number, { res: (v: any) => void; rej: (e: Error) => void }>();
				const events: { event: string; payload: any }[] = [];
				ws.onopen = () => {
					resolveTab({
						ws,
						events,
						call: (method, args = []) =>
							new Promise((res, rej) => {
								const id = nextId++;
								pending.set(id, { res, rej });
								ws.send(JSON.stringify({ id, method, args }));
							}),
						close: () =>
							new Promise<void>((res) => {
								if (ws.readyState === WebSocket.CLOSED) return res();
								ws.onclose = () => res();
								ws.close();
							}),
					});
				};
				ws.onerror = () => rejectTab(new Error("ws connect failed"));
				ws.onmessage = (ev) => {
					const msg = JSON.parse(String(ev.data));
					if (typeof msg.id === "number") {
						const p = pending.get(msg.id);
						if (!p) return;
						pending.delete(msg.id);
						if (msg.error) p.rej(new Error(msg.error));
						else p.res(msg.result);
					} else if (typeof msg.event === "string") {
						events.push(msg);
					}
				};
			});

		let tabA: Awaited<ReturnType<typeof connectTab>> | null = null;
		let tabB: Awaited<ReturnType<typeof connectTab>> | null = null;
		try {
			tabA = await connectTab();
			tabB = await connectTab();

			const termA = await tabA.call("terminalCreate", [{ title: "TabA" }]);
			const termB = await tabB.call("terminalCreate", [{ title: "TabB" }]);
			expect(termA.id).not.toBe(termB.id);

			// C2-D2: terminalList is strictly scoped per WebSocket tab (no cross-tab leakage)
			const listA = await tabA.call("terminalList");
			const listB = await tabB.call("terminalList");
			expect(listA.map((t: any) => t.id)).toEqual([termA.id]);
			expect(listB.map((t: any) => t.id)).toEqual([termB.id]);

			// C2-D2: Tab B MUST NOT be able to write to, resize, or kill Tab A's terminal!
			await expect(
				tabB.call("terminalWrite", [termA.id, process.platform === "win32" ? "echo INJECTED_BY_TAB_B\r\n" : "echo INJECTED_BY_TAB_B\r"]),
			).rejects.toThrow(/not owned/i);
			await expect(tabB.call("terminalResize", [termA.id, 120, 40])).rejects.toThrow(/not owned/i);
			await expect(tabB.call("terminalKill", [termA.id])).rejects.toThrow(/not owned/i);

			const markerA = "TAB_A_ISOLATED_MARKER_99";
			await tabA.call("terminalWrite", [termA.id, process.platform === "win32" ? `echo ${markerA}\r\n` : `echo ${markerA}\r`]);

			const sawA = await waitFor(
				() => tabA!.events.some((e) => e.event === "terminalData" && e.payload.id === termA.id && String(e.payload.data).includes(markerA)),
				10_000,
			);
			expect(sawA).toBe(true);
			// Tab A stayed alive and never received Tab B's injected command; Tab B never saw Tab A's output!
			expect(tabA.events.some((e) => e.event === "terminalData" && String(e.payload.data).includes("INJECTED_BY_TAB_B"))).toBe(false);
			expect(tabB.events.some((e) => e.event === "terminalData" && e.payload.id === termA.id)).toBe(false);
			expect((await tabA.call("terminalList")).map((t: any) => t.id)).toEqual([termA.id]);

			// Closing Tab A kills ONLY termA while keeping termB alive
			await tabA.close();
			tabA = null;
			let remainingAfterA = await host.backend.api.terminalList();
			for (let i = 0; i < 40 && remainingAfterA.some((t) => t.id === termA.id); i++) {
				await Bun.sleep(50);
				remainingAfterA = await host.backend.api.terminalList();
			}
			expect(remainingAfterA.some((t) => t.id === termA.id)).toBe(false);
			expect(remainingAfterA.some((t) => t.id === termB.id)).toBe(true);

			// Closing Tab B (last tab) leaves ZERO zombie shells
			await tabB.close();
			tabB = null;
			let finalList = await host.backend.api.terminalList();
			for (let i = 0; i < 30 && finalList.length > 0; i++) {
				await Bun.sleep(50);
				finalList = await host.backend.api.terminalList();
			}
			expect(finalList).toEqual([]);
		} finally {
			if (tabA) await tabA.close().catch(() => {});
			if (tabB) await tabB.close().catch(() => {});
			host.stop();
			safeRmDir(sandbox);
		}
	}, 25_000);
});

// ============================================================================
// 4. OS System Integration (src/bun/system.ts)
// ============================================================================
describe("System Integration — Portal Dark Cache & Shell-Free Commands (src/bun/system.ts)", () => {
	afterEach(() => resetSystemDarkCache());

	test("[REQ-11][KNOB-08][CTR-08][ERR-08] systemPrefersDark caches for TTL, deduplicates in-flight calls, handles errors, and returns undefined off-Linux", async () => {
		resetSystemDarkCache();
		expect(SYSTEM_DARK_CACHE_TTL_MS).toBe(10_000);
		expect(portalScheme("(<<uint32 1>>,)\n")).toBe(true);
		expect(portalScheme("(<<uint32 2>>,)\n")).toBe(false);
		expect(portalScheme("(<<uint32 0>>,)\n")).toBeUndefined();
		expect(portalScheme("Error")).toBeUndefined();
		expect(portalScheme("")).toBeUndefined();

		// Non-Linux always returns undefined without invoking query
		let calls = 0;
		expect(await systemPrefersDark({ platform: "win32", query: async () => (calls++, true) })).toBeUndefined();
		expect(await systemPrefersDark({ platform: "darwin", query: async () => (calls++, true) })).toBeUndefined();
		expect(calls).toBe(0);

		// Concurrent in-flight calls share a single query invocation
		let clock = 1000;
		let resolveQuery!: (v: boolean | undefined) => void;
		const slowQuery = () =>
			new Promise<boolean | undefined>((res) => {
				calls++;
				resolveQuery = res;
			});
		const p1 = systemPrefersDark({ platform: "linux", now: () => clock, query: slowQuery });
		const p2 = systemPrefersDark({ platform: "linux", now: () => clock, query: slowQuery });
		const p3 = systemPrefersDark({ platform: "linux", now: () => clock, query: slowQuery });
		expect(calls).toBe(1);
		resolveQuery(true);
		expect(await Promise.all([p1, p2, p3])).toEqual([true, true, true]);

		// Within TTL -> returns cached true with 0 extra queries
		clock += 5_000;
		expect(await systemPrefersDark({ platform: "linux", now: () => clock, query: async () => (calls++, false) })).toBe(true);
		expect(calls).toBe(1);

		// Past TTL -> re-queries and updates cache
		clock += 6_000;
		expect(await systemPrefersDark({ platform: "linux", now: () => clock, query: async () => (calls++, false) })).toBe(false);
		expect(calls).toBe(2);

		// Query error degrades safely to undefined without throwing
		resetSystemDarkCache();
		expect(
			await systemPrefersDark({
				platform: "linux",
				now: () => clock,
				query: async () => {
					throw new Error("gdbus failed");
				},
			}),
		).toBeUndefined();
	});

	test("[REQ-12][CTR-07] B10: explorerSelectArgument keeps drive-root backslash, strips control chars/quotes, and shell-free argv commands stay intact", () => {
		// B10 ratchet: bare drive root "C:" MUST include trailing backslash
		expect(explorerSelectArgument("C:")).toBe("/select,C:\\");
		expect(explorerSelectArgument("C:\\")).toBe("/select,C:\\");
		expect(explorerSelectArgument("d:/")).toBe("/select,d:\\");
		expect(explorerSelectArgument("C:\\ws\\a, b.ssl")).toBe('/select,"C:\\ws\\a, b.ssl"');
		expect(explorerSelectArgument("C:\\ws\\line1\r\nline2\0.ssl")).toBe('/select,"C:\\ws\\line1line2.ssl"');
		expect(explorerSelectArgument('C:/ws/"q"/dir///')).toBe('/select,"C:\\ws\\q\\dir"');

		expect(openFileCommand("darwin", "/tmp/a b.ssl")).toEqual(["open", "/tmp/a b.ssl"]);
		expect(openFileCommand("win32", "C:\\ws\\a & b.ssl")).toEqual(["rundll32.exe", "url.dll,FileProtocolHandler", "C:\\ws\\a & b.ssl"]);
		expect(openFileCommand("linux", "/tmp/a.ssl")).toEqual(["xdg-open", "/tmp/a.ssl"]);

		expect(revealFileCommand("darwin", "/tmp/a.ssl")).toEqual(["open", "-R", "/tmp/a.ssl"]);
		expect(revealFileCommand("win32", "C:\\ws\\a,b.ssl")).toEqual(["explorer.exe", '/select,"C:\\ws\\a,b.ssl"']);

		const uri = fileUriForDbus("/tmp/EQ-01's #1?v=2 100%.txt");
		expect(uri.startsWith("file://")).toBe(true);
		expect(uri).not.toContain("'");
		expect(uri).toContain("%27");
		expect(uri).toContain("%23");
		expect(uri).toContain("%3F");
	});
});

// ============================================================================
// 5. Self-Test Runners, Console Filter, Window Close FFI & Public Hygiene
// ============================================================================
describe("IDE Self-Test Runners & Hygiene (scripts/selftest*.ts, window-close.ts)", () => {
	// Generated via pairwise.py (8 rows covering 40/40 pairs across close/cycle + stale env flags)
	const ENV_PAIRWISE = [
		{ close: true, cycle: false, staleClose: true, staleCycle: false, staleOpencode: true },
		{ close: false, cycle: true, staleClose: false, staleCycle: true, staleOpencode: false },
		{ close: true, cycle: true, staleClose: false, staleCycle: false, staleOpencode: false },
		{ close: false, cycle: false, staleClose: true, staleCycle: true, staleOpencode: true },
		{ close: true, cycle: false, staleClose: false, staleCycle: true, staleOpencode: false },
		{ close: false, cycle: true, staleClose: true, staleCycle: false, staleOpencode: true },
		{ close: false, cycle: false, staleClose: true, staleCycle: true, staleOpencode: false },
		{ close: false, cycle: true, staleClose: false, staleCycle: false, staleOpencode: true },
	];

	test("[REQ-16][KNOB-09][STATE-07][STATE-08] B11: pairwise 8-row selftestEnv isolation strips stale parent flags and redirects XDG dirs", () => {
		expect([...SELFTEST_XDG_DIRS]).toEqual(["config", "data", "state", "cache"]);
		const scratch = makeTempDir("ssl-self-env-");
		try {
			for (const row of ENV_PAIRWISE) {
				const baseEnv: Record<string, string | undefined> = {
					KEEP_ME: "1",
					...(row.staleClose ? { SSL_STUDIO_SELFTEST_CLOSE: "1" } : {}),
					...(row.staleCycle ? { SSL_STUDIO_SELFTEST_CYCLE: "1", FAKE_MODE: "stale" } : {}),
					...(row.staleOpencode ? { SSL_STUDIO_OPENCODE: "stale-cmd" } : {}),
				};
				const env = selftestEnv({
					root: join(scratch, "repo root"),
					scratch,
					report: join(scratch, "selftest.json"),
					folder: join(scratch, "workspace"),
					close: row.close,
					cycle: row.cycle,
					baseEnv,
				});
				expect((env as Record<string, string | undefined>).KEEP_ME).toBe("1");
				expect(env.XDG_CONFIG_HOME).toBe(join(scratch, "config"));
				expect(env.XDG_DATA_HOME).toBe(join(scratch, "data"));
				expect(env.XDG_STATE_HOME).toBe(join(scratch, "state"));
				expect(env.XDG_CACHE_HOME).toBe(join(scratch, "cache"));
				expect(env.SSL_STUDIO_SELFTEST).toBe(join(scratch, "selftest.json"));
				expect(env.SSL_STUDIO_SELFTEST_CLOSE).toBe(row.close ? "1" : undefined);
				if (row.cycle) {
					expect(env.SSL_STUDIO_SELFTEST_CYCLE).toBe("1");
					expect(env.FAKE_MODE).toBe("plan");
					expect(JSON.parse(env.SSL_STUDIO_OPENCODE!)).toEqual(["bun", join(scratch, "repo root", "test", "fake-opencode.ts")]);
				} else {
					expect(env.SSL_STUDIO_SELFTEST_CYCLE).toBeUndefined();
					expect(env.FAKE_MODE).toBeUndefined();
					expect(env.SSL_STUDIO_OPENCODE).toBeUndefined();
				}
			}

			for (const sub of SELFTEST_XDG_DIRS) {
				mkdirSync(join(scratch, sub), { recursive: true });
				writeFileSync(join(scratch, sub, "x.txt"), "stale");
			}
			wipeSelftestScratch(scratch);
			for (const sub of SELFTEST_XDG_DIRS) {
				expect(existsSync(join(scratch, sub))).toBe(false);
			}
		} finally {
			rmSync(scratch, { recursive: true, force: true });
		}
	});

	test("[REQ-17][CTR-10] selftestConsole classifies scripted clipboard ERRs vs unexplained ERRs across split chunks and CRLF", async () => {
		const errHead = "[webview:1] [console.error] %c  ERR color: #f33 write@[native code]";
		const monacoFrame = "e@views://main/assets/editor.api-ABC123.js:10:20";
		const scriptedBlock = [errHead, monacoFrame, "dispatchEvent@[native code]", "b@views://main/assets/selftestDocs-XYZ99.js:1:42"];
		const realBlock = [errHead, monacoFrame];

		expect(readErrBlock(scriptedBlock)).toEqual({ clipboard: true, scriptedBy: "selftestDocs" });
		expect(readErrBlock(realBlock)).toEqual({ clipboard: true, scriptedBy: null });

		const notes = consoleNotes();
		const bytes = new TextEncoder().encode([...scriptedBlock, ...scriptedBlock, ...realBlock, "ok"].join("\r\n") + "\r\n");
		const stream = new ReadableStream<Uint8Array>({
			start(c) {
				for (let i = 0; i < bytes.length; i += 19) c.enqueue(bytes.slice(i, i + 19));
				c.close();
			},
		});
		let out = "";
		await passOn(stream, notes.reader(), (s) => (out += s));
		expect(out).toContain(CLIPBOARD_NOTE);
		expect(out).toContain(UNEXPLAINED_NOTE);
		expect(notes.summary()).toEqual([
			"selftest: 2 clipboard ERR blocks from clicks and key presses the self-test sent by script (selftestDocs 2): expected, not a failure.",
			"selftest: 1 editor ERR block not explained: read it above.",
		]);
	});

	test("[CTR-11][KNOB-10][ERR-10] B11: window-close validates windowId, escapes regex metacharacters, and gates unsupported platforms", () => {
		expect(escapeWindowTitleRegex("SSL Studio (1) [a.b+c*?^${}|\\]")).toBe("SSL Studio \\(1\\) \\[a\\.b\\+c\\*\\?\\^\\$\\{\\}\\|\\\\\\]");
		for (const invalid of [0, -5, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
			expect(requestClose(invalid), String(invalid)).toBe(false);
		}
		const unsupported = closeUnsupported();
		expect(typeof unsupported).toBe("string");
		if (process.platform === "darwin") {
			expect(unsupported).toContain("Linux with X11 and for Windows only");
		}
		const runnerSrc = readSrc("scripts/selftest.ts");
		expect(runnerSrc).toContain("process.exit(2)");
		// Every start has the same time, bundling included; the close itself has its own, short one.
		expect(runnerSrc.match(/\}, LONGEST\);/g)).toHaveLength(2);
		expect(runnerSrc).toContain("LONGEST = 300_000");
		expect(runnerSrc).toContain("20_000");
		expect(runnerSrc).toContain("3_000");
	});

	test("[CTR-13] public repository hygiene across Integrated Terminal & Self-Test files and spec", () => {
		const files = [
			"docs/features/integrated-terminal-and-selftest.md",
			"src/shared/terminal.ts",
			"src/bun/terminal.ts",
			"src/bun/system.ts",
			"src/view/panels/Terminal.tsx",
			"src/view/selftest.ts",
			"src/view/selftestClose.ts",
			"src/view/selftestCycle.ts",
			"src/view/selftestDocs.ts",
			"scripts/selftest.ts",
			"scripts/selftestConsole.ts",
			"scripts/window-close.ts",
		];
		for (const rel of files) {
			const txt = readSrc(rel);
			expect(txt, rel).not.toMatch(/\bBAL-\d+\b|analytical\s+balance/i);
			expect(txt, rel).not.toMatch(/OPENCODE_SERVER_PASSWORD\s*=\s*["'][A-Za-z0-9]{12,}["']/);
		}
	});
});

// ============================================================================
// Cycle 3 Adversarial QA Ratchets (C3-D1 .. C3-D6, C3-D12)
// ============================================================================
describe("Integrated Terminal & Self-Test — Cycle 3 Adversarial Ratchets", () => {
	test("[REQ-03][REQ-12][CTR-02][ERR-02][ERR-08] C3-D1: terminalCreate, openExternal, and revealInFileManager reject .git, .ssl-studio, symlink targets, relative paths, control chars, and non-strings", async () => {
		const root = makeTempDir("ssl-c3-d1-");
		const wsDir = join(root, "ws");
		const gitDir = join(wsDir, ".git");
		const hooksDir = join(gitDir, "hooks");
		const scratchDir = join(wsDir, ".ssl-studio");
		const dotDotScratchDir = join(wsDir, "..notes", ".ssl-studio");
		const subDir = join(wsDir, "sub");
		mkdirSync(hooksDir, { recursive: true });
		mkdirSync(scratchDir, { recursive: true });
		mkdirSync(dotDotScratchDir, { recursive: true });
		mkdirSync(subDir, { recursive: true });
		const gitHook = join(hooksDir, "pre-commit");
		const scratchFile = join(scratchDir, "settings.json");
		const dotDotScratchFile = join(dotDotScratchDir, "settings.json");
		writeFileSync(gitHook, "#!/bin/sh\necho hi\n");
		writeFileSync(scratchFile, "{}");
		writeFileSync(dotDotScratchFile, "{}");
		const gitLink = join(wsDir, "git-link");
		const scratchLink = join(wsDir, "scratch-link");
		const dotDotScratchLink = join(wsDir, "dotdot-scratch-link");
		let symlinksOk = false;
		try {
			symlinkSync(gitDir, gitLink, "dir");
			symlinkSync(scratchDir, scratchLink, "dir");
			symlinkSync(dotDotScratchDir, dotDotScratchLink, "dir");
			symlinksOk = true;
		} catch {
			// Symlinks may require elevated privileges on some Windows hosts.
		}

		const { host } = makeFakeHost({ restrictPaths: true });
		const be = createBackend(host, wsDir);
		try {
			await be.ready;

			// .git (direct & nested) rejected across all 3 RPCs
			await expect(be.api.terminalCreate({ cwd: gitDir })).rejects.toThrow(/\.git|git/i);
			await expect(be.api.terminalCreate({ cwd: hooksDir })).rejects.toThrow(/\.git|git/i);
			await expect(be.api.openExternal(gitHook)).rejects.toThrow(/\.git|git/i);
			await expect(be.api.revealInFileManager(gitHook)).rejects.toThrow(/\.git|git/i);

			// .ssl-studio (direct, nested, & inside `..notes` directory name — C3-P2-D1) rejected across all 3 RPCs
			await expect(be.api.terminalCreate({ cwd: scratchDir })).rejects.toThrow(/\.ssl-studio|scratch/i);
			await expect(be.api.openExternal(scratchFile)).rejects.toThrow(/\.ssl-studio|scratch/i);
			await expect(be.api.revealInFileManager(scratchFile)).rejects.toThrow(/\.ssl-studio|scratch/i);
			await expect(be.api.terminalCreate({ cwd: dotDotScratchDir })).rejects.toThrow(/\.ssl-studio|scratch/i);
			await expect(be.api.openExternal(dotDotScratchFile)).rejects.toThrow(/\.ssl-studio|scratch/i);
			await expect(be.api.revealInFileManager(dotDotScratchFile)).rejects.toThrow(/\.ssl-studio|scratch/i);

			if (symlinksOk) {
				await expect(be.api.terminalCreate({ cwd: gitLink })).rejects.toThrow(/\.git|git/i);
				await expect(be.api.openExternal(join(gitLink, "hooks", "pre-commit"))).rejects.toThrow(/\.git|git/i);
				await expect(be.api.revealInFileManager(join(gitLink, "hooks", "pre-commit"))).rejects.toThrow(/\.git|git/i);
				await expect(be.api.terminalCreate({ cwd: scratchLink })).rejects.toThrow(/\.ssl-studio|scratch/i);
				await expect(be.api.openExternal(join(scratchLink, "settings.json"))).rejects.toThrow(/\.ssl-studio|scratch/i);
				await expect(be.api.revealInFileManager(join(scratchLink, "settings.json"))).rejects.toThrow(/\.ssl-studio|scratch/i);
				await expect(be.api.terminalCreate({ cwd: dotDotScratchLink })).rejects.toThrow(/\.ssl-studio|scratch/i);
				await expect(be.api.openExternal(join(dotDotScratchLink, "settings.json"))).rejects.toThrow(/\.ssl-studio|scratch/i);
				await expect(be.api.revealInFileManager(join(dotDotScratchLink, "settings.json"))).rejects.toThrow(/\.ssl-studio|scratch/i);
			}

			// Relative paths, NUL/control chars, empty string, and non-string RPC inputs rejected cleanly
			for (const bad of [".", "sub", "README.md", `${subDir}\0evil`, `${subDir}\nevil`, "", 123 as any, null as any]) {
				await expect(be.api.terminalCreate({ cwd: bad })).rejects.toThrow();
				await expect(be.api.openExternal(bad)).rejects.toThrow();
				await expect(be.api.revealInFileManager(bad)).rejects.toThrow();
			}
		} finally {
			be.dispose();
			await Bun.sleep(100);
			safeRmDir(root);
		}
	});

	test("[CTR-02][CTR-13][REQ-02][REQ-16][KNOB-09] C3-D2: sanitizeTerminalEnv & selftestEnv strip mixed-case OPENCODE_* and SSL_STUDIO_* env secrets on Windows & POSIX", () => {
		const raw = {
			PATH: "/usr/bin",
			opencode_server_password: "secret-lower",
			Opencode_Password: "secret-mixed",
			OPENCODE_API_KEY: "sk-test-token-1234567890",
			ssl_studio_selftest: "/tmp/r.json",
			SSL_STUDIO_OPENCODE: "cmd",
			SSL_STUDIO_FOLDER: "/ws",
			Ssl_Studio_Web_Token: "tok-1234",
			USER: "dev",
		};
		for (const platform of ["win32", "linux", "darwin"] as const) {
			const clean = sanitizeTerminalEnv(raw, platform);
			expect(clean.PATH).toBe("/usr/bin");
			expect(clean.USER).toBe("dev");
			for (const key of Object.keys(clean)) {
				expect(key.toUpperCase().startsWith("OPENCODE_"), `${platform} leaked ${key}`).toBe(false);
				expect(key.toUpperCase().startsWith("SSL_STUDIO_"), `${platform} leaked ${key}`).toBe(false);
			}
		}

		const scratch = makeTempDir("ssl-c3-d2-");
		try {
			const env = selftestEnv({
				root: scratch,
				scratch,
				report: join(scratch, "selftest.json"),
				folder: join(scratch, "ws"),
				close: false,
				cycle: false,
				baseEnv: {
					KEEP_VAR: "ok",
					ssl_studio_selftest_close: "1",
					Ssl_Studio_Selftest_Cycle: "1",
					ssl_studio_opencode: "stale",
					fake_mode: "plan",
					OPENCODE_SERVER_PASSWORD: "secret-pw",
					opencode_password: "secret-pw-2",
					OPENCODE_CONFIG_CONTENT: '{"apiKey":"x"}',
					xdg_config_home: "/stale/xdg",
				},
			}) as Record<string, string | undefined>;
			expect(env.KEEP_VAR).toBe("ok");
			expect(env.ssl_studio_selftest_close).toBeUndefined();
			expect(env.Ssl_Studio_Selftest_Cycle).toBeUndefined();
			expect(env.ssl_studio_opencode).toBeUndefined();
			expect(env.fake_mode).toBeUndefined();
			expect(env.OPENCODE_SERVER_PASSWORD).toBeUndefined();
			expect(env.opencode_password).toBeUndefined();
			expect(env.OPENCODE_CONFIG_CONTENT).toBeUndefined();
			expect(env.xdg_config_home).toBeUndefined();
			expect(env.XDG_CONFIG_HOME).toBe(join(scratch, "config"));
		} finally {
			safeRmDir(scratch);
		}
	});

	test("[REQ-07][CTR-06][REQ-03][CTR-04] C3-D3 & C3-D6: isSafeTerminalLink delegates to strict HTTP(S) validation and formatReadOnlyTerminalAdvisory strips C1 VT controls", () => {
		// C3-D3: reject userinfo, control chars, backslash authority confusion, empty host
		expect(isSafeTerminalLink("https://user:pass@evil.com/path")).toBe(false);
		expect(isSafeTerminalLink("https://evil.com\t/path")).toBe(false);
		expect(isSafeTerminalLink("https://evil.com\\@trusted.com")).toBe(false);
		expect(isSafeTerminalLink("https://")).toBe(false);
		expect(isSafeTerminalLink("https://example.com/docs?q=1#top")).toBe(true);

		// C3-D6: strip 8-bit C1 VT controls (CSI \u009b, OSC \u009d, DCS \u0090, ST \u009c)
		const adv = formatReadOnlyTerminalAdvisory("Ref\u009b31mLib\u009d52;c;YQ==\u009c\u0090");
		expect(adv).not.toMatch(/[\u0080-\u009f]/);
		expect(adv).toContain('"Ref31mLib52;c;YQ=="');
	});

	test("[REQ-02][CTR-03][ERR-04][ERR-05] C3-D4: POSIX piped-fallback (forcePipe) creates its own PGID and reaps background child processes on kill/disposeAll", async () => {
		// Pure cross-platform verification of POSIX process-tree discovery & self-PGID guard
		const table = parsePosixProcessTable([
			"    PID    PPID    PGID",
			"      1       0       1",
			"   1000     500    1000", // self (Bun)
			"   2000    1000    2000", // detached shell leader
			"   2001    2000    2000", // direct background child in shell PGID
			"   2002    2000    2002", // job-control child in its own PGID
			"   2003    2002    2002", // grandchild in job-control PGID
			"   3000    1000    1000", // non-detached child sharing self PGID
			"   3001    3000    1000", // grandchild under non-detached child
			"   4001       1    4000", // orphaned child of already-exited detached leader 4000
		].join("\n"));
		expect(table).toHaveLength(9);

		// Detached leader + normal child + job-control child + grandchild
		const detached = collectPosixDescendantTargets(table, 2000, 1000);
		expect(detached.pgids).toEqual([2000, 2002]);
		expect(detached.pids).toEqual([2001, 2002, 2003]);

		// Non-detached child sharing selfPgid (1000): NEVER targets -1000, still collects descendant PIDs
		const sharedGroup = collectPosixDescendantTargets(table, 3000, 1000);
		expect(sharedGroup.pgids).toEqual([]);
		expect(sharedGroup.pids).toEqual([3001]);

		// Exited leader (4000) with surviving process in PGID 4000
		const orphanGroup = collectPosixDescendantTargets(table, 4000, 1000);
		expect(orphanGroup.pgids).toEqual([4000]);
		expect(orphanGroup.pids).toEqual([4001]);

		// Self-protection: rootPid === selfPid or <= 1 returns empty targets
		expect(collectPosixDescendantTargets(table, 1000, 1000)).toEqual({ rootPgid: null, pids: [], pgids: [] });
		expect(collectPosixDescendantTargets(table, 1, 1000)).toEqual({ rootPgid: null, pids: [], pgids: [] });

		const dir = makeTempDir("ssl-c3-d4-");
		let out = "";
		let childPid = 0;
		const manager = new TerminalManager(
			{
				onData: (_id, d) => {
					out += d;
				},
				onExit: () => {},
			},
			// Without python3 a shell on Linux or macOS is piped; on Windows it is in a console always.
			{ forcePipe: !windows, killGraceMs: 250 },
		);
		try {
			const info = manager.create({ cols: 80, rows: 24 }, dir);
			expect(info.pty).toBe(windows);
			manager.write(info.id, windows ? `$p = Start-Process -PassThru -NoNewWindow '${process.execPath}' '-e','setInterval(function(){},1000)'; "CHILD_PID=" + $p.Id\r` : "sleep 30 & echo CHILD_PID=$!\n");
			const found = await waitFor(() => /CHILD_PID=\d+/.test(out), windows ? 20_000 : 5_000, 30);
			expect(found).toBe(true);
			childPid = Number(/CHILD_PID=(\d+)/.exec(out)?.[1] ?? 0);
			expect(childPid).toBeGreaterThan(0);

			manager.kill(info.id);
			const reaped = await waitFor(() => {
				try {
					process.kill(childPid, 0);
					return false;
				} catch (err: any) {
					return err?.code === "ESRCH";
				}
			}, 3_000, 40);
			expect(reaped).toBe(true);
		} finally {
			manager.disposeAll();
			if (childPid > 0) {
				try {
					process.kill(childPid, "SIGKILL");
				} catch {
					// Already gone.
				}
			}
			await Bun.sleep(100);
			safeRmDir(dir);
		}
	}, 20_000);

	test("[KNOB-02][KNOB-04][CTR-01][ERR-06] C3-D5: TerminalManager bounds write payloads, caps PTY bridge buffers, sanitizes/caps title, and guards non-string inputs", () => {
		const dir = makeTempDir("ssl-c3-d5-");
		const manager = new TerminalManager({ onData: () => {}, onExit: () => {} }, { forcePipe: true, killGraceMs: 200 });
		try {
			// Non-string title/profileId must not throw TypeError; control chars/newlines stripped & length capped
			const dirtyTitle = `sh\nFAKE_LOG\r\x1b[31m\u009b2J${"A".repeat(200)}`;
			const t1 = manager.create({ title: dirtyTitle, profileId: 42 as any }, dir);
			expect(t1.title).not.toMatch(/[\x00-\x1f\x7f-\x9f]/);
			expect(t1.title.length).toBeLessThanOrEqual(120);

			const t2 = manager.create({ title: 123 as any }, dir);
			expect(typeof t2.title).toBe("string");
			expect(t2.title.length).toBeGreaterThan(0);

			// Oversized write rejected cleanly by UTF-8 byte length (both ASCII and 3-byte UTF-8, C3-D5 & C3-P2-D2)
			expect(() => manager.write(t1.id, "X".repeat(300 * 1024))).toThrow(/maximum|size|limit/i);
			expect(() => manager.write(t1.id, "中".repeat(100 * 1024))).toThrow(/maximum|size|limit/i);
			// Multi-byte UTF-8 write within the 256 KiB byte cap (240 KiB) succeeds cleanly without dropping/splitting
			expect(() => manager.write(t1.id, `# ${"中".repeat(80 * 1024)}\n`)).not.toThrow();
			// Non-string write/resize/kill ignored safely
			expect(() => manager.write(123 as any, "hi")).not.toThrow();
			expect(() => manager.write(t1.id, 456 as any)).not.toThrow();
			expect(() => manager.resize(123 as any, 80, 24)).not.toThrow();
			expect(() => manager.kill(123 as any)).not.toThrow();

			// PY_PTY_BRIDGE enforces upper bounds on in_buf and master_out
			const termSrc = readSrc("src/bun/terminal.ts");
			expect(termSrc).toContain("MAX_IN_BUF");
			expect(termSrc).toContain("MAX_MASTER_OUT");
		} finally {
			manager.disposeAll();
			safeRmDir(dir);
		}
	});

	test("[CTR-11][CTR-13][REQ-15][REQ-16] C3-D12: PowerShell commands avoid -like/quote injection and web.ts redacts RPC errors incl. auth token", async () => {
		// PowerShell scripts must use env vars + literal comparison, never interpolated single-quoted `-like`
		const selftestSrc = readSrc("scripts/selftest.ts");
		expect(selftestSrc).not.toContain("$_.Path -like '");
		expect(selftestSrc).toContain("SSL_STUDIO_STOP_PREFIX");
		const winCloseSrc = readSrc("scripts/window-close.ts");
		expect(winCloseSrc).not.toContain("$_.MainWindowTitle -eq '");
		expect(winCloseSrc).toContain("SSL_STUDIO_WINDOW_TITLE");

		// Exercise stopLeftoverAppCommand & windowsTitledCommand directly with wildcards and Unicode smart quotes
		const trickyRoot = "C:\\work\\[demo]\\‘quote’\\ssl-studio";
		const stopWin = stopLeftoverAppCommand(trickyRoot, "win32");
		expect(stopWin.cmd.join(" ")).not.toContain("[demo]");
		expect(stopWin.cmd.join(" ")).not.toContain("-like");
		expect(stopWin.cmd.join(" ")).toContain("StartsWith($env:SSL_STUDIO_STOP_PREFIX");
		expect(stopWin.env?.SSL_STUDIO_STOP_PREFIX).toContain("[demo]");
		expect(stopWin.env?.SSL_STUDIO_STOP_PREFIX?.endsWith("\\")).toBe(true);

		const titleWin = windowsTitledCommand("SSL ‘Studio’ $env:PATH", "win32");
		expect(titleWin.cmd.join(" ")).not.toContain("Studio");
		expect(titleWin.cmd.join(" ")).toContain("-eq $env:SSL_STUDIO_WINDOW_TITLE");
		expect(titleWin.env?.SSL_STUDIO_WINDOW_TITLE).toBe("SSL ‘Studio’ $env:PATH");
		// The window's title says the file and the folder first (ADR 0071): it is known by how the title ends.
		expect(titleWin.env?.SSL_STUDIO_WINDOW_ENDING).toBe(" — SSL ‘Studio’ $env:PATH");
		const named = new RegExp(windowsTitledCommand("SSL Studio", "linux").cmd.at(-1)!);
		expect(["SSL Studio", "Regions.ssl — workspace — SSL Studio"].every((title) => named.test(title))).toBe(true);
		expect(["My SSL Studio", "SSL Studio — Mozilla Firefox"].some((title) => named.test(title))).toBe(false);

		// startWebHost RPC error replies must redact both auth token and embedded secrets
		const root = makeTempDir("ssl-c3-d12-web-");
		const distDir = join(root, "dist");
		const wsDir = join(root, "ws");
		mkdirSync(distDir, { recursive: true });
		mkdirSync(wsDir, { recursive: true });
		writeFileSync(join(distDir, "index.html"), "<!doctype html><html><head></head><body></body></html>");
		const secretToken = "web-secret-token-9876543210";
		const host = startWebHost({ port: 0, dist: distDir, folder: wsDir, token: secretToken, quit: () => {} });
		const port = host.server.port!;
		const ws = new WebSocket(`ws://127.0.0.1:${port}/backend?token=${encodeURIComponent(secretToken)}`, {
			headers: { Origin: `http://127.0.0.1:${port}` },
		} as any);
		try {
			await new Promise<void>((res, rej) => {
				ws.addEventListener("open", () => res(), { once: true });
				ws.addEventListener("error", () => rej(new Error("ws open failed")), { once: true });
			});
			const replyPromise = new Promise<any>((res) => {
				ws.addEventListener(
					"message",
					(ev) => res(JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data as any).toString("utf8"))),
					{ once: true },
				);
			});
			// Trigger an RPC error whose message echoes the requested path containing both the web token and a Bearer/API token
			ws.send(
				JSON.stringify({
					id: 1,
					method: "terminalCreate",
					args: [{ cwd: join(root, `outside-${secretToken}-sk-proj-abcdefghijklmnopqrstuvwxyz1234`) }],
				}),
			);
			const reply = await replyPromise;
			expect(typeof reply.error).toBe("string");
			expect(reply.error).not.toContain(secretToken);
			expect(reply.error).not.toContain("sk-proj-abcdefghijklmnopqrstuvwxyz1234");
			expect(reply.error).toContain("[REDACTED]");
		} finally {
			try {
				ws.close();
			} catch {}
			host.stop();
			await Bun.sleep(100);
			safeRmDir(root);
		}
	});
});
