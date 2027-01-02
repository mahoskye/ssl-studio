# Feature: Code Editor, LSP & Formatting

- **Status:** `Active`
- **Area:** `src/bun/{lsp,frames,tools,format,encoding,unsaved,backend,web}.ts`, `src/shared/{format,formatterIndent,blockIndent,fencedFormat,jsonFormat,commentToggle,editorKeymap,editorDocHelpers,languages,jsonc,sqlDataSource,lexicalTokens}.ts`, `src/view/lsp/{client,edits,facts,session}.ts`, `src/view/draft.ts`, `src/view/editor/{EditorGroup,CenterTabStrip,FileView,monaco,textmate,languages,languagePicker,semantic,editorKeys,sslComments,sslIndent,regions,hoverPreview,hoverSeverity,schemaHover,tabs,sessionTabs,opener}.*`, `src/view/{state,commands,StatusBar}.*`
- **Last Verified:** `2026-12-14`
- **Related Docs:** [ARCHITECTURE.md](../ARCHITECTURE.md), [LSP-REQUESTS.md](../LSP-REQUESTS.md), [ADR 0002](../adr/0002-text-is-the-source-of-truth.md), [ADR 0003](../adr/0003-the-language-server-owns-ssl.md), [ADR 0015](../adr/0015-what-is-not-ssl-is-read-here.md), [ADR 0019](../adr/0019-a-file-is-written-back-in-what-it-was-written-in.md), [ADR 0029](../adr/0029-prettier-and-sql-formatting-for-non-ssl-files.md), [ADR 0034](../adr/0034-in-a-text-editor-sublime-texts-editing-keys-come-first.md), [ADR 0035](../adr/0035-toggling-a-comment-is-the-editors-own.md), [ADR 0036](../adr/0036-indentation-while-typing-is-asked-of-the-formatter.md), [ADR 0037](../adr/0037-a-save-formats-its-lines-as-a-format-of-the-document-would.md), [ADR 0038](../adr/0038-an-sql-data-source-is-shown-and-formatted-as-sql.md), [ADR 0039](../adr/0039-the-code-editors-keys-can-be-changed-in-settings.md), [ADR 0040](../adr/0040-a-json-document-on-one-line-is-laid-out.md), [ADR 0041](../adr/0041-the-live-editors-keys-and-markdowns-follow-settings.md), [ADR 0042](../adr/0042-closing-keeps-unsaved-work-and-asks-nothing.md), [ADR 0043](../adr/0043-format-selection-takes-its-lines-from-a-whole-format.md), [ADR 0045](../adr/0045-a-format-never-changes-what-code-says.md), [ADR 0046](../adr/0046-a-save-writes-the-encoding-the-text-was-read-in.md), [ADR 0047](../adr/0047-symbol-search-matches-initials-where-the-list-is-whole.md), [ADR 0048](../adr/0048-indentation-and-line-ends-are-set-as-in-vs-code.md), [ADR 0054](../adr/0054-formatting-and-indentation-are-opt-in.md), [ADR 0068](../adr/0068-enter-goes-in-after-a-line-that-opens-a-block.md), [ADR 0069](../adr/0069-the-end-of-a-block-comes-back-out-as-it-is-typed.md), [ADR 0059](../adr/0059-lsp-code-actions-document-highlight-selection-range-and-rule-sync.md), [Multi-Root Workspaces](multi-root-workspaces.md), [Debugger & Data Source Runner](debugger-and-datasource-runner.md), [Settings, Themes & Customizations](settings-themes-and-customizations.md), [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md)

---

## 1. Purpose & Scope

**Problem solved:** STARLIMS developers need a reliable, text-first Monaco code editor (ADR 0002) backed exclusively by `starlims-lsp` for every SSL language fact (ADR 0003), paired with safe Prettier / `sql-formatter` formatting for STARLIMS companion files and Markdown code fences (ADRs 0015, 0029, 0040, 0045), Sublime Text editing ergonomics (ADR 0034), lossless file encoding and line-ending round-tripping (ADRs 0019, 0046, 0048), crash- and close-safe unsaved hot-exit drafts (ADR 0042), and resilient LSP crash/silence recovery so saving and editing never hang on a stuck server.

**Non-goals (explicitly out of scope):**
- Parsing, tokenizing, linting, or formatting SSL inside SSL Studio; every SSL fact comes from `starlims-lsp` (ADR 0003).
- Owning Settings UI, Style Profile dialog, theme generation, or keybinding editor chrome (cross-linked to [Settings, Themes & Customizations](settings-themes-and-customizations.md)).
- Owning multi-root workspace collection management, `.ssl-workspace` persistence, or Folder-level settings UI (cross-linked to [Multi-Root Workspaces](multi-root-workspaces.md)).
- Owning breakpoint/debugger gutter semantics or SQL `.ds` execution (cross-linked to [Debugger & Data Source Runner](debugger-and-datasource-runner.md)).
- Owning `CenterTabStrip` roving-tabindex shell chrome, `StatusBar` surface layout, or global shortcut routing (cross-linked to [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md)).
- Owning CodeMirror 6 Markdown Live authoring internals, Blocks view projection, Call Graph rendering, CSV Table Grid, or Plan Flowchart editor internals (only their shared document model / formatting / pending-edit hooks are covered here).

---

## 2. Current Behavior

Observable, testable requirements backed by ADRs `0002`, `0003`, `0015`, `0019`, `0029`, `0034`–`0043`, `0045`–`0048`, `0054`, [ARCHITECTURE.md](../ARCHITECTURE.md), [LSP-REQUESTS.md](../LSP-REQUESTS.md), and confirmed user decisions (Q1–Q7).

