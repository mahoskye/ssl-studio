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

- **A rename does not reach every call.** `starlims-lsp` leaves calls that
  come in with `:INCLUDE`, and methods called through `Me`, on the old name
  (`catalog/features/rename.md` there). The app now says how many are left
  and shows them, but they are still changed by hand. A method called on a
  variable (`oRule:Title()`) is in neither the rename nor the count.
  *Seen by: app and server, 2026-12-16.*
- **Callers are not found from where Go to Definition lands.** In another
  file it lands before `:PROCEDURE`, where Find All References says there are
  none and `F2` has nothing to rename. The server answers with column 0.
  *Seen by: server, and app by report, 2026-12-16.*
- **Scripts that exist are shown as missing.** In the example,
  `DueDates.SaveDueDates` and two others are "(unresolved)" in the call
  graph, and Go to Definition finds nothing. The server takes a category only
  from a `Server Scripts/` folder. *Seen by: server, and app by report,
  2026-12-16.*
- **The style of one folder is used for another.** In a workspace of several
  folders, Save All formatted a file by the style of the folder that was
  active. The server takes one set of style settings for everything.
  *Seen by: report, 2026-12-16.*
- **A quick fix can land on the wrong line.** One that was offered before the
  file was read again from disk is applied where the text used to be.
  *Seen by: report, 2026-12-16.*
- **Fix All leaves what it could mend.** It asks the server once, and what
  only became fixable by the first mends is left, while the notice sounds
  finished. *Seen by: report, 2026-12-16.*

## P3

- **The rename notice does not follow what is saved.** It says "3 files" when
  one of them has been saved since. *Seen by: report, 2026-12-16.*
- **Comments keep the old name after a rename,** `* Procedure: …` above the
  procedure too, and nothing says so. *Seen by: app, 2026-12-16.*
- **A rename cuts the procedure's link to its plan** without a word.
  *Seen by: report, 2026-12-16.*
- **Back to the call graph shows another procedure** than the one it was
  left from. *Seen by: report, 2026-12-16.*
- **The editor is too narrow at 720×800** with a new profile: 200 pixels, about
  nine characters of code, with the outline shown on both sides.
  *Seen by: app, 2026-12-16.*
- **A new file is Plain Text.** `Ctrl+N` gives a file that no SSL check reads,
  though Save As then offers `.ssl`. *Seen by: app, 2026-12-16.*
- **Fix All and Format say nothing** when the server has stopped answering.
  *Seen by: report, 2026-12-16.*
- **“No problems” is shown while the server is down.**
  *Seen by: report, 2026-12-16.*
- **The notice that the server is not running stays** after it is running
  again. *Seen by: report, 2026-12-16.*
- **Long lines show through the minimap.** *Seen by: app, 2026-12-16.*
