# ADR 0107: The agent writes anew what it has read whole

**Status:** Accepted
**Date:** 2026-12-27

Changes one point of
[ADR 0081](0081-what-the-agent-changes-is-saved-as-it-is-made.md): that the
agent writes only those files anew that it made. The rest of it stands.

## Context

- On four working days the agent wrote nine whole texts for files that were there
  already, of 15 to 325 lines. Each was refused and thrown away.
- On the eighth day a script of 680 lines was to be split. The new scripts were
  right. The old one could not be made small: to take a part out, `edit` wants
  all of it repeated word for word. The script stayed broken.
- Large passages are rare otherwise: 2 of 145 edits had 40 lines or more.
- The rule was there so that nobody's code is replaced by who has not seen it.

## Decision

- **A file that somebody else wrote may be written anew by an agent that has read
  every line of it,** in this turn and as it is now. A line that was too long to be
  shown to its end has not been read.
- **What it was not told is said:** that it has not read the file as it is now,
  or from which line on.
- **The answer says what is gone:** how many lines of the old text are nowhere in
  the new one, the first twelve of them, and that they can be put back.
- **All else stays as for an edit.** What the person changed in this turn is not
  touched (ADR 0094). The change is marked, compared, kept or undone as any other.

## Consequences

- An agent can drop code of a script it has read. The count, the comparison and
  Undo are what shows it, and what the language server finds wrong since.
- Its own edits do not make it read the file again. An edit of the person's does.
- The next question starts anew: what was read for the one before does not count.
