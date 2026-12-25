# ADR 0081: What the agent changes is saved as it is made

**Status:** Accepted
**Date:** 2026-12-25
**Decided by:** the user, after the second round of working days
([ADR 0077](0077-a-working-day-is-worked-on-standing-projects-and-judged-by-running-it.md))
showed what an unsaved change costs.

Changes one point of [ADR 0076](0076-the-agent-works-in-the-open-files.md):
"nothing is saved until you save". The rest of it stands.

## Context

- A new file of the agent's was on disk at once, with its first draft. Each
  change after that was in the editor only, also after Keep.
- A test runner, a command in the terminal and Git read the disk. Two developers
  of three ran the old text and looked for a fault in the new one.
- The agent has no way to tell that a run it is told about was of an older text.
- Its tool for new files refused to write over one, its own draft of the same
  turn included. Whole scripts were written and thrown away.

## Decision

- **An edit of the agent's is saved as it is made,** so what runs is what the
  screen shows.
- **Unsaved work of yours is not saved for you.** In a file that has some, the
  agent's edit stays in the editor beside it. The tab shows that it is unsaved,
  and the agent is told that nothing that runs has the change yet.
- **Undo is saved too,** where the edit was. It asks first, as before, when you
  typed in the file since.
- **"Format on save" is honoured** as you have set it. The agent is told when it
  changed what it wrote.
- **Local history gets both ends of a change,** the file as it was before the
  first edit and as it is when you keep it. A version for each edit would push
  your own out: it keeps a hundred of a file, and a turn can have eighty edits.
- **The agent may write a file anew that it made,** as long as the file is as it
  left it. Undo works as for any change. Once you have typed in it, the agent has
  to read it and change it by passages.

## Consequences

- Keep no longer decides what is on disk. It ends the question, and Undo is gone
  with it. What was there before is in local history.
- A tool that watches the folder runs at each edit, half-done ones included.
- Which files the agent made is known until the app is closed. After that, one
  that was kept is a file like any other.
