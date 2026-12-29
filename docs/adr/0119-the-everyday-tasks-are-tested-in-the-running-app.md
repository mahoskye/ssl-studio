# ADR 0119: The everyday tasks are tested in the running app

**Status:** Accepted
**Date:** 2026-12-28
**Decided by:** the user asked for bold steps, for reviews of the tests as well as
the software, and for audits that take less time and find more (2026-12-28). How
is decided by the agent.

Extends [ADR 0061](0061-checking-starts-from-everyday-tasks.md), and does what
[ADR 0118](0118-what-checks-the-app-is-itself-attacked.md) found to be missing.

## Context

- Of 54 faults drawn at random in `src/view` the tests noticed 14. Two fifths of
  its lines are run by no test, most of them in components.
- Components were tested with a stand-in for the page. It makes an element of any
  name, has no layout, no focus and no selection, and takes keys that no browser
  would send. With the tables of Live Preview unable to draw, all tests passed.
- What the stand-ins cannot show was found by working days and by readers who
  pressed the app by hand: slowly, once, and by nobody the next time.
- The working days have a driver for a real browser (`tools/workday/`), and the
  app has a host that serves it to one (`src/bun/web.ts`).

## Decision

- **`test/running.*.test.ts` start the app as it is built,** with a home folder and
  a project of their own, in a headless Chromium. They press real keys and a real
  mouse, and look at what a person sees and at the files on the disk. Nothing in
  them stands in for anything but the agent's model.
- **They run with all the others,** by `bun scripts/test.ts`, on Linux, Windows and
  macOS. The browser is the one that the machine has: Chrome, Chromium or Edge.
  Nothing is installed for it.
- **They begin with the everyday tasks** of [docs/qa/README.md](../qa/README.md) and
  do a piece of work each, not a click each. A start costs two to four seconds.
- **They wait for what they look at,** never for a time, and a failure prints the
  screen as text and the path of a picture.
- **The page is built once for each state of the source,** as it is released, and all
  test files share it. A deliberate break in a copy of the project
  (`scripts/breaks.ts`) has its own, and one that cannot be built does not count as
  noticed.
- **The tests of a file share a browser.** Each has the app, the folder and the home
  to itself, and the browser's storage is emptied before it. To start a browser for
  each test, or a new profile, cost more than most tests did. After a test that
  failed the next one has a new browser.
- **The browser draws the page at a fiftieth of its size** until a picture or the
  wheel needs it whole. Drawing was two fifths of the page's work, and the page does
  not notice.
- **Two apps run for each processor, twelve at most,** after the other tests: they
  wait for most of the time.
- **What a stopped run leaves is cleared:** its helpers end when it does, and folders
  and pages are gone a day later.
- Rules, limits and odd inputs stay with the tests of functions, which are a
  thousand times faster. A stand-in for the page is not written anew.

## Consequences

- The suite takes longer, and a machine without a Chromium cannot pass it. The four
  jobs on GitHub that try the breaks have a quarter of them each.
- What only the desktop app has (windows, the recycle bin, the system's dialogs)
  is still for the self-tests ([terminal and self-test](../features/integrated-terminal-and-selftest.md)).
- A reader or a working day that finds something in the app leaves a test here.
