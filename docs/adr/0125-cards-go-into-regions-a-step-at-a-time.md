# ADR 0125: Cards go into regions and out of them a step at a time

**Status:** Accepted
**Date:** 2026-12-28
**Decided by:** the agent, after a working day in the app (delegated by the
user's request to mend what the day turns up). Each point follows a precedent
of ADR 0032.

Extends [ADR 0002](0002-text-is-the-source-of-truth.md) (the text is the source of
truth) and [ADR 0084](0084-lists-take-several-rows-and-a-new-file-opens-itself.md)
(lists take several rows).

## Context

- `Alt+Down` took a card past a region as if that were one card. Only the mouse
  brought a procedure into a region that was there already.
- A script of fifteen procedures was to be sorted into three regions. Its cards
  were 112 pixels high after "Collapse all", so that the regions were out of
  sight, and each card had to be dragged alone.

## Decision

- **`Alt+Up` and `Alt+Down` go over the edge of a region as one step,** as a
  line goes into a fold and out of it in an outliner. A card comes in at the
  side it came from. A folded region is one card, and it is passed. A region
  does not go into another one.
- **"Move to region…"** stands in the card's menu and in the command palette. It
  offers the regions of the script, "No region" and a new one. A card goes to
  the end of the region, and with "No region" behind the outermost region it was
  in. A region within a procedure's code is not offered. Every folded region that
  the card would be out of sight in is unfolded.
- **Several procedures can be chosen,** with the keys of ADR 0084. A step, "Move
  to region…", "Wrap in a region…", Delete and dragging act on all of them. A
  step wants cards that stand one behind the other, and says so otherwise.
- **The chosen procedures stay the same ones** after a step, a move, a format, an
  undo and a redo, also when another procedure has the same name. A question then
  names the line as well. After a change made in the text they stay chosen by
  their names, and when two have one of those names, none does but the one the
  cursor is on.
- **The lines that move stay as they are written.** A procedure takes along every
  comment that stands on it without an empty line between. An empty line parts it
  from what is beside it, as when it is dropped. Each move is one step to undo.
- **What a file has to begin with stays at its beginning,** with the keys and with
  the mouse: its header, and the head of a class, `:CLASS` with the lines under it.
  No procedure and no region goes above them. A procedure that comes to stand under
  the header has an empty line above it, or the header would be its comment.
- **A procedure keeps its comments in the first line of the file too.** Several
  comments that a file begins with, and that stand on its first procedure, can be
  its header or the procedure's own: the text does not say which. They are the
  procedure's own when it was seen with them elsewhere in the script since the
  workspace was opened, and the header otherwise.
- **"Collapse all" makes a card one line.** `Right` shows what there is to say of
  it and then its code, and `Left` goes back the same way. A script of more than
  300 lines opens so.

## Consequences

- To pass an open region of three procedures takes five steps. Folded, it takes
  one.
- A procedure that was moved to the first line with more than one comment is known
  with them until the workspace is opened anew. Then its upper comments are taken
  for the header, and stay where they are when it is moved. An empty line under a
  header, and one comment in a procedure's doc block, leave no doubt.
- A procedure that went through a region leaves an empty line there, where the
  region had none beside its first and last line.
- The moved cards are formatted only where changed lines are formatted on save
  ([ADR 0054](0054-formatting-and-indentation-are-opt-in.md)), as with every other move.
