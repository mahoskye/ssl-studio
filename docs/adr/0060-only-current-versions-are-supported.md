# ADR 0060: Only current versions are supported

**Status:** Accepted
**Date:** 2026-12-16
**Decided by:** the user: "project is still in development. we only need to
support the current versions of things. legacy support is inappropriate at
this stage."
**Supersedes in part:** [ADR 0052](0052-workspace-sqlite-storage-and-local-history.md)
(old `.txt` snapshots stay readable) and
[ADR 0059](0059-lsp-code-actions-document-highlight-selection-range-and-rule-sync.md)
(staying compatible with starlims-lsp 0.33.1)

## Context

SSL Studio is in development and has no released version that people depend
on. The code had still gathered second ways of doing things, each for a
version nobody runs any more: a language server without a syntax tree or a
call graph, Bun 1.3, files the app wrote in an earlier form. Each was code to
read, to test and to keep right, and some hid what they were for. A test that
passes on a fallback says nothing of the app as it runs.

## Decision

The app is written for, and tested on, one version of each thing: the pinned
`starlims-lsp` (`LSP_PIN`), the Bun that Electrobun ships, the installed
Monaco, and the form in which the app writes its files today.

- A change of form does not bring a reader of the old form with it. What the
  old form held is no longer shown; the files are left where they are.
- An old branch is brought up to the current versions, not supported as it is.
- When the pin moves, what served the version before it goes in the same
  change.

Removed with this decision:

- **Local history:** reading, labelling, moving and clearing `.txt`
  snapshots, and taking over a database kept under a symlink's path.
- **Blocks:** the tree built from document symbols and folding ranges.
- **Call Graph:** the graph built from workspace symbols and references,
  with its cap of 3,000 procedures.
- **Fix All:** the answer "not supported" of a server without it.
- **Plans:** the older plan hash, build runs saved without their nodes'
  prints, `openQuestions` in a plan's summary, and the drift check that
  counted a plan as checked when the server had no call graph.
- **Debugger and data sources:** the database named by the older key, and
  the count of columns Bun 1.3 needed.

## What stays

- **Asking what the server has announced** (`session.supports()` and the
  capability checks). A server that is starting or has stopped has announced
  nothing, and the app has to know that on any version.
- **Agent threads kept in the browser's storage.** They are what is used
  while the backend cannot be reached, and are taken into the database after.
- **Both forms of opencode's `mcp` settings.** The current opencode reads
  both, so the app's checks have to see both.

## Consequences

- Less code, and tests that run what the app runs.
- `STARLIMS_LSP` can still name another server, but one older than the pin
  may leave Blocks or the Call Graph with an error in place of a view.
- Someone with snapshots from before 2026-11-27 no longer sees them in
  History. The `.txt` files stay under the app's `history` folder.
- When there are releases that people keep data from, this is to be decided
  again.
