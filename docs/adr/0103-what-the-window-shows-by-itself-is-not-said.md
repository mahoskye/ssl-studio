# ADR 0103: What the window shows by itself is not said

**Status:** Accepted
**Date:** 2026-12-27
**Decided by:** the agent, in the audit of 2026-12-27, from what the user said
of a strip that kept coming back: visual noise that developers would not
appreciate ([ADR 0102](0102-what-a-folder-lacks-is-offered-where-it-is-looked-for.md)).

Adds to [ADR 0075](0075-notifications-are-vs-codes.md), which the user decided:
how a notice looks and how long it stays is as it was. This is about when there
is one. The precedent is VS Code, and Excel for tables
([ADR 0032](0032-design-precedents-and-interaction-standards.md)).

## Context

- Seven working days in the app showed 436 notices. Of those, 301 said that
  something had been done which the window showed anyway: 156 times that a
  commit was made, 43 times which ticket is the active one, 33 times that a
  ticket is closed out, 31 times that commits were pushed.
- Each stands for ten seconds over the lower right corner: over the Agent
  panel, the last lines of a script, the rows of a table. Copying one cell onto
  six others left two of them on top of each other over the table.
- What does need to be read (a file left out, a push that was refused) looks
  the same, and comes after many that need not be read.
- VS Code says nothing of a commit, a copied line or another branch, and has a
  setting, off, for a notice after a push. Excel and Sheets say nothing of a
  copy, a paste or a fill.

## Decision

- **What was done and shows by itself has no notice.** The files of a commit
  leave the list, the branch in the status bar has another name or count, the
  ticket is in the title bar, pasted cells are there and stay chosen.
- **It is kept in Output, and read aloud.** Somebody who does not see the
  window is told as before (`mention` and `mentionDone` in `state.ts`).
- **A notice is for what the window does not show:**
  - that it was not done, and why;
  - what was left out, skipped or is to be done by hand;
  - what was asked for and brought nothing, such as a fetch without news;
  - where something went that is not in sight, such as an export;
  - what offers a next step, such as `Push tag` or `Undo`.
- **A copy is said where it made something** other than what was chosen: a
  path, a citation, a table as Markdown. A plain copy is not.

## Consequences

- Of the 436 notices of those days 135 would be left.
- Whoever wants to know what git answered to a commit finds it in Output, as in
  VS Code.
- Acts that are rare keep their notice until somebody finds that the window
  shows it. A new one is held to this.
