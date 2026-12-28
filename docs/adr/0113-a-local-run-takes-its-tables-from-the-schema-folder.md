# ADR 0113: A local run takes its tables from the whole schema folder

**Status:** Accepted
**Date:** 2026-12-27
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up).

Extends [ADR 0055](0055-pluggable-debugger-and-data-source-runner.md), which
took the tables of a local run from `schema/database/` alone.

## Context

- A data source was run in a project that keeps `schema/tables.sql` and
  `schema/rows.sql`. The run said "no such table: GN_STATIONS", though the
  application had read that table from the same folder for its completions.
  Nothing said why, or what to do.
- Such files are the project's own. They are not written for SQLite, nor in an
  order in which they could be run one after the other.

## Decision

- **A local run takes every `.sql` file of each open folder's schema folder,**
  also from the folders in it, each file once, a library's before the
  project's. A file may have 4 MB, all together 16 MB.
- **What is in the files decides their order.** Those that make tables run
  first. One that needs a table another file makes stops there, and goes on
  right after that one.
- **A table comes from one file.** What the files in a folder `database` make
  and fill comes from there alone. Where else several files make a table, the
  one counts that leaves it with rows, then one in `database`, then the first.
  What the others have for it is left out, unless they have the only rows.
  `CREATE TABLE IF NOT EXISTS` gives way, and the rows after it are added. The
  same `INSERT` in two files is run once.
- **The body of a procedure, a function, a package or a block is never run.**
  It ends at `GO`, at a line with only `/`, at its own `END`, or with the file.
- **What SQLite does not take is left out, and the run goes on.** One line in
  the console names the files that were not run in full, and why.
- **Nothing takes away what another file made:** a table, a column or rows. Of
  a file that would, everything that names that table is left out, and the rest
  is run. Files that lie in a folder `database` may do so, since they are there
  for these runs.
- **A missing table is said with the files the run was made of,** and with what
  to do about it.
- A debug adapter still gets the files of `schema/database/` alone, as its
  protocol promises, and SQL Fixtures lists only those for it.

## Consequences

- A migration outside `database/` that renames or drops a column is not
  applied: the run has the table as it was made.
- Scripts with the owner's name before a table mostly do not run in SQLite. The
  line in the console names them. A line with only `GO` ends a statement.
