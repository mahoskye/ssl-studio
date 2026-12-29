---
name: ssl-studio-testing-and-git
description: Verification commands, source-invariant test contracts, ADR and documentation table checks, and GitHub CLI push workflow for SSL Studio. Use when running tests, adding ADRs, editing core panels, or committing and pushing changes.
---

# SSL Studio Testing, Docs & Git Workflow

## Required Verification Pipeline

SSL Studio targets a **single Bun runtime**: the pinned **Bun 1.4.4** toolchain used by CI and shipped by Electrobun (`~/.hutch/toolchains/bun/1.4.4/linux-x64/bun` on Linux when PATH `bun` is older). Do not run dual-runtime test loops against older Bun versions (e.g. 1.3.3).

While working, `bun scripts/check.ts` is the check: the types, the tests that have to do with the changed files, and the breaks that are new. It takes one to three minutes where the whole takes ten, runs the twelve files of the running app that hold the most, and says how many it leaves to GitHub. GitHub runs everything for the pull request, on three systems, so do not run it here as well for each mend (ADR 0129).

Before a change is merged without GitHub's run, all three:

```bash
node node_modules/typescript/bin/tsc --noEmit -p .
~/.hutch/toolchains/bun/1.4.4/linux-x64/bun scripts/test.ts   # all tests, each file in its own process; parts of file names after it run those alone
node node_modules/vite/bin/vite.js build
```

Ask in a test for what it needs (`test/machine.ts`: links, a folder that takes no new file), not for a system. Leave no test out and let none return early: `scripts/test.ts` counts a test that did not run as failed. Where a system lacks the thing, ask what holds there instead (ADR 0071). Do not call a set clean from plain `bun test`: files share a process there, in an order Bun picks for each machine, and one that replaces a module breaks the next.

On Windows run them in the VM (`tools/windows-vm/README.md`), on macOS with
`tools/macos/check.sh` and a private repository: it sends the working tree to
GitHub, so ask first where that is not settled.

No test goes by the clock: CI's Windows machine is busy, and 11 of 7,136 tests failed there in one run with nothing broken. How long code may take is asked by growth, by steps or by calls (`test/growth.ts`), and how soon a thing is there by the longest time-out of the app that it waited for (`longestWait`), or by order: the answer is there before the app's own time-out, which the test makes small. Do not take a limit in milliseconds out without putting one of these in its place. A test waits for what it needs (`until`), or for the view to have its answers (`allAnswered`, `allDelivered` in `test/late.ts`), never for a number of milliseconds. Only a wait that shows that something does **not** come stays one: say so there, and wait for something that comes after it.

Run a test that you wrote or changed on a slow machine too. The switch is in `test/late.ts` alone: `SSL_STUDIO_LATE=80` makes every answer of a stand-in backend 80 ms late, `SSL_STUDIO_LATE=0,120` makes them late by turns, so that one overtakes another, and `SSL_STUDIO_LATE_PROGRAMS=200` has git, the language server and opencode begin 200 ms late (not on Windows). A test that fails with it and passes without it goes by the clock, or the app has a race: find out which before you mend either. Its first use found some seventy tests of the first kind and one of the second: a pull that was under way when a folder came to the project left its button at "Pulling…".

When `test/breaks.test.ts` says that a break no longer fits, the code it was written for has changed: look at the entry in `test/breaks.ts` again, then run `bun scripts/breaks.ts --changed` (ADR 0061, `ssl-studio-qa`).

What a person does with a component is tested in the running app (`test/running.*.test.ts`, ADR 0119): `inApp({ files }, async (app) => …)` from `test/runningApp.ts` starts it with its own home folder and project, and `app` presses keys, clicks by the words on a thing, reads the screen and the files. Do a piece of work in each test, compare the whole file, wait with `sees`, `saved` and `until` and never for a time, and see the test fail for two faults before you keep it. Do not build another stand-in for the page. A file of them that fails runs once more alone, and the run names it (ADR 0128): when the same one is named twice, find out why.

The harness has a word for most of what a hand does: `chart(plan)`, `goTo(line, column)`, `toEnd()`, `byWord("left")`, `back()`, `cell(row, column)`, `written(words)` for words in an open text, `in(part, words)` where the same words stand twice, `choose(list, item)`, `quickly(…)` for keys that do not wait for each other, `drag(from, to, shown)`, `lists(…)` for Source control, `again()` for the next morning. Use them, for they are right on a Mac too: `SSL_STUDIO_AS_MAC=1` runs a test with its keys. `autocrlf: true` sets git up as on Windows. A new word gets a test in `test/running.harness.test.ts`.

