# ADR 0064: The keyboard stays where the work is

**Status:** Accepted
**Date:** 2026-12-22
**Decided by:** the user asked for tools that do not get in the way of
development (2026-12-22). The rules below are the agents', from an audit in
which an invented project was carried from its tickets to its turnover. The
user went through them on 2026-12-23, kept the terminal's keys, and asked for
a key for the agent.

Adds to [ADR 0034](0034-in-a-text-editor-sublime-texts-editing-keys-come-first.md)
and [ADR 0032](0032-design-precedents-and-interaction-standards.md).

## Context

- The terminal took the keyboard whenever it was drawn: after a reload, and
  on the way back from a document to a script. What was typed went to the
  shell.
- In the terminal, `Ctrl+P` did not reach the application.
- In Live Preview a click under a table, diagram, picture or heading put the
  cursor on another line, up to 130 pixels off in one document: the space
  around a block was a margin, which the editor's measure of it leaves out.
- `Ctrl+Shift+H` is Replace in Files in VS Code and asked the agent here.
- Tooltips and the start page named keys that the text editor keeps for
  itself (`Ctrl+J`, `Ctrl+Shift+D`), so pressing them changed the text.
- `Ctrl+W` with the call graph or a review in front closed the script behind
  it.
- After a click on a file's tab, and after `Ctrl+W` in one half of a split,
  what was typed went nowhere.

## Decision

- **The terminal takes the keyboard when it is asked for:** opened, created
  or clicked. Drawn again, it takes it only if it had it.
- **`Ctrl+P`, `Ctrl+Shift+P`, `F1` and `Ctrl+1` skip the shell,** as they do
  in VS Code. `Ctrl+1` goes back to the code. `Ctrl+S` stays the shell's.
- **Space around a block is inside the box that is measured.** Every block
  widget and line style of Live Preview and Read has padding, not a margin
  that leaves its box. A margin within the box is free.
- **`Ctrl+Shift+H` is Replace in Files.** This moves a default. `Ask the
  agent…` moves to `Ctrl+Alt+I`, which opens the chat in VS Code. A key set in
  Settings still wins.
- **A key is named only where it works.** While a text editor owns a key,
  the application's tooltips and lists leave it out. Settings lists all.
- **`Ctrl+W` closes what is in front.** For a review that is what `Esc` does:
  nothing is written, and it asks first when the proposed side was edited.
- **The editor in front has the keyboard** after a click on its tab and after
  another tab was closed. A panel that has it keeps it. The arrow keys on the
  tab strip stay as they are ([ADR 0010](0010-everything-works-from-the-keyboard.md)).
- **The icons of the Activity Bar stay in place.** A panel that has nothing
  to show is dimmed and says what it needs.

## Consequences

- Whoever used `Ctrl+Shift+H` for the agent gets the search panel, and learns
  `Ctrl+Alt+I` or sets the old key again.
- A new block widget needs its space inside its box; a test measures the
  boxes and fails otherwise.
