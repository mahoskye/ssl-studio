# Feature: Health, Problems & Output

- **Status:** `Active`
- **Area:** `src/shared/{outline,outputChannels,redact,jsonCheck,xmlCheck}.ts`, `src/view/panels/{Health,healthModel,Problems,problemsModel,Output,Objects}.*`, `src/view/{docCheck,docAudit,App,StatusBar,commands,state,style.css}.*`
- **Last Verified:** `2026-12-14`
- **Related Docs:** [ARCHITECTURE.md](../ARCHITECTURE.md), [UI-DESIGN.md](../UI-DESIGN.md), [LSP-REQUESTS.md](../LSP-REQUESTS.md), [WORKING-DOCUMENTS.md](../WORKING-DOCUMENTS.md), [ADR 0002](../adr/0002-text-is-the-source-of-truth.md), [ADR 0003](../adr/0003-the-language-server-owns-ssl.md), [ADR 0007](../adr/0007-design-is-held-to-a-standard-that-serves-starlims-work.md), [ADR 0008](../adr/0008-a-table-in-documentation-has-at-most-four-columns.md), [ADR 0009](../adr/0009-nothing-is-lost-or-destroyed-without-a-say.md), [ADR 0010](../adr/0010-everything-works-from-the-keyboard.md), [ADR 0015](../adr/0015-what-is-not-ssl-is-read-here.md), [ADR 0018](../adr/0018-a-check-is-not-built-on-a-reader-that-is-wrong.md), [ADR 0027](../adr/0027-folio-bento-shell-and-oklch-themes.md), [ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md), [ADR 0047](../adr/0047-symbol-search-matches-initials-where-the-list-is-whole.md), [ADR 0049](../adr/0049-the-status-bar-starts-with-the-services.md), [ADR 0050](../adr/0050-a-filter-is-out-of-sight-until-it-is-asked-for.md), [ADR 0056](../adr/0056-multi-root-workspaces.md), [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md), [Markdown Live Preview & Inspector](markdown-live-preview-and-inspector.md), [Working Documents, Tickets & Exports](working-documents-tickets-and-exports.md), [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md), [Multi-Root Workspaces](multi-root-workspaces.md)

---

## 1. Purpose & Scope

**Problem solved:** STARLIMS developers need calm, high-signal visibility into active-file quality, workspace-wide governance checks, unified code/document diagnostics, structured service logs, and structural document navigation — without writing a local SSL parser (ADR 0003), flagging false positives on unreliable parsers (ADR 0018), burying active-file problems beneath workspace noise, or losing diagnostics and logs across multi-root and read-only workspaces (ADR 0056). **Health, Problems & Output** coordinates four cohesive diagnostic and navigation surfaces: the **Health** panel (`Current File` | `Project`), the **Problems** bottom panel (`Tree` | `Table`), the **Output** multi-channel log viewer, and the **Document Outline** (`Objects` panel + Explorer Outline drawer + non-SSL outline/syntax readers).

**In scope:**
- Health panel & triage model (`src/view/panels/{Health.tsx,healthModel.ts}`), active-file classification, SSL size/procedure/rule meters, calm Project accordion defaults, safe quick-repair actions, Markdown report copy, and StatusBar/Activity Bar Health integration.
- Problems panel & priority partition model (`src/view/panels/{Problems.tsx,problemsModel.ts}`), multi-owner diagnostic merging (`starlims-lsp` + `json` + `xml` + `toml` + `doc-tables` + `plan` + `docAudit`), Tree/Table views, row context menus, ADR 0050 filters, and StatusBar/bottom-tab scoped counters.
- Multi-channel Output panel (`src/view/panels/Output.tsx`, `src/shared/outputChannels.ts`, `log`/`clearOutput` in `src/view/state.ts`, and `output` event routing from `src/bun/backend.ts` and `src/view/lsp/session.ts`).
- Non-SSL syntax checkers (`src/shared/{jsonCheck,xmlCheck}.ts`, `src/view/docCheck.ts`, `attachValidator` in `src/view/state.ts`) and lightweight document outliners (`src/shared/outline.ts`).
- Document Outline panel (`src/view/panels/Objects.tsx`, `SymbolOutline`, `MarkdownOutline`, `CsvOutline`, `PlanOutline`, `Procedures`, `useSymbols`) shared with Explorer's collapsible Outline drawer.

**Non-goals (explicitly out of scope):**
- Parsing, tokenizing, linting, or formatting SSL in SSL Studio; every SSL diagnostic, symbol, and fold comes from `starlims-lsp` (ADR 0003; [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md)).
- Owning backend `docAudit()` / `docChecks()` / `tomlProblem()` / `projectDocs` implementation internals (cross-linked to [Working Documents, Tickets & Exports](working-documents-tickets-and-exports.md); this spec covers how Health and Problems surface, filter, and safely act on those results).
- Owning Markdown `MarkdownInspector.tsx`, live scrollspy internals, or Markdown section editing rules inside CM6 (cross-linked to [Markdown Live Preview & Inspector](markdown-live-preview-and-inspector.md)).
- Owning panel docking, `outlineState.ts` availability transitions, `FilterBox.tsx`, `Rows.tsx`, `RowMenu.tsx`, or StatusBar chrome ordering (cross-linked to [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md)).
- Owning multi-root workspace configuration or Read-Only storage rules (cross-linked to [Multi-Root Workspaces](multi-root-workspaces.md); this spec covers multi-root display and read-only guards inside these panels).

---

## 2. Current Behavior

Observable, testable requirements derived from ADRs `0002`, `0003`, `0007`, `0008`, `0009`, `0010`, `0015`, `0018`, `0027`, `0032`, `0047`, `0049`, `0050`, `0056`, [ARCHITECTURE.md](../ARCHITECTURE.md), [UI-DESIGN.md](../UI-DESIGN.md), [WORKING-DOCUMENTS.md](../WORKING-DOCUMENTS.md), existing tests, and confirmed product decisions (`Q1`–`Q6`, `I1`–`I6`).

