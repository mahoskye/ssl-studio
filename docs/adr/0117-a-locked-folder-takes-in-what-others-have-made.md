# ADR 0117: A locked folder takes in what others have made

**Status:** Accepted
**Date:** 2026-12-28
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up and to be bold in what is decided).

Supersedes one point of [ADR 0056](0056-multi-root-workspaces.md), which the
user decided: its list of what a read-only folder refuses names every Git
command that changes files. Extends
[ADR 0115](0115-a-delivered-state-can-be-looked-at-and-leaves-no-commit-behind.md)
to such folders.

## Context

- A folder is marked read-only so that nobody edits it by mistake: a library
  that another team keeps, or what is in production. That it stands still is
  not what the mark is for.
- In a working day the library's team delivered a new version. The app could
  not take it in: Fetch, Pull and Switch Branch were off. The way was a
  terminal, or to unlock the folder, pull, and remember to lock it again.
- The lock then stood against the one change that the folder is there for, and
  its owner learned to take it off.

## Decision

- **Fetch works in a locked folder without a question.** It changes no file.
- **Pull, and a switch to a branch, a tag or a commit, are asked about first,
  each time:** "“rainbase” is marked read-only. Pull what is new from its
  remote? The folder stays locked, and nothing of yours is written to it."
  Before that nothing is saved, stashed or changed.
- **A pull there only moves the folder on** (`git pull --ff-only`). Where it has
  commits of its own the pull is refused, and says that the two are brought
  together once the folder is unlocked.
- **All else stays refused:** edit, stage, commit, push, merge, stash, discard,
  a new branch or tag, cherry-pick and revert. The list of branches does not
  offer them there.
- The server side refuses a pull or a switch in a locked folder that does not
  say that it was asked for. A caller that knows nothing of locks cannot change
  one.
- What comes of a fetch, a pull or a push begins with the repository's name
  where several are open, and the repository that was chosen in Source control
  stands first where one is asked for.

## Consequences

- The lock says "nothing of mine goes in here", and no longer "this never
  changes". A folder that must stay at one state is held by a tag or a commit:
  switched to that, it has no branch to pull.
- One question more than in an open folder. It is the only place that says that
  a folder somebody locked is about to change.
