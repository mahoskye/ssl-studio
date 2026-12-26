# ADR 0086: An import remembers what the export said last

**Status:** Accepted
**Date:** 2026-12-25
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up).

Supersedes one point of [ADR 0066](0066-an-import-shows-what-differs-before-it-changes-a-ticket.md):
that nothing is remembered between two imports. The rest of it stands: what
differs is shown, and nothing here is changed until it is taken.

## Context

- A second export of nine tickets was taken in after a day's work on them. One
  had been changed in the ticket system since; seven were listed as different,
  the others because they had been finished or told more exactly here.
- Nothing told the two apart, and "Take the 5 where only fields differ" would
  have set five finished tickets back to "To Do".

## Decision

- **For each ticket it is remembered what the export said of it last,** part by
  part: title, status, type, release, priority, tags, relations, description,
  criteria and comments. What the next export says the same of is left out of
  the comparison. What it says anew is compared and shown as before.
- **Remembered are signs, not words:** a short hash of each part, by the
  ticket's key. It is kept in the app's own store on this computer, by
  workspace, and never in the ticket or the project.
- **It is remembered when the ticket was settled:** made, found the same, taken,
  or kept as ours by the button that says so. A list or a comparison that is
  left with `Esc` settles nothing and comes again. Nor does a ticket that could
  not be compared, since its front matter is not closed.
- **A ticket that is again as it was before the last export was taken** (the
  change was discarded, or another branch has the older text) is compared
  whole. For this a sign of that text is kept too.
- **"Keep mine for all"** settles the whole list at once.

## Consequences

- A colleague's first import, or one after the store was cleared, compares
  everything, as it did before.
- A ticket set to "Done" here and still "To Do" in the ticket system is not
  mentioned any more. The comparison is about what is new there, not about
  what is out of step.
- A changed status there is shown also when the ticket has gone further here:
  the choice is the developer's.
- On another branch where an older ticket was worked on further, what was taken
  in on the first branch is not mentioned. It comes with the merge.
