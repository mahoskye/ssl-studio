# ADR 0104: Where one is in a file goes along with it

**Status:** Accepted
**Date:** 2026-12-27
**Decided by:** the agent, in the audit of 2026-12-27. The precedent is VS Code
([ADR 0032](0032-design-precedents-and-interaction-standards.md)).

## Context

- A new file that is saved the first time, a file that is renamed and one that
  is saved as another get a text of their own in the code editor, since that
  ties a text to one path. The old one was closed, and with it went the cursor,
  what was folded, the place on the page, the keyboard, and all that Undo could
  take back.
- Each view kept its place in its own way: scripts by tab, documents by path,
  tables and charts not at all. A table that was filtered and scrolled was at
  its top again after a look at another tab.
- A list over a document (`Ctrl+P`, the palette) that was closed with `Escape`
  gave the keyboard back, and the document went to its first line.

## Decision

- **A view keeps where one is by tab,** in one shared way
  (`src/view/editor/places.ts`): cursor and page, a table's sorting, filters
  and chosen cells, the part of a chart. It is there as long as the tab is.
- **Under another path the file is as it was.** The place goes along
  (`placesGoAlong`), in each group and for a folder that is renamed. So do
  the steps of Undo and the number of the saved text (`carryUndo.ts`), so that
  Undo back to what was saved leaves nothing to save. A view that is made anew
  has the keyboard if the old one had it. What is kept by a text's version, as
  the breakpoints are, hears of it (`onUndoCarried`).
- **From one kind of view to another go the line and the column:** a new file
  saved as a document, a document renamed to a text. A table tells the line of
  its chosen cell.
- **Two halves that show one file are two places,** also over a restart. With
  one half closed the file is where the other one is.
- **Undo stops at a saved text** before it goes on back, as in VS Code.
- **A document that is only read has the keyboard** like any other view in
  front, so that `Enter` is not meant for the tab one came from. A frame is
  drawn around it only for somebody who comes there with `Tab`.
- **What comes to be at the first path is a new file.** Nothing that was kept
  by that path counts for it.
- **A group that shows a file which another one shows too begins where that one
  is now,** as a split does in VS Code.
- **A file that is closed is given up:** opened again, a script, table or chart
  is at its top. A document is where it was left, as in Obsidian.
- **Giving the keyboard back moves nothing.** What had it gets it with
  `preventScroll`.

## Consequences

- What had been undone and could be done again is lost with another path.
- A step that changed several files at once, such as renaming a procedure, is
  theirs together. After one of them has another path, Undo stops there in it.
- `carryUndo.ts` uses names that Monaco does not publish. Where they are not
  there, Undo begins anew, and nothing else changes.
- A table whose columns are others by then is shown from its top.
- What a table was sorted and filtered by is not kept over a restart, only its
  chosen cell. Of a file whose tab in one half is behind another, a restart
  knows one place.
- A new view keeps its place with `placesByTab` and `whileShown`.
