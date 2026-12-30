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
- A folder within a project may be swapped whole, renamed or taken away. The
  system then names the folder, and no file that is gone with it. Windows does
  not name the files that came either. The language server kept what was gone.
- In a worktree, or a folder below the top of its repository, git's own files lie
  outside the open folder. Of those only the folder git keeps for it was watched,
  and the list of stashes is not directly in it.

## Decision

- **A link that a project folder was opened by is followed.** Where it leads is
  asked again when the app looks at its folders: on coming back to the window, and
  when a folder comes to the project or goes. Until then the files are refused.
- **A link that has come since is not, wherever on the way it stands**: in the
  place of the folder, of one above it, of the folder a link leads to, or on the
  way to where a turned link leads now. The whole way is looked at, link by link.
  Each link on it must have been on it when the folder was opened. Otherwise
  whoever can write in a project could lead the app out of it. The files stay
  refused, and git does nothing there. The project is opened again to follow such
  a link.
- **Everything goes by the one answer**: the check, the read-only folders, the
  local history, which folder lies in which, and the hold a window has on its
  folders. Git is asked again as soon as the folder is another place.
- **Of a folder within a project that came, went or got another name the language
  server is told as of a folder**: it forgets what was in it, and reads what is
  there. It is not started anew, as it is for a project folder: a checkout in a
  terminal makes and removes many folders. The app looks into such a folder once,
  when the system names it, and keeps no list of its own.
- **The server is told of no link this way.** It would read the scripts that the
  link leads to, wherever they are.
- **The one folder that holds the list of stashes is watched as well**, without
  the folders in it. Branches and tags made in a terminal are not told of there.

## Consequences

- Each of the folders a link leads to by turns has its own local history.
- Unsaved text and the open tabs are kept with the folder that is there. When a
  link is turned, what is unsaved is kept with the new folder as well, and a save
  asks which of the two texts is meant. The copy with the folder before stays.
- While the server reads a large folder again, a rename may leave out callers in
  it, as after a checkout of many files.