| ID | Behavior | Trigger | Expected outcome |
| --- | --- | --- | --- |
| `REQ-01` | Health scope tabs | Open / tab click | Splits Current File vs Project w/ live badges, single-shot `requestHealthScope`, & Activity badge. |
| `REQ-02` | Active file view | File active | Classifies SSL/srvscr, MD, SQL/DS/DDL, CSV registry, other, or none; deduplicates MD table notes. |
| `REQ-03` | SSL size & procs | SSL active | Shows Bytes/Lines/Banner meters (handles `<=0` off), rule findings (query+warn safe), & top-8 procs. |
| `REQ-04` | Project triage | Project tab | Summarizes warnings/tasks/notes; opens warning sections by default & collapses info lists calmly. |
| `REQ-05` | Health filters | Funnel / `Ctrl+F` | Hides text box until asked (ADR 0050); filters all sections incl. Registries & Project files. |
| `REQ-06` | Health repairs | Row action / menu | Runs task tick, link mend or choice of name, citation re-anchor/refresh, drift, ADR & trash. |
| `REQ-07` | Reports & RO lock | `•••` / RO root | Copies MR Markdown report, exports RTM, opens Style Profile; disables RO Primary writes & setup. |
| `REQ-08` | Merged problems | Diag / audit chg | Merges LSP, JSON, XML, TOML, Plan & `docAudit` issues by canonical path w/ collision-free dedup. |
| `REQ-09` | Current-first tree | Open Problems | Pins active file at top w/ `Current` tag; ranks other project files worst-first then open then path. |
| `REQ-10` | Tree/Table toggle | Toggle / header | Switches Tree vs Table view w/ `asc -> desc -> priority` sort, inline muted dir (`Q5`), & break. |
| `REQ-11` | Problems filters | Funnel / `Ctrl+F` | Filters by text, active file, severity (`E/W/Info`), & source (`All/Code/Docs`); folds honor clicks. |
| `REQ-12` | StatusBar & menu | Click / menu key | Shows scoped StatusBar/tab counts (ADR 0049); reveals target; offers `RowMenu` open/copy (`Q2`). |
| `REQ-13` | Output channels | Log / pick ch | Routes across 5 channels (`studio/lsp/agent/git/docs`) + `All`, sanitizing unknown channels/levels. |
| `REQ-14` | Output controls | Header / `Ctrl+F` | Channel picker, Clear, Scroll Lock, persisted Wrap/Timestamps (`Q4`), Copy, filter & tail follow. |
| `REQ-15` | ANSI & buffer cap | Log / `notify()` | Strips ANSI CSI/OSC, splits line endings (incl. LSP logs), caps at `1500` entries, logs every notice. |
| `REQ-16` | Non-SSL checkers | Open/edit doc | Flags JSON (skips JSONC/workspace `Q3`), XML (`DOMParser`), & TOML; skips YAML & guessed places. |
| `REQ-17` | Multi-lang outline | Open/edit file | Outlines SSL via LSP (ADR 0003) & MD/TOML/INI/JSONC/SQL/PG/MySQL/YAML/CSV/Plan locally up to `500`. |
| `REQ-18` | Sort/follow/fold | `•••` / cursor | Sorts Position/Name/Type, highlight-only Follow (`Q6`), scopes folds per file, & toggles collapse-all. |
| `REQ-19` | Outline actions | Click/drag/keys | Reveals symbols/cols/headings/steps, cycles SSL region colors, & hosts MD `Info\|Outline`/Plan procs. |
| `REQ-20` | Multi-root & a11y | 2+ roots / theme | Shows MR paths (`relativeInWorkspace`), guards RO, keyboard nav, narrow layouts & 27-theme AA. |
| `REQ-21` | Files not open | Problems shown | Lists what the server finds in closed files apart, folded, asked only while shown (ADR 0138). |

