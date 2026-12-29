# ADR 0128: A test in the running app that fails has a second try, and that is said

**Status:** Accepted
**Date:** 2026-12-29
**Decided by:** the agent, after five runs on GitHub (delegated by the user's
request to review the tests as well and to shorten the audits).

Extends [ADR 0119](0119-the-everyday-tasks-are-tested-in-the-running-app.md) (tests in the running app).

## Context

- Some 260 tests press the running app, on three systems. In five runs on
  GitHub each run failed at other places. Most of what failed was mended:
  faults of the app, and tests that looked before the app was done.
- What was left was one to three tests of a run, others each time, that pass
  alone. GitHub's machines are busy, and up to eight apps run on one.
- A run that is red by accident is read as one that is always red. Then the
  real fault in it is not read either.

## Decision

- `scripts/test.ts` runs a file of `test/running.*` that failed once more, alone,
  after all others. When it passes, the run passes.
- It is never silent. What the file said the first time is printed, and the last
  lines name each file that needed its second try.
- With more than five such files nobody waits for a second try: that many are
  no accident.
- All other tests have one try. They press nothing and wait for no browser.
- A planted fault (ADR 0061) counts as missed when its test passes twice with it.

## Consequences

- A race of the app that shows once in twenty runs can pass. It is in the log,
  and a file that is named there twice is looked at as a finding.
- A run takes up to some minutes longer when something failed, and no longer
  when nothing did.
