# ADR 0080: An import compares what done looks like

**Status:** Draft
**Date:** 2026-12-24
**Decided by:** proposed after the first working days
([ADR 0077](0077-a-working-day-is-worked-on-standing-projects-and-judged-by-running-it.md)).

Supersedes one point of
[ADR 0066](0066-an-import-shows-what-differs-before-it-changes-a-ticket.md):
that a ticket's checklists are not compared. The rest of it stands.

## Context

- The acceptance criteria of an export become the list under "What done looks
  like" when a ticket comes in. A later export compared the fields, the
  description and the comments, and said nothing of the criteria.
- On a working day a rule changed in a criterion. The review named the state and
  the description, "1 updated" stood in the notice, and the ticket kept the old
  rule. The developer found it by reading the export as text.

## Decision

- **The criteria of the export are compared with the list under "What done looks
  like",** word for word, ticked or not. A difference is named ("1 criterion
  changed", "2 criteria new") and is always looked at before it is taken.
- **One that says nearly the same as an item the export no longer has takes its
  place, and is open again,** ticked or not before: what was done was the old rule.
- **Any other is new,** and comes after the one it follows in the export.
- **Nothing is taken away.** An item that only the ticket has may be the
  developer's own.

## Consequences

- A criterion that was taken back in the ticket system stays here, and the import
  does not say so: without hidden state it cannot be told from one written here.
- A criterion reworded here, or moved to another ticket when this one was broken
  down, is shown at each import, as a changed description is.
- A ticket without that heading keeps its words, as ADR 0066 has it.
