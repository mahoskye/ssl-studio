# Feature: Search & Replace

- **Status:** `Active`
- **Area:** `src/shared/searchPattern.ts`, `src/shared/menuBar.ts` (Safe Docs & plan breadcrumbs), `src/view/panels/{Search,searchLines}.*`, `src/view/asyncQuery.ts`, `src/bun/{workspace,workspaceCollection,backend}.ts` (search/replace RPCs), `src/view/{commands,style.css}.*`
- **Last Verified:** `2026-12-13`
- **Related Docs:** [ADR 0002](../adr/0002-text-is-the-source-of-truth.md), [ADR 0007](../adr/0007-design-is-held-to-a-standard-that-serves-starlims-work.md), [ADR 0008](../adr/0008-a-table-in-documentation-has-at-most-four-columns.md), [ADR 0009](../adr/0009-nothing-is-lost-or-destroyed-without-a-say.md), [ADR 0010](../adr/0010-everything-works-from-the-keyboard.md), [ADR 0019](../adr/0019-a-file-is-written-back-in-what-it-was-written-in.md), [ADR 0020](../adr/0020-the-shell-does-what-vs-code-does-and-stays-its-own.md), [ADR 0021](../adr/0021-what-the-shell-does-to-files-it-does-without-loss.md), [ADR 0027](../adr/0027-folio-bento-shell-and-oklch-themes.md), [ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md), [ADR 0034](../adr/0034-in-a-text-editor-sublime-texts-editing-keys-come-first.md), [ADR 0046](../adr/0046-a-save-writes-the-encoding-the-text-was-read-in.md), [ADR 0050](../adr/0050-a-filter-is-out-of-sight-until-it-is-asked-for.md), [ADR 0052](../adr/0052-workspace-sqlite-storage-and-local-history.md), [ADR 0056](../adr/0056-multi-root-workspaces.md), [VSCODE-AUDIT.md](../VSCODE-AUDIT.md), [Multi-Root Workspaces](multi-root-workspaces.md), [Explorer & Workspace Files](explorer-and-workspace-files.md), [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md), [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md), [Source Control & Review](source-control-and-review.md)

---

## 1. Purpose & Scope

**Problem solved:** STARLIMS developers search and safely refactor identifiers,
SQL phrases, ticket keys, tags, and documentation prose across all folders of a
single- or multi-root workspace — including unsaved editor buffers — without
freezing the UI on pathological regular expressions, silently mutating stale or
read-only files, corrupting Markdown link targets or `.plan.json` syntax, or
losing a way back in local history (ADRs 0009, 0019, 0021, 0032, 0050, 0056).
This subsystem also owns the shared `createAsyncQuery` Solid 2.0 async-query
primitive used by Search and sibling panels.

**Non-goals (explicitly out of scope):**
- In-file Find/Replace inside Monaco (`Ctrl+F` / `Ctrl+H`) or CodeMirror Live
  Preview; this spec covers workspace-wide Search & Replace only.
- Standalone "Search Editor" tabs (`docs/VSCODE-AUDIT.md`); results live in the
  Search panel.
- Multi-line regular expression matching across line breaks; Search & Replace
  evaluates one line at a time so search, preview, and replace agree
  (`docs/VSCODE-AUDIT.md`).
- Nested subdirectory `.gitignore` parsing or `.git/info/exclude`; root-only
  `.gitignore` per workspace folder keeps scanning fast (Q3).
- Semantic SSL symbol search (`#`) or LSP cross-file symbol rename (`F2`), which
  are owned by `starlims-lsp` and cross-linked to
  [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md).
- Owning shared glob syntax (`src/shared/fileGlob.ts`), atomic disk writes,
  binary/image sniffing, encoding round-trip, multi-root folder membership, or
  SQLite local history retention (cross-linked to sibling specs below).

---

## 2. Current Behavior

Observable, testable requirements backed by ADRs `0009`, `0010`, `0019`, `0020`,
`0021`, `0032`, `0050`, `0056`, `docs/VSCODE-AUDIT.md`, existing tests, and
confirmed product decisions (`Q1`–`Q6`).

| ID | Behavior | Trigger | Expected outcome |
| --- | --- | --- | --- |
| `REQ-01` | Workspace text find | Type / Enter / cmd | Literal, regex, case & whole-word search over disk & dirty buffers (`searchScan`). |
| `REQ-02` | Live & hist search | Type / Up / Down | Debounced live scan (`210`/`320ms`), Clear, Refresh & 25-item MRU history. |
| `REQ-03` | Selection seeding | `Ctrl+Shift+F` / cmd | Seeds single-line editor selection (`<=200` chars) & opens Search or Replace. |
| `REQ-04` | Include & exclude | `…` drawer / folder | Comma/brace globs narrow only while open; `Find in folder…` resets excludes & re-runs. |
| `REQ-05` | Ignore & excludes | `exclude` toggle | Skips `UNLISTED` & root `.gitignore` (`<=64 KiB`, `!` negation) when ON; skips `.git`. |
| `REQ-06` | Scopes & open tabs | Funnel / `book` btn | Scopes All, Code only, Docs only, This ticket & Open Editors w/ removable chips. |
| `REQ-07` | Doc filter grammar | `tag:`/`status:` etc | Filters docs by tags, status, ticket, props, headings & tasks; off in Code/regex. |
| `REQ-08` | List & tree views | Tree btn / click | Filename-first list or compacted folder tree, badges, guides & collapse all. |
| `REQ-09` | Context places | Async breadcrumbs | Names SSL region/proc, MD heading, CSV row/col or plan step in the row, moving none (ADR 0134). |
| `REQ-10` | Result navigation | Click / Enter / `F4` | Preview/keep/side open w/ selection reveal; `F4`/`Shift+F4` wraps & expands. |
| `REQ-11` | Dismiss & menus | `Del` / right-click | Dismisses line/file/folder w/ `Restore N`; row menus copy line/match/paths/reveal. |
| `REQ-12` | Inline diff preview | Open Replace row | Shows `<del>` + `<ins>` (`becomesFound`, groups, Preserve Case) for `<400`-char lines. |
| `REQ-13` | Preserve Case `AB` | `Alt+P` / toggle | Adapts replacement to lower, UPPER, Title, Pascal, camel & `-`/`_` parts. |
| `REQ-14` | Safe Docs guard | Replace MD / plan | Protects YAML keys/fences (incl. BOM/template), MD links & valid `.plan.json`. |
| `REQ-15` | Confirmed Replace | Replace All / Prev | Previews changes (`QuickPick`) & confirms w/ query, switches, counts & RO skips. |
| `REQ-16` | Safe write & undo | Replace execution | Checks `textMark`, keeps history, fires `historyChanged`, saves clean, keeps dirty/untitled. |
| `REQ-17` | Inline row replace | Row btn / menu | Immediate single-file/line replace w/ history, RO/mark guards & kept dismissals. |
| `REQ-18` | Multi-root & RO | 2+ roots / RO dir | Deduplicates hits, honors multi-root globs/scopes, locks RO rows & discloses RO skips. |

