# Feature: Integrated Terminal & Self-Test

- **Status:** `Active`
- **Area:** `src/bun/{terminal,system}.ts`, `src/shared/terminal.ts`, `src/view/panels/{Terminal.tsx,terminalBridge.ts}`, `src/view/{selftest*.ts,errors.ts}`, `scripts/{selftest,selftestConsole,window-close}.ts`, terminal/system/selftest wiring in `src/bun/{backend,index,web}.ts`, `src/shared/{protocol,menuBar}.ts`, `src/view/{App,MenuBar,commands,contextMenu,main,state,style.css}.*`
- **Last Verified:** `2026-12-14`
- **Related Docs:** [ARCHITECTURE.md](../ARCHITECTURE.md), [UI-DESIGN.md](../UI-DESIGN.md), [ADR 0001](../adr/0001-electrobun-desktop-shell.md), [ADR 0007](../adr/0007-design-is-held-to-a-standard-that-serves-starlims-work.md), [ADR 0008](../adr/0008-a-table-in-documentation-has-at-most-four-columns.md), [ADR 0009](../adr/0009-nothing-is-lost-or-destroyed-without-a-say.md), [ADR 0010](../adr/0010-everything-works-from-the-keyboard.md), [ADR 0020](../adr/0020-the-shell-does-what-vs-code-does-and-stays-its-own.md), [ADR 0027](../adr/0027-folio-bento-shell-and-oklch-themes.md), [ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md), [ADR 0034](../adr/0034-in-a-text-editor-sublime-texts-editing-keys-come-first.md), [ADR 0042](../adr/0042-closing-keeps-unsaved-work-and-asks-nothing.md), [ADR 0056](../adr/0056-multi-root-workspaces.md), [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md), [Multi-Root Workspaces](multi-root-workspaces.md), [Settings, Themes & Customizations](settings-themes-and-customizations.md), [Health, Problems & Output](health-problems-and-output.md), [Explorer & Workspace Files](explorer-and-workspace-files.md)

---

## 1. Purpose & Scope

**Problem solved:** STARLIMS developers need a VS Code-aligned interactive shell terminal embedded directly inside SSL Studio's bottom dock (with real POSIX PTYs and cross-platform Windows support, multi-root working-directory selection, live 27-theme WCAG AA contrast, shell-first keyboard routing, inline search, and leak-free process teardown), safe OS system integration helpers (Linux freedesktop dark-theme portal detection and shell-free external open/reveal commands across Linux, macOS, and Windows), and a deterministic self-test harness (`selftest`, `selftest --cycle`, `selftest --close`) capable of exercising the live Electrobun desktop window end-to-end without touching user configuration or workspace files.

**In scope:**
- Backend shell discovery and process lifecycle (`src/bun/terminal.ts`): host shell profile detection across Windows/macOS/Linux, POSIX `python3` PTY bridge (`pty`/`termios`/`TIOCSWINSZ`/`SIGWINCH`), non-PTY piped fallback, output coalescing, write/resize/kill, and leak-free disposal.
- Terminal RPC wiring & browser-host session management (`src/bun/backend.ts`, `src/bun/web.ts`, `src/shared/protocol.ts`): `terminalProfiles`, `terminalList`, `terminalCreate`, `terminalWrite`, `terminalResize`, `terminalKill`, `terminalData`/`terminalExit` events, workspace `cwd` confinement, and multi-tab / reload ownership.
- Shared pure terminal contracts (`src/shared/terminal.ts`): `clampTerminalSize()`, `shouldTerminalAllowShellCommand()`, `buildXtermTheme()` (16-color WCAG AA synthesis across all 27 built-in themes), and `shortShellName()`.
- Integrated Terminal panel UI (`src/view/panels/Terminal.tsx`, `src/view/style.css`, bottom dock wiring in `src/view/{App,commands,state}.*`, `src/shared/menuBar.ts`): xterm.js + Fit/Search/WebLinks addons, split `+ ⌄` launcher/profile/multi-root folder menu, tabs rail, inline find bar, copy/paste, context menus, keyboard shortcuts, and live theme/font sync.
- OS system integration (`src/bun/system.ts` and RPC wiring in `src/bun/backend.ts`): Linux `gdbus` freedesktop appearance portal query (`systemPrefersDark`, `portalScheme`), shell-free OS launchers (`openFileCommand`, `openInSystemApp`), and OS file-manager reveal (`explorerSelectArgument`, `revealFileCommand`, `fileUriForDbus`, `revealPathInFileManager`).
- Desktop self-test suite & CLI runners (`src/view/selftest.ts`, `src/view/selftestClose.ts`, `src/view/selftestCycle.ts`, `src/view/selftestDocs.ts`, `scripts/selftest.ts`, `scripts/selftestConsole.ts`, `scripts/window-close.ts`, plus `selftestNote`/`selftestDone` in `src/bun/backend.ts` and `src/view/main.tsx`).

**Non-goals (explicitly out of scope):**
- Owning the global bottom panel dock frame, splitter dragging, menu bar rendering, QuickPick, or app-wide shortcut dispatch outside Terminal's allowlist (cross-linked to [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md)).
- Owning multi-root `.ssl-workspace` persistence, Primary/Read-Only backend folder locking, or desktop multi-window coordination (cross-linked to [Multi-Root Workspaces](multi-root-workspaces.md)).
- Owning Settings storage, theme generation, or `applyTheme()`/`applyFonts()` implementation (cross-linked to [Settings, Themes & Customizations](settings-themes-and-customizations.md)).
- Owning Output channel buffering/UI beyond logging terminal start lines and `state.output` diagnostics in `selftestClose` (cross-linked to [Health, Problems & Output](health-problems-and-output.md)).
- Running paid AI models in automated tests or selftests; `--cycle` uses `test/fake-opencode.ts` exclusively (`AGENTS.md`).

