# ADR 0120: What names a row of a list is counted, not read from its headers

**Status:** Accepted
**Date:** 2026-12-28
**Decided by:** the agent, in the mending of the eleventh working day.

## Context

- A registry marks names that are there twice. For that it has to know which of
  its first columns are the name: an ID alone, a section and a setting, or a
  section, a setting and an area.
- The app knew it from the words in the headers. The rule was mended again
  and again, each time for the lists of one more project, and each time a reader
  found lists of another kind in which every row was marked.
- A false mark is worse than a missing one. Rows that are right are looked at one
  by one, and after that the marks are not believed any more.

## Decision

- **The name is the fewest first columns whose words come again only as often as
  slips do.** Slips grow slower than a list: one in five rows, three in twenty,
  ten in two hundred. Where even three columns leave more, nothing is marked.
- **A short list of settings is the exception.** It has too few rows to count, so
  its column for the value ("Value", "Set to") says what the name is, as long as
  names do not come again far more often than settings have slips.
- Headers are asked for two things only: whether a column is told of a row (a
  date, a reason, an owner) and is no part of its name, and whether the first
  column calls itself an ID.

## Consequences

- On 14,400 random lists of kinds that the rule was not made for, the rows marked
  wrongly went from about 25,100 to about 620, and the doubles that are not said
  from about 2,290 to about 1,200.
- In a list of fewer than twenty rows with a column for the value, a name that is
  there twice with something else beside it is not marked: it looks like a section
  with two settings.
- Which kinds of lists are marked wrongly is measured with random lists, and by
  somebody who did not write the rule (ADR 0118).