**Behavioral details:**
- For `REQ-01` through `REQ-05` (`Q1`, `I1`, `I6`, `B4`, `B6`–`B9`, `B15`, `C3-D4`, `C3-D7`, `C3-D10`, `C3-D11`, `C3-D14`), `Health.tsx` pairs an active-document tab (`data-health-tab="file"`) with a workspace-wide governance tab (`data-health-tab="project"`) supporting WAI-ARIA arrow/Home/End keyboard switching. `requestHealthScope("file" | "project")` uses a monotonic `seq` consumed once (`lastHandledScopeSeq`) and clears on `onWorkspaceFullReset` even when unmounted so old workspace jumps never replay (`B7`, `C3-D7`). Before the user pins a tab manually, opening or closing tabs smoothly switches between `Current File` and `Project`. Activity Bar `healthWarnings` (`App.tsx`) includes `docCheckList(warn) + docAuditData().issues(warn) + truncatedFolders.length` while keeping `projectFilesAttention` out so unconfigured folders are not nagged beyond `.setup-bar` (`Q1`). `classifyHealthFile()` recognizes SSL (`.ssl`, `.srvscr`, `.ssl.txt`, or `hasSslSize`), Markdown (`.md`, `.markdown`), SQL/DS (`.sql`, `.ds`, `.ds.txt`, `.ddl`, `.pks`, `.pkb`, `.pls`, `.pgsql`, `.mysql`), CSV/TSV/TAB registries, other, and none (`B15`). For open Markdown files, `sliceActiveFileHealth()` excludes `doc-tables` diagnostics already counted in `docAudit` `kind: "table"` issues so ADR 0008 table notes are never double-counted (`B4`). `Meter` treats `limit <= 0` or non-finite limits as disabled (`0%` fill and `"no limit"` text, never `NaN%` or `"/ 0"`, `B6`). `activeFileByRule()` normalizes LSP severities (`normalizeSeverity`), filters by both diagnostic code and message, and recounts filtered diagnostics under `Warnings only` (`B8`, `C3-D4`). `Health` filters (`healthMode`, `healthQuery`) also filter `Registries` and `Project` setup rows, return empty-state `Escape` focus to `.health-scroll` (`C3-D10`), guard task Space shortcut against IME composition (`C3-D11`), and reset on workspace root switch (`B7`, `B9`, `I6`). Health lists bound DOM rendering to `60` Document checks, `60` Undocumented SQL tables, `50` Open tasks, `100` Work checks / Schema drift / Citations / Unused attachments (`MAX_HEALTH_ROWS`), and `LONGEST = 8` SSL procedures (`I1`, `C3-D14`).
- For `REQ-06` and `REQ-07` (`B10`, `B11`, `C2-D1`, `C2-D7`, `C2-D8`, `C3-D1`, `C3-D8`, `C3-D12`), every Health mutation preserves user edits and avoids silent data loss (ADR 0009): `tickOpenTask` uses `findOpenTaskOffset()`; `mendAllBrokenLinks` uses `movedLinkMends()` + `applyCombinedLinkMends()` in reverse `(line, column)` order and keeps guessed wikilink rewrites (`splitWikiMends`) behind per-row confirmation; `refreshExcerptIssue` re-reads both open/disk buffers after confirmation; `trashOrphanAttachment` / `trashAllOrphans` use `{ danger }` confirmations, re-check `isHealthPathReadOnly()` post-confirm, and invoke `fileRemoved()`; all async Health mutators and row context menus (`driftMenu`, `undocRefMenu`, `docIssueMenu`, `openTaskMenu`, `citationMenu`, `orphanMenu`, `checkMenu`, `copyHealthReport`) guard `workspaceKey()` + `workspaceResetEpoch()` across awaits (`C3-D8`); `writeDocEdit` and `projectDocs.ts:put` keep dirty open buffers unsaved and call `backend.historyKeep(path)` + post-await RO check before closed-file writes and `historyChanged.fire()`. `formatHealthReport` redacts secrets (`redactSecrets`) and sanitizes newlines, bold markers, and backtick spans to prevent Markdown injection (`C3-D1`, `C3-D12`). `copyHealthReport`, `driftTooltip`, and row tooltips use `relativeInWorkspace()` for multi-root paths (`B11`) and omit mutating hints on read-only targets (`C2-D8`). When Primary or a nested target folder is read-only (ADR 0056), `.panel-ro-banner` explains that repairs are disabled and missing `Project` setup rows gate on `isHealthPathReadOnly(file.path)` (`B10`, `C2-D1`).
- For `REQ-08` through `REQ-12` (`Q2`, `Q5`, `I5`, `I6`, `B2`, `B3`, `C2-D2`, `C2-D4`, `C2-D5`, `C3-D1`, `C3-D2`, `C3-D4`, `C3-D8`, `C3-D9`, `C3-D14`), `Problems.tsx` merges live Monaco/LSP/validator `diagnostics` (deduplicating identical entries inside `diagnostics[uri]` too, `B3`) with workspace-wide `docAuditData().issues` (`docIssueCode()`, `source: "docs"`), preserving `untitled:` URIs verbatim (`problemPath()`), rejecting `.git`/case-insensitive `.ssl-studio`/non-`file:`/`untitled:` URIs and outside-workspace audit paths (`C3-D2`), and clamping out-of-range LSP severities (`1..4`, `C3-D4`). `docAudit()` `readTarget()` and `checkCodeCitations()` refuse `.git` metadata paths (`C3-D2`). Module-level Problems filters & folds subscribe to `onWorkspaceFullReset` so same-Primary `[A, B] -> [A, C]` resets and unmounted switches clear cleanly (`C2-D2`). Removing a folder from a multi-root workspace disposes non-tabbed `only-read` models outside remaining roots, untracks LSP, and clears orphaned diagnostics (`C2-D4`). `focusRowsBelow()` resolves `.panel-body`, `.problems-wrap`, and `[data-rows-scope]`, and Problems `<FilterBox>` falls back to `.problems[data-rows]` when empty so `ArrowDown` and `Escape` never drop focus to `BODY` (`C2-D5`). Header filter tooltips render dynamic platform shortcuts (`Cmd+F` on macOS, `Ctrl+F` elsewhere, `C3-D9`), and bottom tabs support WAI-ARIA arrow/Home/End keys (`C3-D14`). `partitionProblems()` elevates the active file into `data-problems-zone="current"` sorted worst-first (`severity -> line -> column`) and orders other files in `data-problems-zone="project"` by errors -> warnings -> open editor tabs -> total count -> display path; DOM rows cap at `500` per file in Tree view and `1000` rows in Table view with truncation notices (`C3-D14`). Explicit file-group collapse clicks and `Collapse All` work cleanly even while a text query is active (`B2`). Table view (`data-problems-view="table"`) flattens rows with `priority` (current file first + divider), 3-state column sort cycling (`asc -> desc -> priority`), and a quiet muted directory / multi-root folder prefix inside the `File` cell hidden below `480px` container width (`Q5`). Tree and Table diagnostic rows expose a workspace-switch-guarded VS Code-style `RowMenu` (`Open`, `Copy message`, `Copy message with location`, and `Copy rule code` when present, `Q2`, `C3-D8`) whose copy outputs scrub secrets (`C3-D1`). `Docs Only` classifies `source === "docs"` or `.(md|markdown|json|toml|xml|csv|tsv|tab)` files; all others classify as `Code Only` (`I5`).
- For `REQ-13` through `REQ-15` (`Q4`, `I2`, `B1`, `B5`, `B14`, `C2-D3`, `C2-D5`, `C2-D6`, `C3-D1`, `C3-D3`, `C3-D9`, `C3-D14`), `Output.tsx`, `src/shared/outputChannels.ts`, and `src/shared/redact.ts` organize structured `OutputEntry` records across five channels (`studio`, `lsp`, `agent`, `git`, `docs`) plus `All Channels` (null-prototype `OUTPUT_CHANNEL_MAP`), capping `state.outputEntries` at `1500` (legacy `state.output` at `500`), capping individual lines at `4096` chars (surrogate-safe), and batching bursts via `logLines()` (`I2`, `C3-D3`). `log()`, `logLines()`, `notify()`, backend `emit("output")`, `agent.ts` `drainStderr`, `lsp.ts` stderr/error tail, and `formatOutputForCopy()` validate/sanitize channel & level values, strip ANSI CSI/OSC escape codes, scrub URL credentials/auth headers/API tokens/JWTs/PEM keys/`OPENCODE_PASSWORD` (`redactSecrets`), and split multi-line LSP `window/logMessage` / `window/showMessage` chunks (`B14`, `C3-D1`). `docAudit.ts` subscribes to `onWorkspaceFullReset` to clear stale data, cancel in-flight promises, use a null-prototype dirty buffer map (`C3-D12`), and log accurate warning counts without double-counting `schemaDrift` (`B5`, `C2-D3`). Output narrows `selectedChannelMeta()` inside `<Show>` for Solid 2.0.3 safety (`C2-D6`), guards scroll microtasks with `!disposed && box?.isConnected` (`C3-D14`), renders dynamic `Cmd+F`/`Ctrl+F` header tooltips (`C3-D9`), exposes `tabindex={0}` on `.output` with focus-visible ring and `<FilterBox>` `ArrowDown`/`Escape` focus return (`C2-D5`), retains session logs across workspace switches, and persists `wordWrap` (`output.wordWrap`, default `true`) and `showTimestamps` (`output.timestamps`, default `true`) in `localStorage` while keeping `scrollLocked`, `selectedChannel`, and filters session-only (`Q4`). `endFollower()` (`NEAR_END = 40px`) tracks the latest entry's `id` so tail-following keeps working past the 1,500-entry ring cap, and unlocking Scroll Lock or switching channels resets tail-following and scrolls to the bottom cleanly (`B1`).
- For `REQ-16` (`Q3`, `I4`, `B13`, `C3-D13`), `docCheck.ts` attaches scoped non-SSL validators via `attachValidator()` in `state.ts`: `trackDoc` runs ADR 0008 `checkTables()` on non-schema Markdown (`400ms`, severity 3), rejects `".."` traversal in `project.schema`, and reacts dynamically if `state.project.schema` loads after a restored file opens (`C3-D13`); `trackJson` runs iterative `jsonProblem()` on strict JSON excluding `.plan.json`, `.jsonc`, `.ssl-workspace`, and `.code-workspace` (`400ms`, severity 1, `Q3`); `trackToml` gates on `<= 2_000_000` chars, runs backend `tomlProblem()` (`500ms`, `seq`-guarded + incremented on dispose, line clamped `>= 1`, severity 1, skipping localization past `500_000` chars / `6_000_000` budget, `I4`, `C3-D13`); `trackXml` gates on `looksLikeXml()` and `<= 2_000_000` chars (`400ms`, severity 1, line/column clamped `>= 1`, `C3-D13`), checks `DOMParser` `parsererror` XML/XHTML namespaces, and parses WebKit/Chromium & Gecko error strings. `jsonProblem()` reports leading UTF-8 BOM clearly (`"Remove the invisible UTF-8 BOM at the start of the JSON file."`) and reports trailing `\` at EOF inside an unclosed string as `"This string is never closed."` with bounded length (`B13`). YAML has no syntax check per ADR 0018.
- For `REQ-17` through `REQ-20` (`Q6`, `I3`, `B11`, `B12`, `B16`, `C3-D2`, `C3-D5`, `C3-D6`, `C3-D7`, `C3-D10`, `C3-D11`, `C3-D12`, `C3-D14`), `Objects.tsx` drives `useSymbols()` once at mount (keyed on `workspaceResetEpoch()` too) and shares `SymbolOutline` (null-prototype `ICONS` & `outlineOf`, `C3-D12`) and outline options with Explorer's Outline drawer. `onWorkspaceFullReset` clears module-level `symbols`/`mdSections`/`csvColumns`/`planStages` even while unmounted (`C3-D7`). SSL outlines come solely from `starlims-lsp` (`400ms` debounce, `reqSeq` guard, `lspReadyEpoch` refresh, ADR 0003); local outlines (`src/shared/outline.ts`, `250–300ms` debounce, global `MOST = 500` total tree budget across nested Markdown/TOML/INI/JSON/Plan items, deduplicated Plan stage & node IDs, 2-level JSON nesting, `I3`, `C3-D5`) support Markdown, TOML, INI, JSON/JSONC (skipping `//` and `/* */` comments and arbitrary whitespace before `:`, `B12`), SQL (`sql`, `pgsql`, `mysql`, `B12`), YAML, CSV/TSV, and `.plan.json`. `registry.ts` hides `objects` from the Activity Bar on `.plan.json` (Plan uses `Palette` + Explorer Outline drawer), while `PlanOutline` & `Procedures` (keyed on canonical path, disambiguating duplicate multi-root folder basenames, filtering `.git`/`.ssl-studio`/outside URIs, and keyed on `workspaceKey`+`workspaceResetEpoch`+folders, `B11`, `C3-D2`, `C3-D6`) work cleanly with WAI-ARIA tablist keys (`C3-D14`). `MarkdownOutline` guards `Alt+Arrow` keys against IME composition (`C3-D11`), and `FilterBox` `Escape` falls back to `.doc-outline-panel` / `.explorer-outline-body` when empty (`C3-D10`). `Follow cursor` highlights the active row (`.here`) without forcing viewport scroll jumps (`Q6`). Active bottom-bar action buttons meet `>= 4.5:1` WCAG AA contrast across all 27 built-in themes including Classic Light and Split Warm (`B16`).

