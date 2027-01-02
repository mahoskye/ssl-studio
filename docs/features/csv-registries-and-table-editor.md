# Feature Specification: CSV Registries & Table Editor

**Status:** Active | **Area:** CSV/TSV/TAB Registries, Table Grid & SQL Schema Sync | **Last Verified:** 2026-12-14

**Related Docs:** [ADR 0002](../adr/0002-text-is-the-source-of-truth.md), [ADR 0003](../adr/0003-the-language-server-owns-ssl.md), [ADR 0007](../adr/0007-design-is-held-to-a-standard-that-serves-starlims-work.md), [ADR 0008](../adr/0008-a-table-in-documentation-has-at-most-four-columns.md), [ADR 0009](../adr/0009-nothing-is-lost-or-destroyed-without-a-say.md), [ADR 0010](../adr/0010-everything-works-from-the-keyboard.md), [ADR 0012](../adr/0012-a-projects-work-is-written-down.md), [ADR 0015](../adr/0015-what-is-not-ssl-is-read-here.md), [ADR 0019](../adr/0019-a-file-is-written-back-in-what-it-was-written-in.md), [ADR 0026](../adr/0026-schema-is-kept-by-kind-and-prompts-are-kept.md), [ADR 0027](../adr/0027-folio-bento-shell-and-oklch-themes.md), [ADR 0031](../adr/0031-manual-catalog-reconciliation.md), [ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md), [ADR 0034](../adr/0034-in-a-text-editor-sublime-texts-editing-keys-come-first.md), [ADR 0042](../adr/0042-closing-keeps-unsaved-work-and-asks-nothing.md), [ADR 0046](../adr/0046-a-save-writes-the-encoding-the-text-was-read-in.md), [ADR 0049](../adr/0049-the-status-bar-starts-with-the-services.md), [ADR 0050](../adr/0050-a-filter-is-out-of-sight-until-it-is-asked-for.md), [ADR 0056](../adr/0056-multi-root-workspaces.md), [WORKING-DOCUMENTS.md](../WORKING-DOCUMENTS.md), [UI-DESIGN.md](../UI-DESIGN.md), [multi-root-workspaces.md](multi-root-workspaces.md), [code-editor-lsp-and-formatting.md](code-editor-lsp-and-formatting.md), [working-documents-tickets-and-exports.md](working-documents-tickets-and-exports.md), [shell-chrome-menus-and-navigation.md](shell-chrome-menus-and-navigation.md), [explorer-and-workspace-files.md](explorer-and-workspace-files.md), [source-control-and-review.md](source-control-and-review.md).

---

## 1. Purpose & Scope

CSV Registries & Table Editor turns `.csv`, `.tsv`, and `.tab` files — including STARLIMS project registries (`files.csv`, `settings.csv`, `database.csv`, `transport.csv`, and custom registries) — into an Excel / Google Sheets-grade spreadsheet editor inside SSL Studio (ADR 0019, ADR 0027, ADR 0032). Every edit writes strictly minimal text range edits onto Monaco's underlying `ITextModel` (ADR 0002), preserving untouched quoting, blank lines, ragged rows, delimiters, and Excel mixed-EOL line endings while supporting keyboard-first editing, multi-column sort/filter/group, badge formatting, targeted workspace code checks, and SQL DDL schema reconciliation.

**In scope:**
- Shared CSV/TSV/TAB parsing, delimiter detection/preservation, lossless minimal text edits, mixed-EOL writeback, and cell/row/column serialization (`src/shared/csv.ts`).
- Out-of-band CSV column badge rules, STARLIMS/registry status presets, and cell tone matching (`src/shared/csvFormat.ts`, `src/view/editor/CsvFormatDialog.tsx`).
- Pure table grid power helpers: multi-column natural sorting, column/text filtering, clipboard TSV/Markdown conversion, fill series, link/ticket tokenization, inline validation, duplicate detection, and persisted view-state snapshots (`src/shared/tablePower.ts`).
- Targeted workspace code checks and ticket-to-registry indexing (`src/shared/registryCheck.ts`, `src/shared/registryTickets.ts`, `src/view/editor/CsvCodeCheckDialog.tsx`).
- SQL DDL / ALTER parsing, schema Markdown generation/merge/reverse-SQL/drift diff, Mermaid ER diagram generation, schema doc indexing, and Docs schema ordering (`src/shared/{sqlSchema,schemaIndex,schemaList}.ts`, `generate-er-diagram` in `src/view/commands.ts`).
- Interactive spreadsheet view and shell integration (`src/view/editor/{TableView.tsx,tableRows.ts,tableViewExtra.css}`, `EditorGroup.tsx` `Text` | `Table` switch, `src/shared/{viewModes,languages}.ts`, `liveBridge.ts`, `state.ts` `holdsPendingEdit` / `tableTextToWrite`, `StatusBar.tsx` summary, `Objects.tsx` & `QuickPick.tsx` CSV column outline, `fileIcon.ts`, `Review.tsx`/`reviewFlow.ts` table diff, and `.table-*` / `.csv-*` rules in `src/view/style.css`).

**Non-goals (covered by sibling or later specs):**
- Working Documents sidebar tree, project indexing lifecycle, audit/Health panel, and `.docx`/PDF/Jira export internals ([working-documents-tickets-and-exports.md](working-documents-tickets-and-exports.md)).
- Markdown GFM inline table widgets (`cmLiveTable.ts`, [markdown-live-preview-and-inspector.md](markdown-live-preview-and-inspector.md)).
- Monaco text editor lifecycle, LSP ownership of SSL syntax (ADR 0003), and non-SSL Prettier/SQL formatting ([code-editor-lsp-and-formatting.md](code-editor-lsp-and-formatting.md)).
- Global Settings editor architecture, multi-root workspace mounting, and shell chrome ([settings-themes-and-customizations.md](settings-themes-and-customizations.md), [multi-root-workspaces.md](multi-root-workspaces.md), [shell-chrome-menus-and-navigation.md](shell-chrome-menus-and-navigation.md)).

---

## 2. Current Behavior

