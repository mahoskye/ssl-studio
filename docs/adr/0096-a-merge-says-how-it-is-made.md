# ADR 0096: A merge says how it is made, and what each side changed can be seen

**Status:** Accepted
**Date:** 2026-12-26
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up). VS Code is the precedent (ADR 0032), except for
the question.

Extends [ADR 0085](0085-branches-are-made-and-merged-here-and-a-conflict-is-settled-in-the-file.md).

## Context

- The project's rule was that a finished branch is merged with a merge commit.
  "Merge Branch…" just moved `main` on, and did not say so. Afterwards nothing
  showed that there had been a branch.
- A colleague's branch that was only on the remote could not be gone to. The
  list had the local ones.
- One side had moved 425 lines into another script, the other had mended two of
  them. The conflict showed all 425, and not which two.

## Decision

- **Where both ways are open, a merge asks which one is meant:** a commit of its
  own, or just moving on. For a finished branch the commit comes first. For
  what is new on `main` or `master`, moving on does. Where git is set to one of
  them, for all branches (`merge.ff`) or for this one
  (`branch.<name>.mergeOptions`), that is done and nothing is asked.
- **A merge that is there and not committed is said to be that:** a hook or a
  key can refuse the commit alone. It is not told as "not merged".
- **A branch that only a remote has is in the list of branches,** as it was
  last fetched, under the local ones. Going to it makes it here, and it follows
  the one on the remote.
- **A file in conflict shows what each side changed,** from its row's menu: the
  text both began with beside the current one, or beside the incoming one.
  Nothing is changed by looking. The words are those of "Accept current" and
  "Accept incoming": in a rebase or a revert, "here" and "the other branch"
  would be the wrong way round, or untrue.
- **A file with nothing left to settle says so on its row,** with a tick, until
  it is staged.

## Consequences

- A third view with all texts side by side stays outside the IDE.
