# Open findings

What checking has found and nobody has mended, worst first
([how it is ranked](README.md#how-harm-is-ranked)). An entry goes when its
mend is in, with a test and, for something a developer relies on, a break in
`test/breaks.ts`.

**Seen by** says how sure it is: *app* was done in the running app, *report*
comes from a checker's run in the app and has only been compared with the
code since, *server* was asked of `starlims-lsp` directly.

## P1

None open.

## P2

- **Once, a start on Linux hung and the whole desktop with it.** The pointer
  moved and nothing answered for seven minutes, until the app was stopped. Its
  log ends at "GlobalShortcut event loop failed to initialize", before there
  was a window: the framework could not open its second connection to the
  display, as when a program holds the display for itself. Which one did is not
  known. Some 190 starts in a nested display did not bring it back. A way out
  is another console (`Ctrl+Alt+F3`) and stopping the app there.
  *Seen by: app on Linux (X11), 2026-12-23.*

## P3

- **F2 once opened no box for the new name.** The cursor was in the editor, nothing
  was said, and the same test passed when it was run again.
  *Seen by: a test in the running app on macOS, 2026-12-29.*
- **Opening a document puts the terminal away.** The bottom panel is remembered for
  code and for documents apart ([ADR 0027](../adr/0027-folio-bento-shell-and-oklch-themes.md)),
  so `README.md` after a script closes it. Once, a command meant for the shell was
  typed into the document, after a click that had missed. It was decided so, and is
  for the user to change.
  *Seen by: app, 2026-12-24.*
- **The window is white for some 0.7 s as it opens on Windows,** also in a dark
  theme, while the system's browser part starts. After that the app draws its
  frame in the last colours. The framework has no setting for the colour.
  *Seen by: app on Windows, 2026-12-23.*
- **The start on Windows takes about 3 s.** One second of it is the page's files
  (8.6 MB) handed over one after another by the framework, some 65 ms for each
  MB. What is left to take out of them is the panels that are not open.
  *Seen by: app on Windows, 2026-12-23.*
- **After a crash the tabs may be those of some minutes before.** Which files are
  open is kept in the page's own store, which the system's browser part writes
  to the disk at a limited rate. Unsaved text is kept apart and at once, and
  comes back with its file.
  *Seen by: app on Windows, stopped from outside, 2026-12-27.*
- **A short script scrolled the line being written out of sight** once: 16
  lines, scrolled to the end under the sticky line. Three tries to repeat it
  failed: typing brought the line back below the sticky line each time.
  *Seen by: report, 2026-12-23.*
- **`ExecFunction(sName: …, aParameters: …)` stands on almost every line** as
  parameter hints, always the same two words, and `DoProc` has two of its own.
  `starlims-lsp` 0.39.0 gives them whatever the least number of parameters is
  set to. To be asked of the server: hint the target's own parameters, not
  the dispatcher's.
  *Seen by: app, 2026-12-25, and the server's code.*
- **A release's list of scripts breaks the table rule** when a script's name is
  longer than 20 characters (`Reports.CalibrationSheet`), and a name cannot be
  made shorter. The rule is [ADR 0008](../adr/0008-a-table-in-documentation-has-at-most-four-columns.md)'s,
  and is for the user to change.
  *Seen by: app, 2026-12-25.*
- **A test script with more than 12 small procedures is told to check what it is
  responsible for.** The note is the style guide's, by way of the server, and
  has no exception for tests.
  *Seen by: app, 2026-12-25.*
- **A tab stays on an empty line that is saved with the cursor on it.** Enter indents the
  next line, and leaving the line takes the indent away again, but saving before
  leaving it writes the tab. VS Code does the same unless told to trim.
  *Seen by: app, 2026-12-25.*
- **A call to a procedure that no longer exists is told of only in an open file.** After
  a split or a rename by hand, callers in closed scripts are in Problems nowhere, and
  neither is a class field that is gone. To be asked of `starlims-lsp`: diagnostics for the
  workspace's closed files, and for undeclared fields.
  *Seen by: app, 2026-12-25.*
- **About forty places look for code in Markdown by a scan of their own**, and most know
  no code that begins on a list item's own line (`1.` and the fence after it). The document
  editor, making tasks, the outline and formatting do. The exports to Word and PDF, the
  checks of documents and the wrapping of a selection may take what comes after such code
  for code. It is rarely written so; the mend is one reader for all of them.
  *Seen by: the code, 2026-12-26.*
- **Health is silent about a renamed category whose only call is a script's own.** A script
  that calls itself by the name its category had before looks the same as one that covers a
  vendor's script of its name, and a wrong hint is worse than none. As soon as another script
  of that category is called by the old name, both are listed.
  *Seen by: report, 2026-12-27.*
- **Two tabs of a browser that show the same project share one place for unsaved text.**
  The application opens no second one itself (it says that the browser has one window), but
  a tab copied by hand is one: of a file that is unsaved in both, the text of the tab that was
  typed in last is there after a restart.
  *Seen by: app, 2026-12-27.*
- **On a Mac, Cmd+G asks for a line.** Sublime Text and VS Code find the next match with it
  there and ask for a line with Ctrl+G. The window's keys are written once for every
  system, with Ctrl where a Mac holds Cmd, and Ctrl with a letter is left to the Mac's
  own cursor keys. F3 finds the next match.
  *Seen by: test in the app that says it is a Mac, 2026-12-28.*
- **The names of procedures push search results down.** They come a quarter of a second
  after the results, one row above the lines of each, and move what is below them by 36
  pixels. Somebody who clicks in that moment folds the file above the one that was meant.
  *Seen by: test in the app, 2026-12-28.*
- **A stash dropped in a terminal shows late in a worktree or a folder below the
  repository's top.** Git's own files lie outside the open folder there, so the row of
  stashes is right again when the window has the focus back.
  *Seen by: the code, 2026-12-27.*
- **A project folder that is a link cannot be read after another program turns the
  link to another folder.** The app notices it and the language server starts anew, but
  each file in it is refused with "outside the workspace" until the folder is taken out
  of the project and added again. Where the link leads is asked once, when the folder is
  opened, and the local history, the read-only checks and git go by it.
  *Seen by: the backend, 2026-12-28.*
- **An ordinary folder within a project that another program swaps whole is not
  noticed.** The call graph goes on showing a script that is gone, and not the one that
  came, until the language server is started again. A project folder is noticed
  (ADR 0127). *Seen by: the running app, 2026-12-28.*
- **A name typed in the first tenth of a second after F2 goes into the script.** The
  editor's box for a new name takes the keyboard 0.1 s after it is there. With Ctrl+A in
  between, the whole script is replaced by the name; undo brings it back.
  *Seen by: test in the app, also on a slow Mac, 2026-12-28.*
- **What is typed right after Enter in "Go to file" goes into the file one was in,** when
  no time at all lies between the keys. At 40 ms nothing goes wrong. The same holds for
  the lists of branches and of colour themes (ADR 0121).
  *Seen by: test in the app, 2026-12-28.*
- **A long table that is scrolled far down moves by about a dozen rows when another
  program adds a row.** The heights of the rows above are guessed anew. The chosen cell
  stays on its row. *Seen by: test in the app, 2026-12-28.*
- **A search result in a plan that is written on one line is listed under "End › End",**
  whichever step it is in. It leads to the right step.
  *Seen by: test in the app, 2026-12-28.*
- **"Debug: Run / Debug current file" runs the whole script while Run and Debug was never
  open.** The panel chooses the first procedure of a script that has nothing outside its
  procedures, and the command only takes over what the panel chose.
  *Seen by: the code, 2026-12-29.*
- **Letters typed before the list of branches is there are lost.** The list opens once git has
  named the branches, a few tenths of a second on a slow Windows machine. Enter then takes the
  branch one is on, and nothing is switched.
  *Seen by: test in the app on Windows, 2026-12-29.*
- **While the app starts, the outline says that the language server is not running** and how to
  restart it, on a slow Windows machine for a second or more. It is about to start by itself.
  *Seen by: test in the app on Windows, 2026-12-29.*