---

## 3. Contracts, Settings & Knobs

Feature-owned knobs (`KNOB-*`) and contracts (`CTR-*`). Cross-cutting shell docking, LSP settings, and workspace settings live in linked sibling specs.

| ID | Knob / Contract | Values / Default | Rules & bounds |
| --- | --- | --- | --- |
| `KNOB-01` | `healthScope` | `"file"` / `"proj"` | Auto-tracks open file until pinned or single-shot `requestHealthScope`; resets on WS switch. |
| `KNOB-02` | Health filters | `"all"`, `""` def | Modes `"all"`/`"ticket"`/`"warnings"` + ADR 0050 query; resets on WS switch & ticket clear. |
| `KNOB-03` | Health accordions | `{}` (def) | Per-section `sectionOverrides`; explicit toggle wins over filter auto-expand; resets on switch. |
| `KNOB-04` | Problems view/sort | `"tree"`, `prio` | Toggles `"tree"`/`"table"`; column sort cycles `asc -> desc -> priority` (`nextTableSort`). |
| `KNOB-05` | Problems filters | All on, `""` def | `scope` (`all/code/docs`), `activeFileOnly`, `severity` (`E/W/I`), `query`; resets on WS switch. |
| `KNOB-06` | Problems folds | Smart def | `currentCollapsed`, `collapsedProjectUris`, `projectOpenOverride`; manual clicks win w/ filter. |
| `KNOB-07` | `outputChannel` | `"all"` (def) | `"all"` or 1 of 5 `OutputChannelId`s; scopes displayed rows, Copy tag, and Clear action. |
| `KNOB-08` | Output view opts | Persisted/session | Persists `output.wordWrap` (`true`) & `output.timestamps` (`true`); lock/levels/query session. |
| `KNOB-09` | `outline.sort` | `"position"` def | `"position"`\|`"name"`\|`"kind"` persisted in `localStorage`; non-position blocks MD reorder. |
| `KNOB-10` | `outline.follow` | `"on"` (def) | `"on"`\|`"off"` persisted in `localStorage`; highlight-only cursor/scroll tracking (`Q6`). |
| `KNOB-11` | `outlineClosed` | Empty `Set` | Canonical-path-scoped collapse keys; `applyOutlineCollapseAll` toggles active file only. |
| `KNOB-12` | Caps & debounces | Module constants | `MOST=500`, `OUT=1500/4096c`, `XML/TOML=2M`, `PROB=500/1k`, `HLTH=100`, `LONGEST=8` (`I1`–`I4`). |
| `CTR-01` | Sole SSL owner | ADR 0003 | Zero local SSL parsing/linting; all SSL diagnostics, symbols & regions come from `starlims-lsp`. |
| `CTR-02` | Non-SSL checks | ADR 0015 / 0018 | JSON (skips JSONC/`.ssl-workspace`/`.code-workspace`), XML & TOML only; no YAML check/guesses. |
| `CTR-03` | `jsonProblem` API | Iterative parser | Explicit stack (50k+ deep safe); handles BOM & EOF escapes cleanly; `{offset,length,message}`. |
| `CTR-04` | `xmlProblem` API | `DOMParser` wrap | `looksLikeXml` gate, `parsererror` namespace check, WebKit/Chromium & Gecko error extraction. |
| `CTR-05` | `outline.ts` API | Pure AST-lite | `OUTLINED` (incl. `pgsql`/`mysql`), JSONC-safe `outline`, `createdObjects`, CSV, Plan, MD moves. |
| `CTR-06` | `outputChannels` | Pure channel lib | `OUTPUT_CHANNELS`, sanitizers, `stripAnsi`, `splitLogLines`, `inferOutput*`, filter & copy fmt. |
| `CTR-07` | Diagnostic owners | `publishFindings` | Isolates `starlims-lsp`, `doc-tables`, `json`, `toml`, `xml`, `plan` markers per model owner. |
| `CTR-08` | Dedup & URI keys | `problem*` fns | `problemPath` keeps `untitled:`; dedupes both live & audit diags by file/line/col/code/msg. |
| `CTR-09` | Safe Health edits | ADR 0009 | `findOpenTaskOffset`, `applyCombinedLinkMends`, `splitWikiMends`, post-modal re-reads, `historyKeep`. |
| `CTR-10` | RO enforcement | ADR 0056 | RO Primary disables Health repairs & missing-file setup; RO file blocks MD outline & regions. |
| `CTR-11` | Source invariants | Test contracts | Preserves `healthPanel`, `problemsPanel`, `outputPanel`, `r7c`, `r8b`, `pass3Lows` contracts. |
| `CTR-12` | 27-theme AA & UI | `>=4.5:1` / narrow | WCAG AA across 27 themes (incl. Split Warm & Classic Light), Codicons, `Rows` a11y, narrow CSS. |
| `CTR-13` | Public hygiene | `AGENTS.md` | Zero work STARLIMS code, staff names, deployment hosts, credentials, or legacy `BAL` demo strings. |