---

## 2. Current Behavior

Observable, testable requirements derived from ADRs `0001`, `0007`, `0008`, `0009`, `0010`, `0020`, `0027`, `0032`, `0034`, `0042`, `0056`, [ARCHITECTURE.md](../ARCHITECTURE.md), [UI-DESIGN.md](../UI-DESIGN.md), existing tests (`test/terminalPanel.test.ts`, `test/system.test.ts`, `test/selftestConsole.test.ts`, `test/r10aScriptsSelftestDemo.test.ts`, `test/close.test.ts`, `test/pass3LowsBackendProcesses.test.ts`, `test/r1aBackendSecurity.test.ts`), and confirmed product decisions (`Q1`–`Q6`, `I1`–`I6`).

| ID | Behavior | Trigger | Expected outcome |
| --- | --- | --- | --- |
| `REQ-01` | Shell profiles | `terminalProfiles` | Detects host shells (Win `pwsh`/`powershell`/Git Bash/`cmd`; POSIX `$SHELL`/bash/zsh/fish/sh). |
| `REQ-02` | PTY & pipe spawn | `terminalCreate` | Runs a ConPTY on Windows (0071), a `python3` PTY on POSIX, a pipe without it; coalesces output. |
| `REQ-03` | Multi-root cwd | `+` / `⌄` menu | Defaults `cwd` to Primary; lists `New Terminal in <folder>` w/ `(Read-Only)` tag & advisory. |
| `REQ-04` | Header & tabs rail | Bottom Terminal | Shows count badge (`>1`), `+ ⌄` split menu, Kill, Clear, More menu, & tabs rail (`>=2`). |
| `REQ-05` | Terminal commands | Palette / menu | `terminal` (focus-return), `terminal-new`, `-clear`, `kill`, `find`. Drawn again: no focus grab (0064). |
| `REQ-06` | Shell-first keys | Focus in xterm | Shell keys, F-keys & `Alt` letters go to the PTY, except the keys of 25 commands (0034, 0064). |
| `REQ-07` | Copy, paste, links | Keys / menu / clk | `Ctrl+C` copies+clears sel; `Ctrl+V`/`Ctrl+Shift+V`/`Cmd+V` native paste; HTTPS Mod+click. |
| `REQ-08` | Inline find bar | `terminal-find` | Searches buffer w/ case, regex, next/prev, clearDecorations, & Settings-respecting `Ctrl+F`. |
| `REQ-09` | Session actions | Tab / stage menu | Supports switch, rename (`ask`), restart preserving `cwd`, kill, & exited Enter-to-restart. |
| `REQ-10` | Live theme & font | Theme/font change | Syncs WCAG AA 16-color xterm theme, `codeFont`, `fontSize`, `uiScale`, & OS scheme live. |
| `REQ-11` | System dark query | Linux `loadInfo` | Queries freedesktop portal `color-scheme` via `gdbus` w/ `1500ms` timeout & `10s` TTL cache. |
| `REQ-12` | OS open & reveal | External / reveal | Validates workspace & file existence; launches OS app/file manager without shell quoting. |
| `REQ-13` | Base selftest | `SELFTEST` env | Exercises LSP, SSL edit/format, keys, plans, graph, & Docs/Health in live window then quits. |
| `REQ-14` | Cycle selftest | `SELFTEST_CYCLE` | Runs plan build/drift/rebuild/tests (`fake-opencode`) + Docs setup/work/writing on copy. |
| `REQ-15` | Close selftest | `SELFTEST_CLOSE` | Verifies ADR 0042 two-start hot-exit via external OS close button on Linux X11 & Windows. |
| `REQ-16` | Selftest isolation | `scripts/selftest` | Redirects XDG dirs to `.selftest/`, clears leaked mode vars, & skips tab/tree/layout writes. |
| `REQ-17` | Console ERR filter | Runner stream | Explains/counts expected WebKit scripted clipboard ERRs; passes real ERRs verbatim. |
| `REQ-18` | A11y & narrow UI | Keys / `720px` | Listbox arrow/Home/End nav, focus rings, Codicons only, narrow wrap/hide, & 27-theme AA. |

