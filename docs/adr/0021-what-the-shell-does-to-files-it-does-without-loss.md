# ADR 0021: What the shell does to files, it does without loss

**Status:** Accepted
**Date:** 2026-11-19
**Decided by:** the agent's draft, written from steps 5 to 7 of
[the audit's build plan](../VSCODE-AUDIT.md#the-build-plan) and two
reviews of them. The user went through it on 2026-12-24 and asked for one
change: files are copied to and from the system's file manager.

Under [ADR 0009](0009-nothing-is-lost-or-destroyed-without-a-say.md),
[ADR 0002](0002-text-is-the-source-of-truth.md) and
[ADR 0019](0019-a-file-is-written-back-in-what-it-was-written-in.md).

## Context

- The shell learned to do to files what VS Code's does: copy, cut and
  paste them, drag them, open any kind of them, change their line ends,
  and replace text across many of them at once.
- Each of these can destroy work in one gesture, and most of them act on
  files that are not open, where there is no undo.

## Decision

- **Nothing is written over.** A move onto a name that is taken is
  refused. A copy beside its original takes the name "… copy". A copy
  that fails part of the way is taken away again.
- **A move is a rename.** Open tabs, their unsaved edits, the places to
  go back to and the links in the working documents follow it, and the
  language server is told.
- **A drop asks; a paste does not.** A drop is easily a slip of the hand.
  A paste was asked for twice already.
- **Files are copied to and from the system's file manager.** What is
  copied or cut in the tree is put on the system's clipboard as files, and
  files copied in File Explorer, Finder or a Linux file manager can be
  pasted in the tree. What was copied last is what is pasted.
- **Another program only ever gets a copy, and so does the tree.** A cut is
  offered outside as a copy, so that no other program moves a file of the
  project away unseen. Files that were cut outside are copied in, and their
  originals stay where they are.
- **A pasted file is the file.** It is copied byte for byte and nothing is
  converted. A Word or HTML file that is dropped still becomes Markdown.
- **A file that is not text is never read as text.** A picture is shown;
  other bytes say what they are. The backend refuses to write text over
  either, so that no part of the app can do it by mistake. An editor may
  save the text it opened.
- **Changing line ends is an edit.** It can be undone, it is kept only by
  saving, and "Revert" takes it back with the rest.
- **A replace across files shows every change before it makes any,** and
  makes none until it is confirmed. It is made only in a file whose text
  is still the text that was searched: the search takes a mark of each
  text it finds a match in, and the replace compares it, under the
  file's write lock on disk and against the editor's text in an open
  file. A file that has changed since is left as it is and named, and is
  replaced after a new search. The expression that is searched for is
  run by the backend only, under its time budget, for files on disk and
  for unsaved text alike. A search that ran into its limit, or out of
  time, refuses the replace.
- **A replaced file has a way back.** Every file that is written goes
  into its local history first, as it was. A file with a tab is changed in
  the editor, where undo takes it back as well.
- **A file with unsaved changes is never saved by the way.** A replace
  changes it in the editor and leaves it unsaved, and says so.
- **A file's text is never another file's.** What the app read of a file
  without opening a tab on it (a definition peeked at, a search's
  results) is let go when that file is removed, moved onto or opened,
  and the file is then read as it is, so that what comes to be at its
  path is shown with its own text. Where a file that is gone still holds
  edits nobody saved (a rename across files makes them), nothing is put
  at its path until they are saved or given up.

## Consequences

- A file with a zero byte in its first 8000 bytes cannot be opened as
  text here, even when it is text in an encoding this does not know.
  UTF-16 without its mark is the one exception: it opens as it did.
- Single results can be left out of a replace. They are known by their
  lines in the text that was searched, which is one reason why a text
  that has changed since is not replaced.
- A file edited between a search and its replace needs the search again
  before it is replaced.
- Local history grows by a snapshot or two for each file a replace
  writes.
- Files are on the system's clipboard only in the desktop app. In a browser
  a page is not given them, and cut and paste stay inside the tree there.
- On Linux it needs `xclip` or `wl-clipboard`. Without either, cut and paste
  stay inside the tree.
- The backend copies in only what it has just read from the clipboard, so
  that no page can name a path outside the project and have it copied.
- All of this rests on the app hearing of changes made by other
  programs, and it does not hear of all of them: see
  [the audit](../VSCODE-AUDIT.md#looked-at-and-not-checked).

## Changes to this draft

A decision is superseded, not rewritten. This one has not been accepted,
and was changed while it was a draft; what changed is kept here.

- 2026-11-19, with the fixes of the review of steps 7 and 8 (`d55c814`):
  "A replaced file has a way back", the rule about replacing, and two
  consequences were rewritten.
- 2026-11-19 (`a8c8fbf`): the rule "A file's text is never another
  file's" was added, with the consequence about changes made by other
  programs. Its text was rewritten twice more as reviews found cases it
  did not cover (`0b5b593`, `ae3e4d2`).
- 2026-11-19, with the fixes of the review of `defb4df`: this section.
- 2026-11-25, with the fixes of audit pass 4: the rule about replacing.
  It said that what is replaced is what is in the file when the replace
  runs. With single results left out, that replaced the very result that
  had been left out once a line had been added above it. It also now
  says where the expression is run: run in the window over unsaved text,
  one that never ends froze the window. The consequence about leaving
  results out was no longer true and is corrected; the one about a file
  edited in between is new.
- 2026-12-24, on the user's word: files go to and come from the system's
  file manager. It said that what is cut or copied is the app's own.
