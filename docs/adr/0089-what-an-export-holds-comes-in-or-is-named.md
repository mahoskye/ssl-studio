# ADR 0089: What an export holds comes in, or is named

**Status:** Accepted
**Date:** 2026-12-25
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up).

Supersedes one point of [ADR 0066](0066-an-import-shows-what-differs-before-it-changes-a-ticket.md):
that a cell of a comment column which is not "day;who;what" is not read. The
rest of it stands: comments are under their own heading, and who wrote one is
left out unless the setting says otherwise.

## Context

- An export had a column "Comment" with plain sentences in it, one of them the
  wish that changed the work. None came in, and nothing said so. The cells did
  not say when and by whom, so nobody could tell whether they named somebody,
  and they were dropped on purpose.
- Other columns that no ticket has a place for were passed over in silence too.

## Decision

- **A comment cell that is not of the system's form comes in whole,** as a
  comment without a time. It is compared by all of its words. After the import
  it is said once that it may name somebody.
- **A column that holds something and is not read is named** after the import.
  Those left out on purpose are not: people
  ([ADR 0014](0014-tickets-come-in-from-an-export.md)),
  the system's own numbers and days, and what only counts there.
- **An export without a comment column says nothing of comments.** Those that
  are here stay, as does everything else that an export does not mention.

## Consequences

- A name inside a comment can come into the project's files, and stays in Git
  once it is committed. The notice is there so that a person looks before that.
- A comment without a time that was changed in the ticket system is a new
  comment here: nothing tells which one it was.
