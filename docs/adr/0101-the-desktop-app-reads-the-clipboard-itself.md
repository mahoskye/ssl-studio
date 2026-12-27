# ADR 0101: The desktop app reads the clipboard itself

**Status:** Accepted
**Date:** 2026-12-26
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up).

Changes a consequence of
[ADR 0023](0023-the-windows-graphics-and-menus-are-its-own.md): Paste from a
menu needed the web view to let the page read the clipboard.

## Context

- On Windows, Edit > Paste opened a box of the system: "This page wants to
  access additional permissions. Do you want to allow this?" It did not say what
  for, and nothing was pasted until it was answered. The same came up for
  whatever else in the page asks for the clipboard: the text box menu, the
  terminal's Paste, a template, the import of a flowchart.
- The key was never asked about. The web view pastes by itself then.
- The app's own process already writes to the clipboard and reads the files on
  it.

## Decision

- **In the desktop app, a page's read of the clipboard is answered by the app's
  process.** `navigator.clipboard.readText` and `read` are replaced as the page
  starts, so that code which is not ours, the code editor's Paste, has it too.
- **What was copied from a page or a document keeps its HTML,** so Paste from a
  menu does what the key does. Each system is asked in its own way, as for files
  (ADR 0021). Where that is not to be had, the text is pasted.
- **In a browser nothing changes:** the browser asks, in its own words, and the
  backend hands the clipboard to no page there.

## Consequences

- The page of the desktop app can read the clipboard without being seen to. It
  can already run a terminal, so this gives it nothing new.
- On Linux the HTML needs `xclip` or `wl-clipboard`. The text does not.
- The self-test of the desktop app asks for the clipboard as a page does, and
  fails when no answer comes within five seconds.
