# ADR 0092: A place on the disk is browsed for, not typed

**Status:** Accepted
**Date:** 2026-12-26
**Decided by:** the user, who asked for it ("are we using the file picker
dialog thing that lets us browse for a location? I think that would be
preferred"). How it is built was decided by the agent.

Adds the browse dialog to the surfaces of
[ADR 0032](0032-design-precedents-and-interaction-standards.md). The precedents are the
save dialogs of Windows, macOS and GNOME for what it does, and VS Code's own
simple file dialog for how it looks and is typed in.

## Context

- Opening a folder or a file used the system's dialog in the desktop app.
  Saving never did: a new file, a workspace file, an export, the list of
  changed files and a note from a template each asked for a path to be typed,
  from a folder that was not shown.
- In a browser tab a whole path had to be typed to open a folder too.
- An export could only go into the project. It is mostly made to be handed to
  somebody, so it had to be found and copied out afterwards.
- The framework, Electrobun, has a dialog to open and none to save
  (`Utils.openFileDialog` is all there is). A browser tab is given neither.

## Decision

- **No question asks for a path to be typed.** `browsePath()` shows a dialog of
  the app's own, the same on every system and in a browser tab. A test reads
  the app's questions and fails when one asks for a path.
- **Opening stays the system's dialog in the desktop app.** It has the person's
  places and network drives.
- **The name box has the keyboard.** It takes a name, a path from the folder
  shown, or a whole path, also from `~`. The arrow keys go to the folders. In a
  dialog that opens something, letters look for a name in the folder shown.
  `Escape` first leaves what was begun last: the name of a new folder, or the
  question about a file that is there.
- **A file that is there is asked about in the dialog.** A "no" leaves the
  dialog and the name as they were. `Enter` is no "yes". The disk is asked once
  more at the moment of saving, and nothing is written over without that "yes":
  a file that has come since then is left as it is, and the app says so. What
  "Save as…" writes over is kept in Local History.
- **A folder that is not there is shown as that first.** The next `Enter`
  makes it. "New folder" makes one here.
- **What belongs in the project stays in it.** A script, a note or a list of
  files can only be saved in an open folder, and the dialog says so. Read-only
  folders are refused there as well.
- **An export goes anywhere in the desktop app:** Word, HTML, CSV, a table. It
  is written whole or not at all, and never into Git's own folder. A read-only
  file is refused, a link is followed, and one that leads into an open folder
  counts as a place in that folder. A browser tab writes only in the open
  folders, or gives the file to the browser's downloads.
- **A read-only project can be exported from.** The dialog begins in an open
  folder that can be written, or in the home folder. Only a Word document from
  a browser tab needs such a folder.
- **"Save as…" (`Ctrl+Shift+S`) is new.** The open text goes under another
  name, with what was not saved yet, and that file is open from then on. The
  one it came from stays as it was saved last.
- **The settings that hold a path have a "Browse…" button.** It shows the app's
  own dialog on every system, also in the desktop app: a setting may name a
  program or a folder, and the box takes a typed path as well.

## Alternatives considered

- **Each system's save dialog, called directly.** It is what people know best,
  and has their places in it. It needs its own code for Windows, macOS and GTK,
  outside the framework, and a browser tab would still need this one. It can be
  put in front of this dialog later without changing any caller.
- **The system's dialog for the folder, then a question for the name.** Two
  steps, and the second does not show what is in the folder.

## Consequences

- `src/bun/places.ts` lists folders anywhere on the disk, names only. A browser
  tab may ask as well: it could open any folder before, and see the same.
- `src/view/PathBrowser.tsx` is the dialog, `src/shared/browsePath.ts` what is
  typed in it, `src/view/exportPlace.ts` where an export goes.
- Files hidden by Windows' own attribute are listed: Bun does not tell which
  they are. Those Windows keeps for itself are left out by name.