**Behavioral details:**
- For `REQ-01` and `REQ-02`, the Search panel scans line-by-line via
  `backend.searchScan(query, options, open)` using `searchPattern()` from
  `src/shared/searchPattern.ts`. Whole-word matching uses Unicode letter/digit/
  underscore boundaries (`[\p{L}\p{N}_]`), treats punctuation edges (such as
  `:RETURN`) as whole on the punctuation side, and falls back to ASCII
  boundaries (`[A-Za-z0-9_]`) for regex patterns incompatible with `/u`. Live
  typing debounces (`210ms` literal, `320ms` regex, `280ms` include/exclude,
  `120ms` history step) with `record: false`; Enter, blur after a matching run,
  or opening a result records the query in `localStorage["search.history"]`
  (deduplicated MRU, max 25).
- For `REQ-03`, `selectedSearchSeed()` in `src/view/commands.ts` copies the
  active Monaco or CodeMirror Live single-line selection (`<=200` chars) into
  `focusSearch(seed)` (`Ctrl+Shift+F`) or `showReplace(seed)` (`Replace in
  files…`) unless focus is already inside `[data-panel="search"]`. Inside
  `[data-panel="search"]`, `Alt+C`/`Alt+W`/`Alt+R`/`Alt+P` (including macOS
  `Option` composed characters via `searchAltToggleKey`, `C3-D8`) yield to
  Search's inline switches instead of opening Menu Bar accelerators (`Run` menu
  `Alt+R`, `B3`), and `Ctrl+Alt+Enter` / `Cmd+Alt+Enter` (`replaceAllShortcutLabel()`,
  `C3-D8`) triggers Replace All rather than Follow Link.
- For `REQ-04` and `REQ-05` (`B1`, `B4`, `B10`, `Q3`, `Q6`, `C3-D5`), `files to
  include` and `files to exclude` apply only while the `…` details drawer
  (`choosing`) is expanded so hidden patterns never silently filter results
  (`docs/VSCODE-AUDIT.md`). `folderScope(dir)` clears `exclude`, and calling
  `findInFolder(dir)` from Explorer immediately re-runs the search when a query
  is already typed (`Q6`). In multi-root workspaces, `include` and `exclude`
  matchers evaluate independently against both folder-relative (`relPath`) and
  workspace-prefixed (`<folder>/<relPath>`) paths (`B1`), with nested roots
  owning their own files, `.gitignore`, and `<folder>/` prefixes rather than
  being scanned by an enclosing parent root (`C2-D1`). While `include` or
  `exclude` edits differ from the active `searched()` scope (or a debounced
  scope search is pending), Replace is refused until the search refreshes (`B4`).
  When `useExcludes` is `true`, `searchScan` skips `UNLISTED` directories and
  compiles each folder root's confined `.gitignore` (`<=64 KiB`, rejecting
  symlinks escaping the root or targeting `.git`, honoring `#` comments, `!`
  negations last-match-wins, trailing `/` directory-only rules, root anchors,
  and literal `,`/`{`/`}` escaping, `Q3`/`B10`/`C3-D5`); when `useExcludes` is
  `false`, `.git` (via `isDotGitSegment`, covering case-folding & Win32
  variants) and `*.ssl-studio-tmp` still remain excluded.
- For `REQ-06` and `REQ-07` (`B2`, `B6`, `B10`, `C3-D4`), the header funnel menu
  (ADR 0050) offers `All files`, `Code only` (`codeExcludeGlob()`), `Docs only`
  (`docsIncludeGlob()`), and `This ticket (<KEY>)` (active ticket + descendants +
  folder + linked specs/plans/decisions/scripts), plus `Safe docs` and `Preview
  replace changes…`. Multi-root path scoping passes canonical absolute paths in
  `options.paths` for `This ticket`, doc filters, and `Open Editors` (kept
  separate from relative allowlist entries in `searchScan`) so duplicate folder
  display names or folder/subdirectory prefix overlaps never leak closed or
  wrong-root files (`B2`/`C3-D4`). Non-regex searches outside `Code only` parse
  structured tokens (`tag:`, `status:`, `ticket:`, `parent:`, `group:`, `kind:`,
  `heading:`, `task:`, 19 known YAML keys, and custom frontmatter keys scanned
  across up to 200 Markdown docs), with `stripTokenSpans()` leaving no stray
  trailing whitespace when multiple filter tokens end a query (`B6`), and doc
  token toggle chips expose `aria-pressed` (`B10`). Filter-only queries
  synthesize a preview regex (`syntheticQuery: true`) and disable Replace.
