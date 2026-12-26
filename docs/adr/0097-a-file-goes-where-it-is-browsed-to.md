# ADR 0097: A file goes where it is browsed to, and its links go along

**Status:** Accepted
**Date:** 2026-12-26
**Decided by:** the agent, in a working day, after the user's wish that files
and folders are browsed for.

Extends [ADR 0092](0092-a-place-on-the-disk-is-browsed-for.md).

## Context

- Moving a file took a drag, or cut and paste, over folders that were not in
  sight. "Move" in the command list offered the trash.
- A Word file that was open could not be imported from where it was. The import
  asked for the file again, and had four folders to put it in. The links in it
  led nowhere afterwards.
- `docs/rec` typed in the dialog was "not there" until the whole name stood in
  it. `docs/incidents`, as the app writes every path, was looked for inside the
  folder shown.

## Decision

- **"Move to folder…" is in the menu of a file, of a folder and of several,** and
  in the File menu and the command list for the open file. The folder is
  browsed for.
- **The open Word file or page is the one that is imported.** The Markdown goes
  beside it, to one of the usual folders, or to one that is browsed for.
- **The links of an imported document lead where they led.** Links to it are
  offered to lead to the Markdown.
- **Only a link that led somewhere is offered to follow a move,** and the
  question names it. One that was broken before is not the move's doing.
- **The Docs panel names what is no Markdown,** and imports it from there. What
  was exported is not in that list.
- **A path is followed while it is typed.** One that leads nowhere from the
  folder shown is looked for from the top of the project.
