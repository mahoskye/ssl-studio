# ADR 0138: Problems lists the files that are not open apart

**Status:** Accepted
**Date:** 2027-01-01
**Decided by:** the user asked for the findings of closed files in Problems. How they
are shown is the agent's.

Adds to [ADR 0049](0049-the-status-bar-starts-with-the-services.md) and
[ADR 0070](0070-what-the-app-says-stays-true-while-it-is-shown.md).

## Context

- After a procedure was renamed by hand, or by a pull, its callers in closed scripts
  were told of nowhere until somebody opened them.
- The language server answers for closed files since 0.40.0, when it is asked
  (`ssl/workspaceDiagnostics`).
- It gives all that opening each file would show. In an old project that is thousands
  of findings of style, and the two of the file being worked in would be lost in them.
- It costs time. A made-up project of 4,600 scripts took 6 to 22 seconds, in parts of
  a tenth of a second.

## Decision

- Problems has a part of its own for them, **Files not open**, under the open files. It
  is folded, with how much there is in its line. A word or a rule that is looked for
  unfolds it.
- The counts on the tab and in the status bar stay those of the work at hand. Their
  tooltips tell of the closed files too, while Problems is shown.
- The server is asked only while Problems is shown: then, and once a file, a tab or the
  style has changed and been still for a moment. A newer look ends the one before.
- What was found stays until the new look is whole. With the server away it goes, since
  Problems then says that nothing is checked.
- Findings are drawn for the first files up to 1,000, and a line says of how many.

## Consequences

- Somebody who never opens Problems is not told. Health still counts a call to a script
  that is not there.
- An edit that is not saved starts no new look.
- A broken call is one warning among the others. To see only those, filter by
  `unknown_procedure`.
