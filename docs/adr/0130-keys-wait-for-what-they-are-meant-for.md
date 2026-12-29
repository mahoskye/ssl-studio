# ADR 0130: Keys wait for what they are meant for

**Status:** Accepted
**Date:** 2026-12-29
**Decided by:** the agent, in the mending of the findings that were still open.

Extends [ADR 0121](0121-the-keyboard-is-brought-back-at-once-to-where-one-was.md), and changes one of
its consequences.

## Context

- Some boxes and lists open only when something has been asked: the language
  server for a rename, git for the branches, the disk for a file. Until then
  the keyboard is where it was.
- Whoever knows the keys does not wait for that. The new name after F2 was
  written into the script, and with Ctrl+A in between it replaced the whole of
  it. The first letters of a branch were lost, and Enter took the branch one is
  on. What was typed after Enter in "Go to file" went into the file one was in.

## Decision

**One place holds the keys** (`src/view/typedAhead.ts`). What opens a box, a list
or a file late says so with `keysWaitFor`. Keys that are pressed from then on wait,
and are pressed again in their order as soon as what they are meant for has the
keyboard.

- **What waits** is what writes, edits or goes through a list: characters, the
  arrows, Enter, Backspace, Ctrl+A, and what is pasted.
- **A shortcut does not wait.** Ctrl+S saves at once. Where it opens a box of its
  own, the keys that wait are let go of: they were not for that one.
- **Escape and a press of the mouse let go of them.**
- **They are never written somewhere else.** Where the box does not come, since the
  name cannot be changed or there is no repository, they are let go of. To give
  them back to the script would write a name into it that nobody sees there, and
  with Ctrl+A in front would replace it.
- **They wait five seconds at the most.** After that they are let go of, a notice
  says so, and what is typed then goes where the keyboard is.
- **An input method, and an accent that waits for its letter, are not held.** Only
  the browser can go on with them. They go where the keyboard is, as before.

## Consequences

- A key that the page presses again does by itself nothing that a browser does for
  a key. The module writes the letters itself, through the code editor's own
  command in a script, and with the browser's editing commands elsewhere.
- What opens late needs one word, `keysWaitFor`. Work that goes on after its list
  has closed has to be outside it, or hold no keys: they are given as soon as the
  list has the keyboard.
- `test/running.typed-ahead.test.ts` presses the keys with no pause, with a language
  server that is late, and with one that never answers.
- Work that asks which repository first, and then something else, says
  `keysWaitOn` after the first answer: what is typed on is for the second list.
