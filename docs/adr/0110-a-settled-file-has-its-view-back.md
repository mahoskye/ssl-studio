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
- **Nobody shuts a box that somebody else is at.** A line in the blocks, a cell,
  a property, the words of a step: whoever changes the file unasked waits until
  that box is left; the caret in it is enough, typed or not. The view turns to
  text then, and a file that changed on the disk is read then. What was typed is
  an unsaved change by that time, and the file is marked as changed on both
  sides like any other. The agent's edit waits for half a minute, and the panel
  says what it waits for; after that the agent is told that nothing was changed,
  and why, and a line of the app's own below its answer names the file. Words
  that have no place any more are given back in a notice, to copy.
- **Where git cannot answer for a moment, nothing turns.** A lock file is no
  word on a conflict.

## Consequences

- A second conflict in the same file shows it as text once more.
- The first draft had a box hand its words over at what seemed the end of a word.
  Whoever paused for a second in mid-sentence lost the box, and typed the rest
  into another cell, a list or the code. No wait is right for that, so the end of
  a word is not guessed at.
- For as long as a box is open, the file is shown as it was. Saving asks which to
  keep, as it does for every file that changed on the disk.
- The keyboard goes along, to the text and back, if it was in that file, and
  stays where it is if not.
