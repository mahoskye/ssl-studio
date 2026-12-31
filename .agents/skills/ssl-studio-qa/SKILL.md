---
name: ssl-studio-qa
description: Checks SSL Studio by doing everyday SSL tasks in the running app, proving that tests notice a broken feature, and having a separate checker look at what changed. Use when asked to run the QA process, check or harden a feature, verify a change before it is merged, or judge whether tests are any good. Replaces the feature-assurance plugin in this repository.
---

# Checking SSL Studio

The rules, the ranks and the tasks are in `docs/qa/README.md` (ADR 0061).
Read it first. This file is how to carry out a round.

## 1. Settle the scope

- See what changed: `git diff --stat main...HEAD` and the uncommitted work.
- Name the everyday tasks that the change touches, usually one to four. With
  nothing changed, ask the user which tasks matter now, or take the ones that
  were checked longest ago.
- Read the open findings for those tasks, so as not to report them again.
- Tell the user the tasks in one line before starting.

## 2. Prove the tests

```bash
bun scripts/breaks.ts --new       # those that this branch added or reworded
bun scripts/breaks.ts --changed   # and those of the files it touches
```

- `MISSED` is a finding: the test does not hold what it claims.
- For each thing the change adds that a developer relies on, add a break to
  `test/breaks.ts`, see it `MISSED` or without a test, write the test, and
  see it `noticed`.
- Break what the developer would notice ("Hover shows nothing"), in the app's
  code. Do not break a helper that only the test calls.
- Prefer a test that asks the real language server (`test/pinnedFormatter.ts`)
  over a made-up answer.
- A test that reads the source as text does not count, though it fails.
- Before a new test is kept, break the code twice: as the title says, and by a
  small slip beside it (one more, `<=` for `<`, a call left out). Look at all that
  comes out (text, cursor, what is said, where the keyboard is), take one uneven
  example, press what a person presses, and wait for what you look at.

Then the usual checks (`ssl-studio-testing-and-git`).

## 3. Do the tasks

Start an instance of its own, with its own settings and a copy of
`examples/due-dates` (`ssl-studio-visual-verify`). Do each task by keys and
clicks. After each, look at the screen and at the files on disk.

- A preview that is hidden draws about one frame a second. What depends on
  a quick redraw, such as the rename box taking the keyboard, can fail there
  and nowhere else: click into the box and wait three seconds before typing.
  Make sure before calling it a defect.
- Never send a prompt to a paid model. Never touch the user's own instance,
  settings or clipboard without asking.

## 4. Have it checked by somebody else

The one who checks looks at the tests of the change as well, with wrong versions of
their own (ADR 0118).

For a change that a developer will notice, give a fresh agent the text of
[references/checker.md](references/checker.md), with the tasks and the branch
filled in. One agent is enough. It may not change files, and you do not tell
it what you found or expect.

## 5. Decide, mend, stop

- Do again what the checker reports before you believe it.
- `P1`: mend it in this round, test first. `P2`: mend it when it belongs to
  the change, and otherwise write it down. `P3`: write it down.
- What should happen is unclear: ask the user.
- After a mend, check that mend and its task again, and nothing wider. After
  the third pass stop, and ask the user what is next.

## 6. Finish

- Bring `docs/qa/FINDINGS.md` up to date. Where behaviour changed, change the
  spec too.
- The map in `docs/features/README.md` shows how many IDs have a break. The
  suite says what the number should be.
- Tell the user, in this order: what was found, worst first; what was mended;
  what was not checked. Do not give the number of tests as proof of anything.