- For `REQ-08` through `REQ-11`, hits on the same line merge into one row via
  `byLine()` with `segments()` / `markedColumns()` windowing long lines
  (`SEARCH_LINE_WINDOW = 400`, `LEAD = 14`). Results switch between flat
  filename-first groups (`splitResultPath`) and compacted folder trees
  (`buildSearchTree`, persisted in `localStorage["search.viewMode"]`), with
  collapsible file/folder rows, indent guides, and match-count pills that yield
  to zero-width hover/focus action overlays. `places` computes the names
  of places, shown at the right of the first line in each (ADR 0134), asynchronously for Markdown headings (`formatPlaceTrail` with
  `dropRootTitle: true`), CSV/TSV (`Row Key · Column`), `.plan.json`
  (`heldAt` / `planLineBreadcrumb`), and up to 60 SSL/DS files via
  `session.scratchSymbols`. Clicking opens a preview tab; double-click/Enter
  keeps the tab; `F4`/`Shift+F4` steps via `stepSearchResult`, auto-expanding
  collapsed parents; `Delete` dismisses a line, file, or folder.
- For `REQ-12` through `REQ-18` (`B7`, `B8`, `B9`, `B10`, `Q1`, `Q2`, `Q5`),
  opening the Replace chevron reveals inline `<del>` (struck through) and
  `<ins>` (underlined) previews computed by `becomesFound()` without re-running
  the user regex in the window (omitted on `>=400`-char truncated lines,
  zero-length matches, and read-only folder files, `C2-D7`). Regex replacements support `$1`–`$99`, `$<name>`, `$&`,
  and `$$`; `Preserve Case` (`AB`, `Alt+P`) mirrors lowercase, UPPERCASE, Title,
  PascalCase, camelCase, and `-`/`_` segments using the snapshotted `keepCase`
  value across both open and closed files (`B10`). `protectedMarkdownSpans()`
  strips a leading UTF-8 BOM (`\uFEFF`) and leading `<!-- template: ... -->`
  lines before detecting YAML frontmatter (`B8`). `Replace all`
  (`Ctrl+Alt+Enter` or toolbar button) always prompts with `replaceQuestion()`
  (naming query, switches, replacement, counts, local-history backup, Safe Docs,
  and upfront skipped read-only file counts when any exist, `Q1`/`Q5`), offering
  `Preview changes…` when `>1` file; `Replace Preview` (`QuickPick`) likewise
  surfaces skipped read-only file counts upfront (`Q5`). Inline per-file and
  per-line Replace buttons/menu entries apply immediately without a modal (`Q1`)
  and preserve remaining `dismissedFiles` and `dismissedMatches` across the
  post-replace refresh (`Q2`). Every open or disk file is guarded by
  `textMark()` (with `forPath()` normalizing relative slashes and realpath
  `fileKey` across Linux/macOS/Windows symlinked workspaces so partial
  `linesByPath` replaces never widen, `C3-D6`); clean open tabs record
  `backend.historyKeep(at)` (firing local and peer `historyChanged`) before
  undoable `replaceInModel()` + `save(at, { format: false })`; dirty tabs and
  untitled buffers (`isUntitled(at)`, `B7`) are edited in Monaco (re-checking
  Read-Only and folder membership after confirmation, `C3-D2`) and left unsaved
  with a `"Save all"` toast action; closed files route through locked
  `backend.replace()` which re-verifies confinement, Read-Only, and open
  workspace state inside `ws.alone`'s write callback (`C3-D2`), keeps history
  before atomic write, notifies `historyChanged.fire()` (`B10`), and broadcasts
  both `fileChanged` and `historyChanged` to sibling browser tabs via
  `Host.emitPeer` (`C3-D3`). Workspace resets track `workspaceResetEpoch()` and
  `workspaceKey()`, clear queued `request`s, isolate `replaceBusy` ownership via
  monotonic `replaceToken` (`C3-D1`), snapshot `WorkspaceCollection.searchScan`
  folders against concurrent removal/close (`C3-D7`), and prune hits from
  removed secondary roots (including unmounted `F4` stepping, `B9`/`C2-D3`),
  while live Primary promotions preserve active hits and clear stale
  `ticketScopeKey` chips (`C2-D8`).

---

## 3. Contracts, Settings & Knobs

Feature-owned knobs (`KNOB-*`) and contracts (`CTR-*`). Cross-cutting contracts
are linked below rather than duplicated.

