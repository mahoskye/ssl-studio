# ADR 0129: A round of working days has two hours, and the tool holds it to them

**Status:** Accepted
**Date:** 2026-12-29
**Decided by:** the user, who asked for the time to be cut sharply; how is the
agent's.

Extends [ADR 0077](0077-a-working-day-is-worked-on-standing-projects-and-judged-by-running-it.md)
(working days) and [ADR 0061](0061-checking-starts-from-everyday-tasks.md) (breaks).
Changes how GitHub's jobs are split since
[ADR 0121](0121-the-keyboard-is-brought-back-at-once-to-where-one-was.md).

## Context

Twelve days were worked from 25 to 29 December 2026, one after the other. Their
record says where 96.5 hours went:

- **22 hours were days in the app.** The other three quarters went into mending
  what they found, reading the mends, and checking and waiting.
- **It went in circles.** Day seven's mends were read seventeen times, one reader
  after another, and took 24 hours. About 95 of the faults mended in them came
  from the mends themselves. The rules said ten changes a round and three passes.
  Nothing held anybody to it.
- **The main thread stood idle for 26 hours**, mostly while one helper worked.
  7 more hours went into loops that looked whether something was done, and the
  helpers spent some 40 hours in such loops.
- **One new break ran all of them.** `breaks.ts --changed` took every one of the
  2,800 when the list itself had changed, and every mend adds to the list.
- **GitHub's run took 24 minutes**, as long as its slowest job. Of 48 runs 15
  failed and 11 were overtaken by the next push.
- Every day had a new project written for it, by a helper that took one to five
  hours on the same machine.

## Decision

1. **A round has five stages, each once: app 45 minutes, mend 35, read 15,
   settle 10, ship 15.** `tools/workday/round.ts` keeps the clock and the list.
   It names the ten findings that are mended and puts the others off. There is
   no command for a second reading.
2. **What a change brings in and one try does not mend is taken back out.** It is
   not mended again. An old fault that a reader comes upon waits for its turn.
3. **A day ends by itself.** After its 45 minutes `day` takes notes and nothing
   else. Developers work side by side, on projects that stand ready.
4. **One command checks a change:** `scripts/check.ts` runs the types, the tests
   that have to do with the changed files, and the new breaks. All tests, all
   walks and all breaks run on GitHub, once for the pull request as it is opened
   and once as it is merged.
   Of the tests in the running app it runs twelve files at most, and says how many
   it left. Pull request 53, tried again with it, took 156 seconds; the suite and
   the walks took nine minutes.
5. **`breaks.ts --changed` takes the entries that are new**, and no longer all
   when the list has changed.
6. **GitHub's work is split into twenty jobs**, which is what it runs at a time.
   Nothing is left out: the parts together have every test and every break.
7. **Nobody looks whether something is done.** One wait runs in the background
   and wakes whoever waits.

## Consequences

- A round finds less than the longest days did, and leaves more in
  `docs/qa/FINDINGS.md`. The next round begins from there.
- A fault in a file that `check.ts` does not connect with the change comes out on
  GitHub, a quarter of an hour later.
- That a round keeps to two hours is planned and not shown until one is worked.
  `round.ts say` gives the time of each stage, to be held against this.
