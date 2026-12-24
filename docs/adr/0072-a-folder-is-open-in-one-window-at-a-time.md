# ADR 0072: A folder is open in one window at a time

**Status:** Accepted
**Date:** 2026-12-23
**Decided by:** the user asked for this loss to be mended. The rules are the
agent's, after VS Code; the user went through them on 2026-12-23 and kept them.

Supersedes one point of
[ADR 0042](0042-closing-keeps-unsaved-work-and-asks-nothing.md): "One window
to a folder is assumed." Adds to [ADR 0056](0056-multi-root-workspaces.md) and
[ADR 0071](0071-on-windows-it-is-a-windows-program.md).

## Context

Starting the app a second time opened a second window on the same folder, with
nothing said. Both windows kept their unsaved text in one place, by the
document's name. With the same file open in both, or an `Untitled-1` in each,
the window that wrote last won, and the other's work was gone when the folder
was opened again.

## Decision

- **A folder that is open in a window is not opened in another.** The window
  that has it comes to the front, as in VS Code. This holds for Open Folder,
  the Recent list, New Window, a workspace file and a second start of the app.
- **A second start with such a folder opens no window.** One that was asked
  from a window that is open leaves that window as it was, and says where the
  folder is.
- **A folder added read only is shared.** Nothing in it can be edited, so
  nothing in it is lost. The first folder of a workspace is held even when it
  is read only: documents that have no file yet are kept with it. A folder that
  is made writable, or the first, is held from then on.
- **A window that has the folder and does not answer is named,** and the folder
  stays closed here. Opening it all the same would bring the loss back.
- **The browser host keeps its unsaved text apart from the app's,** so the two
  may have one folder open. A second browser host on that folder is refused.

### How a window holds a folder

By a lock of the operating system on an empty file in the state folder (taken
through SQLite, which Bun has built in). The system lets go of it when the
program ends, also when it crashes or is stopped, so no folder is held by a
window that is not there. A list of process numbers would have needed clearing
up and could name another program by chance.

The window that is asked is told by a file beside the lock, which it takes away
once it is in front. That works the same on every system, and needs no port.

## Consequences

- Two windows can no longer be opened side by side on one folder. The editor
  splits instead, and another branch has a folder of its own as a worktree.
- Two workspaces that share a writable folder are not open at the same time.
  Mark the shared one read only in either.
- A folder inside another is a folder of its own: opening `project` in one
  window and `project/scripts` in another is allowed. Each has a place of its
  own for unsaved text, so neither writes over the other's.
- Where the state folder cannot be written, no folder is held and none is
  refused. No unsaved text is kept there either, and that is said.
- Text the browser host kept before this is not looked for in the new place.
