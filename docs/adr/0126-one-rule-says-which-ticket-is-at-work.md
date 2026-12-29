# ADR 0126: One rule says which ticket is at work, and a commit says where it is from

**Status:** Accepted
**Date:** 2026-12-28
**Decided by:** the agent, in the mending of the twelfth working day. git and
VS Code are the precedents (ADR 0032).

Supersedes one point of
[ADR 0091](0091-a-release-has-its-tag-and-one-commit-is-brought-over.md): that no
line is added about where a commit came from. Supersedes for the chat what
[ADR 0013](0013-the-agent-is-told-the-work-a-question-is-for.md) calls the ticket
at hand.

## Context

- While one ticket was worked on, three places named three tickets: the box of
  the commit the right one, "Ticket commits" somebody else's, which was the only
  one in progress, and the agent one that was closed and delivered. Each place
  had found its ticket in its own way.
- Four commits were brought over to a release's branch. Nothing in them said
  where they were from, and the line that git has for it was typed by hand.
- The number of a commit, typed in the list of branches, found nothing. The
  line that leads to tags and commits was there until something was typed.

## Decision

### The ticket at work

- **There is one rule** (`ticketsInWork`), and the commit box, "Ticket commits",
  the agent and the message of a stash all ask it. It is, in this order:
  1. the one that the changed files belong to, where they tell. A new line in
     the list of changes (CHANGES.md and its like) that begins with a key tells
     it best; then a changed ticket, a file in a ticket's folder, a plan or a
     document that says its ticket. What is staged goes before what is not;
  2. the active ticket, which somebody chose;
  3. the branch's, then the one that the changed scripts are named by, then
     the open file's;
  4. the only one in progress.
- **More than three alike tell nothing,** and the next in the order is asked. A
  list of changes that is written for a release names every ticket.
- **What was chosen by hand is not replaced silently.** Where the files tell of
  another ticket than the active one, the commit box offers both, "Ticket
  commits" can show either, and the agent's chip names both. The box offers three
  tickets at most, and the active one beside three that the files tell of. What
  was chosen for a question, or named in it, goes before the rule.
- **A closed ticket is not guessed,** unless it is closed in this very commit or
  the last three commits were for it. The agent is not told of it at all: once
  the ticket is closed its chip goes, whichever way it had come there, and the
  next of the tickets above that is open takes its place. One that was closed
  already when it was chosen for a question stays.
- **During a merge the files tell nothing:** they are the other branch's.
- **A stash is asked for by the files that go into it,** not by those that stay.
  The tickets are the project's: in another repository of the workspace none is
  offered, for a stash as for a commit.
- A command that works on the open document keeps to that document's ticket.

### A commit that is brought over

- **It says "(cherry picked from commit …)" where the commit is on a branch of a
  remote,** as last fetched. git writes the line itself (`-x`), so it stands where
  git puts it, and at a conflict it is in the box before the commit.
- **A commit that is only on this computer gets no line.** git advises against
  it: its number says nothing to others, and is another one after the next change
  to that commit. For the same reason it is no setting: which of the two is right
  can be told from the commit.

### A list that leads further

- **A line that leads on from a list stays under what fits, whatever is typed,**
  and takes the words along: a commit's number or the name of a tag to the list
  of tags and commits, another name to the name of the new branch, a word to the
  box for a status or a ticket of one's own. Where the words are meant for one of
  them, that one is the first.
- A line is one of these when what was typed can be reached through it although
  the list does not have it. A command that only stands in the same list is none.

## Consequences

- A list of changes that is new to git has no new lines yet, and tells nothing.
- With a list of changes changed, git is asked once or twice more for the status.
- With a hundred changed files the rule takes most of a tenth of a second. It is
  worked out once for what git said, and again only when the documents, the active
  ticket or, where that one is asked for, the open file is another.
- A commit that was brought over before is still found by what it changes, not by
  the line: many are brought over by other programs, without it.
- A remote that was not fetched for long can miss a commit: then the line is not
  written, though others have the commit.
