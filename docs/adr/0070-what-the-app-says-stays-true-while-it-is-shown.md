# ADR 0070: What the app says stays true while it is shown

**Status:** Accepted
**Date:** 2026-12-23
**Decided by:** the user asked for the open findings to be settled in the way
that fits the project. The rules are the agent's; the user went through
them on 2026-12-23. That every notice is kept, and that a new file is plain
text, is the user's.

Adds to [ADR 0032](0032-design-precedents-and-interaction-standards.md),
[ADR 0064](0064-the-keyboard-stays-where-the-work-is.md),
[ADR 0066](0066-an-import-shows-what-differs-before-it-changes-a-ticket.md)
and [ADR 0067](0067-code-opens-alone-and-a-question-says-what-goes-with-it.md).

## Context

- Many of the findings were one fault: a sentence on screen that had stopped
  being so. A conflict that was settled, a server that runs again, three
  unsaved files of which one was saved. A developer then checks by hand what
  the application had already said.
- Others were small acts that did less than the tools the application follows:
  a new file no check reads, `Tab` that leaves the table, no command for the
  theme.

## Decision

### What is said

- **A notice about a state goes when the state does,** and one that counts
  counts down. It can carry the one act that settles it, such as `Restart`.
- **Not checked is not "no problems".** With the server down or silent,
  Problems says that the code is not checked, and a format or fix that was
  asked for says why nothing came.
- **A file that is gone from the disk is marked on its tab** while it is open.
  With unsaved edits in it a notice says so too, and that saving puts it back.
  So also when its folder was moved.
- **Save all goes on** past a file whose question was canceled, and names what
  is still unsaved.
- **A rename says where the old name is still written:** in comments of the
  files it changed, and in the plans that name both the script and the
  procedure. It changes neither, since both are prose. A plan is read for its
  words, not for the marks of its format.
- **Notices keep clear of the agent's `Send`.**
- **Every notice is kept in Output,** not only the errors. What stays true until
  somebody sees to it is in Health as well, for as long as it is so.

### What a common act does

- **A new file is plain text,** as in VS Code. Its language mode is chosen in the
  status bar or by the name it is saved under. "New script" starts one in SSL.
- **`Tab` goes from cell to cell,** and `Enter` after it to the first column
  that was typed in, as in Excel.
- **"Color Theme" is a command,** with a list to search, as in VS Code. The
  theme changes once one is chosen, not while the list is walked.
- **A file opens at the place it was left,** also after a restart.
- **No panel opens by itself where a document would keep less than 340 px.**
  Asked for, it opens. "Reset the layout" goes back to this.

### Tickets

- **Acceptance criteria of an imported ticket become its checklist** when it
  first comes in. What is no criterion, such as what introduces the list,
  code or a table, stays as it is written: no word is lost. A later import does
  not touch the list.
- **A blocked or on-hold ticket is waiting, not set aside.** It is in the
  readiness overview, is not ready, and still blocks what waits for it.
- **A question whose answer became a decision is answered,** with the date.

## Consequences

- Comments and plans that keep an old name are still changed by hand.
- Plans are found by the script's name in them: a plan that names neither the
  script nor the procedure as they are written is not found.
- A file deleted on disk with no unsaved edits gets the mark and no notice.
- SSL typed in a new file is not checked until its language mode is chosen or it
  is saved.