| ID | Knob / Contract | Values / Default | Rules & bounds |
| --- | --- | --- | --- |
| `KNOB-01` | Match switches | `false` def (3) | `caseSensitive` (`Alt+C`), `wholeWord` (`Alt+W`), `regex` (`Alt+R`) re-run immediately. |
| `KNOB-02` | Preserve Case `AB` | `false` def, `true` | `preserveCase` (`Alt+P` in Replace) adapts replacement casing live & on apply. |
| `KNOB-03` | Replace drawer | `false` def, `true` | Chevron toggles Replace input & Preserve Case; state persists while switching panels. |
| `KNOB-04` | Details drawer | `false` def, `true` | `…` toggles include/exclude boxes; patterns apply only while drawer is open (`VSCODE-AUDIT`). |
| `KNOB-05` | `openEditorsOnly` | `false` def, `true` | `book` toggle restricts scan to open tabs (incl. untitled); chip shows when hidden. |
| `KNOB-06` | `useExcludes` | `true` def, `false` | `exclude` toggle honors `UNLISTED` & root `.gitignore`; `.git` & `*.ssl-studio-tmp` stay off. |
| `KNOB-07` | `safeDocs` guard | `true` def, `false` | Funnel menu toggle protects YAML keys, MD links/wikilinks & `.plan.json` syntax. |
| `KNOB-08` | `search.viewMode` | `"list"` def, `tree` | Persisted in `localStorage`; toggles flat file groups vs compacted folder tree. |
| `KNOB-09` | `search.history` | `[]` (`<=25` items) | Persisted MRU queries in `localStorage`; navigated via `Up`/`Down` & `Alt+Up/Down`. |
| `KNOB-10` | Scope presets | `all` def (4 modes) | Funnel picks All, Code (`codeExcludeGlob`), Docs (`docsIncludeGlob`), or Ticket. |
| `KNOB-11` | Global shortcuts | `Ctrl+Shift+F`, `F4` | `search`, `replace-in-files` (`Ctrl+Shift+H`), `search-next-match`, `search-prev-match`. |
| `KNOB-12` | Caps & timeouts | Module constants | `2000` hits; `400` excerpt; `20k` regex line; `4 MiB` file; `8 Mi` batch; `5s` budget; `64K` ign. |
| `CTR-01` | Pattern & replace | `searchPattern.ts` | Shared `searchPattern`, `matchesOn`, `replacementFor`, `becomesFound`, `replaceIn`/`Searched`. |
| `CTR-02` | No UI regex exec | Window isolation | `Search.tsx` never compiles/runs user regex; backend scans open buffers under budget (ADR 0021). |
| `CTR-03` | Text mark guard | `textMark()` | Line-ending-agnostic fingerprint gates open & locked disk replace (`asSearched`) (ADR 0021). |
| `CTR-04` | History & encoding | `alone` + `keep` | `History.keep` + peer `historyChanged` + TOCTOU `alone` guard; keeps enc/EOL/mode/bin (0019). |
| `CTR-05` | Multi-root dedup | `WorkspaceCollection` | Shared deadline, `SEARCH_LIMIT`, `seenKeys` dedup, snapshot scan, abs paths & RO refusal (0056). |
| `CTR-06` | Safe Docs spans | `menuBar.ts` | `protectedMarkdownSpans` (BOM/template-safe), `overlapsProtectedSpan`, `replaceSafeInText`. |
| `CTR-07` | Result rendering | `searchLines.ts` | `byLine`, `segments`, `markedColumns`, `buildSearchTree`, `stepResultKey`, `resolveSearchQuery`. |
| `CTR-08` | `createAsyncQuery` | `asyncQuery.ts` | Explicit `loading` (sync `awaited` + `setBegun(undefined)`), `error`, `latest`, `seq`, `mutate`. |
| `CTR-09` | Search RPC API | `BackendApi` (4) | `search`, `searchScan`, `replace`, `historyKeep` RPCs + peer `fileChanged`/`historyChanged`. |
| `CTR-10` | Source invariants | Guard tests (8) | Preserves `Search.tsx` source contracts in `pass4Main*`, `pass3Mediums*`, `r8a*`, `solid2*`. |
| `CTR-11` | A11y & 27-theme AA | ARIA + `>=4.5:1` | `role="search"`/`tree`/`alert`/`status`, `aria-pressed` chips, strike+underline, 27-theme AA. |
| `CTR-12` | Public boundary | `AGENTS.md` | No work STARLIMS code, deployment hosts, staff names, opencode transcripts, or secrets. |

**Source-invariant contract map (`CTR-10`):**
Refactoring `src/view/panels/Search.tsx` or `src/view/commands.ts` must preserve
the following source-level test contracts:
- `test/pass4MainLowsSearchGit.test.ts`: `findInFolder()` calls `folderScope`
  and sets include/exclude/ticketScopeKey/choosing; `noReplace()` checks
  `searchBoxMoved(asked(), typed())` between empty-search and shortfall guards;
  `executeReplace()` uses `replaceQuestion(...)`, awaits `backend.historyKeep(at)`
  before `replaceInModel(doc.model, sim.edits)`, and re-runs `run({ query: searchedFor })`;
  `previewReplace()` uses `replacePreviewTitle(...)`.
- `test/pass4MainSearch.test.ts`: `Search.tsx` never imports or calls
  `matchesOn`, `searchPattern`, `replaceIn`, `replaceSafeInText`, or
  `scanTextBuffer` (at most 2 `new RegExp(` calls for escaped token matching);
  batches dirty buffers via `openBatches(open)`; routes all UI replacement math
  through `replaceGuarded` -> `replaceSearched`; checks `doc.model.isDisposed()
  || doc.model.getVersionId() !== version`; uses `becomesFound(...)` in `becomes`
  and two `model.pushStackElement()` calls in `replaceInModel`.
- `test/pass3MediumsBlocksGraphSearch.test.ts`: `Search.tsx` calls
  `backend.searchScan` (never `backend.search(`), resets `setTimedOut(false)` in
  three places, and routes shortfall/summary/replace refusal through
  `searchShortfall`, `shortfallBlocksReplace`, `shortfallCount`, `timedOutEmpty`.
- `test/r8aSearchAndShared.test.ts`: uses `session.scratchSymbols(` (never
  `session.ensureModel(`), routes closed-file writes through locked
  `backend.replace` (never raw `backend.write(path, res.text, true)`), cleans up
  `placesSeq` via `onCleanup`, guards `data-replace-input` and checkboxes on
  Enter, and keeps `resetSearchState()`.
- `test/searchPanelVsCode.test.ts`: preserves VS Code Codicon names, `role="tree"`
  /`treeitem`, `spellcheck="false"`, `chooseFromMenu`, `search-field-head`,
  `search-details-seam`, `search-progress-bar`, `Restore {dismissedHitCount()}`,
  and `commands.ts` selection seeding + `F4`/`Shift+F4` + `Ctrl+Alt+Enter` guard.
