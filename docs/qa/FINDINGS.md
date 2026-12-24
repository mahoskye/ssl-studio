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

- **A rename does not reach every call.** `starlims-lsp` 0.36.0 now renames
  `:INCLUDE` callers from the procedure definition, but leaves class methods
  called through `Me:` or `Base:` on the old name (`catalog/features/rename.md`
  there). The app says how many are left and shows them, but they are still
  changed by hand. A method called on a variable (`oRule:DueDate()`) is in
  neither the rename nor the count. Asked for as
  [L18](../LSP-REQUESTS.md#asked-on-2026-12-23-l17-to-l19)
  (mahoskye/starlims-lsp#400).
  *Seen by: app and server, 2026-12-23.*
- **Calls through `:INCLUDE` do not follow, list references, graph, or rename
  from the call site.** In `starlims-lsp` 0.36.0, `DoProc("MaxWalkDays")` in a
  script with `:INCLUDE DueDates.DueDateConstants;` says no definition on `F12`
  and nothing to rename on `F2`; `Shift+F12` on the definition omits `:INCLUDE`
  callers, and the call graph lists those `:INCLUDE` targets under
  `(unresolved)`. It is for the server to mend: `:INCLUDE` resolution is SSL
  (ADR 0003). Asked for as L17 in the same place (mahoskye/starlims-lsp#399).
  *Seen by: report and server, 2026-12-23.*
- **Problems of another folder's file go by the active folder's rules.** In a
  workspace of several folders with different styles, the server checks every
  open file by one set of settings. Formatting no longer does this. Asked for
  as L19 in the same place (mahoskye/starlims-lsp#401).
  *Seen by: server and its code, 2026-12-23.*

- **Once, a start on Linux hung and the whole desktop with it.** The pointer
  moved and nothing answered for seven minutes, until the app was stopped. Its
  log ends at "GlobalShortcut event loop failed to initialize", before there
  was a window: the framework could not open its second connection to the
  display, as when a program holds the display for itself. Which one did is not
  known. Some 190 starts in a nested display did not bring it back. A way out
  is another console (`Ctrl+Alt+F3`) and stopping the app there.
  *Seen by: app on Linux (X11), 2026-12-23.*

## P3

- **Opening a document puts the terminal away.** The bottom panel is remembered for
  code and for documents apart ([ADR 0027](../adr/0027-folio-bento-shell-and-oklch-themes.md)),
  so `README.md` after a script closes it. Once, a command meant for the shell was
  typed into the document, after a click that had missed. It was decided so, and is
  for the user to change.
  *Seen by: app, 2026-12-24.*
- **`#END` in an imported ticket becomes a tag.** The ticket quotes the last line of
  a file, and the Tags section then lists `#END`. A word after `#` in a text of the
  ticket system is no tag of this project.
  *Seen by: app, 2026-12-24.*
- **Right after "Import tickets", the Docs panel asks for a folder index,** and later
  says that one is out of sync. Nothing is wrong: the app itself has just written the
  folders. That catalogs wait for a click is decided
  ([ADR 0031](../adr/0031-manual-catalog-reconciliation.md)), that an import of the
  app's own does too is not.
  *Seen by: app, 2026-12-24.*
- **A ticket marked done jumps away under the pointer.** With the list sorted by
  status, the next row clicked is another ticket.
  *Seen by: app, 2026-12-24.*
- **`Ctrl+End` in a table of the Live view stays in its cell.** Pressed after a
  click that happened to land in a table, it does not go to the document's end,
  and a pasted note of several lines becomes one cell's text.
  *Seen by: app, 2026-12-24.*
- **The window is white for some 0.7 s as it opens on Windows,** also in a dark
  theme, while the system's browser part starts. After that the app draws its
  frame in the last colours. The framework has no setting for the colour.
  *Seen by: app on Windows, 2026-12-23.*
- **The start on Windows takes about 3 s.** One second of it is the page's files
  (8.6 MB) handed over one after another by the framework, some 65 ms for each
  MB. What is left to take out of them is the panels that are not open.
  *Seen by: app on Windows, 2026-12-23.*
- **A short script scrolled the line being written out of sight** once: 16
  lines, scrolled to the end under the sticky line. Three tries to repeat it
  failed: typing brought the line back below the sticky line each time.
  *Seen by: report, 2026-12-23.*
