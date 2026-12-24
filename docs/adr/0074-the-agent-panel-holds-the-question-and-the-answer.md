# ADR 0074: The Agent panel holds the question and the answer

**Status:** Accepted
**Date:** 2026-12-24
**Decided by:** the user, who found the panel confusing, with many buttons
that need not always be there, and the question which code block to compare
out of place: the app should find that on its own (2026-12-24).

Adds to [ADR 0032](0032-design-precedents-and-interaction-standards.md) (the precedent is VS Code's
chat) and [ADR 0067](0067-code-opens-alone-and-a-question-says-what-goes-with-it.md).
Changes how a reply reaches ReviewView in
[ADR 0058](0058-ssl-starter-pack-profile-aware-prompts-and-lsp-feedback-loop.md).

## Context

- The panel showed some 25 controls at all times. The conversation had less
  than half of its height.
- "Review diff…" asked which file, then which block of the reply. A fix that
  showed only the lines around the change could not be accepted at all.

## Decision

- **What is always there:** a new conversation, earlier ones, one menu for the
  rest, the conversation, the question, what goes with it, the model and Send.
- **What goes with a question is shown, and nothing else.** Each thing is a
  chip that a click takes off. All that could go is in the "Context" menu.
- **Status is said when something is wrong** or takes time. A turn that went
  well says nothing of its tokens unless it cost money; Output has them.
- **Tidy is in the panel while a file is being tidied.** It starts from the menu.
- **A reply has three actions:** Copy, Review change, and "Save as…".
- **The app finds where a reply's code belongs.** The file is the one the
  question was about. A block goes to its procedure, or to where its first and
  last lines stand, when that is one place. Of two blocks for the same lines
  the later counts. A block without a place is named in the review. The
  review opens at the first change.
- **The agent is asked for changes in that form:** each changed place once, with
  two unchanged lines before and after. A new script comes under a line
  "New file:" with its path, and its review creates it.
- **Fix with Agent in a review does the fixing.** It asks for the errors to be
  put right, checks the answer with the language server, and puts it in the
  proposal, up to a few times. Where that does not work it says so and leaves
  the proposal alone. ADR 0058 had it write a draft for you to send; it still
  does where there is no SSL error to fix.
- **A slash command is written in the box by its name** and carried out when it is
  sent. The conversation shows what you wrote. It used to fill the box with
  the whole text of the command.

## Consequences

- Comparing with another file is one step further away, under "Save as…".
- A block whose first and last lines stand in two places is not placed. The
  review says so and cannot be accepted, as before.
