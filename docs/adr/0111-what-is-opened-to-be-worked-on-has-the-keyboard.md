# ADR 0111: What is opened to be worked on has the keyboard

**Status:** Accepted
**Date:** 2026-12-27
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up; VS Code is the measure).

Extends [ADR 0098](0098-the-keyboard-is-never-left-on-nothing.md): "A new file
has the keyboard."

## Context

- "New plan…" was chosen from the palette while the keyboard was in the
  question for the agent. The chart came to the front and the keyboard went
  back to the question: what is typed next goes to the agent.
- The buttons beside the tabs that turn a file to another view kept the
  keyboard on themselves.

## Decision

- **A file opened to be worked on gets the keyboard,** however it was asked
  for: a double click, Enter in a list, the palette, a document or a chart just
  made. This holds too where it was open already.
- **A look leaves the keyboard in the list:** one click in the Explorer, the
  arrows in a list of results, what opens beside a review, and what the
  application opens by itself.
- **A button that turns a file to another view gives the keyboard to that
  view.**
- **So does a panel below that is asked for by a command or a key:** the list of
  problems, Output, the Debug Console. Asked for from within, it goes, as the
  terminal does and as in VS Code.

## Consequences

- Whoever opens a file by Enter from the Explorer types into it at once, and
  goes back to the list with its key.