**Cross-cutting links:**
- LSP diagnostics publishing, `lspAnswering`, `lspReadyEpoch`, silence recovery, and workspace symbol cap (ADR 0047): [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md)
- `docChecks()`, backend `docAudit()`, `tomlProblem()`, ADR 0008 `checkTables()`, and `projectDocs` mutations: [Working Documents, Tickets & Exports](working-documents-tickets-and-exports.md)
- `MarkdownInspector`, `markdownBridge`, CM6 live scrollspy, and Markdown `Outline` tab persistence (`md.panel.tab`): [Markdown Live Preview & Inspector](markdown-live-preview-and-inspector.md)
- Panel docking (`registry.ts`), `outlineState.ts` auto-availability transitions, `FilterBox.tsx`, `Rows.tsx`, `RowMenu.tsx`, StatusBar order (ADR 0049), and bottom-bar narrow wrapping: [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md)
- Multi-root folder scoping, `relativeInWorkspace`, Primary governance ownership, and Read-Only locks (ADR 0056): [Multi-Root Workspaces](multi-root-workspaces.md)
- UI precedents, Solid 2.0.3 rules, Codicons, and 27-theme WCAG AA contrast: [ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md), `.agents/skills/ssl-studio-ui-standards/SKILL.md`

---

## 4. States & Failure Modes

