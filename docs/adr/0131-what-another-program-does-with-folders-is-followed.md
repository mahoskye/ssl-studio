# ADR 0131: What another program does with folders is followed

**Status:** Accepted
**Date:** 2026-12-29
**Decided by:** the agent (delegated by the user's request to resolve all open
findings).

Extends [ADR 0127](0127-a-replaced-folder-starts-the-language-server-anew.md)
(a replaced project folder).

## Context

- A project folder may be a link, and another program may turn the link to
  another folder. Where it leads was asked once, when the folder was opened. The
  check that keeps the app inside its folders went by that answer, and refused
  every file from then on.

## Decision

- **A link that a project folder was opened by is followed.** Where it leads is
  asked again when the app looks at its folders: on coming back to the window, and
  when a folder comes to the project or goes. Until then the files are refused.
- **A link that has come since is not.** Where a folder stood when the project
  was opened and a link stands now, everything that lies elsewhere stays refused.
  Otherwise whoever can write in a project could lead the app out of it. The
  project is opened again to follow such a link.
- **Everything goes by the one answer**: the check, the read-only folders, the
  local history, which folder lies in which, and the hold a window has on its
  folders. Git is asked again as soon as the folder is another place.

## Consequences

- Each of the folders a link leads to by turns has its own local history and its
  own unsaved text.
