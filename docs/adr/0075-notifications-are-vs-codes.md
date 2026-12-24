# ADR 0075: Notifications work as they do in VS Code

**Status:** Accepted
**Date:** 2026-12-24
**Decided by:** the user, who found the notices oddly placed and asked for
them to be brought in line with VS Code, and who could not tell from one of
them what had happened (2026-12-24).

Adds to [ADR 0032](0032-design-precedents-and-interaction-standards.md): VS Code
is the precedent for the window around the editor, and this is that part of it.

## Context

A notice stood at the corner of the window, except when the Agent panel was
open: then it was lifted above the box one types in, into the middle of the
conversation. An ordinary notice was gone after four seconds and could not be
found again. An error stayed until it was closed, so errors piled up.

## Decision

- Notices stand at the lower right corner, just above the status bar, whatever
  is open. They are at most 450 px wide, the newest on top, three at most.
- A notice leaves the screen after ten seconds. It does not while the pointer
  is on the notices, or while another window is in front. An error that offers
  something to do stays, and so does a notice of something that is still so.
- What left the screen is not lost. A bell at the end of the status bar opens
  the list of all notices that were not cleared, and has a dot when one of them
  left unseen. `Show notifications` in the command palette opens it too.
- `Esc` hides the notices on screen. The X clears one for good.
- A notice says what happened, to which file, and what can be done now, in
  plain words. "The agent could not put the errors right. The proposal is as it
  was" was none of these.
- What the language server found in proposed code is one line above the
  comparison: how many errors and warnings. It opens into a list, and each row
  leads to its line. A note from the agent has a line that says what it is.

## Consequences

- A notice can cover the lower part of the Agent panel for ten seconds, the
  Send button too, as it does in VS Code. `Esc` or the X takes it away.
- Output still has every notice, for copying.
