# ADR 0109: Enter sends the question to the agent

**Status:** Accepted
**Date:** 2026-12-27
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up; VS Code is the user's measure for the agent panel).

Follows [ADR 0032](0032-design-precedents-and-interaction-standards.md): the IDE's own parts go by
VS Code. Leaves the commit message as it is, where `Ctrl+Enter` commits, as it
does there.

## Context

- Enter made a new line in the question box, and only `Ctrl+Enter` sent. A
  question was written, Enter pressed, and nothing came: the panel stood there
  with the question in it.
- VS Code's chat sends with Enter and makes a line with `Shift+Enter`. So did
  the box of the flow chart's Assistant in this application already.

## Decision

- **Enter sends, `Shift+Enter` makes a line.** `Ctrl+Enter` (`Cmd+Enter`) goes
  on sending, for whoever has it in the fingers.
- **While the list of commands is open Enter takes the marked one,** as before,
  and an Enter that ends the writing of a character (an input method) sends
  nothing.
- The box says no key: Enter is what one tries first. The button's tip has both.

## Consequences

- A question of several lines is written with `Shift+Enter`. Pasted lines stay
  lines.
- While a reply is on its way, Enter puts the question behind it, as the button
  "Ask next" does.
