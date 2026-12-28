# ADR 0115: A delivered state can be gone to, and no commit is left behind unseen

**Status:** Accepted
**Date:** 2026-12-27
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up; VS Code is the measure).

Extends [ADR 0085](0085-branches-are-made-and-merged-here-and-a-conflict-is-settled-in-the-file.md)
(branches) and [ADR 0091](0091-a-release-has-its-tag-and-one-commit-is-brought-over.md)
(tags).

## Context

- A patch had to be tried against the library as it is in production, which was
  a commit of last month. The app could switch to a branch and to nothing else,
  so the folder was set to that commit in a terminal.
- With a commit checked out git is on no branch. What is committed there
  belongs to none, and once the folder goes elsewhere no list names it any
  more. Git warns of it in the terminal, after it has happened.
- The app called such a commit a branch: "On the branch 7c05035".

## Decision

- **"Git: Switch to Tag or Commit…" sets the folder to a tag, to where a branch
  stands or to one of the last 200 commits**, on no branch
  (`git switch --detach`). It is offered in the list of branches and in the menu
  of a commit in the graph too.
- What is not committed comes along, or git refuses. Nothing is forced.
- **Source control says "On no branch, at 7c05035"** over the message, with
  "Create branch…" beside it. The status bar says it in the same words.
- **Before a switch leaves commits that are on no branch and under no tag, it
  is asked:** "Create branch…", "Leave them" or "Cancel". Commits that a branch,
  a tag or a remote names are not asked about.

## Consequences

- A switch away from such commits takes one answer more than in VS Code, which
  says nothing. Losing sight of an afternoon's commits weighs more.
- Going back to a branch is a switch as any other.