| ID | Area | Requirement |
| --- | --- | --- |
| `REQ-01` | View modes | `.csv`/`.tsv`/`.tab` open in Table grid; switch `Text`\|`Table` on one Monaco model (ADR 0002). |
| `REQ-02` | CSV parsing | Auto-detect `,`/`\t`/`;`/`\|`, BOM-safe offsets, ragged rows, no-header, CR/LF/CRLF mixed-EOL. |
| `REQ-03` | Literal cells | Cells render literal plain text without Markdown parsing; badges live out-of-band (ADR 0027). |
| `REQ-04` | Inline edit | Double-click/`Enter`/`F2`/typing edits cell or new row; `Alt+Enter` breaks the line, `Enter` saves. |
| `REQ-05` | Cell picker | Portaled combobox offers badge values, tickets, and column values; resting pointer never hijacks. |
| `REQ-06` | Grid & nav | Sticky headers/gutter, virtualized rows, roving focus, arrows/Page/Home/End, rectangular select. |
| `REQ-07` | Fill & paste | `Ctrl+D`/`Ctrl+R`, fill-handle series (`Alt` literal), TSV/Markdown copy, paste (stays selected). |
| `REQ-08` | Row & col ops | Insert, duplicate, delete, drag/`Alt+Arrow` rows; add, rename, delete, drag/save column order. |
| `REQ-09` | Sort & filter | Multi-column natural sort + Apply to file, row/column value filters, chips, grouping, pin-on-edit. |
| `REQ-10` | Find/replace | Inline `Ctrl+F`/`Ctrl+H` bar with case/word/regex, col/selection scope, single and Replace All. |
| `REQ-11` | Layout & stats | Column resize, auto-fit, freeze, hide/show, reset view, bulk bar, footer range & status tallies. |
| `REQ-12` | Badge rules | Out-of-band `csvTable` column badge rules, presets, table import, live preview, User/Workspace save. |
| `REQ-13` | Registry links | Click/`Ctrl+Enter` opens schema docs, workspace files, tickets, and `http(s)` URLs; warns on issues. |
| `REQ-14` | Validation | Flags duplicate keys, missing primary keys, bad paths, unknown tickets/badges; `F8` cycles issues. |
| `REQ-15` | Code check | Targeted column code check across all/filtered/checked/selected rows with three-state hit badges. |
| `REQ-16` | SQL & schema | Parse SQL DDL/ALTER, sync Primary `database.*`, generate/merge/diff schema Markdown & Mermaid ER. |
| `REQ-17` | Schema index | Index schema tables/docs, column previews, undocumented SQL refs, usages, and `schemaList` order. |
| `REQ-18` | Shell links | Outline/Quick Outline column jump, Status Bar `Table` summary, MenuBar Find, export CSV/TSV file. |

### Behavioral details