The walks (`test/running.keyboard-*.test.ts`, ADR 0121) press everything that the parts of the window show, by the mouse and by a key, and take about a minute each. While working run the others, `bun scripts/test.ts --no-walks`, and the walk of the part that you change by its name (`bun scripts/test.ts running.keyboard-table`; with `KEYS_LOG=1` before `bun test` it prints every press). Before a change of `src/view/keyboardHome.ts`, or of several parts, is done run `bun scripts/test.ts --walks`. On GitHub they have jobs of their own on each system, in parts (`--walks --part 2/3`). A new part of the window goes into a group in `test/runningKeyboardParts.ts`, with the least number of things that are to be pressed in it, and a new group gets a file of three lines like the others.

When adding UI surfaces or tinted tokens, also write unit tests covering pure logic and WCAG AA contrast across all 27 built-in themes in `src/shared/themes.ts`.

## Source-Invariant Test Map

Several regression tests inspect panel source files directly to guard critical safety invariants. Check these before refactoring handlers or guards:

- **`src/view/panels/History.tsx`**
  - `test/pass3LowsBackendProcesses.test.ts`: Handlers `showSnapshot`, `showCommitVsCurrent`, `showCommitDiff`, `openSnapshotMenu`, and `openCommitMenu` must read `const path = fileOf(snap|commit);` on their first line; `compareTwoRevs` must check `fileOf(a)` and `b.forPath !== path`; never write `const path = activePath();` in `History.tsx`; keep `stillFor` and `rowsFor` exported.
  - `test/r6cGitReviewHistoryDiff.test.ts`: Keep untitled/workspace guard, `if (doc.binary) return notify`, `docVersion` drift checks, `if (!applyText(path, restored))`, and `activePath() !== path || doc.model.isDisposed()`.
- **`src/view/panels/Search.tsx`**
  - `test/pass4MainLowsSearchGit.test.ts`: Keep `backend.historyKeep(at)` check before `replaceInModel(...)` and replace confirmation guards.
- **`src/bun/history.ts`**
  - `test/pass4MainLowsSearchGit.test.ts`, `test/r1bSettingsHistoryHost.test.ts`, `test/bun.test.ts`: Preserve `MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024`, `${time}-${seq}` snapshot IDs, `KEEP_LARGE = 5`, `record()` boolean return, and `keep()` rejection on unwritable base.
- **`src/view/style.css` & `src/view/icons.ts`**
  - `test/r9cCssLayoutA11y.test.ts` and icon/theme tests verify CSS tokens, focus rules, and Codicon integrity.

## Driving the Desktop Window on Linux

- Send keys and clicks to the app in a nested display, not on the desktop someone works at: `Xephyr :77 -no-host-grab`, with `DISPLAY=:77`, its own `XDG_*` folders and `dbus-run-session`, and `kwin_x11` in it as window manager. A start that hangs while it holds the display then stops that window and nothing else ([open findings](../../../docs/qa/FINDINGS.md)).
- Give every such run a time limit. `xdotool windowactivate --sync` waits without one.

## ADRs & Documentation Tables (ADR 0008)

- Record architectural decisions in `docs/adr/NNNN-short-title.md`. Supersede rather than rewriting existing ADRs.
- Every Markdown table in `docs/` is enforced by `src/shared/docTables.ts`:
  - At most **4 columns**.
  - Column heading length **<= 16 characters**.
  - Every cell except the last column **<= 20 characters** (one short fact per cell).
  - Last column cells **<= 100 characters**.

## Git & Public Repository Hygiene

- This repository is **public**. Never commit work STARLIMS code, staff names, deployment hosts, opencode transcripts, or credentials (`AGENTS.md`).
- Never run opencode against paid providers in tests or manually without user approval; tests use `test/fake-opencode.ts`.
- Use the GitHub CLI credential helper for non-interactive GitHub remote actions when SSH keys require a passphrase:

```bash
GIT_TERMINAL_PROMPT=0 git -c credential.helper='!gh auth git-credential' push https://github.com/mahoskye/ssl-studio.git main:main
```