**Behavioral details:**
- For `REQ-01` and `REQ-02` (`I1`, `B4`, `B5`, `C2-D1`, `C3-D2`, `C3-D4`, `C3-D5`), `detectShellProfiles()` places the platform's preferred shell first (`isDefault: true`): on Windows `pwsh` (`-NoLogo`), `powershell` (`-NoLogo`), Git Bash (`--login -i`), and `cmd.exe` (`ComSpec`); on POSIX `$SHELL` first (verified as an existing file, with `-i` for `bash`/`zsh`), then `bash`, `zsh`, `fish`, and `/bin/sh`. `TerminalManager` spawns a self-contained `python3 -u -c` PTY bridge on POSIX (handling base64 stdin frames buffered in bounded non-blocking `in_buf` (`1 MiB`) / `master_out` (`512 KiB`) drained via `select`'s write list so >16 KiB pastes while a foreground command is busy never deadlock or OOM, `TIOCSWINSZ` + `SIGWINCH` resize frames, guarded frame decoding, and full process-group `SIGHUP`/`SIGTERM`/`SIGKILL` reaping) and runs a real console on Windows through `Bun.Terminal` (ConPTY, ADR 0071), and falls back to piped stdin/stdout/stderr on hosts without `python3` (spawning POSIX piped shells in a detached session/PGID so `kill()`/`disposeAll()` reaps background children with `process.kill(-pid, ...)`, normalizing `\r\n` and `\r` to single `\n` on input without doubling newlines, and normalizing LF to CRLF on piped output). `TerminalManager.write()` enforces `MAX_WRITE_BYTES = 256 KiB` (UTF-8 bytes, staying strictly inside PTY bridge bounds) and guards non-string RPC arguments; `sanitizeTerminalTitle()` strips C0/DEL/C1 controls and caps titles at `120` chars. Spawned shells receive `TERM=xterm-256color`, `COLORTERM=truecolor`, `TERM_PROGRAM="SSL Studio"`, fallback `LANG=en_US.UTF-8` on POSIX, and case-insensitively strip all `OPENCODE_*`, `SSL_STUDIO_*`, `ELECTROBUN_*` and `HUTCH_*` internal env vars (`C3-D2`).
- For `REQ-03` through `REQ-09` (`Q1`–`Q5`, `I1`–`I3`, `I-1`, `I-2`, `B1`–`B2`, `B5`–`B6`, `B8`–`B9`, `C2-D3`–`C2-D5`, `C3-D1`, `C3-D3`, `C3-D6`–`C3-D11`), opening the Terminal bottom tab mounts xterm.js (`@xterm/xterm` with `FitAddon`, `SearchAddon`, `WebLinksAddon` validated & normalized through `parseSafeTerminalLink()` -> `parseSafeHttpUrl()`, `C3-D3`) and auto-spawns a first shell when none exist and a workspace is open (while `terminal-new` avoids double-spawning when opening a closed panel). A terminal that is drawn again, after a reload or on the way back from a document, takes the keyboard only if it had it (ADR 0064). `terminal` (``Ctrl+` ``) goes to a terminal in sight that has not the keyboard, and hides it only from there. On a full workspace switch while the Terminal panel stays mounted (`I-1` Option A), old shells are disposed and the panel intentionally remains on the `"No open terminals"` empty state until the user explicitly launches a shell (avoiding unsolicited shell rc/profile execution in the new workspace). `TerminalHeaderActions` renders inside `.bottom-tabs` with a joined `+ ⌄` split launcher (listing open terminals, detected shell profiles, and in multi-root workspaces `New Terminal in <folder>` per folder, tagging `(Read-Only)` on read-only and nested read-only folders — `Q1`), Kill (`trash`), Clear (`clear-all`), and More (`ellipsis`) menus, wrapping cleanly at `@container bottom (max-width: 580px)` so narrow `720px` and medium `900px` layouts never clip `DEBUG CONSOLE` (`C3-D9`, `C3-P2-D3`). Spawning a terminal whose `cwd` lies inside a Read-Only workspace folder tags its tab tooltip with `(Read-Only)` and writes a quiet one-line non-blocking ANSI startup advisory (`[Note: "<folder>" is marked Read-Only in SSL Studio; OS shell commands are not restricted.]` with both 7-bit C0/DEL and 8-bit C1 VT controls stripped, `Q1`, `C3-D6`). Under `Q2` (Option C), on Linux/Windows `Ctrl+C` with a selection copies and calls `rt.term.clearSelection()` so a second `Ctrl+C` sends `SIGINT` (`Ctrl+Shift+C` always copies; on macOS `Cmd+C` copies and `Ctrl+C` always sends `SIGINT`), while `Ctrl+V` (Linux/Windows), `Ctrl+Shift+V` (Linux/Windows), and `Cmd+V` (macOS) return `false` from `attachCustomKeyEventHandler` without `ev.preventDefault()` so the browser's native `paste` event feeds xterm's bracketed-paste pipeline cleanly; menu-driven `Paste` reads `navigator.clipboard.readText()` with post-`await` epoch, live-runtime, and `alive` guards (`C3-D10`) and calls `rt.term.paste(text)` and is disabled when `!info.alive`. Under `I-2` Option A (`C2-D3`), `.xterm-helper-textarea` is excluded from `NON_TEXT_BOX` (`MenuBar.tsx`) and `typedInto()` (`contextMenu.ts`); when keyboard focus sits in Terminal (outside real inputs like `.term-find-input`), Menu Bar `Edit → Copy`, `Paste`, `Find`, and `Selection → Select all` route to the focused terminal via `terminalBridge.ts`, while editor-only actions disable with `"Not available in the terminal"`. Under `Q4`, `C2-D4`, `C3-D7`, `C3-D8`, and `C3-D11`, `Ctrl+F` (Linux/Windows) / `Cmd+F` (macOS) opens Terminal Find unless remapped or unbound in `state.settings.keys`, `newTerminalShortcutLabel()` / `findShortcutLabel()` format remapped chords via `displayKeyForPlatform()` (and `keys.ts` / `resolveCommandKey` resist prototype pollution), `terminal-find` requests Find synchronously via `terminalBridge.ts` before `showBottom("terminal", { focus: false })`, auto-spawn/mount effects never steal focus while Find is open, `.term-find-bar` wires `Alt+C` / `Alt+R` (`Option+C` / `Option+R` on macOS) match toggles with platform-aware tooltips, and `isImeComposing` guards xterm, tabs rail, and Find bar/input key handlers against CJK IME composition hijack. Under `Q5`, `C2-D5`, and `C3-D10`, hiding Terminal via `toggleTerminal` returns keyboard focus to `focusEditor()`, exited tabs remain visible with `"Press Enter to restart"` (guarded against concurrent double-Enter restart), `restartTerminal()` checks `terminalWorkspaceEpoch` across `await killTerminal()` and falls back to Primary `cwd` if a secondary folder was removed live, `renameTerminal()` and stage/tab context menus re-verify `terminalWorkspaceEpoch` and live runtime ownership after `await`, `createTerminal()` redacts error messages and suppresses stale error toasts after workspace reset, and `TerminalManager` releases dead `Subprocess` handles once `onExit` fires.
- For `REQ-10` (`I4`, `B7`, `C2-D6`), `readLiveTerminalAppearance()` reads computed CSS tokens (`--panel-bg`, `--fg`, `--strong-fg`, `--muted`, `--accent`, `--selected`, `--error`, `--warning`, `--info`, `--ok`, `--code-font`) and synthesizes a WCAG AA 16-color palette via `buildXtermTheme()` (parsing 3/4/6/8-digit hex colors and enforcing `>= 4.5:1` contrast on `selectionBackground` / `selectionInactiveBackground` against `foreground` so imported VS Code themes remain legible), tracking `themeVersion()`, `state.settings.theme`, `state.settings.themeMaterial`, `state.settings.codeFont`, `state.settings.fontSize`, `state.settings.uiScale`, and OS `prefers-color-scheme` changes (cancelling pending rAFs on cleanup and evaluating `isMacPlatform()` dynamically in `Terminal.tsx` and `commands.ts`).
- For `REQ-11` and `REQ-12` (`Q6`, `I5`, `B10`, `C3-D1`), `src/bun/system.ts` exposes `systemPrefersDark()` (Linux freedesktop `org.freedesktop.portal.Settings.Read` via `gdbus` with `1500ms` timeout, `250ms` SIGKILL escalation, `10s` TTL cache, and in-flight request deduplication), `portalScheme()`, `openFileCommand()` / `openInSystemApp()` (`open` on macOS, `rundll32.exe url.dll,FileProtocolHandler` on Windows, `xdg-open` on Linux), and `explorerSelectArgument()` / `revealFileCommand()` / `fileUriForDbus()` / `revealPathInFileManager()` (preserving trailing backslash on drive roots like `C:\`, stripping control characters, and validating fail-closed workspace confinement via `assertSafeWorkspaceHostPath` — rejecting `.git`, `.ssl-studio`, symlinks thereto, relative paths, control chars, non-strings, and missing paths — in `backend.ts` before spawning).
- For `REQ-13` through `REQ-17` (`Q6`, `I6`, `B11`, `C3-D2`, `C3-D12`), `src/view/main.tsx` launches `selftestClose()` when `state.info?.selftestClose` is set or `selftest()` when `state.info?.selftest` is set (after `restoreTabs()`). `selftest.ts` wraps all phases in `try/catch` (redacting caught errors via `redactSecrets()`) so `selftestDone(report)` always executes and wraps `editorKeysCheck` in `try/finally` to restore `editorKeys`. `main.tsx`, `selftestClose.ts`, and `web.ts` redact secrets (including the web-host auth token) before surfacing errors. `backend.ts` writes `selftestNote` / `selftestDone` atomically via `renameReplacing` and guards/clears the `300ms` quit timer on `dispose()`. `scripts/selftest.ts` drives the desktop app with `.selftest/{config,data,state,cache}` XDG isolation (`wipeSelftestScratch`, `selftestEnv` case-insensitively stripping stale `SSL_STUDIO_*`, `OPENCODE_*`, `FAKE_MODE`, and `XDG_*` vars), pipes stdout/stderr through `consoleNotes()`/`passOn()` (`scripts/selftestConsole.ts`), invokes external close via hardened `scripts/window-close.ts` on `--close` (passing Windows PowerShell title/prefix matchers via env vars instead of single-quoted `-like`/`-eq` interpolation, ADR 0009 & ADR 0042), and stops leftover build processes on timeout.

---

## 3. Contracts, Settings & Knobs

Feature-owned knobs (`KNOB-*`) and contracts (`CTR-*`). Cross-cutting shell layout, multi-root workspace locking, Settings storage, and Output channels live in linked sibling specs.

| ID | Knob / Contract | Values / Default | Rules & bounds |
| --- | --- | --- | --- |
| `KNOB-01` | `MAX_TERMINALS` | `12` (hard cap) | Max active sessions per backend; `terminalCreate` rejects once 12 are alive (`I1`). |
| `KNOB-02` | Buffer/flush caps | `6ms`/`16K`/`256K` | `FLUSH=6ms/16K`, `MAX_WRITE=256K`, bridge `1M/512K`, `scrollback=5000`, pre-open `512` (`C3-D5`). |
| `KNOB-03` | `clampTerminalSize` | `80x24` default | Clamps integer `cols` to `[20, 400]` & `rows` to `[4, 150]`; handles `NaN`/`Infinity` (`I1`). |
| `KNOB-04` | Spawn options | `profile`/`cwd` | Optional `profileId` (falls back to default), trimmed `title`, & workspace `cwd` (`Q1`/`Q3`). |
| `KNOB-05` | `tabsRailOverride` | `null` (auto) | `null` auto-shows rail at `>=2` terminals; `true`/`false` overrides (`<=480px` hides) (`I2`). |
| `KNOB-06` | Find toggles | `false` / `false` | `findCaseSensitive` & `findRegex` default off; `aria-pressed` synced; clear clears highlights. |
| `KNOB-07` | Terminal shortcuts | ``Ctrl+` `` / Shift | `terminal` & `terminal-new` in `KEYS` (User overridable); `terminal-find` overrideable (`Q4`). |
| `KNOB-08` | System timeouts | `1500ms`/`1200ms` | Linux `gdbus` portal (`1500ms`, `10s` cache) & `FileManager1` (`1200ms`) + `250ms` kill (`Q6`). |
| `KNOB-09` | Selftest env vars | `SSL_STUDIO_*` | `SELFTEST` (report path), `SELFTEST_CYCLE`, `SELFTEST_CLOSE`, `FOLDER`, `OPENCODE` (`I6`). |
| `KNOB-10` | Runner CLI/limits | `--cycle`/`--close` | `180s` base, `300s` cycle, `120s` close run, `20s` close wait, `3s` stream settle (`I6`). |
| `CTR-01` | Terminal RPC API | 6 calls + 2 push | `terminalProfiles/List/Create/Write/Resize/Kill` & `terminalData`/`terminalExit` events. |
| `CTR-02` | CWD & env guard | Confined + clean | Blocks `.git`/`.ssl-studio`/rel/ctrl `cwd`; strips `OPENCODE_*` & `SSL_STUDIO_*` (`C3-D1`/`D2`). |
| `CTR-03` | Process teardown | Leak-free reap | Reaps PTY & POSIX piped PGID / Win tree on kill, WS switch, tab close, & dispose (`C3-D4`). |
| `CTR-04` | `shared/terminal` | Pure shared API | Zero DOM/Node: clamp, allowlist, xterm theme, title/advisory C1 strip, & link parse (`C3-D6`). |
| `CTR-05` | 27-theme AA UI | `>=4.5:1`/`>=3.0:1` | Xterm palette + terminal CSS pass WCAG AA on 27 themes (incl. Split Warm) & 8-hex (`B7`/`B8`). |
| `CTR-06` | Links & paste | HTTPS + bracketed | `WebLinksAddon` validates via `parseSafeHttpUrl` w/ `noopener,noreferrer`; paste guarded (`C3-D3`). |
| `CTR-07` | `system.ts` argv | Zero shell exec | Safe argv arrays for `open`/`rundll32`/`xdg-open`, `explorer /select`, & `fileUriForDbus` (`B10`). |
| `CTR-08` | `portalScheme` | Pure parser | `uint32 1 -> true`, `uint32 2 -> false`, `0`/error/empty -> `undefined`; non-Linux `undefined`. |
| `CTR-09` | Selftest RPC/quit | `selftestNote/Done` | No-op if `SSL_STUDIO_SELFTEST` unset; writes atomically, allows close, & quits after `300ms`. |
| `CTR-10` | `selftestConsole` | Stream classifier | `readErrBlock`, `consoleNotes`, `passOn` handle chunk/CRLF splits; suppress scripted clip ERRs. |
| `CTR-11` | `window-close` FFI | X11 & Win only | `closeUnsupported`, `windowsTitled` (escaped regex), & validated `requestClose`. |
| `CTR-12` | Source invariants | Test contracts | Keeps `terminalPanel`, `system`, `selftestConsole`, `r10a`, `close`, `pass3Lows`, `r1a`, `shell`. |
| `CTR-13` | Public hygiene | `AGENTS.md` | Zero private STARLIMS code, staff names, deploy hosts, credentials, or legacy `BAL` text. |

**Cross-cutting links:**
- Bottom panel dock frame, `@container bottom` responsive breakpoints, menu bar (`View → Terminal`), and key dispatch pipeline: [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md)
- Multi-root folder ownership, Primary cwd default, Read-Only folder locks, and `Close Workspace` disposal (ADR 0056): [Multi-Root Workspaces](multi-root-workspaces.md)
- `theme`, `themeMaterial`, `codeFont`, `fontSize`, `uiScale`, `keys`, and `themeVersion()` reactive updates: [Settings, Themes & Customizations](settings-themes-and-customizations.md)
- Structured Output `studio` channel logging and legacy `state.output` ring buffer read by `selftestClose`: [Health, Problems & Output](health-problems-and-output.md)
- Explorer `openExternal` / `revealInFileManager` user triggers and `selftest` tree persistence guards: [Explorer & Workspace Files](explorer-and-workspace-files.md)

---

## 4. States & Failure Modes

Lifecycle states (`STATE-*`) and validation, race, teardown, and error-recovery failure modes (`ERR-*`).

| ID | State / Trigger | Expected | Recovery |
| --- | --- | --- | --- |
| `STATE-01` | Empty / 1st open | Auto-spawn 1 shell | Mount auto-spawns 1st terminal when WS open; `terminal-new` never double-spawns (`B6`). |
| `STATE-02` | Multi-terminal | Tabs rail + switch | 2+ shells show tabs rail (`>480px`) & tab count (`>1`); switching mounts & re-fits PTY. |
| `STATE-03` | Process exited | Badge + restart | Marks `alive: false` + exit badge, disables Paste, prints hint; Enter/Refresh restarts (`Q5`). |
| `STATE-04` | Workspace switch | Clean empty state | Full reset disposes backend & UI (no auto-spawn, `I-1`); live edits keep shells (`B2`, `C2-D5`). |
| `STATE-05` | Browser tab close | Strict tab scope | Per-tab ownership scopes list/write/resize/kill/events & reaps on reload/close (`Q3`, `C2-D2`). |
| `STATE-06` | Theme/font change | Instant resync | Theme, material, custom theme, `codeFont`, `fontSize`, `uiScale`, or OS scheme re-fits xterm (`B7`). |
| `STATE-07` | Selftest run | Isolated & clean | Runs on fixture (or copy for `--cycle`) w/ `.selftest/` XDG dirs; writes JSON & quits (`B11`). |
| `STATE-08` | Close selftest 2x | Hot-exit verified | Start 1 edits + external close (no dialog); start 2 restores drafts/mode, saves, & closes. |
| `ERR-01` | Max 12 reached | Clear rejection | `terminalCreate` throws cap message; UI shows error toast & preserves active terminals. |
| `ERR-02` | Invalid `cwd` | Safe rejection | Blocks outside, `.git`/`.ssl-studio`, rel, ctrl, missing, file, or no-WS `cwd` (`C3-D1`). |
| `ERR-03` | Early data / exit | Zero lost output | `terminalData` / immediate `terminalExit` before `terminalCreate` resolves buffer & replay (`B1`). |
| `ERR-04` | Stubborn process | PGID / tree kill | Unresponsive shell group killed via `SIGKILL` to PGID / Win tree; bad bridge JSON caught (`B4`). |
| `ERR-05` | Piped fallback | Clean Win/no-py | Windows or no-`python3` fallback normalizes `\r\n` without double newlines (`\n\n`) (`B4`). |
| `ERR-06` | Output flood | Coalesced & safe | Burst output coalesces cleanly without unhandled `onData` error or hanging teardown (`B4`). |
| `ERR-07` | Clip / Find fail | Graceful degrade | Denied clipboard read never traps native paste; invalid Find regex catches cleanly (`B9`, `Q2`). |
| `ERR-08` | Bad path / D-Bus | Fallback / error | Missing path rejected on open/reveal; Linux `gdbus` timeout/fail falls back cleanly (`B10`). |
| `ERR-09` | Selftest failure | Report + restore | Step errors caught into `selftestDone({ ok: false })`; `editorKeysCheck` restores settings (`B11`). |
| `ERR-10` | Unsupported OS | Exit code `2` | `selftest --close` on macOS, no `DISPLAY`, or no `xdotool` exits `2` w/ `closeUnsupported()`. |

---

## 5. Design Deltas

Append-only chronological log of changes from the initial brownfield specification.

| Date | Change | Replaced | Why |
| --- | --- | --- | --- |
| `2026-12-05` | Initial brownfield | — | Drafted from ADRs `0001`–`0056`, docs, existing tests, & Phase 1 audit (`B1`–`B11`, `Q1`–`Q6`). |
| `2026-12-05` | Confirmed Q1-Q6 | Draft & B1-B11 | Locked RO advisory, Q2-C Ctrl+V paste, web tab scope, Find key, focus-return, dark cache. |
| `2026-12-05` | Phase 2 + B12 | B1-B12 & tests | Fixed B1-B11 + Solid 2.0.3 `createEffect` cleanup leaks (`B12`); added 59-ID assurance suites. |
| `2026-12-05` | QA Pass 1 fixes | D1-D3, P3a-P3c | Fixed Find Solid batch lag, listbox focus hijack, runtime pairwise/paste tests, & polish. |
| `2026-12-05` | QA Pass 2 fix | N1 row keydown | Ignored child-button bubbled keys in `.term-tab-row` so inline Kill/Restart work via Tab+Enter. |
| `2026-12-05` | QA Pass 3 PASS | Draft -> Active | Promoted to Active after 3-pass fresh `qa-evaluator` + live 4-pt Chromium sign-off (59/59). |
| `2026-12-06` | Cycle 2 C2-D1..D6 | PTY/WS/Menu/Find | Fixed PTY deadlock, WS tab auth, MenuBar Edit (I-2), Find focus, restart/epoch, & I-1 empty state. |
| `2026-12-14` | Cycle 3 C3-D1..P2 | Sec/PGID/IME/UI | Fixed 15 defects (`C3-D1`–`D12`, `C3-P2-D1`–`D3`): confinement, UTF-8 cap, IME, 580px wrap, redact. |
| `2026-12-22` | Focus on request | Focus on mount | Drawn again it keeps focus only if it had it; `Ctrl+P` skips the shell (ADR 0064). |
| `2026-12-23` | `Ctrl+1` in shell | Went to the shell | One key goes back to the code from the terminal too (ADR 0064). |
| `2026-12-23` | Self-test steps | Two were out of date | A task is ticked by a click; the new file is made SQL, since it is SSL already. |
| `2026-12-23` | Console on Windows | Pipe on Windows | ConPTY through Bun's terminal: Tab, arrows, colours, Ctrl+C, resize (0071). |
| `2026-12-23` | Open in terminal | — | The Explorer starts a shell in a row's folder; the self-test checks Windows' keys (0071). |
| `2026-12-25` | `Ctrl+S` in shell | Held its output | It saves the open file. On Linux the shell showed nothing more until `Ctrl+Q`. |
| `2026-12-25` | Keyboard | Kept while hidden | A terminal that comes back takes the keyboard only when it was asked for, or had it last. |
| `2026-12-25` | Panels' own keys | Went to the shell | Search, Explorer, Docs and the other panels open from the terminal by their keys. |

---
| `2026-12-27` | App keys in a shell | Eight did nothing | The active ticket, settings, the right panel, save all and four more open from the terminal. |
| `2026-12-28` | Last one killed | Empty panel stayed | The panel goes, the editor has the keyboard, and the key starts a new one (`REQ-04`). |

## 6. Verification & Traceability

Default-FAIL traceability matrix. All 59 IDs are verified `PASS` by deterministic Bun `1.4.4` assurance suites (`test/terminalSelftestAssurance.test.ts` and `test/terminalSelftestViewAssurance.test.ts`), existing contract suites, and Cycle 3 adversarial fresh `qa-evaluator` (3 passes) + live Chromium verification (`2026-12-14`).

| ID | Status | Layer | Proof / note |
| --- | --- | --- | --- |
| `REQ-01` | `PASS` | `unit` | `test/terminalSelftestAssurance.test.ts`, `test/terminalPanel.test.ts` |
| `REQ-02` | `PASS` | `unit, contract` | `test/terminalSelftestAssurance.test.ts`, `test/terminalPanel.test.ts` |
| `REQ-03` | `PASS` | `unit, live-ui` | `test/terminalSelftestAssurance.test.ts`, `test/terminalSelftestViewAssurance.test.ts` |
| `REQ-04` | `PASS` | `unit, live-ui` | `test/terminalSelftestViewAssurance.test.ts`, `test/terminalPanel.test.ts` |
| `REQ-05` | `PASS` | `unit, live-ui` | `test/terminalSelftestViewAssurance.test.ts`, `test/terminalPanel.test.ts` |
| `REQ-06` | `PASS` | `unit, live-ui` | `test/terminalSelftestAssurance.test.ts`, `test/terminalSelftestViewAssurance.test.ts` |
| `REQ-07` | `PASS` | `unit, live-ui` | `test/terminalSelftestAssurance.test.ts`, `test/terminalSelftestViewAssurance.test.ts` |
| `REQ-08` | `PASS` | `unit, live-ui` | `test/terminalSelftestAssurance.test.ts`, `test/terminalSelftestViewAssurance.test.ts` |
| `REQ-09` | `PASS` | `unit, live-ui` | `test/terminalSelftestViewAssurance.test.ts` (rename, cwd restart, Enter restart) |
| `REQ-10` | `PASS` | `unit, live-ui` | `test/terminalSelftestAssurance.test.ts`, `test/terminalSelftestViewAssurance.test.ts` |
| `REQ-11` | `PASS` | `unit` | `test/terminalSelftestAssurance.test.ts`, `test/system.test.ts` |
| `REQ-12` | `PASS` | `unit, contract` | `test/terminalSelftestAssurance.test.ts`, `test/r1aBackendSecurity.test.ts` |
| `REQ-13` | `PASS` | `unit, contract` | `test/terminalSelftestViewAssurance.test.ts` (`selftest.ts` error & key guards) |
| `REQ-14` | `PASS` | `unit, contract` | `test/terminalSelftestViewAssurance.test.ts`, `test/r10aScriptsSelftestDemo.test.ts` |
| `REQ-15` | `PASS` | `unit, contract` | `test/terminalSelftestAssurance.test.ts`, `test/close.test.ts` |
| `REQ-16` | `PASS` | `unit, contract` | `test/terminalSelftestAssurance.test.ts`, `test/r10aScriptsSelftestDemo.test.ts` |
| `REQ-17` | `PASS` | `unit` | `test/terminalSelftestAssurance.test.ts`, `test/selftestConsole.test.ts` |
| `REQ-18` | `PASS` | `unit, live-ui` | `test/terminalSelftestViewAssurance.test.ts` (27-theme AA, listbox/btn nav, narrow CSS) |
| `KNOB-01` | `PASS` | `unit` | `test/terminalSelftestAssurance.test.ts` (`MAX_TERMINALS=12` cap & recovery) |
| `KNOB-02` | `PASS` | `unit` | `test/terminalSelftestAssurance.test.ts`, `test/terminalSelftestViewAssurance.test.ts` |
| `KNOB-03` | `PASS` | `pairwise` | `test/terminalSelftestAssurance.test.ts` (36-row pairwise clamp matrix) |
| `KNOB-04` | `PASS` | `pairwise` | `test/terminalSelftestAssurance.test.ts` (10-row pairwise spawn/RO matrix) |
| `KNOB-05` | `PASS` | `pairwise, live-ui` | `test/terminalSelftestViewAssurance.test.ts` (12-row pairwise UI/rail matrix) |
| `KNOB-06` | `PASS` | `pairwise, live-ui` | `test/terminalSelftestViewAssurance.test.ts` (Find case/regex/query toggles) |
| `KNOB-07` | `PASS` | `unit, live-ui` | `test/terminalSelftestAssurance.test.ts`, `test/terminalSelftestViewAssurance.test.ts` |
| `KNOB-08` | `PASS` | `unit` | `test/terminalSelftestAssurance.test.ts` (`systemPrefersDark` timeout/TTL/dedup) |
| `KNOB-09` | `PASS` | `pairwise` | `test/terminalSelftestAssurance.test.ts` (8-row pairwise `selftestEnv` matrix) |
| `KNOB-10` | `PASS` | `unit` | `test/terminalSelftestAssurance.test.ts`, `test/r10aScriptsSelftestDemo.test.ts` |
| `CTR-01` | `PASS` | `contract` | `test/terminalSelftestAssurance.test.ts`, `test/terminalSelftestViewAssurance.test.ts` |
| `CTR-02` | `PASS` | `contract` | `test/terminalSelftestAssurance.test.ts` (cwd confinement & env sanitization) |
| `CTR-03` | `PASS` | `contract` | `test/terminalSelftestAssurance.test.ts` (POSIX PGID reap, Win tree, web close) |
| `CTR-04` | `PASS` | `contract` | `test/terminalSelftestAssurance.test.ts`, `test/terminalPanel.test.ts` |
| `CTR-05` | `PASS` | `contract, live-ui` | `test/terminalSelftestAssurance.test.ts`, `test/terminalSelftestViewAssurance.test.ts` |
| `CTR-06` | `PASS` | `contract` | `test/terminalSelftestAssurance.test.ts`, `test/terminalSelftestViewAssurance.test.ts` |
| `CTR-07` | `PASS` | `contract` | `test/terminalSelftestAssurance.test.ts`, `test/pass3LowsBackendProcesses.test.ts` |
| `CTR-08` | `PASS` | `contract` | `test/terminalSelftestAssurance.test.ts`, `test/system.test.ts` |
| `CTR-09` | `PASS` | `contract` | `test/terminalSelftestAssurance.test.ts`, `test/close.test.ts` |
| `CTR-10` | `PASS` | `contract` | `test/terminalSelftestAssurance.test.ts`, `test/selftestConsole.test.ts` |
| `CTR-11` | `PASS` | `contract` | `test/terminalSelftestAssurance.test.ts` (`window-close` regex & ID validation) |
| `CTR-12` | `PASS` | `contract` | `test/terminalSelftestViewAssurance.test.ts` (source invariants across suites) |
| `CTR-13` | `PASS` | `contract` | `test/terminalSelftestAssurance.test.ts` (public hygiene scan) |
| `STATE-01` | `PASS` | `state-machine` | `test/terminalSelftestViewAssurance.test.ts` (mount auto-spawn vs `terminal-new`) |
| `STATE-02` | `PASS` | `state-machine` | `test/terminalSelftestViewAssurance.test.ts`, `test/terminalSelftestAssurance.test.ts` |
| `STATE-03` | `PASS` | `state-machine` | `test/terminalSelftestViewAssurance.test.ts` (exit badge, disabled Paste, restart) |
| `STATE-04` | `PASS` | `state-machine` | `test/terminalSelftestViewAssurance.test.ts`, `test/terminalSelftestAssurance.test.ts` |
| `STATE-05` | `PASS` | `state-machine` | `test/terminalSelftestAssurance.test.ts` (2-tab `startWebHost` ownership & close) |
| `STATE-06` | `PASS` | `state-machine` | `test/terminalSelftestViewAssurance.test.ts` (theme/font/scale/OS sync) |
| `STATE-07` | `PASS` | `state-machine` | `test/terminalSelftestAssurance.test.ts`, `test/terminalSelftestViewAssurance.test.ts` |
| `STATE-08` | `PASS` | `state-machine` | `test/terminalSelftestViewAssurance.test.ts`, `test/close.test.ts` |
| `ERR-01` | `PASS` | `unit` | `test/terminalSelftestAssurance.test.ts` (`MAX_TERMINALS=12` cap & recovery) |
| `ERR-02` | `PASS` | `unit` | `test/terminalSelftestAssurance.test.ts` (file/missing/outside/no-WS `cwd`) |
| `ERR-03` | `PASS` | `state-machine` | `test/terminalSelftestViewAssurance.test.ts` (pre-resolve data & early exit) |
| `ERR-04` | `PASS` | `unit` | `test/terminalSelftestAssurance.test.ts` (stubborn PGID reap & bad bridge JSON) |
| `ERR-05` | `PASS` | `unit` | `test/terminalSelftestAssurance.test.ts` (piped fallback CRLF normalization) |
| `ERR-06` | `PASS` | `unit` | `test/terminalSelftestAssurance.test.ts` (burst coalescing & throwing `onData`) |
| `ERR-07` | `PASS` | `unit` | `test/terminalSelftestViewAssurance.test.ts` (clipboard denial & invalid regex) |
| `ERR-08` | `PASS` | `unit` | `test/terminalSelftestAssurance.test.ts` (missing open/reveal & `gdbus` fallback) |
| `ERR-09` | `PASS` | `unit` | `test/terminalSelftestViewAssurance.test.ts` (`selftest.ts` catch-all & finally) |
| `ERR-10` | `PASS` | `unit` | `test/terminalSelftestAssurance.test.ts` (`closeUnsupported` OS/X11 gates) |

---

## 7. Open Questions & Ambiguities

- None. Confirmed Cycle 1 `Q1`–`Q6` & `I1`–`I6` and Cycle 2 `I-1` (Option A — keep `"No open terminals"` empty state after full workspace switch while mounted) & `I-2` (Option A — exclude `.xterm-helper-textarea` from `NON_TEXT_BOX`/`typedInto()` and route Menu Bar `Edit → Copy`/`Paste`/`Find` + `Selection → Select all` to the focused terminal via `terminalBridge.ts`); ratcheted `C2-D1`–`C2-D6` (`2026-12-06`) and `C3-D1`–`C3-D12` + `C3-P2-D1`–`C3-P2-D3` (`2026-12-14`).
