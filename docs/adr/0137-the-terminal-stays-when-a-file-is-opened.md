# ADR 0137: The terminal stays when a file is opened

**Status:** Accepted
**Date:** 2027-01-01
**Decided by:** the user.

Changes one point of [ADR 0027](0027-folio-bento-shell-and-oklch-themes.md): the bottom
panel's state is remembered for each mode apart, but not with the terminal in it. Follows
[ADR 0032](0032-design-precedents-and-interaction-standards.md): VS Code is the measure
for the window.

## Context

- The panel was open in code and hidden beside documents, tables and plans. So
  `README.md` after a script put a terminal away that somebody was working in.
- Once a command meant for the shell was typed into the document.
- The reason for hiding it holds for Problems and Output: they are of the scripts,
  and take height from a diagram or a page. A terminal is of the project.

## Decision

- With the terminal in the panel, opening a document, a table, a plan or a script
  leaves the panel as the user had it. Open it stays open.
- Put away it stays away, whichever file it was put away beside.
- Problems, Output and the Debug Console are remembered for each mode as before.
- The call graph, a review, the settings and the start page still begin without the
  panel. The terminal is there again with the next file.

## Consequences

- A document has less height beside an open terminal, until the terminal is put away.
- Somebody who wants the terminal beside scripts only closes it by hand.
