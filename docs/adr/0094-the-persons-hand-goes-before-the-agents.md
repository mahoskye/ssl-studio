# ADR 0094: The person's hand goes before the agent's

**Status:** Accepted
**Date:** 2026-12-26
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up and to add what is missing).

Adds to [ADR 0076](0076-the-agent-works-in-the-open-files.md),
[ADR 0082](0082-what-the-agent-did-folds-what-it-said-stands.md) and
[ADR 0088](0088-a-turn-that-goes-in-circles-ends-with-an-answer.md). All
stand: the agent works in the editors, and each of its changes is kept or
undone by the person.

## Context

A turn of the agent takes minutes, and the person goes on working meanwhile.

- The person corrected a line of the agent's while it worked, deleted four more,
  tested, committed and pushed. The agent read the file again, took the
  difference for a mistake of its own and put its lines back. The wrong line
  was in the commit.
- Nothing where the commit was made said that the agent was still at work.
- A script the agent made came in front of the document that was being
  written, and the next words went nowhere.
- A question that came to mind meanwhile had to be kept elsewhere.
- "Let me read more files" stood in the conversation six times over one answer,
  each with its Copy and Save as.

## Decision

- **What the person writes or takes out during a turn stays so for that turn.**
  An edit of the agent that would undo it is not made, in whatever way it would
  write the file. The agent is told which lines are the person's, also when it
  reads the file. The turn begins with the question: what is corrected before
  the agent first looks at an open file counts too.
- **A file the person deletes or renames meanwhile stays so.** The agent is told
  its new name, and does not make one again that was taken away.
- **The rest of the file is the agent's to change.** A passage that was only
  laid out anew, or moved in or to another place, counts as the same.
- **The next question may ask for anything,** also for what the person wrote.
- **The status bar says "Agent at work"** while a question is out.
- **A commit asks first when it would take files the agent has changed and is
  still at work on.** It names them. Other files are committed without a word.
- **A file the agent makes comes to the front only while the keyboard is with
  the agent or nowhere.** Otherwise it gets a tab behind.
- **A question sent while the agent works waits its turn.** It stands over the
  box, where it can be changed or taken away, and is asked when the reply ends.
  A reply that failed or was stopped leaves it in the box. Work of several
  turns, such as a build, is one job, and the question waits for the end of it.
- **It is asked as it was written:** about the file that was in front then. More
  of the same goes with it. A command, or a question about another file, is
  asked by itself after it.
- **What the agent says on the way to its next step is a thought** once it takes
  that step, and folds with them. What is longer than 300 characters, or has a
  list, a table or code, is something it found out, and stands. So do the last
  words of a turn that is over, whatever it looked at after them.

## Consequences

- The person's lines are known by their place, which moves with what is written
  above them. A line like one that was taken out may be written elsewhere.
- Whole lines are compared, without their blanks. The IDE does not read SSL
  here: a line of the person's is lost to it when anything in it changes.
- What git or another program changes in a file during a turn counts as the
  person's: a file that was discarded is not written again behind their back.
- A small model may end its turn early when an edit is refused. It is told to
  go on, and to say in its answer what could not be done.
