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
  known. Some 190 starts in a nested display did not bring it back. The
  framework opens that connection at every start, for shortcuts that work
  outside the app; the app has none and cannot turn it off. To be asked of
  Electrobun. A way out is another console (`Ctrl+Alt+F3`) and stopping the
  app there.
  *Seen by: app on Linux (X11), 2026-12-23.*
- **Unsaved text seems to be gone after a link to the project was turned and the window
  did not notice before it closed.** The link is turned in the app's own terminal, while
  the app is closed, or a moment before it closes, and it is opened again: no tabs, no
  unsaved text, and nothing is said. The text is still kept with the folder the link led to
  before, and comes back when the link leads there again. Coming back to the window once
  after the turn is enough for all to be well (ADR 0131). It should be said, at least.
  *Seen by: app, 2026-12-29.*

## P3

- **Opening a document puts the terminal away.** The bottom panel is remembered for
  code and for documents apart ([ADR 0027](../adr/0027-folio-bento-shell-and-oklch-themes.md)),
  so `README.md` after a script closes it. Once, a command meant for the shell was
  typed into the document, after a click that had missed. It was decided so, and is
  for the user to change.
  *Seen by: app, 2026-12-24.*
- **A short script scrolled the line being written out of sight** once: 16
  lines, scrolled to the end under the sticky line. Three tries to repeat it
  failed: typing brought the line back below the sticky line each time.
  *Seen by: report, 2026-12-23.*
- **`ExecFunction(sName: …, aParameters: …)` stands on almost every line** as
  parameter hints, always the same two words, and `DoProc` has two of its own.
  `starlims-lsp` 0.39.0 gives them whatever the least number of parameters is
  set to. Asked of the server (mahoskye/starlims-lsp#422): hint the target's own
  parameters, not the dispatcher's.
  *Seen by: app, 2026-12-25, and the server's code.*
- **A test script with more than 12 small procedures is told to check what it is
  responsible for.** The note is the style guide's, by way of the server, and
  has no exception for tests.
  *Seen by: app, 2026-12-25.*
- **A call to a procedure that no longer exists is told of only in an open file.** After
  a split or a rename by hand, callers in closed scripts are in Problems nowhere, and
  neither is a class field that is gone. Asked of `starlims-lsp`: diagnostics for the
  workspace's closed files (mahoskye/starlims-lsp#423). Unknown fields it leaves out on
  purpose, since assigning one makes it.
  *Seen by: app, 2026-12-25.*
- **Health is silent about a renamed category whose only call is a script's own.** A script
  that calls itself by the name its category had before looks the same as one that covers a
  vendor's script of its name, and a wrong hint is worse than none. As soon as another script
  of that category is called by the old name, both are listed.
  *Seen by: report, 2026-12-27.*
- **The start on Windows takes three to five seconds.** The page begins only 2 to 3 s
  after the start, once the system's browser part is there. Reading 2 MB less before the
  first drawing gained nothing that could be measured, and was taken out again
  ([ADR 0136](../adr/0136-the-window-has-its-colour-before-its-page.md)). The very first
  start is white until then.
  *Seen by: app on Windows, ten starts each by turns, 2026-12-29.*
- **Of a document that is unsaved in two tabs of a browser one text is kept,** the one
  typed in last. The notice says so. Text that came back after a start and is given up in
  one tab is forgotten, though the other tab still shows it
  ([ADR 0132](../adr/0132-the-open-tabs-are-kept-with-the-unsaved-text.md)).
  *Seen by: app and code, 2026-12-29.*
- **A run within 0.3 s of typing can go by the text before it.** With Run and Debug open,
  which procedure is run is decided from what the language server said last.
  *Seen by: the code, 2026-12-29.*
- **What is typed right behind most commands goes where the keyboard is** until their box
  is there: Settings from the command list, say. The lists of git, the terminal, a rename and
  "Go to file" hold the keys. A rule for all commands was tried and lost letters in Search,
  since a command cannot say beforehand whether it opens something
  ([ADR 0130](../adr/0130-keys-wait-for-what-they-are-meant-for.md)).
  *Seen by: the code, 2026-12-29.*
- **A name typed ahead with an input method or a dead key is not held** until its box is
  there ([ADR 0130](../adr/0130-keys-wait-for-what-they-are-meant-for.md)): only the
  browser can put such letters together.
  *Seen by: the code, 2026-12-29.*
- **A branch or a tag made in a terminal shows late in a worktree or below the
  repository's top,** when the window has the focus back. Switching, committing and
  stashes are noticed at once.
  *Seen by: the code, 2026-12-29.*
- **After a crash, which panels were open and where the cursor stood may be minutes
  old.** Tabs and unsaved text are kept at once; the rest is in the page's own store.
  *Seen by: the code, 2026-12-29.*
- **A note of 300 KB with a block of code every few lines answers a key after half a
  second or more.** One with a usual share of code takes some 50 ms and more on a busy machine.
  *Seen by: report, 2026-12-29.*
- **In a ticket's release packet as Markdown a cell that reads `![x](y)` has its address
  changed,** also in the code font. The packet's Word and HTML and the manifest are right.
  *Seen by: report, 2026-12-29.*
- **Code that is fenced four spaces in under an item has two spaces too many** before each
  line in Word and Jira.
  *Seen by: report, 2026-12-29.*
- **A picture pasted into a script or a JSON file writes `image.png` there,** and into a
  table it does nothing and says nothing.
  *Seen by: report, 2026-12-29.*
- **A copied tab that only shows a document says "unsaved changes" of it** after the
  other tab has saved. Nothing of it is kept.
  *Seen by: report, 2026-12-29.*
