# ADR 0139: Unsaved text that a turned link left behind is told of

**Status:** Accepted
**Date:** 2027-01-02
**Decided by:** the agent, in the mending of the findings that were still open.

Extends [ADR 0131](0131-what-another-program-does-with-folders-is-followed.md).

## Context

- Unsaved text is kept with the folder on the disk, not with the link that it was
  opened by. A link that is turned while the window is open takes the text along.
- Turned while the app was closed, or a moment before, it led to a folder with
  nothing kept: no tabs, no text, and not a word. The text was still there.

## Decision

- **Where a link leads is noted** in the app's own state folder when its folder is
  opened, and when the window follows a turned link.
- **If it leads elsewhere at the next start, and unsaved text stayed with the folder
  before, that is said once**: where the link led, which documents, and that opening
  that folder brings them back.
- **Nothing is moved or merged by itself.** The two folders may be two states of one
  project, and text typed over the one does not belong in the other unasked.

## Consequences

- A start after the first one with this version is the earliest that can be told of:
  before that nothing was noted.
- A folder without a link on its way is never noted, and nothing is written for it.
