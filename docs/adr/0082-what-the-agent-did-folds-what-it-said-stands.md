# ADR 0082: What the agent did folds, what it said stands

**Status:** Accepted; when a turn is ended is superseded by
[ADR 0088](0088-a-turn-that-goes-in-circles-ends-with-an-answer.md)
**Date:** 2026-12-25
**Decided by:** the user, on seeing the conversation of a whole working day:
a feed full of "checked", "looked" and "read" interrupts the flow of
understanding, and actions, thoughts and answers should be told apart.

Adds to [ADR 0074](0074-the-agent-panel-holds-the-question-and-the-answer.md) and
[ADR 0076](0076-the-agent-works-in-the-open-files.md).

## Context

- A turn that writes a script and its tests takes 20 to 60 steps. Each had a
  line of its own, and what the agent answered was somewhere under them.
- A small model that is done does not always stop. One read and checked its
  finished file for another 89 calls, and each took the whole conversation
  along. The app answered each time as if it had not been asked before.

## Decision

- **What was written stands:** the question, the answer, what went wrong, and
  one line for each file that was made or changed, with its count of lines.
- **What the agent looked at is one line** for a stretch of work: "Read 8
  files, checked 2 files, searched 4 times". A click shows every step. While the
  agent works, the line says what it is doing now.
- **What it thought is one line** of its own, also shown by a click.
- **What went along with a question** stands under it in small type, apart from
  what was typed.
- **An agent that asks for what it was told is told so,** in the answer it gets.
  When it goes on, its turn is ended and the panel says why. What it changed is
  in the files, as after Stop. A change starts the count anew.

## Consequences

- The steps are one click further away. What went wrong is never folded.
- The turn is ended after ten answers it had already, where they are more than half
  of what it asked since its last change. A model that needs to read
  the same passage eleven times without changing anything is cut short.
