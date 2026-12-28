# ADR 0110: A file that is settled has its view back

**Status:** Accepted
**Date:** 2026-12-27
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up).

Supersedes one sentence of
[ADR 0085](0085-branches-are-made-and-merged-here-and-a-conflict-is-settled-in-the-file.md): "It keeps that
view while it is open."

## Context

- A document that had been shown as its page opened as text while it was in
  conflict, as decided. Settled and committed, it stayed so, though nobody had
  asked for the text. `Tab` in what should have been a table then typed a tab.
- A flow chart in conflict opened as its chart, and a script as blocks, though
  the decision says "whatever its kind is otherwise shown as". Neither can show
  git's marks.

## Decision

- **A file in conflict is shown as text for as long as it has something to
  settle:** documents, tables, flow charts, and scripts shown as blocks.
- **Settled and saved, it has the view back** that its half of the window shows
  such files in, with the cursor and the lines in sight where they were. While
  something of it is unsaved again, or its open text still has marks, it stays
  text: whoever types on after a save would type into a table.
- **A view chosen by hand meanwhile stays,** in the half it was chosen in.
- **A box that is open in the view hands its words over first,** as an unsaved
  change like any other: before the view turns, and before a file that changed
  on the disk is read anew. Where the document does not take them, the view
  stays until the box is shut. Words that have no place any more are given back
  in a notice, to copy.
- **Where git cannot answer for a moment, nothing turns.** A lock file is no
  word on a conflict.

## Consequences

- A second conflict in the same file shows it as text once more.
- The keyboard goes along, to the text and back, if it was in that file, and
  stays where it is if not.
