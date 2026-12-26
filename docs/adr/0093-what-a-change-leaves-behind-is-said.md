# ADR 0093: What a change leaves behind is said, and what was written stays

**Status:** Accepted
**Date:** 2026-12-26
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up and to add what is missing). The precedents are VS
Code for the shell and Obsidian for documents (ADR 0032).

Adds to [ADR 0022](0022-source-control-is-the-users-own-git.md),
[ADR 0032](0032-design-precedents-and-interaction-standards.md) and
[ADR 0090](0090-enter-places-the-code-it-takes-down.md). All stand.

## Context

- Two scripts got new names. The calls the IDE could change were changed. The
  old name still stood in a list of jobs, in a text and in a script that puts
  names together, and nothing said so. The night run would have failed.
- A search found nothing for a word that stood in the log on the screen: the
  file is named in `.gitignore`, and the search kept that to itself.
- A stash said it was kept until it was dropped. It could not be dropped.
- A second folder was added to the open one. The next morning it was gone.
- One row was typed into a small table of a document. git showed fourteen
  changed lines, as the whole table had been lined up anew.
- A price list of 1052 rows was said to have 1052 issues. Its first column
  names the list the price is in, and was taken for a key.
- A project with four decisions of its own was told that nothing was kept yet,
  and its eighteen documents were one flat list.
- Renaming a file to `../Shared/Days.ssl` closed the box with an error, and what
  was typed was gone.

## Decision

- **After a rename, the old name is looked for as well.** Where it is still
  written, the notice says in how many files, and leads to a search for it. The
  IDE changes no text that the language server does not know as a call. It
  offers no new name where the file is no code any more, or where another file
  still goes by the old one.
- **Health lists the calls to scripts that are not in the project.** They come
  from the language server's call graph. Health asks for it, as the answer is
  long in a large project, and the shell only while there are such calls: then
  its count goes down when one is mended.
- **A search says how many files `.gitignore` kept out of it,** and offers to
  search them too.
- **A stash can be dropped.** The question names it, and the notice after it has
  an Undo that brings back the same one. It is dropped by its commit: when the
  list has changed since it was shown, nothing is dropped. Git drops by the
  place in the list, so what it took is looked at, and put back if it was
  another one.
- **A folder brings back the folders that were added to it.** This holds until
  they are taken away, or are saved as a workspace file. One that is gone is
  said once. One that another window has stays there. One that cannot be
  reached, as on a drive that is away, is said and still kept. The app's own
  state keeps this, not the project.
- **A table in a document is changed where it was changed.** Rows that are the
  same stay as they are written. A table that is lined up stays so, and only
  the Format action lines up one that is not. Lined up is a table in which the
  pipes of most lines stand under each other.
- **A few names over many rows are no key.** Where the first column has at most
  one name for every four rows, no row is called a duplicate.
- **Docs lists a project's documents by folder.** Decisions with numbers are
  under Decisions, wherever the project keeps them.
- **A name that will not do is said in the box,** which stays open. A name may
  begin with the way to another folder, as long as it stays in the project.
- **A drag reaches what is out of sight.** The Explorer goes on at its edges,
  and a closed folder opens after half a second.
- **Fetch stands in the heading of the graph,** as in VS Code. It was in a menu
  when nothing was due.
- **One side can be taken for a whole file.** "Accept all current" and "Accept
  all incoming" stand beside the ways to settle one place, for a file whose
  places all have the same answer. It is one step of undo, and nothing is
  staged by it.
- **A cursor that a change pushes along ends no step of undo.** ADR 0090 ends
  the step at every move of the cursor. A second editor on the same text moves
  its cursor with each change made in the first, and that is no move.
- **What git changes at once is one change of the list of files.** After a
  stash the project was read anew once for each open file.
- **The size badge is for scripts.** The house limit says nothing about a log
  or a price list.

## Consequences

- The search for the old name finds words, not calls. Some of what it lists is
  meant to stay, such as the history of a script.
- Folders are kept for the last fifty folders that had others.
- A short table whose first column repeats every name four times or more is not
  checked for duplicates, even if that column was meant as a key.
