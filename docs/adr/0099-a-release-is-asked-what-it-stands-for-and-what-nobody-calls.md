# ADR 0099: A release is asked what it stands for, and what nobody calls

**Status:** Accepted
**Date:** 2026-12-26
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up).

Extends [ADR 0091](0091-a-release-has-its-tag-and-one-commit-is-brought-over.md)
(annotated tags were a matter for the terminal) and
[ADR 0011](0011-a-picture-is-of-what-can-be-followed.md) (what the call graph shows).

## Context

- A project whose releases have tags with a message got one without: the app
  could make no other kind. `git describe` passes such a tag over.
- "Which scripts does nobody call?" is asked before a release is handed over.
  The call graph knew every call and did not answer it. The agent found the ten
  scripts in three minutes, and a program was written to check them.
- Of two sides that cannot be put together, the question was which one to take.
  What the other side had changed was not in the question.

## Decision

- **A new tag is asked for its message after its name.** With words it is an
  annotated tag, which keeps who made it, when and why. Left empty it is only a
  name for the commit, as before. The words are kept as they are written, also a
  line that begins with a ticket's `#12`. Closing the second question makes no
  tag. Signing stays a matter for the terminal.
- **The call graph shows the scripts nobody calls,** as a picture and as a list.
  A script that only tests call is among them, and the list says how many do. A
  test is started by a person, so it is not listed itself, and the list says how
  many it leaves out. Tests are in the folder the project's settings name. Where
  there are no settings, a folder called `Tests` holds them, also within the
  code; with settings it does not, since a laboratory's own tests are called so
  too.
- **The list says what it cannot know.** A form, the scheduler or a name that is
  put together while a script runs may start a script too. Nothing is offered
  for removal.
- **A question that settles a file shows the file first, if wanted.** Beside the
  sides to take stands what a side changed, and looking at it settles nothing.

## Consequences

- The facts are the language server's: the app counts the calls it is given and
  reads no SSL.
- A script that is started only by a page or a job of the project's own lists
  is shown as called by nobody. Reading those lists would mean knowing how each
  project writes them.