- **Text as source of truth & lossless editing (`REQ-01`, `REQ-02`, `REQ-03`):** `.csv`, `.tsv`, and `.tab` tabs (all mapped to language `"csv"` and `"data"` file icon; Q2) default to interactive `Table` mode with a header-bar `Text` | `Table` switch (`EditorGroup.tsx`, `src/shared/viewModes.ts`); the persisted file-type default lives in `view.table.text` while split groups keep independent modes. `parseCsv` skips a leading UTF-8 BOM without shifting offsets, auto-detects `,`, `\t`, `;`, or `|` from the first unquoted logical record (honoring `prefer: csvDelimiterForPath(path)` for `.tsv`/`.tab`), preserves `start`/`end` offsets per cell, records unclosed-quote and ragged-row diagnostics in `problems`, and supports `hasHeader: false` (synthetic `Column 1..N`). CSV cells are strictly plain text (ADR 0027): Markdown syntax is never parsed inside cells. Every mutation except explicit delimiter conversion (`convertCsvDelimiter`) applies strictly minimal text edits (`cellChangeEdit`, `insertRowEdit`, `appendRowEdit`, `moveCsvRowEdit`, `sortCsvRowsEdit`, `deleteCsvRowsEdits`, `addCsvColumnEdits`, `renameCsvColumnEdits`, `deleteCsvColumnEdits`, `reorderCsvColumnsEdits`, handling CRLF, LF, and standalone CR `\r`) routed through `csvEditsKeepingDelimiter` so edits never flip the file's detected delimiter. On save, `tableTextToWrite` preserves Excel mixed-EOL files (CRLF row terminators with bare LF inside quoted cells) across `.csv`, `.tsv`, and `.tab`.
- **Spreadsheet editing, navigation, selection, fill & paste (`REQ-04`..`REQ-08`):** Clicking or navigating via arrows, `PageUp`/`PageDown`, `Home`/`End`, `Ctrl+Home`/`Ctrl+End`, or `Shift+Arrow`/drag-select moves across virtualized `displayRows()` while holding keyboard focus on `rootEl` when the active row scrolls outside the rendered window (`focusAfterRowsDrawn`); pressing a navigation key on `.table-view` when `activeCell` is `null` activates the first visible cell (or last cell on `Ctrl+End`, or ghost cell when empty and writable) without overwriting on stray letter keys (C2-D9). `Ctrl+Arrow` goes to the edge of the filled cells, and `Ctrl+A` marks the table as it is shown. `Ctrl+X` marks cells as cut, which the first paste into a table moves; an undo of that is made in both files or in neither. `Enter`, `F2`, double-click, or direct character typing (including Windows AltGr and macOS Option characters via dynamic `currentKeyOs()` / `typedCharacter`) opens an inline `<input>` (or `<textarea>` when multiline or via `Shift+Enter`/`Alt+Enter` on both body and ghost rows; C2-D11, where `breakLineIn` makes `Alt+Enter` a line break as well and the box grows to six lines), backed by `holdsPendingEdit` so unsaved cell drafts commit before save, tab close, or view switching. All TableView `keydown` handlers yield to active IME composition (`isImeComposing`: `e.isComposing || e.keyCode === 229`; C3-1), and all TableView tooltips, `aria-label`s, menu shortcut hints, and undo notices format `Cmd+...` on macOS vs `Ctrl+...` elsewhere (`tableModKeyLabel()`; C3-7). A portaled combobox suggests configured badge values, workspace tickets, or distinct column values without hijacking `Enter`/`Tab` under a resting pointer (`stepSuggestionMark` / `suggestionTaken`), positioned with viewport-clamped `placeAnchoredMenu` and dynamic `max-height` (`computeCellPickerStyle`; C2-D10). `Tab` and `Shift+Tab` out of such a box choose the next cell and open none (`tabToCell`), so that what is typed there replaces what it held, as in Excel. On writable files, a blank final ghost row (`<tfoot>`) appends new rows only when content is entered; on read-only files (`isPathReadOnly(props.path)`), the ghost row and fill-handle square are hidden, mutating Bulk Bar / Find Replace / context-menu items are disabled with unlock tooltips, `commitCell` never advances into the hidden ghost row, live read-only transitions or external column/row deletions immediately close any stranded ghost or body cell editor (`shouldCloseActiveEditor`; C3-5), and keyboard/paste/command/menu mutations fail fast with the read-only toast (Q1, C2-D7). `Ctrl+D`, `Ctrl+R` (yielded from global `quick-outline` by `shouldLetEditorHandleKey` when focus is inside the `.table-view` grid while preserving Quick Outline in Markdown tables, inputs, and user overrides; C2-D1), and the Excel-style fill handle (`Alt` for literal copy) fill values or series (`generateFillSeries`: integers, prefixes, zero-padded numbers clamping at 0, weekdays, months, and ISO/slash/dash calendar dates). Multi-cell copy (`Ctrl+C`), `Copy TSV`, `Copy CSV`, and `exportTableRowsToFile` preserve raw cell values verbatim — including formula-leading text (`=`, `+`, `-`, `@`) — for lossless RFC 4180 round-trip fidelity per ADR 0002 (one-way stakeholder CSV formula neutralization under `CWE-1236` lives in `src/shared/docExport.ts`, not lossless TableView file/clipboard operations; C3-11 Option A). Markdown copies (`tableToMarkdown`, `cellsToMarkdownTable`) escape backslash-preceded pipes and CR/LF linebreaks without splitting GFM cells (C3-9), and paste fills the cells that are marked (`filledGrid`: one value goes into all of them, a block as often as it goes into them), with minimal per-cell edits from their top left one (`pasteStart`), active-filter confirmation where it goes on past them, and overflow reporting (`pasteFit`/`pasteNotice`), and leaves what it wrote selected where it stands together (`pastedRange`). Row insert/duplicate/delete/drag/`Alt+Up`/`Alt+Down` and column add/rename/delete/drag/`Alt+Left`/`Alt+Right` + `Apply to file` write undoable Monaco edits and remap active filters, sorts, widths, frozen/hidden sets, grouping, and running code checks across Undo/Redo.
- **Sort, filter, grouping, Find/Replace & layout stats (`REQ-09`..`REQ-11`):** Clicking headers cycles `asc -> desc -> none` (`Shift+Click` adds multi-column priority badges) using natural numeric/text comparison (`compareSortValues`: numbers <=15 digits < `Intl.Collator` text, and empty cells last in both directions) with optional `Apply sort to file`. Row text filtering stays hidden until summoned from Table Actions (ADR 0050); per-column header filter popovers combine text search, distinct-value checkboxes in the order of a sort with their counts beside (capped at 250 with narrowing prompt), `Only`, `All`/`None`, and quick sort/badge actions, anchored with `placeAnchoredMenu` and dynamically remeasured or dismissed when `.table-scroll` scrolls the column header out of view (`filterPopoverScrollAction`; C2-D10). Editing or adding a row while filters are active pins that row (`pinRowIfFiltered`) so it stays visible until filters change. Grouping by any column inserts collapsible group header rows with group checkboxes and badge chips. Inline Find & Replace (`Ctrl+F` / `Ctrl+H` and MenuBar `Edit > Find`/`Replace` via identity-checked `unregisterTableFind`; C2-D5) supports case, whole-word, regex, current-column, and frozen multi-cell selection scope, plus single `Replace` and atomic `Replace all`, whose count stands in the bar until the search, the text or the replacement changes. The chip of a column's filter opens that filter, which then hangs from the chip, and its cross clears it. Layout controls support drag-resize, double-click auto-fit (sampling up to 500 rows), column freezing, hiding (keeping >=1 visible), and one-click `Reset table view`, with `TableViewStateStore` resisting prototype-polluting keys (`__proto__`/`constructor`/`prototype`; C3-3). Checking row boxes reveals a bottom bulk action bar (`Set <status>…`, `Assign ticket…`, `Set column…`, `Copy TSV`/`CSV`/`Markdown`, `Check in code…`, `Delete`) placed below the grid so rows never shift under the pointer. The compact footer strip shows visible/total rows, selected count, clickable status tally pills (up to 8 + `+N more`) resolved from `statusCol()` (preferring literal `"status"` and falling back to the first `csvTable`-matched badge column; Q4), and range- or column-aware `Count`, `Non-empty`, `Distinct`, `Sum`, and `Avg` stats.
- **Badges, links, inline validation & targeted code checks (`REQ-12`..`REQ-15`):** Out-of-band `settings.csvTable` maps column header patterns to badge tones (`done`, `active`, `waiting`, `warn`, `error`, `off`) with STARLIMS/registry presets, table value import, value search, live pill previews, prototype-safe literal value keys (`__proto__`, `constructor`, `toString`, `hasOwnProperty`; C3-3), and `User` / `Project` save scopes (`CsvFormatDialog.tsx`), honoring `isWorkspaceSettingsReadOnly()`, refusing silent user-settings fallback when workspace/nested-`.ssl-studio` settings are read-only (`disableColumnBadgeSetting`, `saveCsvFormatConfig`; C2-D4, C3-6), and verifying `saveSetting()` succeeded with `workspaceKey()`, `workspaceResetEpoch()`, and mount-lifecycle guards (B1, C2-D3, C3-2). Cells auto-link matching schema docs (in `database.*` or object/table columns), workspace files (in `files.*` or `path`/`file` columns, resolved via `resolveWorkspaceFileLink` against the owning workspace folder root while rejecting NUL bytes and drive-relative `\foo` paths and normalizing UNC `..` segments; B4, C3-8), known workspace ticket keys (in ticket columns and prose cells; `registryTickets.rowsByTicket` stays on canonical literal `"status"` per Q4), and `http(s)` URLs via Click or `Ctrl+Enter`. Inline validation flags duplicate column-0 keys, missing primary keys on non-empty rows, missing/malformed workspace paths, unknown ticket keys, and unrecognized badge values (with `F8` / `Shift+F8` cycling and an issue filter pill). Targeted code checks (`CsvCodeCheckDialog.tsx`, `registryCheck.ts`) extract distinct values from all/filtered/checked/selected rows (optionally splitting comma/semicolon lists), scan serially via `scanValuesInTurn`, report three-state results (`found` clickable hit count, `missing` = `not in code`, `unknown` = `not checked` on scan timeout), survive column reorders/deletes, and cancel cleanly on user click, view unmount, or full workspace reset (`workspaceKey()`, `workspaceResetEpoch()`, and synchronous cleanup in `onWorkspaceFullReset`; C2-D3, C3-2).
- **SQL DDL schema reconciliation, indexing & shell wiring (`REQ-16`..`REQ-18`):** `sqlSchema.ts` parses T-SQL, Oracle/PL-SQL, and ANSI DDL (`CREATE`/`ALTER` tables, views, procedures, functions, triggers, indexes, sequences, primary/foreign/unique/check constraints, and queried table names), renders and merges schema Markdown tables while preserving hand-written notes and flagging dropped objects (`mergeSqlTablesIntoMarkdown`), reverse-generates zero-drift SQL DDL (`schemaMarkdownToSql`), computes column/key/index drift (`diffSqlAgainstSchemaMarkdown`), and generates Mermaid `erDiagram` blocks with sanitized foreign-key relationship labels preventing newline, fence, Mermaid directive, and HTML injection (`generateMermaidErDiagram`, wired to `Schema: Generate Mermaid ER Diagram…` in `commands.ts` with entry-captured `workspaceKey()`, `workspaceResetEpoch()`, and active-tab verification on insert; C2-D3, C3-4). `Sync from schema SQL…` appears exclusively for `database.csv`/`database.tsv`/`database.tab` whose longest-prefix owning folder is **Primary** (`folderForPath(path)?.primary`, preventing nested secondary folders inside Primary from being misclassified; ADR 0056; Q3, C2-D8), appends discovered SQL objects using fresh post-modal column indices (B5), and marks removed `From <file>` rows as `gone` while skipping unreadable files (`unreadFilesSaid`, `registryRowsGone`). `schemaIndex.ts` and `schemaList.ts` back Docs schema grouping (by kind with subfolder parts and catalog last), schema hovers/completions, and Inspector schema usages. `Objects.tsx` and `QuickPick.tsx` list CSV/TSV/TAB columns with path-preferred delimiter parsing (including `outline("csv", text, filePath)`; C3-10) and jump directly to columns in `TableView` (via identity-checked `unregisterTableColumnJump`; C2-D5) or exact `getPositionAt(cell.start)` coordinates in Text view (B6); `StatusBar.tsx` displays `Table` and path-aware `N rows × M cols` while hiding text-only line/col/EOL chrome (ADR 0032, ADR 0049); `Review.tsx` diffs `.csv`/`.tsv`/`.tab` and untitled `language === "csv"` buffers in Table diff view (C2-D11); Table Actions exports visible rows via `exportTableRowsToFile` (quoting record 0 with `csvFirstRecordCell` so TSV delimiter auto-detection holds; C3-9) relative to the owning folder with open-buffer Monaco sync (`applyText`/`save`), Local History (`historyKeep`/`historyChanged`), `treeVersion` refresh, read-only, overwrite, `workspaceKey()`, and `workspaceResetEpoch()` switch guards (B4, C2-D2, C3-2).

