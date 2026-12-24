# ADR 0078: The agent looks SSL up

**Status:** Draft
**Date:** 2026-12-24
**Decided by:** proposed after the first working days
([ADR 0077](0077-a-working-day-is-worked-on-standing-projects-and-judged-by-running-it.md)).

Adds to the tools of [ADR 0076](0076-the-agent-works-in-the-open-files.md).

## Context

- A new project has no SSL to copy from. In three working days a 35B model
  searched the project for `DoProc`, `ExecFunction`, `DataSource` and
  "snippet" for 12 rounds and more before it wrote a line. They are not in the
  project: they are SSL's own.
- One day's agent then made a file to try SSL out in: `:SQL;`,
  `:DATASOURCE;`, whichever the language server minded least.
- Asked with a ticket in front and no script, it was not told what SSL is, and
  wrote Visual Basic.
- The person has the Reference panel for all of this. The planner could ask
  the language server about a built-in. The chat could not.

## Decision

- **A sixth tool, `reference`,** gives the language server's words on a name,
  or a line on each entry that is about what was asked. An agent that only
  reads has it too.
- **It is the Reference panel's own list and text.** Nothing about SSL is added
  to the app for it (ADR 0003).
- **A search of the project that finds nothing points to it,** since that is
  where a model looks first.
- **What SSL is goes with the first question of every conversation,** whatever
  is in front. It also says what a data source file is.
- **In a file the agent made, every finding is told each time.** "Nothing new"
  after its own earlier mistake read as "all is well".

- **A project without scripts is said to have none,** in the place where the
  names of its scripts would stand, so that nobody searches for an example.

## Consequences

- The first question of a conversation about something else is some 2,000
  tokens larger than it was.
- What the language server does not describe, the agent cannot look up. That is
  asked for in `starlims-lsp`, not written here.
