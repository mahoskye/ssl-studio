# ADR 0067: Code opens alone, and a question says what goes with it

**Status:** Accepted
**Date:** 2026-12-22
**Decided by:** the user set the direction: development stays the focal
point, and AI supports and never leads (2026-12-22). The rules are the
agents'; the user went through them on 2026-12-23 and kept them, `Accept` being
off for a piece of a procedure among them.

Adds to [ADR 0013](0013-the-agent-is-told-the-work-a-question-is-for.md)
and [ADR 0032](0032-design-precedents-and-interaction-standards.md).

## Context

- With a new profile a script opened with its outline twice, in the
  Explorer and in a panel on the right that took a third of the window. At
  720 pixels wide, 200 were left for code.
- A question asked with nothing selected went without any code, and only the
  answer showed it.

## Decision

- **Code opens alone.** The Document panel opens by itself beside a Markdown
  document, whose properties and links are in it. Beside code it opens when
  asked for, and then stays.
- **This is a default.** A saved layout that had the outline beside code
  keeps it.
- **A question takes the selection, or else the procedure at the cursor.**
  Procedures come from `starlims-lsp`. The limits on length stay.
- **What goes with a question is written above Send,** by name and lines,
  and again in the conversation. With neither: "No code goes with this
  question."
- **A proposal for one procedure is reviewed in its place,** and not against
  the whole file.
- **A piece of code is not accepted for a file.** When a procedure or a
  selection was sent and the reply is neither a whole procedure nor a whole
  file, the review shows it, says why, and `Accept` is off. Where it belongs is
  not guessed. The same goes for a procedure of which only the beginning was
  sent, when the reply lacks most of the rest.
- Nothing about the agent appears without being asked for.

## Consequences

- A workspace opened before with the panel closed or on another view gets
  the new default.
- In a window 720 pixels wide a Markdown document still shares its room with
  the panel ([FINDINGS](../qa/FINDINGS.md)).