Lifecycle states (`STATE-*`) and validation, race, and recovery failure modes (`ERR-*`).

| ID | State / Trigger | Expected | Recovery |
| --- | --- | --- | --- |
| `STATE-01` | Health empty/clean | Clear empty card | Distinguishes no-file, healthy, & filter-empty with direct jump to Project or Clear filter. |
| `STATE-02` | Health WS switch | Clean reset | Consumes `healthScopeReq` once per `seq`; resets overrides, filters & scope on root change. |
| `STATE-03` | Problems empty | Scoped empty row | Shows active-file clean row or workspace empty hint; auto-resets `docs` scope & `activeFileOnly`. |
| `STATE-04` | Problems folding | Smart & manual | Folds info-only project while current has urgent issues; honors manual folds even w/ filter. |
| `STATE-05` | Output tail/lock | Reliable follow | Follows new lines past `1500`-entry cap; pauses on scroll-up/Lock; resumes on Unlock/switch. |
| `STATE-06` | Output empty | Channel-aware | Explains empty channel & links to `Show All Channels` or `Clear filter` when other entries exist. |
| `STATE-07` | Outline load/race | Stale-drop safe | Cancels debounce & checks `current`/`reqSeq`; refreshes on `lspReadyEpoch` & `kindVersion`. |
| `STATE-08` | Outline tracking | Cursor/scroll | Highlights MD Live/Read/Source, SSL `symbolPath`, & Plan line when Follow is on; clears off. |
| `STATE-09` | Doc audit cache | Debounced live | `useDocAudit` debounces `700ms`, sends live `dirtyBuffers`, drops stale `seq`, logs accurate counts. |
| `STATE-10` | Narrow viewports | Zero overflow | Bottom bar wraps Output/Problems; Problems hides dir/code/tag; Health/Outline stay clean at `720px`. |
| `ERR-01` | LSP down/silent | Clear banner | Problems, Health Findings, SSL Outline & Plan Procedures show `serverDown`/`serverSilent` guidance. |
| `ERR-02` | Bad/deep JSON | Exact fault | `jsonProblem` handles 50k+ nesting without crash; cleanly flags comments, BOM, & EOF escapes. |
| `ERR-03` | Bad/huge XML | Safe guard | `trackXml` ignores non-XML & `>2M` chars, checks `parsererror` ns, handles WebKit & Gecko text. |
| `ERR-04` | Bad/huge TOML | Plain message | `tomlProblem` localizes fault line/col via binary+linear scan; degrades cleanly past `500k`/`6M`. |
| `ERR-05` | Stale Health fix | Abort w/ notice | Refuses shifted/changed task offset, post-modal doc drift, or mid-action workspace root switch. |
| `ERR-06` | Guessed wikilink | Explicit prompt | `movedLinkMends` excludes name-change guesses from bulk Mend; per-row Mend prompts before rewrite. |
| `ERR-07` | Read-Only action | Fail closed | Blocks Health fixes & missing-file setup, MD outline moves/renames, & region color writes. |
| `ERR-08` | Scan limit hit | Warn in Health | Displays `Truncated doc folders` warning in Health & Activity Bar badge (`Q1`) on scan cap. |
| `ERR-09` | Bad output event | Sanitize safely | Coerces unknown channel/level & strips ANSI/CR bytes so malformed events never crash Output. |
| `ERR-10` | Non-outline file | Graceful hint | Binary, unsupported, or corrupt Plan/CSV/JSON files show clear empty message without throwing. |

---

## 5. Design Deltas

Append-only chronological log of changes from the initial brownfield specification.

