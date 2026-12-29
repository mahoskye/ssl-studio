# ADR 0091: A release has its tag, and one commit is brought over by itself

**Status:** Accepted; one point superseded by
[ADR 0126](0126-one-rule-says-which-ticket-is-at-work.md)
(a commit that is brought over says where it is from)
**Date:** 2026-12-25
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up and to add what is missing). VS Code is the
precedent (ADR 0032).

Adds to [ADR 0022](0022-source-control-is-the-users-own-git.md) and
[ADR 0085](0085-branches-are-made-and-merged-here-and-a-conflict-is-settled-in-the-file.md).
Both stand: nothing that was committed is rewritten, nothing is forced, and
nothing leaves the machine unasked.

## Context

- A bug in production had to be mended today. The fix went to the maintenance
  branch of the release, got a tag, and had to go to the next release as well.
- The branch could be switched to in the IDE. The tag could not be made there,
  and the one commit could only be brought over in a terminal: the IDE knew no
  more than to merge a whole branch, which is wrong for a maintenance branch.
- The commit stopped at a conflict. The IDE showed the conflict, but its
  message box was empty and nothing said what was under way.
- The branch was called `maint-5.1`, and the IDE warned that it belonged to
  another ticket, `MAINT-5`.
- The graph showed 25 commits and said there were 25.

## Decision

- **A tag names the last commit, or a commit chosen in the graph.** It is made
  on this machine. Where there is a remote, the notice offers to push it, since
  a push of the branch leaves it behind. A tag is pushed by itself, and one that
  the remote has at another commit is left as it is there.
- **A tag can be deleted here,** after a question that says its commit stays and
  so does the remote's.
- **One commit of another branch is brought over (cherry-pick).** Those whose
  change is not here yet are offered first, by what they change and not by their
  id. Under them stand those that were brought over before: one that was taken
  back since may be wanted again. The new commit keeps the message and the author. No line about where it
  came from is added.
- **A merge is not brought over.** Its commits are, or the branch is merged.
- **At a conflict it goes on like a merge** (ADR 0085): git's message stands in
  the box, the menu can give it up, and what was changed beside it stays. The
  same goes for a revert that was begun in a terminal.
- **Giving up takes the changes made in its files since, and no commit.** Of
  several commits that a terminal brings over, those already made stay, and
  those to come are left out. git itself would take all of them back. A revert
  of a merge is given up in the terminal: only git knows which files are its own.
- **A change beside it is not committed for it.** With nothing left of the
  commit that is brought over, the button is off and says how to go on without
  it: another file would go under its message and its author.
- **What one commit did can be taken back (revert).** The change is staged with
  git's message, and is looked at before it is committed. The commit stays in
  the history. Where it began with a ticket's key, the message does too. A
  merge is not taken back, and nothing is while other changes are staged: they
  would go into the same commit. A ticket was withdrawn after it was built, and
  only a terminal could take it out again.
- **The list of a turnover fits a release that was mended by itself.** Of what
  changed here since the two parted it has the files that differ from the
  release (ADR 0087 had all of them). A commit and its revert are left out of
  the tickets, as git's own words in the message say, in the files where all of
  it was taken back and other commits stay.
- **A branch can begin at a tag, a branch or a commit.** The maintenance branch
  of a release begins at its tag.
- **A branch names a ticket only by a key the project uses.** The number of a
  version is none.
- **The graph says when there are older commits, and brings them.** A commit has
  a menu: tag, branch, files changed since, copy its ID or its message.

## Consequences

- Several commits at once, taking back a merge, and signed or annotated tags
  stay a matter for the terminal.
- A tag is not known to be on a remote or not: git does not keep that. The
  question before a tag is deleted says so for both cases.