---

## 3. Contracts, Settings & Knobs

### Settings & User-Facing Knobs

| ID | Knob | Default | Behavior |
| --- | --- | --- | --- |
| `KNOB-01` | `view.table.text` | `false` | Persisted file-type default (`Table` vs `Text`) plus per-group `tableText` for split panes. |
| `KNOB-02` | `csvTable` | Defaults | `badgeFormatting` toggle and column badge rules (`columns`, `values`, `fallback`) in Settings. |
| `KNOB-03` | `hasHeader` | `true` | Toggle first row as header vs data (synthetic `Column 1..N`); persisted per file (Q5). |
| `KNOB-04` | `delimiter` | `"auto"` | View delimiter override (`auto`/`,`/`\t`/`;`/`\|`); persisted per file (Q5). |
| `KNOB-05` | `widths` | Auto | Per-column pixel widths (`72..480`px auto-fit); persisted per file in `localStorage` (Q5). |
| `KNOB-06` | `frozen` | `[]` | Sticky left-pinned column indices; persisted per file in `localStorage` (Q5). |
| `KNOB-07` | `order` | Natural | Visual column reorder before Apply to file; persisted per file in `localStorage` (Q5). |
| `KNOB-08` | `hidden` | Empty | Hidden column indices (always keeps >=1 visible); persisted per file in `localStorage` (Q5). |
| `KNOB-09` | `sorts` | `[]` | Multi-column `SortSpec[]` (`Shift+Click` adds priority); persisted per file (Q5). |
| `KNOB-10` | `groupBy` | `null` | Column index for collapsible row grouping; persisted per file (Q5). |
| `KNOB-11` | `Code check spec` | `code` | Column, row scope, file scope/globs, whole-word, case, and `splitLists`; session-remembered. |

### Contracts & Source-Invariant Guards

Cross-cutting workspace, settings, shell, and code-editor contracts live in [multi-root-workspaces.md](multi-root-workspaces.md), [settings-themes-and-customizations.md](settings-themes-and-customizations.md), [shell-chrome-menus-and-navigation.md](shell-chrome-menus-and-navigation.md), [code-editor-lsp-and-formatting.md](code-editor-lsp-and-formatting.md), and [working-documents-tickets-and-exports.md](working-documents-tickets-and-exports.md). Feature-specific contracts:

