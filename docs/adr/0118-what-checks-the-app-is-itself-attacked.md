# ADR 0118: What checks the app is itself attacked, with faults its writer has not seen

**Status:** Accepted
**Date:** 2026-12-28
**Decided by:** the user asked that reviews are not limited to the software but
look at the tests as well, and that audits get shorter and better by a quarter
(2026-12-28). How is decided by the agent.

Extends [ADR 0061](0061-checking-starts-from-everyday-tasks.md) and
[ADR 0077](0077-a-working-day-is-worked-on-standing-projects-and-judged-by-running-it.md).

## Context

- **Breaks.** Each of the 1,413 deliberate breaks in `test/breaks.ts` is noticed
  by the test that it names. Somebody else then drew 165 faults at random in the
  source, by a fixed seed. The tests noticed 80 of them (48 %): 71 % in
  `src/shared`, 47 % in `src/bun`, 26 % in `src/view`. A file with breaks did no
  better than one without.
- **Why.** Of the 85 that passed, 33 were in code that no test runs, and 52 in code
  that a test does run without looking at what comes out. In 11 of 60 tests drawn
  at random what the title promises could be broken with the test still green.
- **The checks of a working day** were proven as ADR 0077 asks. Of 100 faults that
  a stranger planted against the papers, 37 passed.
- A break is written together with the test that notices it. It says that one line
  is held, and nothing about the line beside it.

## Decision

- **A break stays what it is:** the proof that something that once went wrong is
  held. "All noticed" is no longer given as a measure of the tests.
- **The measure is the share of random faults that no test notices,** on a draw
  that nobody has written tests for. The faults of a draw that has been read are
  used up: the next measure takes another seed.
- **Who judges a set of checks has not written it.** That holds for the tests of a
  mend, for the checks of a working day, and for the judgement which faults make
  no difference that anybody can see.
- **A new test is broken twice before it is kept:** as its title says, and by a
  small slip (one more, `<=` for `<`, a call left out). It looks at all that comes
  out, has one uneven example, presses what a person presses, and runs the app's
  own code. A stand-in refuses what the real thing refuses.
- **A check of a working day** follows the five rules in
  [WORKDAY.md](../qa/WORKDAY.md#what-a-check-must-stand).

## Consequences

- The figure is low and will be said as it is. What brings it up is `src/view`:
  components that are mounted, and pressed.
- A draw of 165 tells a change of about eleven points from chance, and no less.
- Tests that only read the source as text (271 of some 6,500) fail for a right
  change as well as for a wrong one. They go as their subject is worked on.