| ID | Behavior | Trigger | Expected outcome |
| --- | --- | --- | --- |
| `REQ-01` | LSP owns SSL | Any SSL feature | Every SSL token, diagnostic, symbol, fold, hover, completion, rename & format comes from LSP. |
| `REQ-02` | LSP start & watch | Open WS / crash | Resolves pinned `0.40.1`, spawns `--stdio`, restarts `<=3/60s`, detects `5s` silence. |
| `REQ-03` | LSP doc sync | Open/edit/save/cls | Syncs `file:`/`untitled:` SSL & `.ds` models; serves scoped `workspace/configuration`. |
| `REQ-04` | SSL IntelliSense | Type / hover / fix | Completion (`:`), hover, sig help, def, refs, codeAction/fixAll, highlights & smart select. |
| `REQ-05` | SSL rename | `F2` / rename cmd | Blocks RO targets, says why; opens each changed file unsaved, names missed calls; undo covers all. |
| `REQ-06` | Workspace symbols | `#` in QuickPick | Uses `workspace/symbol` under `500` cap; falls back to open-doc loose match at/over cap. |
| `REQ-07` | Syntax & semantic | Open / theme chg | Loads `ssl.tmLanguage.json`; maps 7x5 semantic tokens via theme rules, drops unstyled. |
| `REQ-08` | Custom LSP facts | Facts / graph / DS | Uses `ssl/{lexicalTokens,syntaxTree,callGraph}`; filters `.ssl-studio/` scratch URIs. |
| `REQ-09` | SSL comments | Toggle comment cmd | Replaces 4 Monaco comment cmds using grammar `/* ... ;`; merges multi-cursor ranges. |
| `REQ-10` | SSL indent on type | Enter / `;` typed | Enter goes in, `:ENDIF;` comes out, code taken down is placed (0068, 0069, 0090); formatter opt-in. |
| `REQ-11` | Format on save | `Ctrl+S` on SSL | Opt-in (`false` def, per-folder); formats changed SSL lines/procs & untitled first save. |
| `REQ-12` | Format selection | Format selection | Aligns selected lines from whole-doc format (`<=400k` SSL; falls back to range format). |
| `REQ-13` | Non-SSL format | Format cmd / fence | Formats SQL, Prettier companions & MD fences w/ minimal edits, RO guard & fixed dialects. |
| `REQ-14` | Format safety | Format MD/XML/SQL | Keeps MD fenced/indented spaces, XML balance, Oracle/PG/MySQL dialects & SQL tokens. |
| `REQ-15` | One-line JSON | Format `.json` | Opens single-line `.json` objects before Prettier; keeps multi-line/`.jsonc`/fences; fallback. |
| `REQ-16` | SQL Data Sources | Open/edit `.ds` | Detects SQL via `ssl/lexicalTokens`, keeps LSP, formats body, notifies if no SQL body. |
| `REQ-17` | Sublime keymap | Editor focused | Installs OS Sublime keys, frees `Ctrl+M`, applies `editorKeys`, keeps Editor > Shell. |
| `REQ-18` | Encoding & EOL | Read/save/EOL pick | Preserves UTF-8/BOM/UTF-16LE/BE/Win-1252 (incl. Save-As/hot-exit); undoable LF/CRLF. |
| `REQ-19` | Indent & lang mode | StatusBar pickers | Detects/converts Tabs/Spaces (`1..8`); picks Language Mode w/ `Auto Detect` & validators. |
| `REQ-20` | Unsaved hot-exit | Type/close/reopen | Keeps dirty, untitled & encoding per folder; migrates untitled on Primary change. |
| `REQ-21` | Save & conflicts | `Ctrl+S` / SaveAll | Serializes atomic writes, suggests lang ext on Save-As, & resolves disk conflicts. |
| `REQ-22` | Tabs & splits | Open/split/restore | Manages 1–2 groups, preview/pin, disambiguated labels, viewState, opener & tab restore. |
| `REQ-23` | Editor UI chrome | Active tab shown | Folio header (fixed SQL pill), breadcrumbs, RO-safe regions, `FileView` & hover cards. |
| `REQ-24` | Schema & Designer | Hover/click/copy | Schema/ticket/doc hover, links, def, completions, CodeLens & `Copy for Designer`. |
| `REQ-25` | Undo steps | Jump / find / save | A jump or a save ends a step of `Ctrl+Z`; the editor's own indent leaves a line with the cursor. |