| ID | Surface | Invariant |
| --- | --- | --- |
| `CTR-01` | Text truth | Minimal offset edits only; 1 `applyFullText` (delimiter convert); all writes keep delimiter. |
| `CTR-02` | 1-col & EOL | Empty 1-col rows serialize as `""`; `tableTextToWrite` keeps CRLF + bare-LF on csv/tsv/tab. |
| `CTR-03` | Pending edit | `holdsPendingEdit` flushes open cell/ghost edits on save, close, view switch, and tab leave. |
| `CTR-04` | Stale editor | `cellEditGuard` closes stale editor on external model change without overwriting newer text. |
| `CTR-05` | Solid 2 UI | Keyed `<Show>` editors, stable `<For>` row IDs, one-shot dialog signals, `untrack()` guards. |
| `CTR-06` | Virtual & keys | Focus held on `rootEl` offscreen; `typedCharacter` supports AltGr/Option; `greatest()` >125k rows. |
| `CTR-07` | Picker & scan | Resting pointer ignored (`stepSuggestionMark`); `scanValuesInTurn` runs serially with timeout. |
| `CTR-08` | Undo remap | `colSnapshotTransitionKey` & `columnMoves` restore UI state and active code check on undo/redo. |
| `CTR-09` | SQL & schema | Dialect-aware DDL/ALTER round-trip (`diffSqlAgainstSchemaMarkdown` zero drift); `textOrWhy`. |
| `CTR-10` | Path safety | `resolveWorkspaceFileLink` jails paths inside folder root; `exportVisibleToFile` uses `fileExists`. |
| `CTR-11` | Multi-root | File links, validation, and export resolve to owning folder; schema sync Primary-only (ADR 0056). |
| `CTR-12` | Read-only | RO hides ghost/fill handle, disables mutating UI, blocks up-front, and gates RO Primary settings. |
| `CTR-13` | CSS & A11y | Z-index `55/58 < 60`, `.table-sel-col` in `style.css`, reduced-motion, WCAG AA on 27 themes. |
| `CTR-14` | Public data | Zero private STARLIMS code, hosts, staff names, credentials, or legacy demo names (AGENTS.md). |

---

## 4. States & Failure Modes

### States & Transitions

| ID | Subsystem | Transitions |
| --- | --- | --- |
| `STATE-01` | View mode | `Table` <-> `Text` per group (`view.table.text` default); split panes hold independent modes. |
| `STATE-02` | Cell edit | Browsing -> Open (`<input>`/`<textarea>` + `holdsPendingEdit`) -> Commit/Move or Esc/Stale close. |
| `STATE-03` | Selection | Single cell <-> Rectangular range (Shift/drag) <-> Fill-handle drag preview -> Atomic commit. |
| `STATE-04` | Code check | Idle -> Running (`checkRunId` + serial scan) -> Complete/Partial/Cancelled -> Cleared on switch. |
| `STATE-05` | Col drag/size | Idle -> 5px threshold -> Drag ghost + drop target -> Reorder view (`Apply to file` / `Esc`). |
| `STATE-06` | Schema undo | Before snapshot -> Delete/Reorder columns -> Directed `colSnapshots` + `columnsAcross` undo/redo. |
| `STATE-07` | View persist | Default -> Mutated view -> 250ms debounced `localStorage` upsert (LRU 40) -> Reset removes entry. |
| `STATE-08` | Filter pop | Closed -> Anchored (`placeAnchoredMenu`) -> Text/value/only toggles -> Esc/outside restores focus. |

### Error & Failure Modes

| ID | Condition | Recovery |
| --- | --- | --- |
| `ERR-01` | Malformed CSV | Unclosed quotes/ragged rows show `.table-problems` banner with `Text` view fallback; no data drop. |
| `ERR-02` | Delim refusal | `csvEditsKeepingDelimiter` rejects first-row edit that flips delimiter and offers `Convert…`. |
| `ERR-03` | Bad regex | Invalid Find regex shows `Invalid regex` `role="alert"` and `aria-invalid` without crashing grid. |
| `ERR-04` | Scan timeout | Timed-out `searchScan` marks terms `unknown` (`not checked N`) instead of false `not in code`. |
| `ERR-05` | Unread SQL | Unreadable/oversized SQL files surface via `unreadFilesSaid`; `registryRowsGone` skips their rows. |
| `ERR-06` | Read-only file | Read-only folder blocks edits and notifies unlock hint without mutating file or view (B2/B3/Q1). |
| `ERR-07` | Settings fail | Failed `saveSetting` (`undefined`) or RO Primary keeps dialog open and avoids false success (B1). |
| `ERR-08` | Bad file link | Traversal/illegal paths render `.table-val-warn` without opening; missing files warn in tooltip. |
| `ERR-09` | Stale async | Tab close or workspace switch during prompt/scan aborts without disposed-model writes (B5). |
| `ERR-10` | Large file | File index >=20k skips false missing-file warns; `greatest()` avoids >125k spread overflow. |

---

## 5. Design Deltas

