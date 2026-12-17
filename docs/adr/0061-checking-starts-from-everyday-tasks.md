# ADR 0061: Checking starts from everyday tasks, and a test counts when it notices a break

**Status:** Accepted
**Date:** 2026-12-16
**Decided by:** the user, who asked for the checking process to be reviewed
and then rebuilt with the changes the review proposed

## Context

From 1 to 15 December 2026 the app went through a process that wrote a spec
for each of 18 areas, tied tests to the IDs in it, and had a separate
checker look for defects, for three rounds. It found and mended many. A
review of it on 16 December found this:

- **Its score did not move.** The specs read 1,157 of 1,157 `PASS` before a
  round that found some 390 defects, and after it. The check behind the word
  is that a test file has the ID in it.
- **Tests missed whole features.** With hover, signature help or inlay hints
  switched off, all 5,788 tests passed. Of 42 small faults put into the
  editor's code, the tests nearest to them noticed 27.
- **The work drifted.** One area had 16 passes in a round, most of them on
  diagrams nobody would write, and the limit of three passes was extended
  again and again.
- **A serious defect was in an area signed off as complete.** Renaming a
  procedure changed closed files with nothing on screen, so that saving left
  callers of a name that was gone.

## Decision

- **Rounds start from everyday tasks,** done in the running app
  ([docs/qa/README.md](../qa/README.md)). The specs stay, as the place that
  says what should happen.
- **A test counts for a feature when it notices the feature broken.**
  `test/breaks.ts` lists the breaks and `scripts/breaks.ts` makes each in a
  copy of the project. CI runs them all, on Linux.
- **The map of features shows how many of its IDs have such a break,** in
  place of `PASS (n/n)`. The word `PASS` in a spec's own table still means
  only that a test names the ID.
- **Harm to somebody writing SSL ranks a finding,** 12 to a report, three
  passes to a round, and what changed is what is checked.

## What stays

- The checker is not the one who made the change, and changes nothing.
- What a spec leaves open is asked of the user, never guessed.
- A mended defect leaves a test behind.

## Consequences

- The map starts low, and most IDs show no break. That is what is known of
  them, and no reason to write breaks for their own sake: one is written
  when a task, a change or a defect touches the feature.
- One break for an ID does not prove all of it. An ID that names several
  features needs one for each.
- A break that still fits the code can be out of date in its meaning. The
  suite sees only that its code has changed.
- The Antigravity plugin `feature-assurance` still has the old rules. In
  this repository the `ssl-studio-qa` skill goes before it.
