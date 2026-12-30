# ADR 0134: What comes later moves nothing that is drawn, and a registry's rows are lines in a release

**Status:** Accepted
**Date:** 2026-12-29
**Decided by:** the agent (delegated by the user's request to resolve the open findings).

Extends [ADR 0032](0032-design-precedents-and-interaction-standards.md) (design precedents)
and [ADR 0065](0065-a-release-is-what-its-commits-changed.md) (releases), and keeps
[ADR 0008](0008-a-table-in-documentation-has-at-most-four-columns.md) (tables) as it is.

## Context

- The names of procedures came a quarter of a second after the results of a
  search, each on a row of its own. What lay below went down by 36 pixels, and
  a click in that moment fell on another row.
- When another program added a row to a long table, the heights of its rows were
  guessed anew, and somebody far down in it saw other rows than before.
- A release showed the rows of a registry as a table with all its columns, up to
  six, and with names of any length. ADR 0008 allows four, and 20 characters.

## Decision

- What is asked for after a list is drawn takes no place of its own in it. It
  stands within a row that is there, or its place is kept from the start.
- In the search results the name stands at the right of the first line that lies
  in it. It is the innermost name; the row's title has the whole of it. A line
  that says the name itself goes without.
- The line gives way to the name only by a few letters, so that the match stays
  in sight in a narrow panel. A long name is cut there.
- When somebody else writes a table's file, the first row in sight that is still
  there stays where it stands on the screen. A table at its top stays at its top.
- In packets, manifests and bundles each row of a registry is a line of a list:
  its name, and then what each other column says. Nothing is cut, and empty cells
  are left out. The CSV forms keep their columns.
- A cell is shown as it stands in the file. Where Markdown would take a sign in it
  for a mark (`*.csv`, `<site>`), the cell is written as code, here and in the
  runbook. Line breaks and runs of spaces in it become one space.

## Consequences

- More results are in sight, for the names take no rows.
- In a narrow panel a long name is read by resting on the row, or by making the
  panel wider.
- Rows of a registry are not compared column by column in a release. The
  registry itself is the place for that.
