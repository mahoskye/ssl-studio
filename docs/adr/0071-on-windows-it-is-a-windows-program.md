# ADR 0071: On Windows it is a Windows program

**Status:** Accepted
**Date:** 2026-12-23
**Decided by:** the user asked for a round of checks from the place of a
developer on Windows, which will be the common machine to develop on. The
rules are the agent's; the user went through them on 2026-12-23. That the
terminal's key is the same everywhere is the user's.

Supersedes one point of ADR 0034: that ``Ctrl+` `` writes inline code in a
Markdown document. Adds to [ADR 0009](0009-nothing-is-lost-or-destroyed-without-a-say.md),
[ADR 0032](0032-design-precedents-and-interaction-standards.md) and
[ADR 0034](0034-in-a-text-editor-sublime-texts-editing-keys-come-first.md).

## Context

The app was made and checked on Linux, with its tests run on Windows. A day's
work in the real window there found what no test had:

- After `Alt+Tab`, and at the start, what was typed went nowhere until the
  page was clicked. `Alt` alone stopped the window until the next key, which
  was lost. `F5` loaded the whole app again, `F12` opened developer tools.
- The terminal was a pipe and not a console: no `Tab`, no arrow up, no
  colours, and `Ctrl+C` did not stop a program.
- A save of a file Excel had open ended in "EPERM: operation not permitted"
  and the path of a temporary file.
- A file whose whole path is longer than 260 characters was missing from the
  list of changes, with nothing said, and so from the commit.
- It spoke of the trash and the file manager.

## Decision

### Keys and the window

- **The page has the keyboard whenever the window does.** On Linux too, where
  the window opened without it.
- **Keys that are the browser's do nothing of their own** in the desktop app,
  zoom with `Ctrl` and the wheel included. The size of the text is a setting.
- **`Alt` alone goes to the menu bar and back,** as in VS Code on Windows, and
  a letter then opens that menu.
- **``Ctrl+` `` opens the terminal everywhere,** in a Markdown document too.
  Inline code is in the bar over a selection and in the menu, and has no key
  until one is given in Settings.
- **`Alt+Shift+F` formats and `Ctrl+F4` closes a tab,** beside the keys these
  have already.
- **The window opens where it was left,** full screen if it was, and not on a
  screen that is no longer there. Its title says the file, the folder and the
  app, and it has the app's icon.
- **It draws its frame at once,** in the colours last used, while the app is
  still being read.

### Files, Git and the terminal

- **The terminal is a real console** (ConPTY, through Bun's own terminal).
  Linux and macOS keep the helper they have.
- **"Open in terminal"** stands beside "Reveal in File Explorer" in the
  Explorer, and Open editors has a right-click menu.
- **A file another program holds is named with the reason:** another program
  has it open; close it there, then try again. The file stays as it was, and
  the text stays in the editor.
- **A save keeps who may open the file.** Windows keeps that with the file,
  and a save by renaming a new file into its place took it away. Windows' own
  replacement is used, which keeps it. (Linux and macOS keep the mode.)
- **Git is told that paths can be long.**
- **"Open folder" starts beside the last project.**
- **The system's own words:** Recycle Bin, File Explorer, `C:\` with a capital.

### Tests

- **A test asks for what it needs, not for a system** (`test/machine.ts`):
  links, or a folder that takes no new file. A link to a folder is made as a
  junction, which every Windows user may make.
- **No test is left out,** on any system. A test that asks for what one system
  has asks on the others what holds there instead, and `scripts/test.ts`
  counts a test that did not run as failed. Two losses had been behind tests
  that were left out on Windows: the one above, and a starter pack that was
  half installed where a folder takes no new file.
- **Git is tested as its Windows installer sets it up,** with
  `core.autocrlf` on: CRLF in the folder, LF in the repository.

## Consequences

- The rules for keys, the window and Git are tested on every system, and the
  keys in the real window by the self-test on Windows.
- An administrator may pass over what a folder denies, also over SSH. The
  tests give that up for themselves, so one run covers all of them. The tests
  that link files need developer mode or an administrator, and fail without.
- The whole set takes minutes on Windows with four cores, however it is
  divided. Most of it is starting git (60 ms there, 1 ms on Linux)
  and Defender reading every file that is written.
- Starting the app twice opened two windows on one folder, which could lose
  unsaved text. [ADR 0072](0072-a-folder-is-open-in-one-window-at-a-time.md)
  settles that.
- A repository with a path over 260 characters can be committed here, and
  needs `core.longpaths` for `git` on the command line.
