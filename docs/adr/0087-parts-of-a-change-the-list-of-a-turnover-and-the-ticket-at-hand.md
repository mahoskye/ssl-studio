# ADR 0087: Parts of a change are staged, a turnover gets its list, and the ticket at hand is one person's

**Status:** Accepted
**Date:** 2026-12-25
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up and to add what is missing). VS Code is the
precedent (ADR 0032).

Adds to [ADR 0022](0022-source-control-is-the-users-own-git.md) and
[ADR 0085](0085-branches-are-made-and-merged-here-and-a-conflict-is-settled-in-the-file.md),
and does for the active ticket what
[ADR 0083](0083-where-the-panels-stand-is-one-persons.md) did for the layout.

## Context

- Two tickets had changed the same script. It could only be staged whole, so
  one of them took the other's lines along, or a terminal had to do it.
- An open comparison stayed as it was after a commit, and showed as changed
  what no longer was.
- A turnover asks which files changed since the last release, how, and for
  which ticket. That was put together by hand from the history.
- To choose another active ticket changed `.ssl-studio/settings.json`, which is
  under git: a change to commit, for nothing the project has to know.

## Decision

### A part of a change

- **A change, or the lines that are selected, can be staged by itself,** from
  the comparison and from the editor, and be taken out again from the
  comparison of what is staged.
- **Only what git has staged is touched,** never the file in the folder. The
  new text is written as an object of git's and entered in the index. Nothing
  is forced, and no patch is made that git could apply in another place.
- **It is done to the texts that were shown.** Where the file or what is staged
  is another by now, it is refused with a word, and so is a file that is
  binary, in conflict, or kept by git in another encoding. That one is staged
  whole.
- **Line ends and letters stay as git has them.**

### What is shown stays true

- **A comparison follows git.** After a commit or staging it shows what differs
  now, or says that nothing does.
- **What stands beside a comparison belongs to its file, or is not there.** The
  outline and the properties of another file, with buttons that write to it,
  are not shown.
- **A file in conflict that is no text gets a page:** whose side is in the
  folder, and a button for either side.

### The list of a turnover

- **"Files Changed Since…" compares with a tag, a branch or a commit** and
  lists each file as added, changed or deleted, with the tickets that the
  messages of its commits name. A renamed file is one deleted and one added,
  since a server has to be told of both.
- **Nothing is guessed.** A commit that names no ticket is named as such in a
  column Note. It is not given to the ticket of its branch or its neighbours.
- **A merge counts for what it settled itself.** What it brought in is counted
  by the commits that made it.
- **Where only line ends or blanks at line ends differ,** it is asked whether
  such files are left out or marked.
- **It is a table, saved where the user says.** No file is written over.
- It lists what is committed. A release's own contents stay as in
  [ADR 0065](0065-a-release-is-what-its-commits-changed.md).

### The ticket at hand

- **The active ticket is kept on this computer,** for each folder or workspace
  apart. The project's settings do not have it.

## Consequences

- An `activeTicket` in a settings file is not read, and goes when the file is
  next written ([ADR 0060](0060-only-current-versions-are-supported.md)).
- Whoever opens the project on another computer chooses the ticket there.
- A file that git changes on its way in, by a filter or `ident`, cannot be
  staged in parts.
- A comparison of a very long file is still two whole texts; there is no list
  of its parts to tick.
