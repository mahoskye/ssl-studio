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
  neither the rename nor the count. *Seen by: app and server, 2026-12-22.*
- **Calls through `:INCLUDE` do not follow, list references, graph, or rename
  from the call site.** In `starlims-lsp` 0.36.0, `DoProc("MaxWalkDays")` in a
  script with `:INCLUDE DueDates.DueDateConstants;` says no definition on `F12`
  and nothing to rename on `F2`; `Shift+F12` on the definition omits `:INCLUDE`
  callers, and the call graph lists those `:INCLUDE` targets under
  `(unresolved)`. It is for the server to mend: `:INCLUDE` resolution is SSL
  (ADR 0003). *Seen by: report and server, 2026-12-22.*
- **Problems of another folder's file go by the active folder's rules.** In a
  workspace of several folders with different styles, the server checks every
  open file by one set of settings. Formatting no longer does this.
  *Seen by: server's code, 2026-12-17.*

## P3

- **`Review diff…` after a selection compares against the whole file.** When
  `include the selection` sends one procedure and the model returns that
  procedure in a fenced code block, `Review diff…` compares it against the
  entire file (`src/view/agent/Agent.tsx`), marking everything outside the
  selection for removal unless the reply is a full file or a unified diff.
  *Seen by: app, 2026-12-22.*
- **`WORK FOR <ticket>` task count lags until save.** Toggling a task checkbox
  in a ticket updates the status bar immediately while the Document `Info`
  panel keeps the saved task count until `Ctrl+S`. *Seen by: app, 2026-12-22.*
- **Plan build review second-opinion column clips with both sidebars open.**
  At 1440×900 with both left and right panels open, the `A second opinion`
  column beside the build checks wraps narrowly and clips at the bottom.
  *Seen by: app, 2026-12-22.*
- **Save all stops on the first canceled conflict.** Clicking `Cancel` on one
  conflicted file during `Ctrl+Alt+S` breaks out of the save loop
  (`src/view/state.ts`), silently leaving remaining non-conflicting dirty files
  unsaved. *Seen by: report, 2026-12-22.*
- **External deletion of an open dirty file is silent.** Deleting an open dirty
  file on disk shows no badge or warning, and `Ctrl+S` recreates it without
  asking (`settleConflict` in `src/view/state.ts`). *Seen by: report,
  2026-12-22.*
- **Resolved conflict notices stay on screen.** Overwriting, saving from
  Compare, or reloading a conflicted file clears its tab badge while leaving its
  red `"changed on disk"` toast stacked on screen (`src/view/state.ts`).
  *Seen by: report, 2026-12-22.*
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
