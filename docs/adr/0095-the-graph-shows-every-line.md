# ADR 0095: The graph shows every line, and what a branch brings

**Status:** Accepted
**Date:** 2026-12-26
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up). VS Code is the precedent (ADR 0032).

Extends [ADR 0022](0022-source-control-is-the-users-own-git.md).

## Context

- After a merge the graph listed the commits of the first parent only. The
  colleague's five commits were in the branch, and nowhere in the list.
- A release branch had three commits of its own among forty others. What they
  change together against `main` could only be put together by hand.
- The commit of a release has a tag, a branch, and both of their names on the
  remote. Three labels were drawn, each cut to four letters.

## Decision

- **Every commit that is in the branch is listed,** in the order of the lines
  they were made on, with a lane for each line. A merge lists the files it
  brought in, as before.
- **Over the list stands what the branch has and the other does not:** `main`,
  or the branch on the remote, whichever is nearer. It says how many commits
  and files, and lists the files. Each opens as one difference, whatever number
  of commits changed it. With one commit there is no such row.
- **A branch that is at the same commit on its remote is one label,** with a
  cloud. Labels that do not fit in a line go on in the next, and none is left
  out.

## Consequences

- `src/shared/commitLanes.ts` lays the lanes out, and has no knowledge of git.
- More than eight lanes run into each other: what a commit says matters more.
