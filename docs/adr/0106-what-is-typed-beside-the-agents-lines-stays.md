# ADR 0106: What is typed beside the agent's lines stays

**Status:** Accepted
**Date:** 2026-12-27

Changes one point of
[ADR 0081](0081-what-the-agent-changes-is-saved-as-it-is-made.md): that Undo
asks whenever something was typed in the file since. The rest of it stands.

## Context

- On the eighth working day tests were written by hand in a script while the
  agent was at work on it. The panel then said "+27 −0" for the agent: three
  lines were its own.
- The text before the agent was kept from its first edit on. Whatever came into
  the file after that counted as the agent's.
- Undo asked, and then took all of it or nothing. Who wanted the agent's three
  lines out had to give up the other 24, or take the three out by hand.

## Decision

- **What the person changes beside the agent's lines is theirs.** It goes into
  the text before the agent as well, line by line. The count in the panel, the
  marks in the editor and the comparison show the agent's change alone.
- **Undo takes out the agent's lines and leaves the person's,** without asking.
- **Where both have been at the same lines nothing is guessed.** Undo asks as it
  did, and takes all or nothing. The same holds for a place where the agent took
  lines out and the person wrote others.
- **A file that stands as before the agent has nothing to undo.** That is said,
  after a stash for example, and nothing is asked.
- **Nothing that the person has not saved is saved for them,** neither with an edit
  of the agent's nor with its Undo, also when they type while it is being saved.
  Where the file on the disk then still has the agent's change, that is said.

## Consequences

- A new file of the agent's is still undone as a whole: there is no text before
  it. What was typed in it since is asked about.
- Lines are compared as they are written. A line that was only moved in or out
  counts as changed.
