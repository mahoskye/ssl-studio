# ADR 0105: A lock on a folder stays until it is taken off

**Status:** Accepted
**Date:** 2026-12-27
**Decided by:** the agent, in the audit of 2026-12-27.

Adds to [ADR 0056](0056-multi-root-workspaces.md) and
[ADR 0093](0093-what-a-change-leaves-behind-is-said.md). Both stand.

## Context

- A folder can be locked, so that nothing is written to it: a copy of what runs
  in production, or somebody else's project.
- The lock was kept in a workspace file, and since ADR 0093 with folders that
  are open together. A folder that was open alone, which is the usual case, had
  lost it the next time it was opened. Nothing said so.

## Decision

- **A folder that is locked is locked when it is opened again,** also alone.
  This computer keeps it, in the app's own state, as it keeps the folders that
  are open together. A name that was given to the folder is kept in the same
  place.
- **It stays when the folder is not the first one any more,** and when the
  folders are saved as a workspace file. The file has its own lock from then
  on.
- **It is taken off where it was put on:** `Toggle Primary Folder Read-Only`,
  the lock in the status bar, or the folder's menu.

## Consequences

- On another computer the folder is not locked. A lock that is for everybody
  belongs in a workspace file.
- Opened as a second folder beside another one, it is what it was there.
