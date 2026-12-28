# ADR 0114: A column that its table does not have is noted

**Status:** Accepted
**Date:** 2026-12-27
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up).

Extends [ADR 0026](0026-schema-is-kept-by-kind-and-prompts-are-kept.md): table
information is an extra and the IDE's own, and a project that describes no
table is put to no work for it.

## Context

- The agent wrote two queries with the column names of an older system. The
  project's own `schema/tables.sql` had others. Its check answered that
  nothing was wrong, and Problems was empty.
- The application read those tables already, for completions and for what a
  name says under the pointer.

## Decision

- **A column that a query asks of a table, and that the table does not have,
  is a warning:** "GN_CURVES has no column CV_ID." It stands in the editor, in
  Problems, and in what the agent's edits and checks answer.
- **A table is known only by a whole `CREATE TABLE` in the schema folder.** A
  description in Markdown and an `ALTER TABLE` add names, and can only keep a
  note away.
- **In doubt nothing is said.** Not of a query put together from parts, nor of
  one with a table that is not known, nor in PL/SQL. Not of a statement that
  another procedure gets, as an argument, in a property or given back, nor of
  one in a list or a variable that more is added to. What an `INSERT` names and
  an `UPDATE` sets is not looked at, nor the script between two question marks.
- **A list of columns whose own comment says that there are more** is not the
  whole table.
- **Before a note is shown the project is searched once** for a script or a
  file of SQL that changes that table. One that does silences the note, also
  where what it changes was not understood.
- **It waits until typing has stopped,** and asks nothing and reads nothing
  where no table is described.
- **The SQL is read here** (`src/shared/unknownColumns.ts`). Where a script's
  strings and comments are, the language server says. By itself the application
  looks at where such a string goes: the name, the list or the brackets it
  stands in, and whether that name is used again in its procedure. The language
  server is asked to say that (L31 in [LSP-REQUESTS.md](../LSP-REQUESTS.md));
  then this part goes.

## Consequences

- A query that runs on another connection may get a wrong note, if that has a
  table of the same name with other columns.
- A statement handed to a method of an object is not judged, since what the
  method makes of it is not known.
- There is no switch for it, as for none of the application's own checks.