- `test/solid2AuditPanels.test.ts`: `HitRow` renders `<del>`/`<ins>` inside
  reactive `<Show when={after()?.has(part.column!)}>` without `after()!.get`;
  `toggleQueryToken` runs `run({ query: next })` even when empty; `noReplace(true)`
  handles Replace <-> Preview handoff cleanly.
- `test/r6AgentGitSearch.test.ts` & `test/multiRootUi.test.ts`: `Search.tsx`
  never statically imports `../commands` and keeps `skippedReadOnly`.

**Cross-cutting links:**
- Shared glob parser (`fileGlob.ts`), path confinement, atomic disk writes,
  binary/image sniffing, and `UNLISTED`: [Explorer & Workspace Files](explorer-and-workspace-files.md)
- Multi-root `WorkspaceCollection`, folder aliases, and fail-closed Read-Only
  locks: [Multi-Root Workspaces](multi-root-workspaces.md)
- Character encoding decoding/saving (`encoding.ts`), Monaco/CodeMirror text
  sync, and `save()` conflict prompts: [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md)
- `Rows`/`RowMenu`/`Menu` roving navigation, `QuickPick`, `choose()` FIFO queue,
  global key routing, and ADR 0050 filter pattern: [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md)
- SQLite local history (`History.keep` unlimited backup copies & `KEEP_LARGE = 5`):
  [ADR 0052](../adr/0052-workspace-sqlite-storage-and-local-history.md), `.agents/skills/ssl-studio-storage/SKILL.md`
- Shared `BackendApi`, `SearchHit`, `OpenText`, `SearchOptions` types: `src/shared/protocol.ts`
- Solid 2.0.3 patterns, Codicons, and 27-theme WCAG AA contrast rules: `.agents/skills/ssl-studio-ui-standards/SKILL.md`

---

## 4. States & Failure Modes

Lifecycle states (`STATE-*`) and error/recovery paths (`ERR-*`).

| ID | State / Trigger | Expected | Recovery |
| --- | --- | --- | --- |
| `STATE-01` | Idle / cleared | Empty results | Clears hits, marks, shortfall & dismissals; hides status bar; keeps replace/options. |
| `STATE-02` | Busy / scanning | Progress bar | Shows indeterminate bar (`prefers-reduced-motion` static), blocks Replace, drops stale runs. |
| `STATE-03` | Complete / empty | Count or empty msg | Shows count + scope tails, `Restore N` if all dismissed, or `Clear filters` when narrowed. |
| `STATE-04` | Panel hide / show | State preserved | Query, replacement, results, toggles & file globs survive switching sidebar panels. |
| `STATE-05` | Workspace switch | Full state reset | Resets on `workspaceResetEpoch`/key change & clears queued request; prunes removed secondary roots. |
| `STATE-06` | Dirty / untitled | Editor text used | Batches via `openBatches`, skips disk copy, edits Monaco & leaves dirty/untitled unsaved. |
| `STATE-07` | Clean open tab | Undoable + saved | Calls `historyKeep`, applies 1 undo step via `replaceInModel`, saves `{ format: false }`. |
| `STATE-08` | Async race / close | Stale reply dropped | Sequence counters (`latest`, `placesSeq`, `safeCacheSeq`, `asyncQuery`) drop late replies. |
| `STATE-09` | Replace / Preview | Handoff & lock | `replaceBusy` + `noReplace(true)` serialize Replace <-> Preview handoffs w/o double runs. |
| `STATE-10` | Doc-filter only | Synthetic preview | Synthetic regex previews matching docs/headings/tasks while disabling Replace cleanly. |
| `ERR-01` | Invalid regex | Alert banner | Marks search input invalid, shows `role="alert"` error, clears stale hits & allows retry. |
| `ERR-02` | Match cap `>=2000` | Partial + block | Reports `"The first 2000 results"` / partial summary and refuses Replace (ADR 0021). |
| `ERR-03` | Scan timeout `5s` | Partial + block | Stops cleanly within budget, reports partial/empty timeout message, refuses Replace (0021). |
| `ERR-04` | Box/scope drifted | Refuse Replace | `searchBoxMoved` & scope-drift guard block Replace until search matches current inputs. |
| `ERR-05` | File changed mid | Skip & name file | `textMark` mismatch skips a closed file; an open one is searched anew first (`changedSinceSearch`). |
| `ERR-06` | History keep fail | Abort file edit | Refuses replace on open or closed file if `history.keep` fails; leaves file untouched (0009). |
| `ERR-07` | Invalid plan JSON | Block plan write | Safe Docs leaves `.plan.json` untouched on disk/editor and notifies invalid JSON error. |
| `ERR-08` | Read-only targets | Skip or refuse | Discloses RO skips upfront, skips RO files on multi-file Replace & blocks backend RO writes. |
| `ERR-09` | Binary / >4 MiB | Skip cleanly | Skips images, NUL binaries, >4 MiB files/buffers & >20k-char regex lines; never corrupts. |
| `ERR-10` | Unwritable / enc | Per-file error | Encoding refusal, disk error, or failed save reports file error w/o aborting other files. |

---

## 5. Design Deltas

Append-only log of changes from the initial living spec.