**Behavioral details:**
- For `REQ-01` and `REQ-03`, `LspSession` tracks both `file:` and `untitled:` models (`isServed`) while ignoring internal `inmemory://` preview models. `readByServer` tracks SSL models and SQL-mode `.ds`/`.ds.txt` data sources (sent with `languageId: "ssl"` so `starlims-lsp` still reads headers/symbols, ADR 0038). Multi-owner diagnostics (`publishFindings`) keep `"starlims-lsp"`, `"json"`, `"xml"`, and `"toml"` markers isolated per owner. `LspSession.ensureStarted()` coalesces duplicate `running` / workspace-change starts so a live `starlims-lsp` process never receives a second `initialize`; live multi-root mutations sync `session.setRoot()` and untrack clean removed-folder models before LSP restart; `untrack(model)` and `handleDown()` clear `symbolAnswers` and `formatFailures`; `isScratchUri` handles malformed percent-encoding safely; and scratch URIs preserve `.srvscr.txt` alongside `.ssl.txt`/`.ds.txt`.
- For `REQ-04`, completion forwards LSP `CompletionContext` (`triggerKind` translated `+1` from Monaco to LSP) and computes `typedLead` so leading punctuation (`:`, `.`, `->`, `::`) is replaced rather than duplicated when the server omits `textEdit`, while adding `filterText` when needed for snippet filtering. Capability-gated LSP 3.16 providers ([ADR 0059](../adr/0059-lsp-code-actions-document-highlight-selection-range-and-rule-sync.md)) wire `textDocument/codeAction` (`quickfix` + `source.fixAll`, strictly confined to the current open model with read-only, allowed-URI, `disabled`-action, atomic `documentChanges`/resource-op, and integer/ordered range guards, plus Command Palette `SSL: Fix All Auto-Fixable Issues`), `textDocument/documentHighlight` (translating LSP 1/2/3 to Monaco 0/1/2 `Text`/`Read`/`Write`), and `textDocument/selectionRange` (flattening nested parent chains into Monaco's flat array with `raw.length === positions.length` and `validateRange` clamping), honoring `CancellationToken`, resetting capabilities in `handleDown()`, and degrading cleanly to no-ops on `starlims-lsp 0.33.1`. The server returns procedure name ranges directly for `textDocument/definition` and `workspace/symbol` (`0.36.0`), while `openAtName` moves onto the procedure name for places given by line alone (such as the call graph) via `session.nameOnLine`. A code action carries no edit until it is taken: `resolveCodeAction` gives it, or says the text has changed since. `scratchFixAll` asks again after each set of fixes, ten times at most, and `SSL: Fix All` ends on how many problems are left.
- For `REQ-06`, when `workspace/symbol` returns `WORKSPACE_SYMBOL_CAP` (`500`) results, `session.looseSymbols()` runs initials/subsequence matching over open documents' `documentSymbol` lists and `QuickPick` explains why workspace-wide loose matching was capped (ADR 0047). Pressing `Enter` while `#` results are still loading queues `pendingEnter` until fresh results land.
- For `REQ-07`, `textmate.ts` loads `onig.wasm` and `ssl.tmLanguage.json`, drives `measureKept()` incrementally for the script size meter, and supplies `sslCommentSpans()` for comment toggle and file-drop comment detection. `semantic.ts` translates server token indices onto `LEGEND` (7 types × 5 modifiers, including `label`), honors `semanticTokenColors` (`:ssl` qualifier) over VS Code `tokenColors` scope fallbacks, and drops unstyled tokens while preserving delta positions.
- For `REQ-05`, the editor applies a rename's edits itself and reports nothing, so `provideRenameEdits` looks just after whether every target changed and then calls `session.onRenamed`. A rename given up meanwhile changed nothing and says nothing. `state.ts` gives each changed file without a tab one in the active group, behind the file at hand, as VS Code does, and a notice names the count with a `Save all` button. A rename that stays in the file at hand has no notice. What the server says before it answers (`window/showMessage`: the calls it left on the old name, and the classes that keep a method of that name) is shown with the rename, in a notice that stays, with `Show them` (`LspSession.rename`). Undoing a rename in one file asks whether to undo it in the others too, as VS Code does, and `Cancel` calls the undo off; a file that was written in since, closed or made read-only is named and left. The notices that are no longer so are withdrawn, and a redo goes to every file without a question (`renames.ts`).
- For `REQ-09`, `sslComments.ts` registers overrides for `commentLine`, `addCommentLine`, `removeCommentLine`, and `blockComment`. For SSL it merges overlapping/boundary-sharing multi-cursor ranges before computing non-overlapping `CommentEdit`s from `sslCommentSpans()`, closes incomplete selections with ` ;`, removes standalone hand-written `/*` / `;` lines on uncomment, and aborts all edits with a notice if any opener would land inside a string (`withEdits`, ADR 0035). Non-SSL models delegate back to Monaco's native actions.
- For `REQ-10`, when per-folder `indentOnType` is `false` (default, ADR 0054), Monaco runs with `autoIndent: "keep"` and `sslIndent.ts` makes no formatter calls: Enter goes one level in after a statement that opens a block, and the `;` that finishes the end or next part of a block takes its line out to where the block begins (never in), by what `session.blockWords()` learned of the keywords when the server started (`src/shared/blockIndent.ts`, ADR 0068, 0069). Code that Enter takes down is placed by the same words: level with the statement above, one level in under one that opens a block, and at its block if it ends one (ADR 0090). When `true`, `autoIndent: "full"` applies and `sslIndent.ts` short-circuits on read-only editors/models or whenever `!session.answering` (avoiding queued or wasted requests); otherwise it sends `newLineQuestion` (`INDENT_PROBE` prefixed with `UNREAD = " \t \t "`) on Enter or `ownLineQuestion` on line-ending `;` via `session.formatText` with the owning folder's `folderRoot`, adjusting only leading whitespace if the buffer has not drifted (ADR 0036).
- For `REQ-11`, `save(path)` resolves `effectiveSettingsForPath(path).formatOnSave` per folder (multi-root safe) and runs `formatChanged()` on existing SSL files as well as first saves of untitled SSL buffers when opted in. `formatChanged()` diffs `doc.savedText` vs current lines (`changedRanges`), formats only those modified lines via `formatRangesAsDocument` (`<= FORMAT_WHOLE_UP_TO = 400_000` chars) or `formatRanges(..., small=true)` fallback without widening to enclosing procedures (ADR 0037, ADR 0063), and applies `smallEdits` as one undo step (`applyAsOneStep`). Saving waits at most `2000ms` (`250ms` when silent) and never blocks writing to disk. The server is sent the primary folder's `ssl` settings (`configure()`), and asks for those of each folder and of each open document outside them (`workspace/configuration`): `styleOf` answers with all of a folder's own where they differ from what was sent, and with nothing where they do not. Checks and formatting both go by them. Every option is named (`wholeStyle`), as the server keeps the value of one that is left out.
- For `REQ-13`, `REQ-14`, and `REQ-16`, non-SSL whole-document formatting resolves per-document folder options (`effectiveSettingsForPath(path)`), enforces `isPathReadOnly` guards across providers and direct helpers (`formatNonSslModel`, `formatFenceInModel`), applies minimal edits (`toSmallEdits` / `smallEdits`) so cursor and markers stay steady, enforces fixed dialects (`.pks`/`.pkb`/`.pls` -> `plsql`, `.pgsql`/`pgsql` -> `postgresql`, `.mysql`/`mysql` -> `mysql`), keeps `.prettierrc` scoped exclusively to Prettier languages (never SQL, which follows StatusBar/editor indentation), and preserves trailing spaces in both fenced and indented Markdown code blocks (`keepCodeBlockSpaces`, `keepIndentedCodeSpaces`) plus `<!-- template: ... -->` headers before YAML frontmatter. When a `.ds` file in manual SQL mode has no detected SQL body (`sqlBodyLine === undefined`), formatting notifies clearly instead of claiming `"is already formatted"`.
- For `REQ-15`, `jsonOpenedOut()` inserts a newline after each non-empty `{` on single-line valid JSON documents so Prettier lays out properties line-by-line; multi-line JSON, JSONC paths (`.jsonc`, `.ssl-workspace`, `.code-workspace`), and Markdown code fences use JSONC / Prettier as-is (ADR 0040). If the backend RPC is unreachable, plain `.json` (never JSONC or `.plan.json`) falls back to zero-dependency `formatJson()`.
- For `REQ-17`, `setEditorKeys()` disposes prior rules before re-applying OS-specific Sublime bindings and User `editorKeys` overrides (ADR 0034, 0039). `readEditorKeys()` reads Monaco's `_standaloneKeybindingService` once at startup (hiding editor key rows in Settings if unavailable). `editorHasKey()` / `editorTakesKey()` / `liveTakesKey()` resolve precedence with shell shortcuts, including mapping macOS `"cmd+..."` editor chords to cross-platform `"ctrl+..."` shell bindings (excluding `MAC_PHYSICAL_CTRL_KEYS`, cross-linked to [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md)).
- For `REQ-18`, `REQ-20`, and `REQ-21`, `Unsaved` stores per-document atomic JSON under `dirs.state/unsaved/<rootKey>/` using canonicalized real roots (unifying symlinked workspace ancestors such as `/var` vs `/private/var`), never inside the workspace, favors the deepest matching folder root across nested multi-root workspaces (cleaning ancestor buckets on keep/drop), and migrates `untitled:` drafts across Primary promotion. First save of an untitled buffer suggests an extension matching its chosen Language Mode (defaulting `.ssl` for `ssl`/`plaintext`), handles Windows UNC (`\\server\share\...`) and rooted backslash (`\abs\...`) paths cleanly, re-checks read-only status across async prompts/formatting, and syncs `realDoc.encoding` from the backend's actual written encoding. On reopen, `restoreTabs()` restores kept drafts (skipping empty untitleds), flags disk-changed files in `state.conflicts`, resurrects deleted files with their saved encoding and a notice, and drops drafts that already match disk. `skipTabsOnce` keeps drafts on disk without opening tabs and restores them lazily on `openFile()`.
- For `REQ-22`, `REQ-23`, and `REQ-24`, pinned-tab close notices use `displayName(path)` (avoiding raw `untitled:` prefixes), and `"Discard & Remove"` on a Secondary folder disposes dirty non-tabbed docs (such as closed files edited by cross-file Rename) as well as open tabs. `EditorGroup.tsx` applies per-folder multi-root display settings (`liveSettingsForPath`), renders the Folio header (displaying fixed-dialect SQL files `.pks`/`.pkb`/`.pls`/`.pgsql`/`.mysql` as a non-switchable read-only dialect indicator, and generic `.sql`/SQL `.ds` with a switchable dialect menu whose target path and workspace epoch are captured before awaiting selection), ellipsizes compact Folio folder breadcrumbs cleanly, adapts narrow split tab strips via `@container editor-group` (keeping Text/Blocks switching accessible in `File actions`), provides RO-guarded region color cycling (`regions.ts`), `FileView` for binary/images (`markdownEmbedForPath` resolving the owning folder root), `hoverPreview` cards, `hoverSeverity` marker tinting, and language-aware file-drop notes (`droppedFileNote`). Split Warm themes calibrate Monaco `input.*` and `inputOption.active*` tokens to light editor polarity at `>= 4.5:1` WCAG AA while keeping dark chrome inputs and context menus intact. `MenuBar.tsx` disables mutating File/Edit commands (`MUTATING_MENU_COMMANDS`) and `EditorGroup` guards `app.wrap-region` (`!editorReadonly`) on read-only folders. `schemaHover.ts` adds schema/ticket/doc hovers (platform-aware `Cmd+Click` / `Ctrl+Click`), document links, definitions, completions, and SSL CodeLens (`hasSchemaTables` gated, `WeakMap`-keyed model symbol cache cleared on `onWorkspaceFullReset` and guarded against late LSP-restart writes and disposed models). `copyForDesigner` formats SSL via `session.formatText` with the file's name and owning `folderRoot`, falling back to copying unformatted text with an honest notice when LSP is offline or formatting fails.
- For `REQ-25`, `undoStops.ts` pushes an undo stop at each cursor move that no edit made, since the editor does so for keys and clicks only and not for a position set by the app. At such a move in an unsaved file it also empties the lines the editor lists as indented by itself and left without text (ADR 0090).

---

## 3. Contracts, Settings & Knobs

Feature-owned knobs (`KNOB-*`) and contracts (`CTR-*`). Global Settings UI, theme rules, and multi-root Folder management live in sibling specs linked below.

| ID | Knob / Contract | Values / Default | Rules & bounds |
| --- | --- | --- | --- |
| `KNOB-01` | `formatOnSave` | `false` (def), bool | Opt-in SSL format-on-save (ADR 0054); wait `2000ms` answering / `250ms` silent. |
| `KNOB-02` | `indentOnType` | `false` (def), bool | Opt-in Enter/`;` SSL indent (ADR 0036, 0054); Monaco `autoIndent` `"full"` vs `"keep"`. |
| `KNOB-03` | `sqlDialect` | `"tsql"` (def) | `tsql`/`plsql`/`sql`/`postgresql`/`mysql`/`sqlite`; `.pks/.pkb/.pls/.pgsql/.mysql` fixed. |
| `KNOB-04` | `ssl.*` / preset | `"house"` + `{}` | `stylePreset` (`house`/`server`) & `ssl` format/lint config via `workspace/configuration`. |
| `KNOB-05` | `lspPath` | `""` (User-only) | Custom `starlims-lsp` path; restarts LSP & refreshes `info` on change. |
| `KNOB-06` | Editor display | See defaults | `minimap` (`>=640px`), `wordWrap`, `inlayHints`, `ctrlClickAddsCursor`, `rulers`/`rulerMargin`. |
| `KNOB-07` | `editorKeys` | `{}` (User-only) | 1-press or `Ctrl+K` 2-press rebinds & `""` unbinds over Sublime base map (ADR 0039). |
| `KNOB-08` | Model indent | `4`, `tabs` (SSL) | StatusBar `tabSize` `1..8`, `insertSpaces`, Convert, Detect; governs SQL (ADR 0046). |
| `KNOB-09` | Model EOL & lang | Auto-detected | StatusBar `LF`/`CRLF` undoable `pushEOL` (ADR 0048); Language Mode w/ `Auto Detect`. |
| `KNOB-10` | `regionColors` | `{}` (WS scope) | 8-color palette overrides keyed by SSL region name; respects read-only workspace. |
| `KNOB-11` | `.prettierrc` rc | Static JSON/YAML | Upward search to folder root; Prettier-only (not SQL); clamped/typed 19 safe keys. |
| `KNOB-12` | Caps & timers | Module constants | `answerWait` `5s`; `KEEP_AFTER` `1s`; `FORMAT_WHOLE_UP_TO` `400k`; `MAX_WIDENED_LINES` `600`. |
| `CTR-01` | LSP framing | `Content-Length` | `MAX_HEADER_BYTES` `64 KiB`, `MAX_MESSAGE_BYTES` `64 MiB`; strict length + resync. |
| `CTR-02` | LSP pin & search | `0.40.1` | `lspPath -> STARLIMS_LSP -> app/bin -> vendor -> PATH -> ~/dev`; `5s` `--version` check. |
| `CTR-03` | LSP process tree | `--stdio` child | Windows `.cmd/.bat` via `cmd.exe` + `taskkill /T /F /PID`; `2s` stop grace; exit kill. |
| `CTR-04` | Web LSP mux | `createLspRoutes` | Rewrites req IDs, caches/replays `initialize`, dedupes server reqs, restarts at `0` tabs. |
| `CTR-05` | Custom LSP v1 | `experimental.ssl` | `ssl/syntaxTree`, `ssl/callGraph`, `ssl/lexicalTokens` capability-gated (`LSP-REQUESTS`). |
| `CTR-06` | Sole SSL owner | `canFormatNonSsl` | Refuses `ssl`, `.ssl`/`.srvscr`, & non-SQL `.ds`; `.plan.json` unchanged (ADR 0003). |
| `CTR-07` | Text truth edits | `edits.ts` | `toMinimalEdits`/`toSmallEdits`/`formattedParts` keep untouched lines, cursor & surrogates. |
| `CTR-08` | Format guards | `bun/format.ts` | XML balance + `preserve`, `sqlTokenLost`, fenced/indented MD spaces, template guard. |
| `CTR-09` | Encoding rules | `encoding.ts` | Strict UTF-8, BOM priority, rejects UTF-32/odd UTF-16/NUL; write returns actual encoding. |
| `CTR-10` | Unsaved store | `unsaved.ts` | Atomic `f-<relKey>.json`/`u-<sha1>.json` w/ optional `encoding`; migrates on Primary swap. |
| `CTR-11` | Close handoff | `mayClose()` | Blocks close on `unsaved > 0` or `typing`; emits `closeRequested`; `2s` hang escape. |
| `CTR-12` | Read-only guards | `isPathReadOnly` | Blocks save, `applyText`, rename, SSL & non-SSL format, EOL/indent & region colors on RO. |
| `CTR-13` | Drag-drop table | `DRAG_PAIRS` | Aligns `effectAllowed`/`dropEffect`; `droppedFileNote` checks comments (`50k` SSL cap). |
| `CTR-14` | Public boundary | `AGENTS.md` | No work STARLIMS code, deployment hosts, staff names, transcripts, or secrets in repo. |

**Cross-cutting links:**
- Settings UI, Style Profile dialog, `USER_ONLY_SETTINGS`, and Shortcuts UI: [Settings, Themes & Customizations](settings-themes-and-customizations.md)
- Multi-root workspace roots, read-only folders, and Folder settings layering: [Multi-Root Workspaces](multi-root-workspaces.md)
- Breakpoint gutter decorations and SQL `.ds` execution: [Debugger & Data Source Runner](debugger-and-datasource-runner.md)
- `CenterTabStrip` roving tabindex, `StatusBar` surface resolution, and shell key precedence: [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md)
- Custom `starlims-lsp` protocol requests and upstream defect tracking: [docs/LSP-REQUESTS.md](../LSP-REQUESTS.md)
- SQLite local history snapshots on write and storage boundaries: `.agents/skills/ssl-studio-storage/SKILL.md`

---

## 4. States & Failure Modes

Lifecycle states (`STATE-*`) and error/recovery modes (`ERR-*`).

| ID | State / Trigger | Expected | Recovery |
| --- | --- | --- | --- |
| `STATE-01` | LSP lifecycle | `stopped->running` | Auto-restarts `<=3` crashes in `60s`; 4th crash enters `failed` until manual restart. |
| `STATE-02` | LSP silence | `lspAnswering=false` | `5s` unanswered (or save `noAnswer`) flips silence; late reply or restart clears it. |
| `STATE-03` | Save format race | Version & timeout | Skips late format edits after save/drift; `Save All` pays `2s` wait once if silent. |
| `STATE-04` | SQL `.ds` check | Async re-detect | Switches `.ds` between `ssl` & `sql` on open/LSP-ready/edit unless `languageChosen`. |
| `STATE-05` | Indent type race | Stale drop | Discards formatter indent reply if model disposed, version changed, or cursor moved. |
| `STATE-06` | Hot-exit keep | Debounced + flush | `1s` debounce on typing; immediate flush on dirty change, `beforeunload`, close & switch. |
| `STATE-07` | Hot-exit restore | Reopen workspace | Restores dirty/untitled tabs, flags disk `conflicts`, resurrects deleted, drops matching. |
| `STATE-08` | Conflict review | `Compare` diff | Re-checks disk & in-app edits on `Keep mine and save`; reopens diff if either drifted. |
| `STATE-09` | Tabs & splits | 1–2 groups | Clamps split close, drops stale `openFile`/`restoreTabs` across WS switch, saves viewState. |
| `STATE-10` | Untitled promote | First save as | Confirms overwrite, reuses open model in place w/o duplicate listeners, clears untitled. |
| `STATE-11` | Language switch | Mode changed | Disposes old JSON/XML/TOML validator, updates LSP tracking & indent, keeps untitled mode. |
| `STATE-12` | Pending edits | Non-Monaco view | `holdsPendingEdit` commits open CSV/form cells before save, closeTab, or window close. |
| `ERR-01` | LSP spawn/crash | `failed` state | Reports stderr tail, keeps `send()` safe no-op, offers StatusBar & notice `Restart`. |
| `ERR-02` | Bad LSP frames | Drop & resync | Rejects conflicting/negative/oversized `Content-Length` & resyncs to next valid header. |
| `ERR-03` | SSL format error | Named notice | Stores server failure (`sslFormatFailure`) or warns about syntax error markers. |
| `ERR-04` | Rename refused | No edits + notice | `renameRefusal`/`renameFailure` explains why nothing changed on empty/null/error reply. |
| `ERR-05` | SQL format fail | Dialect guidance | Refuses broken SQL or `sqlTokenLost` break-up with dialect hint & file-offset lines. |
| `ERR-06` | XML/JSON broken | Reject cleanly | Rejects unbalanced XML/CDATA/comments, bad JSON/JSONC, & `>256`-deep JSON safely. |
| `ERR-07` | MD fence partial | Format prose only | Leaves formatted Markdown intact and notifies count + first error or offline-SSL skip. |
| `ERR-08` | Comment in str | Abort all edits | Refuses SSL comment toggle if any opener lands inside a string; notifies user. |
| `ERR-09` | Binary / UTF-16 | Safe non-text view | Routes binary/UTF-32/NUL to `FileView`; rejects truncated odd-byte UTF-16 by filename. |
| `ERR-10` | Win-1252 loss | Refuse write | Rejects unencodable char by name (`→`) and leaves existing disk file untouched. |
| `ERR-11` | Unsaved IO fail | Confirm fallback | Real IO error emits `unsavedNotKept` once & gates `mayClose`; out-of-WS path does not. |
| `ERR-12` | Corrupt draft | Skip & preserve | Skips malformed or outside-root kept JSON without deleting unread user files. |
| `ERR-13` | Crash-card save | `saveAllUnasked` | Saves clean-to-write files, skips prompting conflicts/untitled, & lists reasons clearly. |
| `ERR-14` | Disposed model | Guarded no-op | Async LSP/format/save callbacks check `isDisposed()` and exit without throwing. |

---

## 5. Design Deltas

Append-only log of changes from the initial design.

| Date | Change | Replaced | Why |
| --- | --- | --- | --- |
| `2026-12-02` | Initial brownfield | — | Drafted from ADRs `0002`–`0054`, `ARCHITECTURE.md`, `LSP-REQUESTS.md`, code & tests. |
| `2026-12-02` | Confirmed Q1-Q7 | Draft & B1-B13 | Locked Prettier-only rc, hot-exit encoding/Primary, Save-As ext/fmt, mux init, minimal edits. |
| `2026-12-02` | QA Pass 1 ratchet | 5 QA defects | Active Primary untitled precedence, YAML rc clamp, SSL target Save-As guard & multi-scope SQL. |
| `2026-12-02` | QA Pass 2 ratchet | 2 QA defects | Layer-aware multi-root SQL dialect scoping (no WS clobber) & narrow `.folio-actions` wrap fix. |
| `2026-12-06` | Cycle 2 Pass 1 fix | 10 QA defects | Split Warm suggest AA, multi-root formatText/EditorGroup/FileView, RO cmds, JSONC & symbol cache. |
| `2026-12-08` | Cycle 3 Pass 1 fix | 14 QA defects | LSP live-mutation init, Split Warm Find AA, nested/symlink hot-exit/rc, macOS keys & RO/UI fixes. |
| `2026-12-08` | Cycle 3 Pass 2 fix | 2 QA defects | macOS Settings cmd+/ctrl+ Markdown & Global conflict planning + plan/citation reset epoch guards. |
| `2026-12-08` | Cycle 3 Pass 3 fix | 1 QA defect | macOS Settings legacy cmd+ conflict/cleanup via applyGlobalShortcutRebind & Cmd+C refusal label. |
| `2026-12-14` | ADR 0059 LSP 3.16 | Code actions & UX | Capability-gated `codeAction`/`fixAll`, `documentHighlight`, `selectionRange` & `ssl-fix-all` cmd. |
| `2026-12-14` | Phase B QA ratchet | LSP safety guards | Single-doc codeAction fence, atomic WorkspaceEdit, integer/ordered ranges, cancel & cap reset. |
| `2026-12-16` | LSP pin `0.35.0` | Pin `0.33.1` | Fix All makes 12 fixes, not 15; a refused rename gives its reason; SQL in strings reformats once. |
| `2026-12-16` | Rename opens tabs | Silent edits | Saving one file left callers in closed files on the old name on disk, with nothing on screen. |
| `2026-12-22` | LSP pin `0.36.0` | Pin `0.35.0` | Syncs 8 codes & grammar, `detectSQLStrings: false`, `showMessage` notices, drops `onItsName`. |
| `2026-12-22` | ADR 0063 line-only | Procedure widen | Format on save slices only lines changed since last save instead of widening whole procedures. |
| `2026-12-22` | No callers is said | Its own line listed | `Shift+F12` on an uncalled procedure says that there are no references. |
| `2026-12-23` | Enter goes in | Kept the line above | Every block took a `Tab`; the server says which words open one (ADR 0068). |
| `2026-12-23` | Block ends come out | Stayed in the body | Every block took a `Shift+Tab` (ADR 0069). |
| `2026-12-23` | No end after `/*` | Pair `/*` `;` | The end that was typed did not replace it: every comment ended `;;`. |
| `2026-12-23` | New file | Plain text | As in VS Code; it was SSL for a day. `New script` starts one in SSL (ADR 0070). |
| `2026-12-23` | Save all goes on | Stopped at `Cancel` | What came after a canceled question stayed unsaved, unsaid (ADR 0070). |
| `2026-12-23` | Gone from disk | Nothing was said | An open file that is gone is marked; saving puts it back (ADR 0070). |
| `2026-12-23` | Old name is said | Comments, plans | After a rename the notice says where the old name is still written (ADR 0070). |
| `2026-12-23` | Silent server | Nothing was said | Format and Fix All say why nothing came, with `Restart` (ADR 0070). |
| `2026-12-23` | Place in a file | Line 1 | A file opens where it was left, also after a restart (ADR 0070). |
| `2026-12-24` | LSP pin `0.39.0` | Pin `0.36.0` | Settings by folder at the server; a rename takes method calls along; 3 checks to turn on. |
| `2026-12-25` | Words in comments | Linked to tables | A plain word in a comment is no table; a name written as a table's is. |
| `2026-12-25` | Format on save | A line under it | A long line the formatter breaks was written twice when its neighbour was saved. |
| `2026-12-25` | Modified lines | Whole file only | An inherited file is formatted where it was changed, with a command as VS Code has it. |
| `2026-12-25` | Names in quotes | Unsaid | A rename leaves text alone, and says where the old name still stands in quotes. |
| `2026-12-25` | Tables in names | Any same word | The category of a script's name is not the table called the same. |
| `2026-12-25` | Undo at a jump | One long step | Typing before `Ctrl+G` and after it went back together, one of them out of sight (0090). |
| `2026-12-25` | Enter before code | Left as it was | `:ENDPROC;` went a level in, and a line behind a new `:IF` stayed out (0090). |
| `2026-12-25` | Own indentation | Kept on leaving | Enter twice and a save left a line of one tab in the file (0090). |
| `2026-12-26` | Save as | Not there | `Ctrl+Shift+S`: under another name, with what was typed; the old file stays (0092). |
| `2026-12-26` | First save | Began at the top | The next new file is offered the folder the last one went to (0092). |
| `2026-12-26` | Find bar | Open, not in sight | With its script in front again it is in sight, whatever was there meanwhile (ADR 0098). |
| `2026-12-26` | Fifty open files | Half a second | Opening one more takes under a tenth: the names of the tabs are worked out once. |
| `2026-12-26` | Whole name + Enter | Taken from list | Enter after a name typed in full starts the next line; one typed in part is completed. |
| `2026-12-26` | Two files in sight | Saved the other | A press into a pane, on a table's cell too, makes it the one that commands are for. |
| `2026-12-26` | Box in other pane | Saved that file | Commands are for the pane with the keyboard; a press that leaves it elsewhere changes nothing. |
| `2026-12-27` | Others write | Taken for Enter | An empty line or a `;` that another program writes indents nothing at the cursor. |
| `2026-12-27` | Undo after a save | Went past it | Undo stops at the saved text, as in VS Code. |
| `2026-12-27` | Script too large | Said in two places | In the status bar, with its number; no longer in the breadcrumb. |
| `2026-12-27` | What is opened | Keyboard stayed away | It has the keyboard; a look from a list leaves it in the list (ADR 0111, `REQ-22`). |
| `2026-12-27` | Text, Blocks, Table | Keyboard on button | The view that was asked for has the keyboard (ADR 0111, `REQ-23`). |
| `2026-12-27` | `Ctrl+.` on a note | One fix, or suppress | The last row fixes all in the file where there are two or more (`REQ-04`). |
| `2026-12-27` | A line behind a view | Scrolled off | Turned to text, a file is scrolled by the size its editor has now (`REQ-22`). |
| `2026-12-27` | Header of a `.ds` | All drawn as comment | SQL's colours begin again where the directives do (`REQ-16`). |
| `2026-12-27` | Header of a `.ds` | `:word` ended it | Only a data source's own directives do, or the SQL under a header of one line (`REQ-16`). |
| `2026-12-27` | Paste a block | Set in by hand | `Ctrl+Shift+V` pastes it at the level of the place, as in Sublime Text (`REQ-10`). |
| `2026-12-27` | Grey names | No menu | The right button on a parameter's grey name opens the editor's menu (`REQ-04`). |
| `2026-12-27` | A letter in a string | Set in with the rest | Pasted with its level, a string keeps its lines as written; SQL moves with its code (`REQ-10`). |
| `2026-12-28` | F2 on a class | Nothing to rename | It asks for the name of the file: that is what a class is called by (`REQ-22`). |
| `2026-12-28` | Class file renamed | Old name kept | `Rename it too` changes the `:CLASS` line and nothing else (`REQ-22`). |
| `2026-12-28` | Category with a dot | Calls left behind | A category that is renamed takes its calls along, whatever dots it has (`REQ-22`). |
| `2026-12-28` | F2 in a region | Nothing to rename | A class that stands in a region asks for the name of its file as well (`REQ-22`). |
| `2026-12-28` | Close several tabs | Some went, then stop | All is asked first: on a Cancel, or a save that fails, every tab stays open (`REQ-22`). |
| `2026-12-28` | Paths in a peek | From the disk's root | A file has its path in the project, its folder in front when several are open (`REQ-04`). |
| `2026-12-28` | Two saves in a row | Typing between gone | A file saved again while it is read for a change is read once more (`REQ-21`). |
| `2026-12-28` | Two quick starts | Server read nothing | An `initialized` that comes before the server has answered is not sent on (`CTR-04`). |
| `2026-12-29` | Tabs after a crash | Of minutes before | The app keeps them with the unsaved text, as they change (`REQ-20`, ADR 0132). |
| `2026-12-29` | Two browser tabs | Last typed wins | It is said in both, and once one has saved, the other's text is kept (`REQ-20`, ADR 0132). |
| `2027-01-02` | LSP pin `0.40.1` | Pin `0.39.0` | Hints name what a call to another script takes and follow a change there; 2 more checks to turn on. |
| `2027-01-02` | A link turned | Text seemed gone | At the next start it is said where the unsaved text is (`REQ-20`, ADR 0139). |
| `2027-01-02` | Picture in a script | Wrote `image.png` | Nothing is written and it is said why; a document's source keeps the picture (`REQ-10`). |

---

## 6. Verification & Traceability

Default-FAIL traceability matrix. All 76 IDs verified `PASS` on `2026-12-08` across Cycle 3 independent fresh-context `qa-evaluator` passes (Track A deterministic suites, Solid 2.0.3 live `createRoot` mounts, 3-OS alphabetical CI checks, and Track B live wide/narrow Light/Dark/Split Warm headless Chromium verification).

| ID | Status | Layer | Proof / note |
| --- | --- | --- | --- |
| `REQ-01` | `PASS` | `unit, contract` | `test/editorLspAssurance.test.ts`, `test/editorLspViewAssurance.test.ts`, `test/lexicalTokens.test.ts` |
| `REQ-02` | `PASS` | `unit, state-machine` | `test/editorLspAssurance.test.ts`, `test/pass3LowsBackendProcesses.test.ts` |
| `REQ-03` | `PASS` | `unit, state-machine` | `test/editorLspViewAssurance.test.ts`, `test/r2aLspAndMonaco.test.ts`, `test/lspNotAnswering.test.ts` |
| `REQ-04` | `PASS` | `unit, contract` | `test/phaseBLspCodeActionsAndRuleSync.test.ts`, `test/r2aLspAndMonaco.test.ts` |
| `REQ-05` | `PASS` | `unit, contract` | `test/editorLspViewAssurance.test.ts`, `test/r2aLspAndMonaco.test.ts`, `test/lspDefectsAnswered.test.ts` |
| `REQ-06` | `PASS` | `unit, state-machine` | `test/editorLspViewAssurance.test.ts`, `test/r2aLspAndMonaco.test.ts`, `test/pass4LowsViewCore.test.ts` |
| `REQ-07` | `PASS` | `unit` | `test/editorLspViewAssurance.test.ts`, `test/semantic.test.ts`, `test/r2aLspAndMonaco.test.ts` |
| `REQ-08` | `PASS` | `unit, contract` | `test/editorLspViewAssurance.test.ts`, `test/lexicalTokens.test.ts`, `test/r2aLspAndMonaco.test.ts` |
| `REQ-09` | `PASS` | `unit, property` | `test/editorLspViewAssurance.test.ts`, `test/commentToggle.test.ts` |
| `REQ-10` | `PASS` | `unit, contract` | `test/editorLspViewAssurance.test.ts`, `test/formatterIndent.test.ts`, `test/formatOnSaveWait.test.ts` |
| `REQ-11` | `PASS` | `unit, state-machine` | `test/editorLspViewAssurance.test.ts`, `test/formatOnSave.test.ts`, `test/formatOnSaveWait.test.ts` |
| `REQ-12` | `PASS` | `unit` | `test/editorLspViewAssurance.test.ts`, `test/r2aLspAndMonaco.test.ts`, `test/edits.test.ts` |
| `REQ-13` | `PASS` | `unit, pairwise` | `test/editorLspAssurance.test.ts`, `test/editorLspViewAssurance.test.ts`, `test/format.test.ts` |
| `REQ-14` | `PASS` | `unit, contract` | `test/editorLspAssurance.test.ts`, `test/formatKeepsCode.test.ts`, `test/r2bFormatAndParsers.test.ts` |
| `REQ-15` | `PASS` | `unit` | `test/editorLspAssurance.test.ts`, `test/jsonOneLine.test.ts`, `test/r2bFormatAndParsers.test.ts` |
| `REQ-16` | `PASS` | `unit, state-machine` | `test/editorLspViewAssurance.test.ts`, `test/sqlDataSource.test.ts`, `test/r2aLspAndMonaco.test.ts` |
| `REQ-17` | `PASS` | `unit, pairwise` | `test/editorLspAssurance.test.ts`, `test/editorLspViewAssurance.test.ts`, `test/editorKeymap.test.ts` |
| `REQ-18` | `PASS` | `unit, contract` | `test/editorLspAssurance.test.ts`, `test/editorLspViewAssurance.test.ts`, `test/encoding.test.ts` |
| `REQ-19` | `PASS` | `unit, live-ui` | `test/editorLspViewAssurance.test.ts`, `test/statusBar.test.ts`, `test/r2cEditorTabsState.test.ts` |
| `REQ-20` | `PASS` | `unit, state-machine` | `test/editorLspAssurance.test.ts`, `test/editorLspViewAssurance.test.ts`, `test/unsaved.test.ts` |
| `REQ-21` | `PASS` | `unit, state-machine` | `test/editorLspAssurance.test.ts`, `test/editorLspViewAssurance.test.ts`, `test/savesAtOnce.test.ts` |
| `REQ-22` | `PASS` | `unit, state-machine` | `test/editorLspViewAssurance.test.ts`, `test/sessionTabs.test.ts`, `test/r2cEditorTabsState.test.ts` |
| `REQ-23` | `PASS` | `unit, live-ui` | `test/editorLspViewAssurance.test.ts`, `test/pass4MainLowsEditors.test.ts` |
| `REQ-24` | `PASS` | `unit` | `test/editorLspViewAssurance.test.ts`, `test/lexicalTokens.test.ts` |
| `REQ-25` | `PASS` | `unit` | `test/editorLspViewAssurance.test.ts` |
| `KNOB-01` | `PASS` | `pairwise` | `test/editorLspViewAssurance.test.ts`, `test/formatOnSaveWait.test.ts` |
| `KNOB-02` | `PASS` | `pairwise` | `test/editorLspViewAssurance.test.ts`, `test/formatterIndent.test.ts` |
| `KNOB-03` | `PASS` | `pairwise` | `test/editorLspAssurance.test.ts`, `test/editorLspViewAssurance.test.ts`, `test/format.test.ts` |
| `KNOB-04` | `PASS` | `pairwise` | `test/editorLspViewAssurance.test.ts`, `test/r2bFormatAndParsers.test.ts` |
| `KNOB-05` | `PASS` | `unit` | `test/editorLspAssurance.test.ts`, `test/pass4LowsProcesses.test.ts` |
| `KNOB-06` | `PASS` | `pairwise, live-ui` | `test/editorLspViewAssurance.test.ts`, `test/r2cEditorTabsState.test.ts` |
| `KNOB-07` | `PASS` | `pairwise` | `test/editorLspAssurance.test.ts`, `test/editorLspViewAssurance.test.ts`, `test/editorKeymap.test.ts` |
| `KNOB-08` | `PASS` | `pairwise, live-ui` | `test/editorLspAssurance.test.ts`, `test/editorLspViewAssurance.test.ts`, `test/statusBar.test.ts` |
| `KNOB-09` | `PASS` | `pairwise, live-ui` | `test/editorLspAssurance.test.ts`, `test/editorLspViewAssurance.test.ts`, `test/statusBar.test.ts` |
| `KNOB-10` | `PASS` | `unit` | `test/editorLspViewAssurance.test.ts` (`regions.ts` hash, cycling & RO guard) |
| `KNOB-11` | `PASS` | `pairwise` | `test/editorLspAssurance.test.ts`, `test/format.test.ts`, `test/r2bFormatAndParsers.test.ts` |
| `KNOB-12` | `PASS` | `unit` | `test/editorLspViewAssurance.test.ts`, `test/lspNotAnswering.test.ts`, `test/formatOnSaveWait.test.ts` |
| `CTR-01` | `PASS` | `contract, property` | `test/editorLspAssurance.test.ts`, `test/pass4LowsProcesses.test.ts` |
| `CTR-02` | `PASS` | `contract` | `test/editorLspAssurance.test.ts`, `test/pass4LowsProcesses.test.ts` |
| `CTR-03` | `PASS` | `contract` | `test/editorLspAssurance.test.ts`, `test/pass4LowsProcesses.test.ts` |
| `CTR-04` | `PASS` | `contract` | `test/editorLspAssurance.test.ts`, `test/pass3LowsBackendProcesses.test.ts` |
| `CTR-05` | `PASS` | `contract` | `test/editorLspViewAssurance.test.ts`, `test/lexicalTokens.test.ts`, `test/r2aLspAndMonaco.test.ts` |
| `CTR-06` | `PASS` | `contract` | `test/editorLspAssurance.test.ts`, `test/format.test.ts`, `test/sqlDataSource.test.ts` |
| `CTR-07` | `PASS` | `contract, property` | `test/editorLspViewAssurance.test.ts`, `test/edits.test.ts`, `test/r2aLspAndMonaco.test.ts` |
| `CTR-08` | `PASS` | `contract` | `test/editorLspAssurance.test.ts`, `test/formatKeepsCode.test.ts`, `test/r2bFormatAndParsers.test.ts` |
| `CTR-09` | `PASS` | `contract` | `test/editorLspAssurance.test.ts`, `test/encoding.test.ts`, `test/r1aBackendSecurity.test.ts` |
| `CTR-10` | `PASS` | `contract` | `test/editorLspAssurance.test.ts`, `test/unsaved.test.ts` |
| `CTR-11` | `PASS` | `contract` | `test/editorLspAssurance.test.ts`, `test/close.test.ts`, `test/pass4LowsViewCore.test.ts` |
| `CTR-12` | `PASS` | `contract` | `test/editorLspAssurance.test.ts`, `test/editorLspViewAssurance.test.ts` |
| `CTR-13` | `PASS` | `contract` | `test/editorLspAssurance.test.ts`, `test/pass4MainLowsEditors.test.ts` |
| `CTR-14` | `PASS` | `contract` | `test/editorLspAssurance.test.ts` (public repo boundary audit) |
| `STATE-01` | `PASS` | `state-machine` | `test/editorLspAssurance.test.ts`, `test/editorLspViewAssurance.test.ts`, `test/r2aLspAndMonaco.test.ts` |
| `STATE-02` | `PASS` | `state-machine` | `test/editorLspViewAssurance.test.ts`, `test/lspNotAnswering.test.ts`, `test/formatOnSaveWait.test.ts` |
| `STATE-03` | `PASS` | `state-machine` | `test/editorLspViewAssurance.test.ts`, `test/formatOnSaveWait.test.ts`, `test/r2aLspAndMonaco.test.ts` |
| `STATE-04` | `PASS` | `state-machine` | `test/editorLspViewAssurance.test.ts`, `test/sqlDataSource.test.ts`, `test/r2aLspAndMonaco.test.ts` |
| `STATE-05` | `PASS` | `state-machine` | `test/editorLspViewAssurance.test.ts` (`sslIndent.ts` drift & opt-out races) |
| `STATE-06` | `PASS` | `state-machine` | `test/editorLspAssurance.test.ts`, `test/pass4LowsViewCore.test.ts` |
| `STATE-07` | `PASS` | `state-machine` | `test/editorLspAssurance.test.ts`, `test/pass4LowsViewCore.test.ts` |
| `STATE-08` | `PASS` | `state-machine` | `test/editorLspViewAssurance.test.ts`, `test/pass4MainLowsEditors.test.ts` |
| `STATE-09` | `PASS` | `state-machine` | `test/editorLspViewAssurance.test.ts`, `test/r2cEditorTabsState.test.ts`, `test/sessionTabs.test.ts` |
| `STATE-10` | `PASS` | `state-machine` | `test/editorLspViewAssurance.test.ts`, `test/r2cEditorTabsState.test.ts` |
| `STATE-11` | `PASS` | `state-machine` | `test/editorLspViewAssurance.test.ts`, `test/r2cEditorTabsState.test.ts`, `test/pass4LowsViewCore.test.ts` |
| `STATE-12` | `PASS` | `state-machine` | `test/editorLspAssurance.test.ts`, `test/pass4LowsViewCore.test.ts` |
| `ERR-01` | `PASS` | `unit` | `test/editorLspAssurance.test.ts`, `test/r2aLspAndMonaco.test.ts` |
| `ERR-02` | `PASS` | `unit, property` | `test/editorLspAssurance.test.ts`, `test/pass4LowsProcesses.test.ts` |
| `ERR-03` | `PASS` | `unit` | `test/editorLspViewAssurance.test.ts`, `test/r2aLspAndMonaco.test.ts` |
| `ERR-04` | `PASS` | `unit` | `test/editorLspViewAssurance.test.ts`, `test/r2aLspAndMonaco.test.ts` |
| `ERR-05` | `PASS` | `unit` | `test/editorLspAssurance.test.ts`, `test/format.test.ts`, `test/formatKeepsCode.test.ts` |
| `ERR-06` | `PASS` | `unit` | `test/editorLspAssurance.test.ts`, `test/r2bFormatAndParsers.test.ts`, `test/jsonc.test.ts` |
| `ERR-07` | `PASS` | `unit` | `test/editorLspViewAssurance.test.ts`, `test/format.test.ts` |
| `ERR-08` | `PASS` | `unit` | `test/editorLspViewAssurance.test.ts`, `test/commentToggle.test.ts` |
| `ERR-09` | `PASS` | `unit` | `test/editorLspAssurance.test.ts`, `test/encoding.test.ts`, `test/r1aBackendSecurity.test.ts` |
| `ERR-10` | `PASS` | `unit` | `test/editorLspAssurance.test.ts`, `test/encoding.test.ts`, `test/savesAtOnce.test.ts` |
| `ERR-11` | `PASS` | `unit, state-machine` | `test/editorLspAssurance.test.ts`, `test/close.test.ts`, `test/pass4LowsViewCore.test.ts` |
| `ERR-12` | `PASS` | `unit` | `test/editorLspAssurance.test.ts`, `test/unsaved.test.ts` |
| `ERR-13` | `PASS` | `unit` | `test/editorLspViewAssurance.test.ts`, `test/pass4LowsViewCore.test.ts` |
| `ERR-14` | `PASS` | `unit` | `test/editorLspViewAssurance.test.ts`, `test/r2aLspAndMonaco.test.ts` |

---

## 7. Open Questions & Ambiguities

- None. All Phase 1 product-intent questions (`Q1`–`Q7`), inferred behaviors (`I1`–`I5`), and unambiguous defects (`B1`–`B13`) were confirmed by the user on `2026-12-02` and incorporated into Sections 1–4 above (including confirming `keepIndentedCodeSpaces` as intended truth alongside ADR 0045).