| Date | Change | Why |
| --- | --- | --- |
| 2026-12-04 | Phase 1 draft | Establish living spec, oracle boundaries, queued defects (`B1`–`B7`), and intent questions (`Q1`–`Q5`). |
| 2026-12-04 | Confirm Q1-Q5 | Confirmed RO UI (Q1), full `.tab` support (Q2), Primary sync (Q3), `statusCol` pills (Q4), persist (Q5). |
| 2026-12-04 | Phase 2 B1-B10 | Ratcheted B1-B7 + B8 (27-theme AA chips), B9 (unclosed quote), B10 (`hasHeader`/`delimiter`). |
| 2026-12-04 | QA Pass 1 D1-D5 | Ratcheted RO undo/redo (`TableView`+`MenuBar`), `.tab` dupes/prefer, RO move/Del, 250ms persist. |
| 2026-12-04 | QA Pass 2 PASS | Promoted all 61 IDs to Active/PASS after independent fresh-context `qa-evaluator` Pass 2 & live QA. |
| 2026-12-06 | Cycle 2 D1-D12 | Ratcheted Ctrl+R, export sync, wsKey, RO badge, bridge, AA contrast, Solid 2 mount, scroll & keys. |
| 2026-12-06 | Cycle 2 P2 fixes | Ratcheted ghost/row-num/revealed/group AA contrast (`C2P2-1`) and open-buffer save fail (`C2P2-2`). |
| 2026-12-14 | Cycle 3 C3-1..C3-10 | Ratcheted IME, epoch reset, __proto__, ER label, RO edit/scope, Cmd+, UNC, MD/TSV & TSV outline. |
| 2026-12-14 | Confirm C3-11 (A) | Confirmed verbatim RFC 4180 TableView export/copy (ADR 0002); CWE-1236 stays in docExport.ts. |
| 2026-12-23 | `Tab` and `Enter` | `Tab` goes from cell to cell, `Enter` then to the first column typed in (ADR 0070). |
| 2026-12-25 | `F2` in a cell | The cursor is at the end of its text, as in Excel; it had all of it selected. |
| 2026-12-25 | Ticket exports | Not a registry: no status marks, and "Import these tickets…" takes them in. |
| 2026-12-25 | `Alt+Enter` | Breaks the line in a cell that has several lines too; the next line ran onto this one. |
| 2026-12-25 | `Enter` | Saves a cell that has several lines too, as in Excel; it added an empty line. |
| 2026-12-25 | Values of a filter | In order, numbers by their value, as Excel has them; they were by their count. |
| 2026-12-25 | A filter's chip | Its words open the filter, its cross clears it; a click on the words had thrown it away. |
| 2026-12-25 | After a paste | All that was pasted is selected, from its top left cell. |
| 2026-12-25 | Replace all | The find bar says how many cells; a notice each time piled up over the table. |
| 2026-12-25 | A column "State" | Values of its own (IN USE) are no issues unless most of the column has the app's words. |
| 2026-12-25 | Section and setting | The two name a row together: a section that comes several times is no duplicate key. |
| 2026-12-25 | States at the bottom | Counted among the rows the other filters leave; they were of the whole file. |
| 2026-12-25 | Escape on a cell | The cell stays active and keeps the keyboard; several chosen cells become that one. |
| 2026-12-25 | `Ctrl+H` from a cell | To the find box, and from there to the replace box, as in VS Code. |
| 2026-12-25 | Find bar, Tab | From the find box to the replace box and back. A paste in the bar is for no cell. |
| 2026-12-26 | Keys | A few names over many rows are no key: a price list is not a list of doubles (ADR 0093). |
| 2026-12-26 | First cell empty | A first column that a fifth of the rows lack is no key, unless it is called an ID. |
| 2026-12-27 | Paste, marked cells | One value fills them all, as in Excel, and a block is repeated as often as it goes into them. |
| 2026-12-27 | Copy, paste, fill | No notice over the table, except for what was left out (ADR 0103). |
| 2026-12-27 | Place in a table | Sorting, filters, cells and scroll are there again with the tab (`REQ-09`, ADR 0104). |
| 2026-12-27 | Frame of the table | It lies over the rows and columns that stay put. |
| 2026-12-27 | Table, restart | The chosen cell is chosen again, by its line. A text made of the table opens there. |
| 2026-12-27 | Column names | `m` and `M` are two columns, each with its own badge rule. |
| 2026-12-27 | Uneven rows | Named by their numbers, gone to, and what stands after the last column is shown. |
| 2026-12-27 | Table in a split | A jump goes to the half that is worked in, not to the first one that shows the table. |
| 2026-12-27 | An empty file | A pasted table becomes the file, or its columns are named; one undo takes it back (`REQ-07`). |
| 2026-12-27 | Blanks in a cell | Several keep their width; at the ends of a value each is a dot (`REQ-03`). |
| 2026-12-27 | Tab while typing | It chooses the next cell, and typing replaces what that holds, as in Excel (`REQ-04`). |
| 2026-12-27 | Setting of an area | A third column called Area, Site or the like is part of the key; a remark is not (`REQ-14`). |
| 2026-12-27 | Old tickets | One older than the oldest in the project, or a word without a number, is not (`REQ-14`). |
| 2026-12-28 | Opened table | The first cell is chosen, so a paste or an arrow has a place (`REQ-04`). |
| 2026-12-28 | Short settings list | One value for a district beside the general one is no duplicate (`REQ-14`). |
| 2026-12-28 | Beside the cells | A press there, or a tap, chooses no cell, and the table keeps the keyboard (`REQ-04`). |
| 2026-12-28 | Key of a list | The fewest first columns whose names come again only as often as slips do (ADR 0120, `REQ-14`). |
| 2026-12-28 | Readings in a list | A column for the value names settings, not readings, whose names come again too often (`REQ-14`). |
| 2026-12-28 | ID beside a value | An ID is a name by itself, and a meaning or an owner is told of a row, no part of it (`REQ-14`). |
| 2026-12-28 | Tab in a `.tsv` | In the Text view it writes a tab, in a `.tab` file too, whatever is set (`REQ-01`). |
| 2026-12-28 | Keyboard at a start | The chosen cell of the table in use has the keyboard, and not one beside it (`REQ-06`). |
| 2026-12-28 | Cut and paste | `Ctrl+X` marks cells and the first paste moves them; from a file closed since it copies (`REQ-07`). |
| 2026-12-28 | Undo of a move | In both files or in neither; a line says which has gone on, is closed or is locked (`REQ-07`). |
| 2026-12-28 | Mark all | `Ctrl+A` marks the table as filter and order show it, in an open cell its text (`REQ-06`). |
| 2026-12-28 | Ctrl with an arrow | Goes to the edge of the filled cells, with Shift it marks up to there (`REQ-06`). |
| 2026-12-28 | Empty cells, sorted | Last in both directions, as in Excel (`REQ-09`). |
| 2026-12-28 | Come back to | Its marked cells are marked and have the keyboard, by name and by `Ctrl+Tab` too (`REQ-09`). |
| 2026-12-28 | Right button | Within marked cells it leaves them marked, on whichever of them it is pressed (`REQ-07`). |
| 2026-12-28 | Changed on the disk | The chosen cell goes along with its row, told by the key columns or the whole row (`REQ-06`). |
| 2026-12-28 | Undo of that change | The chosen cell goes along with its row there too, and with redo (`REQ-06`). |
| 2026-12-28 | Chosen row is gone | Its neighbour, as the rows are shown, is chosen in its place (`REQ-06`). |
| 2026-12-28 | Behind another tab | The chosen cell is on its row again when the file was changed meanwhile (`REQ-09`). |
| 2026-12-28 | Menu of a row | It acts on that row, wherever it is by then, and on none once it is gone (`REQ-08`). |
| 2026-12-28 | Copied rows | In a table they are pasted without the column names, which a sheet still gets (`REQ-07`). |
| 2026-12-28 | Cut, then changed | What is cut goes along with its rows when somebody else writes the file (`REQ-07`). |
| 2026-12-29 | A long table | What is in sight stays there when somebody else adds or takes rows (`REQ-06`, ADR 0134). |
| 2026-12-29 | Back to a long table | The rows that were in sight are, whatever others added above them (`REQ-06`). |
| 2027-01-02 | Pasted picture | It is said that a table has no place for one, and nothing changes (`REQ-07`). |

