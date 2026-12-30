# ADR 0132: The open tabs are kept by the app, with the unsaved text

**Status:** Accepted
**Date:** 2026-12-29
**Decided by:** the agent, mending an open finding (delegated by the user's
request that every finding that can be resolved is).

Supersedes one point of
[ADR 0042](0042-closing-keeps-unsaved-work-and-asks-nothing.md): "The tabs a
folder was left with are still remembered by the window."

## Context

- Which files are open was kept in the page's own storage (`localStorage`).
  The system's browser part writes that to the disk when it sees fit.
- After a crash the tabs were those of some minutes before. The unsaved text
  was there, for the app itself writes it.

## Decision

- **The app keeps the open tabs too,** in `tabs.json` beside the unsaved text
  of the workspace, written as soon as a tab is opened, closed, moved or
  pinned. The page's storage has none of it any more: there is one place.
- **It is kept for the workspace file, or the first folder,** as the view
  names the workspace. The browser host has its own, as it has for unsaved
  text (ADR 0072).
- **The list never decides over text.** Unsaved text that no tab of the list
  names gets a tab of its own, and a list that does not read, or is not
  there, is as good as an empty one.

### Two tabs of a browser with one project

The app opens no second tab, but one copied by hand has the same documents,
and there is one kept text for each. A text for each tab would need a question
after a restart that nobody can answer, since a tab has no name.

- **It is said, in both tabs,** when something was typed in the same document
  in two: only the text typed in last is kept if the app closes.
- **Once that one is saved or given up, the other's is kept,** also when its
  tab has been closed since. It is kept with the file it was made over, so it
  comes back marked, and saving asks.
- **A tab that only shows a text has no say.** Text that was saved in one tab
  does not come back as unsaved because another had shown it.
- Which text is whose is known while the app runs (`src/bun/tabTexts.ts`). The
  store has one text for each document, so if the app ends while two are
  unsaved, the one that was not typed in last is gone, as the notice says.
- Text that came back after a start and is given up in one tab is forgotten,
  though a second tab still shows it: nothing was typed there.

## Consequences

- Tabs that were kept in the page's storage before this are not looked for
  (ADR 0060). A folder opens once without them; unsaved text comes back.
- What the window looks like (panels, the place of the cursor in each file,
  lists folded or not) stays in the page's storage. After a crash it can be
  that of some minutes before, and no text is lost by it.
- Where the state folder cannot be written the tabs are not kept. A line in
  Output says so; that unsaved text is not kept is said as a notice, as before.