| Date | Change | Replaced | Why |
| --- | --- | --- | --- |
| `2026-12-03` | Brownfield draft | — | Phase 1 oracle-guarded inventory from ADRs 0009, 0019, 0021, 0032, 0050, 0056 & code. |
| `2026-12-03` | Q1–Q6 & B1–B10 | Draft tags | User confirmed Q1–Q6 and all 18 behaviors; queued B1–B10 Red->Green fixes. |
| `2026-12-03` | Phase 2 B11–B13 | — | Ratcheted whole-word regex check (B11), chip AA tint 14->10% (B12) & `aria-invalid` (B13). |
| `2026-12-03` | QA Pass 1 D1–D3 | — | Consumed focus/scopeRun ticks once (D1), guarded post-replace refresh (D2) & `sameWorkspace` (D3). |
| `2026-12-03` | QA Pass 2 PASS | `UNVERIFIED` | Fresh `qa-evaluator` PASS (62/62) across Bun 1.3.3/1.4.4, 10/10 mutants & 4-point live Chrome. |
| `2026-12-06` | C2 Pass 1 D1–D9 | — | Nested-root scan, Solid 2 untrack, F4 prune, RO diffs, Alt keys, empty focus & CI isolation. |
| `2026-12-06` | C2 Pass 2 P2-D1 | — | Recover focus to #search-input via onFlush when transient status/chip controls unmount or disable. |
| `2026-12-06` | C2 Pass 3–4 D1 | — | Prevent mousedown focus steal on hover row buttons & recover focus on inline Dismiss/Replace. |
| `2026-12-06` | Cycle 2 QA PASS | — | Fresh qa-evaluator PASS (62/62) on Bun 1.4.4, Solid 2 live mounts & 6-pt Chrome (0 defects). |
| `2026-12-13` | C3 Pass 1 D1–D9 | — | Epoch resets, TOCTOU RO/alone, peer history, abs paths, .git/symlink, Linux forPath & Mac Option. |
| `2026-12-13` | C3 Pass 2 P2-D1..3 | — | Prune removed-folder open/in-flight hits, guard reveal import, re-check writeNow/atomicWriteFile. |
| `2026-12-13` | C3 Pass 3 P3-D1..2 | — | Open hard-links without O_TRUNC before check/truncate+write; final post-await searchScan filter. |
| `2026-12-13` | Cycle 3 QA PASS | — | Fresh qa-evaluator Pass 4 PASS (62/62) on Bun 1.4.4, 18-file CI sweep & 6-pt + 2-tab Chrome. |
| `2026-12-22` | `Ctrl+Shift+H` | No default key | Replace in files has VS Code's key; the agent has `Ctrl+Alt+I` (ADR 0064). |
| `2026-12-23` | Keyboard when asked | Took it when drawn | After a restart with Search in front, typing went into its box (ADR 0064). |
| `2026-12-23` | Search on Windows | Two reads a file | One read now, twice as fast: 600 files in 0.4 s, not 0.9 (the limit is 5 s). |
| `2026-12-25` | Order of files | As the disk had them | By name, numbers in their order; of more than 2,000 hits the same ones are shown each time. |
| `2026-12-25` | List after a save | As it was found | A listed file that is saved is searched again, so a changed line does not stay. |
| `2026-12-25` | Safe docs question | Always said | A replace in scripts alone no longer speaks of YAML keys and Markdown links. |
| `2026-12-26` | Ignored files | Left out silently | How many .gitignore kept out is said, with a way to search them too (ADR 0093). |
| `2026-12-26` | Replace all asks | All that was found | The number is what is really replaced, with how many “Safe docs” leaves. |
| `2026-12-27` | Click on a hit | Went into the file | One click shows the hit and stays in the list; a double click or Enter goes into the file. |
| `2026-12-27` | Earlier searches | Began anew each time | `Up` and `Down` step through them one by one; the replacement has its own, both are kept. |
| `2026-12-27` | Hit in front matter | Took the keyboard | One click shows it and leaves the keyboard on the hit, as with any other. |
| `2026-12-27` | Front matter hits | Search went away | A look leaves the list in its place where there is no room beside it. |
| `2026-12-28` | Results while typing | Old line numbers | An open file is searched anew after the last key; Replace, `F4` and a click wait (`REQ-10`). |
| `2026-12-28` | Row taken off | Known by its line | It stays off wherever its text goes, after an undo or a replace too (`REQ-12`). |
| `2026-12-28` | F4 after a deletion | Stepped over one | It goes on from where the match was, to the next one or the one before (`REQ-10`). |
| `2026-12-28` | Order of files | Unsaved ones last | Files stand in the order of their paths, whether their text is saved or not (`REQ-08`). |
| `2026-12-28` | First match typed | Not listed | An open file that belongs to what was searched is looked through after the last key (`REQ-10`). |
| `2026-12-28` | Match dismissed | Was back at once | The next one has the keyboard, and a second press does not bring the first back (`REQ-11`). |
| `2026-12-29` | Names of places | Pushed rows down | They stand within the rows, and nothing moves when they come (`REQ-09`, ADR 0134). |
| `2026-12-29` | Plan on one line | Always End › End | A result is named by the step or the arrow it is in (`REQ-09`). |

---

## 6. Verification & Traceability

Default-FAIL traceability matrix verified via deterministic test backing and
fresh-context `qa-evaluator` Cycle 3 Pass 4 (`PASS`, 62/62).