---

## 6. Verification & Traceability

Verified `PASS` across all 61 IDs on `2026-12-14` (Cycle 3 adversarial QA, `C3-1`–`C3-11` ratchets, Solid 2.0.3 mounted tests, 27-theme AA sweep, and live Chromium 3-theme Wide/Narrow verification).

| ID | Status | Method | Evidence |
| --- | --- | --- | --- |
| `REQ-01` | `PASS` | Unit + Pairwise | `test/csvTablesAssurance.test.ts`, `test/csvTablesViewAssurance.test.ts` (Q2 `.tab`, Text\|Table) |
| `REQ-02` | `PASS` | Unit + Fuzz | `test/csvTablesAssurance.test.ts`, `test/r5bCsvAndTablePower.test.ts` (B7 CR-only, B9 quote, EOL) |
| `REQ-03` | `PASS` | Unit + Contract | `test/csvTablesAssurance.test.ts`, `test/r5aTableViewUi.test.ts` (literal cells + badges) |
| `REQ-04` | `PASS` | Unit + Contract | `test/csvTablesAssurance.test.ts`, `test/csvTablesViewAssurance.test.ts` (Q1/B3 inline/ghost) |
| `REQ-05` | `PASS` | Unit + Contract | `test/csvTablesAssurance.test.ts`, `test/pass4MainTables.test.ts` (picker resting pointer) |
| `REQ-06` | `PASS` | Unit + Contract | `test/csvTablesAssurance.test.ts`, `test/pass3LowsTable.test.ts` (virtualization, nav, range) |
| `REQ-07` | `PASS` | Unit + Contract | `test/csvTablesAssurance.test.ts`, `test/pass4LowsTables.test.ts` (fill series, TSV/MD, paste) |
| `REQ-08` | `PASS` | FSM + Contract | `test/csvTablesAssurance.test.ts`, `test/csvTablesViewAssurance.test.ts` (row/col CRUD, B3) |
| `REQ-09` | `PASS` | Pairwise + Unit | `test/csvTablesAssurance.test.ts`, `test/r6TableViewPower.test.ts` (multi-sort, filters, group) |
| `REQ-10` | `PASS` | Unit + Contract | `test/csvTablesAssurance.test.ts`, `test/r6TableViewPower.test.ts` (Find/Replace, regex, scope) |
| `REQ-11` | `PASS` | Unit + Contract | `test/csvTablesAssurance.test.ts`, `test/csvTablesViewAssurance.test.ts` (layout, bulk, Q4) |
| `REQ-12` | `PASS` | Unit + Contract | `test/csvTablesAssurance.test.ts`, `test/csvTablesViewAssurance.test.ts` (B1 save/RO Primary) |
| `REQ-13` | `PASS` | Unit + Contract | `test/csvTablesAssurance.test.ts`, `test/csvTablesViewAssurance.test.ts` (links, B4 multi-root) |
| `REQ-14` | `PASS` | Unit + Contract | `test/csvTablesAssurance.test.ts`, `test/csvTablesViewAssurance.test.ts` (dupes+`.tab` D2, F8) |
| `REQ-15` | `PASS` | Pairwise + Unit | `test/csvTablesAssurance.test.ts`, `test/pass4MainTables.test.ts` (serial scan, 3-state) |
| `REQ-16` | `PASS` | Unit + Contract | `test/csvTablesAssurance.test.ts`, `test/csvTablesViewAssurance.test.ts` (SQL/ER, Q3, B5) |
| `REQ-17` | `PASS` | Unit + Contract | `test/csvTablesAssurance.test.ts`, `test/schemaList.test.ts` (`schemaIndex` & `schemaList`) |
| `REQ-18` | `PASS` | Unit + Contract | `test/csvTablesAssurance.test.ts`, `test/csvTablesViewAssurance.test.ts` (B6, Q2, B4 export) |
| `KNOB-01` | `PASS` | Pairwise (M3) | `test/csvTablesAssurance.test.ts` (`view.table.text` 9-row 36/36 matrix) |
| `KNOB-02` | `PASS` | Unit + Contract | `test/csvTablesAssurance.test.ts`, `test/csvTablesViewAssurance.test.ts` (`csvTable`, B1) |
| `KNOB-03` | `PASS` | Pairwise (M1) | `test/csvTablesAssurance.test.ts` (`hasHeader` Matrix 1 + B10 persistence) |
| `KNOB-04` | `PASS` | Pairwise (M1) | `test/csvTablesAssurance.test.ts`, `test/csvTablesViewAssurance.test.ts` (`delimiter`, B2, B10) |
| `KNOB-05` | `PASS` | Unit + FSM | `test/csvTablesAssurance.test.ts`, `test/r6TableViewPower.test.ts` (`colWidths` + LRU-40) |
| `KNOB-06` | `PASS` | Pairwise (M1) | `test/csvTablesAssurance.test.ts`, `test/r5aTableViewUi.test.ts` (`frozenCols`) |
| `KNOB-07` | `PASS` | Unit + FSM | `test/csvTablesAssurance.test.ts`, `test/tableViewPower.test.ts` (`colOrder` + Apply) |
| `KNOB-08` | `PASS` | Pairwise (M1) | `test/csvTablesAssurance.test.ts`, `test/r5bCsvAndTablePower.test.ts` (`hiddenCols` >=1 guard) |
| `KNOB-09` | `PASS` | Pairwise (M1) | `test/csvTablesAssurance.test.ts`, `test/r6TableViewPower.test.ts` (multi-column `SortSpec[]`) |
| `KNOB-10` | `PASS` | Pairwise (M1) | `test/csvTablesAssurance.test.ts`, `test/pass4MainLowsTables.test.ts` (`groupByCol`) |
| `KNOB-11` | `PASS` | Pairwise (M2) | `test/csvTablesAssurance.test.ts` (code check 12-row 66/66 matrix) |
| `CTR-01` | `PASS` | FSM + Contract | `test/csvTablesAssurance.test.ts`, `test/csvTablesViewAssurance.test.ts` (1 `applyFullText`) |
| `CTR-02` | `PASS` | Unit + FSM | `test/csvTablesAssurance.test.ts`, `test/r5bCsvAndTablePower.test.ts` (1-col `""`, B7, Q2) |
| `CTR-03` | `PASS` | Contract | `test/csvTablesViewAssurance.test.ts` (`holdsPendingEdit` flush + `tableTextToWrite`) |
| `CTR-04` | `PASS` | Unit | `test/csvTablesAssurance.test.ts`, `test/pass3MediumsTable.test.ts` (`cellEditGuard`) |
| `CTR-05` | `PASS` | Contract | `test/csvTablesViewAssurance.test.ts`, `test/solid2AuditEditors.test.ts` (Solid 2 guards) |
| `CTR-06` | `PASS` | Unit + Contract | `test/csvTablesAssurance.test.ts`, `test/csvTablesViewAssurance.test.ts` (AltGr, >125k) |
| `CTR-07` | `PASS` | Unit + Contract | `test/csvTablesAssurance.test.ts`, `test/pass4MainTables.test.ts` (picker & serial scan) |
| `CTR-08` | `PASS` | FSM + Contract | `test/csvTablesAssurance.test.ts`, `test/csvTablesViewAssurance.test.ts` (schema undo/redo) |
| `CTR-09` | `PASS` | Unit + Contract | `test/csvTablesAssurance.test.ts`, `test/pass4LowsTables.test.ts` (DDL zero-drift, `textOrWhy`) |
| `CTR-10` | `PASS` | Contract | `test/csvTablesViewAssurance.test.ts`, `test/r5aTableViewUi.test.ts` (path jail, `fileExists`) |
| `CTR-11` | `PASS` | Contract | `test/csvTablesViewAssurance.test.ts` (B4 owning folder root, Q3 Primary schema sync) |
| `CTR-12` | `PASS` | Contract | `test/csvTablesViewAssurance.test.ts` (Q1/B1-B3/D1/D3 RO UI, undo/redo, RO Primary settings) |
| `CTR-13` | `PASS` | Contrast + A11y | `test/csvTablesViewAssurance.test.ts`, `test/r9cCssLayoutA11y.test.ts` (27 themes + B8) |
| `CTR-14` | `PASS` | Hygiene | `test/csvTablesViewAssurance.test.ts` (zero private/legacy demo tokens across 15 files) |
| `STATE-01` | `PASS` | Pairwise (M3) | `test/csvTablesAssurance.test.ts` (`Table` <-> `Text` & split panes) |
| `STATE-02` | `PASS` | Unit + FSM | `test/csvTablesAssurance.test.ts` (`cellEditGuard` & edit lifecycle) |
| `STATE-03` | `PASS` | Unit | `test/csvTablesAssurance.test.ts` (rectangular range, `pasteStart`, fill series) |
| `STATE-04` | `PASS` | Pairwise + FSM | `test/csvTablesAssurance.test.ts`, `test/pass4MainLowsTables.test.ts` (code check lifecycle) |
| `STATE-05` | `PASS` | FSM | `test/csvTablesAssurance.test.ts` (column reorder/delete + Apply/Reset) |
| `STATE-06` | `PASS` | FSM | `test/csvTablesAssurance.test.ts`, `test/r5aTableViewUi.test.ts` (directed undo/redo snapshots) |
| `STATE-07` | `PASS` | FSM + Contract | `test/csvTablesAssurance.test.ts`, `test/csvTablesViewAssurance.test.ts` (LRU-40, B10, D5 250ms) |
| `STATE-08` | `PASS` | Unit | `test/csvTablesAssurance.test.ts` (column filter toggle, describe, clear) |
| `ERR-01` | `PASS` | Fuzz (60 cases) | `test/csvTablesAssurance.test.ts` (malformed CSV fuzz + B9 unclosed quote diagnostic) |
| `ERR-02` | `PASS` | FSM | `test/csvTablesAssurance.test.ts`, `test/pass4MainTables.test.ts` (`firstRowRefusal`) |
| `ERR-03` | `PASS` | Unit | `test/csvTablesAssurance.test.ts`, `test/r6TableViewPower.test.ts` (invalid Find regex) |
| `ERR-04` | `PASS` | Pairwise (M2) | `test/csvTablesAssurance.test.ts`, `test/pass4MainTables.test.ts` (`timedOut` -> `unknown`) |
| `ERR-05` | `PASS` | Unit + Contract | `test/csvTablesAssurance.test.ts`, `test/csvTablesViewAssurance.test.ts` (`unreadFilesSaid`) |
| `ERR-06` | `PASS` | Contract | `test/csvTablesViewAssurance.test.ts` (B2/B3/D1/D3/Q1 read-only blocks & no delim corruption) |
| `ERR-07` | `PASS` | Contract | `test/csvTablesViewAssurance.test.ts` (B1 `saveSetting` fail & RO Primary guard) |
| `ERR-08` | `PASS` | Contract | `test/csvTablesViewAssurance.test.ts`, `test/r5aTableViewUi.test.ts` (B4 bad/missing paths) |
| `ERR-09` | `PASS` | Contract | `test/csvTablesViewAssurance.test.ts` (B5 post-await disposal & workspace-root guards) |
| `ERR-10` | `PASS` | Unit + Contract | `test/csvTablesAssurance.test.ts`, `test/csvTablesViewAssurance.test.ts` (20k cap, >125k) |

---

## 7. Open Questions & Ambiguities

- None. All Phase 1 product-intent questions (`Q1`–`Q5`), inferred behaviors, and queued defects (`B1`–`B7`) were confirmed by the user on `2026-12-04` and incorporated into Sections 1–4 above.