| Date | Change | Replaced | Why |
| --- | --- | --- | --- |
| `2026-12-05` | Initial brownfield | — | Drafted from ADRs `0002`–`0056`, docs, code audit (`B1`–`B16`), & existing tests. |
| `2026-12-05` | Confirmed Q1-Q6 | Draft & B1-B16 | Locked Activity badge, Problems menu/dir, JSONC skip, Output prefs, Outline Q6, I1-I6 & B1-B16. |
| `2026-12-05` | QA Pass 1 ratchet | D1-D5, W1-W2 | Fixed Health TDZ (`D1`), mount scope clobber (`D2`), report (`D3`), filter (`D4`), CSV card (`D5`). |
| `2026-12-05` | QA Pass 2 ratchet | D6-D8, W1 | Added MD live findings (`D6`), `untrack` (`D7`), singular CTA (`D8`), wired fold reducer (`W1`). |
| `2026-12-05` | Promoted Active | Draft | Independent `qa-evaluator` Pass 3 `PASS` across 65/65 IDs & live 4-point Chromium matrix. |
| `2026-12-06` | Cycle 2 P1 ratchet | C2-D1..D8, W1-W4 | Hardened full-resets, RO/async races, `only-read` prune, focus, Solid mount, & `put` history. |
| `2026-12-06` | Cycle 2 P2 ratchet | C2P2-D1..D3 | Guarded delegated `projectDocs`/`setUpProject` resets, Problems tab folds, & SSL/schema RO. |
| `2026-12-06` | Cycle 2 P3 ratchet | C2P3-D1..D3 | Guarded inner `writeCatalog`, `writeDocEdit`, `start`, & `createFileWithText` reset epochs. |
| `2026-12-06` | Cycle 2 P4 ratchet | C2P4-D1..D2, N1 | Guarded `exportRtm`, `saveExportFile`, `saveDocxExport`, `undoSetUp`, & 0-byte cleanup. |
| `2026-12-14` | Cycle 3 P1 ratchet | C3-D1..D14, W1-W6 | Added redaction, .git/URI guards, caps, MR proc keys, resets, IME/ARIA/macOS & docCheck fixes. |
| `2026-12-14` | Cycle 3 P2 ratchet | C3P2-D1..D5, N1-2 | Linear PEM scrub, JSON/agent redaction, %00/Win32 URI block, 16KB surrogate window & MR labels. |
| `2026-12-14` | Cycle 3 P4 ratchet | C3P3-D1..D5 | Pre-indexed O(N) PEM, >8KB stderr PEM filter, JSON trailing-\\, pre-slice redact & %ZZ decode. |
| `2026-12-14` | Cycle 3 P5 ratchet | C3P4-D1..D5 | Adj PEM BEGIN, O(N) stream/meta regex, >8KB PEM fragment, EOL \\ JSON, URL/failureText redact. |
| `2026-12-14` | Cycle 3 P6 ratchet | C3P5-D1..D5 | URL proto/host/case redaction, PEM meta handoff, guard-trimmed window & shared Agent/LSP stream. |
| `2026-12-14` | Cycle 3 P7 ratchet | C3P6-D1..D3 | WHATWG special-scheme host extract, UTF-8 %XX decode, & RFC-1421 4-phase PEM blank-line filter. |
| `2026-12-14` | Cycle 3 P8 ratchet | C3P7-D1..D3 | Multi-blank & tab/Comment RFC-1421 headers, glued post-blank BEGIN, & valid-marker phase exit. |
| `2026-12-14` | Cycle 3 P9 ratchet | C3P8-D1..D2 | RFC-822 empty/folded PEM headers, meta-header phase split, & bracketed [ERROR]/[WARN] exit. |
| `2026-12-14` | Cycle 3 P10 ratchet | C3P9-D1..D2 | Batch/stream PEM phase parity: sawBody reset, body log-prefix exit, >16KB body & bracket levels. |
| `2026-12-14` | Cycle 3 P11 ratchet | C3P10-D1 | Guard !allowBlankExit PEM phase advancement on isLineStart for >16KB RFC-1421 header tails. |
| `2026-12-14` | Cycle 3 P12 ratchet | C3P11-D1..D2 | Track consumedEnd before keepPemBoundaryTail & exit >16KB log-level lines across open PEM phases. |
| `2026-12-22` | Rows after turnover | Rows as a failure | A row not yet `verified` no longer makes a ticket not ready (ADR 0065). |
| `2026-12-23` | Not checked | `No problems` | With the server down or silent, Problems says the code is not checked (ADR 0070). |
| `2026-12-23` | Draft with version | Reported | `version: 1` of a new schema document does not ask for `approved-by`. |
| `2026-12-23` | Every notice kept | Errors only | What was said in passing can be read again in Output (ADR 0070). |
| `2026-12-23` | Open releases | — | Health shows what they call and do not hold, for as long as it is so (ADR 0065). |
| `2026-12-24` | Unclear names | Opened the first | A `[[name]]` two documents have is reported; `Choose…` writes the exact path (ADR 0025). |
| `2026-12-25` | Forgotten documents | Files linked only | A link to a folder leads to the documents in it: they are not called unreferenced. |
| `2026-12-26` | Calls to nothing | Not said | Health lists the calls to scripts that are not in the project (ADR 0093). |
| `2026-12-26` | Mended call | Still counted | The icon's count goes down soon after the file is saved. |
| `2026-12-27` | Folder not set up | Three warnings | It lacks nothing: missing project files count in a project only (ADR 0102). |
| `2026-12-27` | Read-only line | Of the project only | A file of another folder is told by that folder (`REQ-07`). |

---
| `2026-12-27` | A renamed category | Its calls not said | A call by the category's old name leads nowhere, and Health says what the script is called here. |
| `2026-12-27` | Calls after a pull | Only in Health | Up to 600 scripts the shell looks by itself after each change of commit, and its icon counts them. |
| `2026-12-27` | Calls to nothing | Asked without end | While there was one, the shell asked for all calls every few seconds. Now only after a change. |
| `2026-12-27` | Open file's checks | Counted, not shown | A script, a query and any other file list what is counted beside their name, as a document does. |
| `2026-12-27` | Plan or spec | Wanted a ticket | Said only where another plan or spec has one (0108). |
| `2026-12-27` | Calls to nothing | "Call yourself" | A script that covers one of a vendor's by the same name is no renamed category. |
| `2026-12-27` | Renamed category | One cover hid it | It is told unless every script that is called has a cover. |
| `2026-12-27` | Calls to nothing | "Here it is X" | "There is a X here": a cover for a vendor's script looks the same. |
| `2026-12-27` | Difference in front | File behind it | Problems takes the file that is seen for the current one (`REQ-09`). |
| `2026-12-27` | A column not there | No problems | A column that its described table does not have is a warning (ADR 0114, `REQ-08`). |
| `2026-12-27` | “Focus on Problems” | Only showed it | The list has the keyboard; so do Output and the Debug Console. Asked for within, the panel goes. |
| `2026-12-27` | Notes on columns | On `?Val(sId)?` too | What stands between two question marks is the script's, and no column (ADR 0114). |
| `2026-12-27` | Statement passed on | Taken for the whole | Nothing is said of one that another procedure gets, or that more is added to. |
| `2026-12-27` | Table with “… more” | Taken for the whole | A comment that says there are more columns keeps the notes away, as in a document. |
| `2026-12-27` | A table changed | Only if understood | A change of it that is found and cannot be read keeps the notes away. |
| `2026-12-27` | Beside a query | Not looked at | `ISNULL((SELECT …), QTYY)` is read through. |
| `2026-12-28` | Project set up | README.md opened | The file it made that has a sentence to fill in is opened, and no other (`REQ-08`). |
| `2026-12-28` | A rule in Health | Problems as it was | Problems shows its findings alone, until its chip or the filters go (`REQ-03`, `REQ-11`). |

