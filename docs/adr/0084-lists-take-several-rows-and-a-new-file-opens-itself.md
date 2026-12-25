# ADR 0084: Lists take several rows, and a new file opens itself

**Status:** Accepted
**Date:** 2026-12-25
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up). Each point follows a precedent of ADR 0032.

Extends [ADR 0032](0032-design-precedents-and-interaction-standards.md).

## Decision

- **Several rows** can be chosen in the Explorer and in Source control, as in VS
  Code: `Shift` takes the rows between, `Ctrl` one more, `Ctrl+A` all, `Escape`
  none. A menu or a button on one of them acts on all.
- **The Explorer follows the file in front.** The setting "Explorer follows
  the open file" turns it off.
- **A file git does not follow yet opens itself** from Source control. There
  is nothing to compare it with.
- **A comparison has "Open file"** where there is a file to edit. It goes to the
  line the cursor is on.
- **Commit with nothing staged asks** whether to stage everything and commit.
- **Find in a document** looks and works like Find in a table: it counts, finds
  while you type, and `Tab` goes on to Replace.
- **A ticket marked done keeps its place** in the list until the pointer has
  left it. The next click would otherwise take another ticket.
- **`Ctrl+Home` and `Ctrl+End` are the document's,** also from inside a table's
  cell.
- **A document made new has the cursor where its text begins,** and one that
  something else changes keeps the cursor with its text.

## Consequences

- Clicking a new file no longer shows it in green. The letter in the list says
  that it is new.
