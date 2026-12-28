# ADR 0085: Branches are made and merged here, and a conflict is settled in the file

**Status:** Accepted; how long a file in conflict is shown as text is superseded
by [ADR 0110](0110-a-settled-file-has-its-view-back.md)
**Date:** 2026-12-25
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up and to add what is missing). VS Code is the
precedent (ADR 0032).

Supersedes one point of [ADR 0022](0022-source-control-is-the-users-own-git.md):
that branches are only switched in the IDE, and that a conflict is a matter for
git's own tools. The rest of it stands, above all that nothing is rewritten and
nothing leaves the machine unasked.

## Context

- A day's work had a colleague's branch to take in. It could be fetched and
  switched to, but not merged: that took a terminal and git's own words.
- The merge then stopped at two files. The IDE listed them, refused to show
  them, and opened the registry among them as a table in which git's marks were
  rows. "Stage all" left out the files that had been settled by hand.

## Decision

- **A branch is made where the folder stands,** and one local branch is merged
  into the one that is checked out. Both are in the list that the branch's name
  opens. A merge can be given up as long as it is not committed.
- **A merge asks nothing of git's configuration** and is never forced. Unsaved
  files are asked about first, as before a switch.
- **A file in conflict opens at its first conflict, as text,** whatever its
  kind is otherwise shown as. It keeps that view while it is open.
- **Both sides are coloured, and three words over each conflict settle it:**
  accept current, accept incoming, accept both. Each is one step to undo. There
  is no second editor with three panes.
- **A file with none of git's marks left counts as settled.** It is staged with
  the others. One that still has them is named, with the way to it, and is
  never staged by "all".
- **Where git puts no marks, nothing counts as settled.** In a binary file, or a
  script in UTF-16, git leaves our side in the folder. Where one side removed
  the file, nothing in it says so. A click on such a file asks which side it is
  to be; that side is taken whole and staged. A text that is written over is
  kept in the local history first. The file can also be opened, made as it is
  to be, and staged on its own row.
- **After a merge the files that are settled in their text come first.**
- **Giving a merge up keeps what was changed beside it,** staged or not.
- **The message of a merge is git's** until something else is typed.
- **A commit asks about files that are not saved,** as VS Code does. It takes
  what is on disk, and the last edit was missing from it without a word.

## Consequences

- Deleting a branch, choosing single lines of a side, and a rebase stay outside
  the IDE.
- The IDE looks for git's marks in a text. That is no knowledge of SSL, so
  ADR 0003 is not touched. A script in conflict is not formatted on save.