## 6. Verification & Traceability

Default-FAIL traceability matrix. All 65 IDs verified by automated assurance suites and independent `qa-evaluator` Cycle 3 Pass 12 (`2026-12-14`).

| ID | Status | Layer | Proof / note |
| --- | --- | --- | --- |
| `REQ-01` | `PASS` | `unit, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `REQ-02` | `PASS` | `unit, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `REQ-03` | `PASS` | `unit, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `REQ-04` | `PASS` | `unit, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `REQ-05` | `PASS` | `pairwise, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `REQ-06` | `PASS` | `unit, state-machine` | `test/healthDiagViewAssurance.test.ts`; QA Pass 3 verified |
| `REQ-07` | `PASS` | `unit, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `REQ-08` | `PASS` | `unit` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 |
| `REQ-09` | `PASS` | `unit, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `REQ-10` | `PASS` | `unit, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `REQ-11` | `PASS` | `pairwise, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `REQ-12` | `PASS` | `unit, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `REQ-13` | `PASS` | `unit, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `REQ-14` | `PASS` | `pairwise, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `REQ-15` | `PASS` | `unit` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 |
| `REQ-16` | `PASS` | `unit, contract` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 |
| `REQ-17` | `PASS` | `unit, contract` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 |
| `REQ-18` | `PASS` | `pairwise, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `REQ-19` | `PASS` | `unit, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `REQ-20` | `PASS` | `unit, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `REQ-21` | `PASS` | `unit, live-ui` | `test/closedProblems.test.ts`, `test/running.closed-files.test.ts`; 1440 and 720 wide, light and dark |
| `KNOB-01` | `PASS` | `pairwise, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `KNOB-02` | `PASS` | `pairwise, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `KNOB-03` | `PASS` | `pairwise` | `test/healthDiagAssurance.test.ts`; QA Pass 3 verified |
| `KNOB-04` | `PASS` | `pairwise, live-ui` | `test/healthDiagAssurance.test.ts`; QA Pass 3 live verified |
| `KNOB-05` | `PASS` | `pairwise, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `KNOB-06` | `PASS` | `pairwise, live-ui` | `test/healthDiagAssurance.test.ts`; QA Pass 3 live verified |
| `KNOB-07` | `PASS` | `pairwise, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `KNOB-08` | `PASS` | `pairwise, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `KNOB-09` | `PASS` | `pairwise, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `KNOB-10` | `PASS` | `pairwise, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `KNOB-11` | `PASS` | `unit` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 |
| `KNOB-12` | `PASS` | `unit` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 |
| `CTR-01` | `PASS` | `contract` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 |
| `CTR-02` | `PASS` | `contract` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 |
| `CTR-03` | `PASS` | `contract` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 |
| `CTR-04` | `PASS` | `contract` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 |
| `CTR-05` | `PASS` | `contract` | `test/healthDiagAssurance.test.ts`; QA Pass 3 verified |
| `CTR-06` | `PASS` | `contract` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 |
| `CTR-07` | `PASS` | `contract` | `test/healthDiagViewAssurance.test.ts`; QA Pass 3 verified |
| `CTR-08` | `PASS` | `contract` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 |
| `CTR-09` | `PASS` | `contract` | `test/healthDiagViewAssurance.test.ts`; QA Pass 3 verified |
| `CTR-10` | `PASS` | `contract, live-ui` | `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live RO verified |
| `CTR-11` | `PASS` | `contract` | `test/healthDiagViewAssurance.test.ts`; QA Pass 3 verified |
| `CTR-12` | `PASS` | `contract, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `CTR-13` | `PASS` | `contract` | `test/healthDiagAssurance.test.ts`; QA Pass 3 verified |
| `STATE-01` | `PASS` | `unit, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `STATE-02` | `PASS` | `state-machine` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 |
| `STATE-03` | `PASS` | `unit, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `STATE-04` | `PASS` | `state-machine` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `STATE-05` | `PASS` | `state-machine` | `test/healthDiagViewAssurance.test.ts`; QA Pass 3 verified |
| `STATE-06` | `PASS` | `unit, live-ui` | `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live verified |
| `STATE-07` | `PASS` | `state-machine` | `test/healthDiagViewAssurance.test.ts`; QA Pass 3 verified |
| `STATE-08` | `PASS` | `unit, live-ui` | `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live verified |
| `STATE-09` | `PASS` | `state-machine` | `test/healthDiagViewAssurance.test.ts`; QA Pass 3 verified |
| `STATE-10` | `PASS` | `live-ui` | `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live 4-point matrix |
| `ERR-01` | `PASS` | `unit, live-ui` | `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live verified |
| `ERR-02` | `PASS` | `unit` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 |
| `ERR-03` | `PASS` | `unit` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live |
| `ERR-04` | `PASS` | `unit` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 |
| `ERR-05` | `PASS` | `state-machine` | `test/healthDiagViewAssurance.test.ts`; QA Pass 3 verified |
| `ERR-06` | `PASS` | `unit` | `test/healthDiagViewAssurance.test.ts`; QA Pass 3 verified |
| `ERR-07` | `PASS` | `unit, live-ui` | `test/healthDiagViewAssurance.test.ts`; QA Pass 3 live RO verified |
| `ERR-08` | `PASS` | `unit, live-ui` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 |
| `ERR-09` | `PASS` | `unit` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 |
| `ERR-10` | `PASS` | `unit` | `test/healthDiagAssurance.test.ts`, `test/healthDiagViewAssurance.test.ts`; QA Pass 3 |

---

## 7. Open Questions & Ambiguities

- None. All `Q1`–`Q6` and `I1`–`I6` decisions confirmed (`2026-12-05`).
