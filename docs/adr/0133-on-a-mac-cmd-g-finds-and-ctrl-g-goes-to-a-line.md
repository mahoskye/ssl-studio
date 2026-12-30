# ADR 0133: On a Mac Cmd+G finds the next match, and Ctrl+G goes to a line

**Status:** Accepted
**Date:** 2026-12-29
**Decided by:** the agent (delegated by the user's request to resolve the open
findings).

Extends [ADR 0034](0034-in-a-text-editor-sublime-texts-editing-keys-come-first.md) (Sublime Text's editing keys come first).

## Context

- The window's keys are written once for every system, with Ctrl where a Mac
  holds Cmd. So Cmd+G asked for a line on a Mac, and Shift+Cmd+G opened the
  call graph.
- In VS Code, in Sublime Text and in most programs on a Mac, Cmd+G goes to the
  next match and Shift+Cmd+G to the one before. Ctrl+G asks for a line.

## Decision

- On a Mac "Go to line" is Ctrl+G and the call graph Ctrl+Shift+G, with the
  Ctrl key itself. Both are in `MAC_PHYSICAL_CTRL_KEYS`, as Ctrl+Tab is, and
  every menu, tooltip and list shows them by it.
- Cmd+G and Shift+Cmd+G are the text editors': the next match and the one before.
  Outside a text they do nothing.
- Every other letter with Ctrl alone stays the Mac's own cursor key.
- On Windows and Linux nothing changes: Ctrl+G, and F3 for the next match.

## Consequences

- Somebody on a Mac who opened the call graph with Shift+Cmd+G finds the
  key changed. In a text it now goes to the match before.
- A shortcut saved on a Mac as `ctrl+g` or `ctrl+shift+g` now means the Ctrl
  key, as its name says.