| ID | Status | Layer | Proof / note |
| --- | --- | --- | --- |
| `REQ-01` | `PASS` | `unit, live-ui` | `test/searchReplaceAssurance.test.ts` (pairwise/core/FSM) & QA Pass 2 live multi-root find. |
| `REQ-02` | `PASS` | `unit, live-ui` | `test/searchReplaceViewAssurance.test.ts` (FSM/shortcuts), `test/searchPanelVsCode.test.ts`, QA live. |
| `REQ-03` | `PASS` | `unit, live-ui` | `test/searchReplaceViewAssurance.test.ts` (B3 live `installKeys` & Q4), QA live `Alt+R/C/W/P`. |
| `REQ-04` | `PASS` | `unit, live-ui` | `test/searchReplaceAssurance.test.ts` (B1), `test/searchReplaceViewAssurance.test.ts` (B4/Q6/D1), live. |
| `REQ-05` | `PASS` | `unit` | `test/searchReplaceAssurance.test.ts` (B10d `.gitignore` `{}`/negation/Q3 root-only, pairwise #1). |
| `REQ-06` | `PASS` | `unit, live-ui` | `test/searchReplaceViewAssurance.test.ts` (B2 multi-root scopes, pairwise #2) & QA Pass 1/2 live. |
| `REQ-07` | `PASS` | `unit, live-ui` | `test/searchReplaceAssurance.test.ts` (B6), `test/searchReplaceViewAssurance.test.ts` & QA live chips. |
| `REQ-08` | `PASS` | `unit, live-ui` | `test/searchReplaceViewAssurance.test.ts` (pairwise #2, tree/list, FSM) & QA live Tree/Collapse. |
| `REQ-09` | `PASS` | `unit, live-ui` | `test/searchReplaceAssurance.test.ts`, `test/searchReplaceViewAssurance.test.ts` (`formatPlaceTrail`). |
| `REQ-10` | `PASS` | `unit, live-ui` | `test/searchReplaceAssurance.test.ts`, `test/searchReplaceViewAssurance.test.ts` (`stepResultKey`, FSM). |
| `REQ-11` | `PASS` | `unit, live-ui` | `test/searchReplaceViewAssurance.test.ts` (D1 remount, FSM) & QA Pass 2 live `Restore 1` check. |
| `REQ-12` | `PASS` | `unit, live-ui` | `test/searchReplaceAssurance.test.ts` (`becomesFound`), `test/searchReplaceViewAssurance.test.ts`, live. |
| `REQ-13` | `PASS` | `unit, live-ui` | `test/searchReplaceAssurance.test.ts` (pairwise #1, `applyPreserveCase`), `Search.tsx` (B10b/D3). |
| `REQ-14` | `PASS` | `unit, contract` | `test/searchReplaceAssurance.test.ts` (B8 BOM/template MD, pairwise #1, plan JSON), QA live links. |
| `REQ-15` | `PASS` | `unit, live-ui` | `test/searchReplaceViewAssurance.test.ts` (Q5 `formatReadOnlySkipNote`, `replaceQuestion`) & QA live. |
| `REQ-16` | `PASS` | `unit, state-machine` | `test/searchReplaceAssurance.test.ts` (100-step backend FSM), `test/searchReplaceViewAssurance.test.ts`. |
| `REQ-17` | `PASS` | `unit, live-ui` | `test/searchReplaceViewAssurance.test.ts` (Q1/Q2/D2, 120-step FSM) & QA Pass 2 live inline replace. |
| `REQ-18` | `PASS` | `unit, live-ui` | `test/searchReplaceAssurance.test.ts` (B1/RO), `test/searchReplaceViewAssurance.test.ts` (B2/B9/D3). |
| `KNOB-01` | `PASS` | `pairwise, live-ui` | `test/searchReplaceAssurance.test.ts` (pairwise #1), `test/searchReplaceViewAssurance.test.ts` (B3). |
| `KNOB-02` | `PASS` | `pairwise, live-ui` | `test/searchReplaceAssurance.test.ts` (pw #1), `test/searchReplaceViewAssurance.test.ts` (B3/B10b). |
| `KNOB-03` | `PASS` | `pairwise, live-ui` | `test/searchReplaceViewAssurance.test.ts` (pairwise #2, `showReplace`) & QA live Replace chevron. |
| `KNOB-04` | `PASS` | `pairwise, live-ui` | `test/searchReplaceViewAssurance.test.ts` (pairwise #2, B4 `searchScopeMoved`) & QA live details. |
| `KNOB-05` | `PASS` | `pairwise, live-ui` | `test/searchReplaceViewAssurance.test.ts` (pw #2, B7 `isUntitled`), `test/searchPanelVsCode.test.ts`. |
| `KNOB-06` | `PASS` | `pairwise` | `test/searchReplaceAssurance.test.ts` (pairwise #1, B10d/Q3 `.gitignore`) & QA live excluded files. |
| `KNOB-07` | `PASS` | `pairwise` | `test/searchReplaceAssurance.test.ts` (pairwise #1, B8 BOM/template) & QA live Safe Docs links. |
| `KNOB-08` | `PASS` | `unit, live-ui` | `test/searchReplaceViewAssurance.test.ts` (pairwise #2, 120-step FSM) & QA live Tree vs List view. |
| `KNOB-09` | `PASS` | `unit, live-ui` | `test/searchReplaceViewAssurance.test.ts` (25-item MRU FSM), `test/searchPanelVsCode.test.ts`. |
| `KNOB-10` | `PASS` | `pairwise, live-ui` | `test/searchReplaceViewAssurance.test.ts` (pairwise #2, `codeExcludeGlob`/`docsFolderGlob`) & QA live. |
| `KNOB-11` | `PASS` | `unit, live-ui` | `test/searchReplaceViewAssurance.test.ts` (Q4 `DEFAULT_KEYS`, `COMMANDS`, `MENU_BAR`, B3 `installKeys`). |
| `KNOB-12` | `PASS` | `unit, contract` | `test/searchReplaceAssurance.test.ts` (limits: 2000, 400, 20k, 4/8 MiB, 5s budget, 64K ign). |
| `CTR-01` | `PASS` | `contract, unit` | `test/searchReplaceAssurance.test.ts` (B11 regex pre-wrap check, groups, `becomesFound`, `replaceIn`). |
| `CTR-02` | `PASS` | `contract` | `test/searchReplaceViewAssurance.test.ts` & `test/pass4MainSearch.test.ts` (zero UI regex execution). |
| `CTR-03` | `PASS` | `contract, unit` | `test/searchReplaceAssurance.test.ts` (100-step FSM + `textMark` mismatch skips on open/disk). |
| `CTR-04` | `PASS` | `contract, unit` | `test/searchReplaceAssurance.test.ts` (Win-1252/UTF-16/CRLF/mode, history keep, B10a `historyChanged`). |
| `CTR-05` | `PASS` | `contract, unit` | `test/searchReplaceAssurance.test.ts` (multi-root dedup, 2-root 2000 cap, 2-root timeout, RO refusal). |
| `CTR-06` | `PASS` | `contract, unit` | `test/searchReplaceAssurance.test.ts` (B8 BOM + leading template YAML frontmatter, links, plan JSON). |
| `CTR-07` | `PASS` | `contract, unit` | `test/searchReplaceAssurance.test.ts` (B6) & `test/searchReplaceViewAssurance.test.ts` (`searchLines.ts`). |
| `CTR-08` | `PASS` | `state-machine` | `test/searchReplaceAssurance.test.ts` (B5 `X->false->X` loading + 80-step seeded `createAsyncQuery` FSM). |
| `CTR-09` | `PASS` | `contract` | `test/searchReplaceAssurance.test.ts` (`search`, `searchScan`, `replace`, `historyKeep` RPCs). |
| `CTR-10` | `PASS` | `contract` | `test/searchReplaceViewAssurance.test.ts` + all 8 `CTR-10` guard suites green on Bun 1.3.3 & 1.4.4. |
| `CTR-11` | `PASS` | `unit, live-ui` | `test/searchReplaceViewAssurance.test.ts` (B10c, B12 27-theme AA, B13) & QA Pass 2 4-pt visual. |
| `CTR-12` | `PASS` | `contract` | `test/searchReplaceViewAssurance.test.ts` (hygiene scan) & QA Pass 1/2 clean public boundary check. |
| `STATE-01` | `PASS` | `unit, live-ui` | `test/searchReplaceViewAssurance.test.ts` (120-step FSM clear state) & `test/solid2AuditPanels.test.ts`. |
| `STATE-02` | `PASS` | `unit, live-ui` | `test/searchReplaceViewAssurance.test.ts` (reduced-motion CSS, busy Replace lock) & QA live scan bar. |
| `STATE-03` | `PASS` | `unit, live-ui` | `test/searchReplaceViewAssurance.test.ts` (`shortfallCount`, `timedOutEmpty`, FSM) & QA live summaries. |
| `STATE-04` | `PASS` | `unit, live-ui` | `test/searchReplaceViewAssurance.test.ts` (D1 Solid `createRoot` remount) & QA Pass 2 live remount. |
| `STATE-05` | `PASS` | `state-machine` | `test/searchReplaceViewAssurance.test.ts` (B9 prune, D1 reset ticks, D3 `sameWorkspace`, 120-step FSM). |
| `STATE-06` | `PASS` | `unit, state-machine` | `test/searchReplaceAssurance.test.ts` (100-step FSM), `test/searchReplaceViewAssurance.test.ts` (B7). |
| `STATE-07` | `PASS` | `unit, state-machine` | `test/searchReplaceViewAssurance.test.ts` (1 undo step), `test/pass4MainLowsSearchGit.test.ts`. |
| `STATE-08` | `PASS` | `state-machine` | `test/searchReplaceAssurance.test.ts` (B5 FSM), `test/searchReplaceViewAssurance.test.ts` (D2/D3). |
| `STATE-09` | `PASS` | `state-machine` | `test/searchReplaceViewAssurance.test.ts` (`replaceBusy`), `test/pass3MediumsBlocksGraphSearch.test.ts`. |
| `STATE-10` | `PASS` | `unit` | `test/searchReplaceViewAssurance.test.ts` (`resolveSearchQuery` synthetic regex for filter-only). |
| `ERR-01` | `PASS` | `unit, live-ui` | `test/searchReplaceAssurance.test.ts` (B11), `test/searchReplaceViewAssurance.test.ts` (B13), live. |
| `ERR-02` | `PASS` | `unit, live-ui` | `test/searchReplaceAssurance.test.ts` (real 2-root `SEARCH_LIMIT=2000` cap) & `shortfallBlocksReplace`. |
| `ERR-03` | `PASS` | `unit, live-ui` | `test/searchReplaceAssurance.test.ts` (real 2-root `searchTimeoutMs=0`) & `test/pass4MainSearch.test.ts`. |
| `ERR-04` | `PASS` | `unit, live-ui` | `test/searchReplaceViewAssurance.test.ts` (B4 `searchScopeMoved` & `searchBoxMoved`, FSM) & QA live. |
| `ERR-05` | `PASS` | `unit, state-machine` | `test/searchReplaceAssurance.test.ts` (100-step FSM external disk edits skipped via `asSearched` marks). |
| `ERR-06` | `PASS` | `unit` | `test/searchReplaceAssurance.test.ts` (`historyKeep` abort), `test/pass4MainLowsSearchGit.test.ts`. |
| `ERR-07` | `PASS` | `unit, live-ui` | `test/searchReplaceAssurance.test.ts` (Safe Docs blocks invalid `.plan.json` edits cleanly). |
| `ERR-08` | `PASS` | `unit, live-ui` | `test/searchReplaceAssurance.test.ts` (RO), `test/searchReplaceViewAssurance.test.ts` (Q5), live. |
| `ERR-09` | `PASS` | `unit` | `test/searchReplaceAssurance.test.ts` (skips NUL binaries, >4 MiB files, >20k regex lines safely). |
| `ERR-10` | `PASS` | `unit` | `test/searchReplaceAssurance.test.ts` (unencodable Win-1252 chars & per-file error isolation). |

---

## 7. Open Questions & Ambiguities

*(All Phase 1 questions Q1–Q6 resolved by user confirmation on 2026-12-03.)*

- None.
