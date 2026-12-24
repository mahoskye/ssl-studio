# ADR 0073: A model is told what it has room for

**Status:** Accepted
**Date:** 2026-12-24
**Decided by:** the user asked for every use of AI, every prompt and every
skill in the app to be made better, with a developer's day on a local model
with 512K tokens of context as the measure (2026-12-24). The rules are the
agents'; the user has not gone through them yet.

Adds to [ADR 0013](0013-the-agent-is-told-the-work-a-question-is-for.md),
[ADR 0058](0058-ssl-starter-pack-profile-aware-prompts-and-lsp-feedback-loop.md)
and [ADR 0067](0067-code-opens-alone-and-a-question-says-what-goes-with-it.md).

## Context

- Every limit on what a model is sent was written for 4K tokens of context,
  and was the same for a model with 512K. A ticket, a procedure or a skill was
  cut at some 3,000 characters, and what was left out was guessed at.
- A planned procedure was written without the columns of the tables, how
  the project's own scripts are called, or what a built-in returns. All of it
  was in the project or in the language server.
- A finding named a line by a number the model had never seen, and it sent
  the same code back three times.
- With the cursor outside any procedure, no code went with a question.

## Decision

- **The limits follow the model.** opencode says how much context a model
  has. An eighth of it goes to what is sent along, up to 160,000
  characters. A small model, or one whose size is not known, keeps the old
  limits.
- **A model that may cost money keeps the old limits too,** whatever its size.
- **Facts are gathered, not guessed.** Planning is given the tables, the data
  sources, how each script is called, and, with room, the code of procedures
  the chart's words match. A build is given what the language server says of
  the usual built-ins.
- **What two prompts share comes first, and the task comes last.** A server
  that keeps the start of a prompt then reads it once for a whole build.
- **A finding quotes its line.**
- **The whole script goes with a question** asked outside any procedure, when
  it fits. With a procedure, a larger model gets the rest of the script too.
  Both are named above Send.
- **What was already told is not read again.** A request for it does not
  cost a turn.
- **Work the app checks is asked without reasoning** where the model offers
  that and the user chose no level: a build, a test script, a tidy step. The
  checks and a second try do more there than thinking does. Questions,
  plans and the second opinion keep the model's own level.
- **A level a model does not have is left out,** and the turn goes ahead.
- **A turn has no tools unless the user opened some.** Every tool is denied by
  one rule and a profile allows what it needs by name. A list of what to deny
  had fallen behind: opencode 2.6.7 gave a sandboxed turn tools that make
  images and start automations, and a model searched an empty catalogue 53
  times without answering.
- **The ticket a question names goes with it,** over the one at hand. With
  room, so does what done looks like for each ticket related to it, and the
  other tickets of its epic.
- **A question says which tables and scripts there are.** Asked for a handover,
  a model otherwise named scripts nobody had written.
- **Tidy asks for edits, not for the file again.** Its structure step is given
  an outline, and the step that verifies is given what changed.
- **A test writes its own rows and rolls them back.** A test that leaves them to
  whoever runs it can pass on an empty database.
- **An unknown function is mended with the list of SSL's functions.** The list
  goes only with that request: it is long.
- **A plan is written in small procedures,** and what it takes for granted is
  asked with it: approving the plan answers those questions.
- **The second opinion follows the chart step by step,** and what it finds can go
  back to the build, which then writes only the procedures it names.
- **A build is also judged by the language server's strict check,** for a name
  that nothing declares.
- **A wait shows how long it has been.**

## Consequences

- The first question to a large model takes some seconds longer to read.
- A model without reasoning answers sooner and is wrong more often on a
  question about a fault in the code. The choice stays the user's.
- What was measured, and on what, is in
  [the results](../spikes/large-context-prompts.md).
