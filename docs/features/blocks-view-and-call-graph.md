# Feature: Blocks View & Call Graph

- **Status:** `Active`
- **Area:** `src/view/blocks/{BlocksView,model,blocksBridge}.*`, `src/view/graph/{GraphView,model,canvas,unfold,load,picture,Finder,Minimap,graphBridge,graphExtra}.*`, `src/view/panels/{Palette,registry}.*`, `src/view/editor/EditorGroup.tsx`, `src/view/lsp/session.ts`, `src/view/{App,commands,style}.*`
- **Last Verified:** `2026-12-14`
- **Related Docs:** [ARCHITECTURE.md](../ARCHITECTURE.md), [LSP-REQUESTS.md](../LSP-REQUESTS.md), [UI-DESIGN.md](../UI-DESIGN.md), [ADR 0002](../adr/0002-text-is-the-source-of-truth.md), [ADR 0003](../adr/0003-the-language-server-owns-ssl.md), [ADR 0007](../adr/0007-design-is-held-to-a-standard-that-serves-starlims-work.md), [ADR 0008](../adr/0008-a-table-in-documentation-has-at-most-four-columns.md), [ADR 0009](../adr/0009-nothing-is-lost-or-destroyed-without-a-say.md), [ADR 0010](../adr/0010-everything-works-from-the-keyboard.md), [ADR 0011](../adr/0011-a-picture-is-of-what-can-be-followed.md), [ADR 0027](../adr/0027-folio-bento-shell-and-oklch-themes.md), [ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md), [ADR 0034](../adr/0034-in-a-text-editor-sublime-texts-editing-keys-come-first.md), [ADR 0050](../adr/0050-a-filter-is-out-of-sight-until-it-is-asked-for.md), [ADR 0054](../adr/0054-formatting-and-indentation-are-opt-in.md), [ADR 0056](../adr/0056-multi-root-workspaces.md), [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md), [Multi-Root Workspaces](multi-root-workspaces.md), [Settings, Themes & Customizations](settings-themes-and-customizations.md), [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md)

---

## 1. Purpose & Scope

**Problem solved:** STARLIMS developers need visual, high-signal projections of SSL scripts and whole-workspace call relationships that stay strictly faithful to source text (ADR 0002) and delegate every SSL language fact to `starlims-lsp` (ADR 0003). **Blocks View** turns an open SSL script into a procedure-and-region card workbench where developers scan structure, inspect params/calls/docs, drag-reorder cards, edit statements or conditions inline, and insert templates/snippets via range edits and range formatting sharing Monaco's single undo stack (ADRs 0009, 0010). **Call Graph** projects workspace-wide procedures, `:INCLUDE`s, data sources, class relations, and unresolved targets onto an interactive Excalidraw/Miro-style ELK canvas (plus an accessible List view) that pre-folds large workspaces before layout (ADR 0011), supports ticket overlays and blast-radius Impact Analysis, and exports clean SVG pictures. **Palette** adapts contextually to insert SSL templates/snippets into Blocks (or Text) and drive Call Graph filters, folds, and ticket focus.

**Non-goals (explicitly out of scope):**
- Parsing, tokenizing, linting, or formatting SSL locally inside SSL Studio; every syntax tree, symbol, call edge, and format comes from `starlims-lsp` (ADR 0003).
- Owning Planning Mode flowchart shapes in `Palette.tsx` or `src/view/plan/*` (Wave 3 #5).
- Owning Markdown templates in `Palette.tsx` or CodeMirror Live Preview internals (cross-linked to `markdown-live-preview-and-inspector`).
- Owning Monaco editor text editing, LSP process lifecycle, save/encoding, or whole-document formatting internals (cross-linked to [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md)).
- Owning multi-root workspace collection management, `.ssl-workspace` persistence, or Folder settings UI (cross-linked to [Multi-Root Workspaces](multi-root-workspaces.md)).
- Owning global shell chrome, `CenterTabStrip`, `StatusBar`, or global shortcut routing (cross-linked to [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md)).

---

## 2. Current Behavior

Observable, testable requirements backed by ADRs `0002`, `0003`, `0007`–`0011`, `0027`, `0032`, `0034`, `0050`, `0054`, `0056`, `0125`, [LSP-REQUESTS.md](../LSP-REQUESTS.md), [UI-DESIGN.md](../UI-DESIGN.md), existing tests, and confirmed user decisions (`Q1`–`Q6`, `I1`–`I6`).

| ID | Behavior | Trigger | Expected outcome |
| --- | --- | --- | --- |
| `REQ-01` | Blocks projection | Open SSL in Blocks | Projects `ssl/syntaxTree` (+ symbols) with zero SSL parsing. |
| `REQ-02` | Line cover & raw | Build Blocks tree | Covers every line `1..N` (`coveredLines`); unparsed gaps stay editable `raw` verbatim. |
| `REQ-03` | Workbench cards | Render SSL tree | Groups banner, class head, entry (`main`), color regions & procedure cards w/ metadata. |
| `REQ-04` | Code frames & fold | Open / toggle card | Expands dedented code frames; auto-folds `>300` lines; `Collapse all` makes each card one line. |
| `REQ-05` | Inline & cond edit | Activate block/hdr | Edits text/`raw` (`keepDepth`, auto-grow) & `:IF`/`:WHILE`/`:FOR`/`:CLASS` cond; 1 undo. |
| `REQ-06` | Move, wrap, delete | Key/tool actions | Cards step over a region's edge (`Alt+Up/Down`), Move to region…, wrap, delete w/ question; 1 undo. |
| `REQ-07` | Card & drop insert | Drag card/snippet | Relocates cards w/ unified seam (per-folder `formatOnSave`); drops snippets w/ indent. |
| `REQ-08` | Blocks keys/filter | Keyboard / `Ctrl+F` | `Ctrl+Z/Y`, ADR 0050 filter, several chosen procedures, `Left`/`Right` through three card sizes. |
| `REQ-09` | Nav & cursor sync | Cursor / jump clk | Syncs w/ active cursor (incl. split view); saves/restores scroll & Back/Forward trail. |
| `REQ-10` | Blocks RO guard | Edit in RO folder | Blocks all Blocks edits, cond edits, moves, wraps, deletes, format & drops w/ RO notice. |
| `REQ-11` | Graph view & load | Open Call Graph | Persistent hidden mount; loads `ssl/callGraph` + sizes (L2/L4). |
| `REQ-12` | Scope & focus | Mode/depth/focus | Filters `all`/`cross`/`around` (`depth` `1..6`, dir), `unresolved` & `openGraphFocusedOn`. |
| `REQ-13` | Fold, gather, ELK | Pre-layout build | Folds scripts/dirs pre-layout (`<folder>/<rel>`), gathers `>=3`, blocks `>=6`, dual ELK. |
| `REQ-14` | Unfold safety gate | Open / unfold big | `openingFolds` refuses huge kept folds; `unfoldAsk`/`layoutGate` gate `>250` nodes safely. |
| `REQ-15` | Pan/zoom/minimap | Wheel/drag/click | Wheel/pinch zoom (no sideways), drag-pan, Fit/100%, `Minimap`, `FAR_UNDER` & `secondClick`. |
| `REQ-16` | Light/Finder/menu | Hover/`Ctrl+F`/ctx | Lights callers/callees + live bar; ADR 0050 `Finder`; Legend/Keys popovers & context menu. |
| `REQ-17` | Accessible List | Toggle `List` mode | Renders keyboard-navigable `callList`/`aroundFocus` hierarchy w/ badges & jump actions. |
| `REQ-18` | Ticket & Impact | Overlay / Impact | Ticket overlay/+1-hop, Impact BFS/QuickPick (no active target), schema scan & MD export. |
| `REQ-19` | SVG picture export | `Save picture…` | Refuses RO Primary before prompt; strips `.g-far`/hit, embeds escaped bg & writes SVG. |
| `REQ-20` | Palette context | Switch view/tab | Available in Graph, SSL, Markdown & Plan; swaps dynamically between SSL & Graph controls. |
| `REQ-21` | SSL Palette insert | Click/Enter/drag | Lists `TEMPLATES` & kept snippets w/ resizable preview; inserts via `blocksBridge`/Monaco. |
| `REQ-22` | Graph Palette ctrl | Click Graph item | Drives scope, Fold/Unfold all, Gather, Unresolved, Fit, Ticket overlay & Focus via bridge. |

**Behavioral details:**
- For `REQ-01` and `REQ-02`, `BlocksView.tsx` requests `ssl/syntaxTree` (v1, `L1` in [LSP-REQUESTS.md](../LSP-REQUESTS.md)) plus `documentSymbols` for parameter labels. `coveredLines()` verifies exact, non-overlapping 1-based line coverage; unparsed statements become `raw` blocks that are never rewritten or range-formatted (`cutOut` + `formatStaysWithin`, ADR 0002).
- For `REQ-03` and `REQ-04`, top-level nodes organize into `FileBannerCard` (contiguous leading comments starting at line 1 with Designer/DS/freeform fields and ticket pills), `ClassCard` (`groupClassHead` over `CLASS`/`INHERIT`/`DECLARE`), `EntryCard` (top-level `main`, `includes`-only, `comments`-only, plus interleaved `main (continued)`), color-coded `region` lanes (`regionColor`), and `ProcedureCard` (`procedureGroups` binding every comment that stands on the procedure without an empty line between, but not the file's header (`settleHeader`, ADR 0125), param chips with `:PARAMETERS`/`:DEFAULT` defaults, outgoing/incoming call QuickPick via `ssl/callGraph`, and plan/doc/diagnostic badges). Procedure/entry cards embed collapsible dedented line-numbered `CodeNode` frames; `openingFolds` folds banners and folds procedures/comments once on files exceeding `300` lines (`OUTLINE_OVER_LINES`). `Collapse all` makes each card one line and leaves the `region` lanes open; a card has three sizes: its one line, what there is to say of it, and that with its code; regions fold individually, and `Expand code` unfolds regions and opens all code frames.
- For `REQ-05`, `REQ-06`, and `REQ-07`, inline statement/raw edits, condition edits, steps (`stepCards`, `Alt+Up/Down` on Win/Linux, `Option+Up/Down` on macOS: past the next card, or over the edge of an open region, and never above the file's header or the head of a class), `moveToRegion`, `wrap`, `remove`, and snippet drops mutate minimal Monaco ranges and range-format non-raw lines in a single undo step (ADRs 0002, 0010). Inline text boxes auto-grow up to `EDIT_BOX_SHARE = 0.6` of viewport height (`editBoxHeight`) and preserve base indentation (`keepDepth`). `beginEdit` anchors the document version and `workspaceResetEpoch()` so peer-sync (`fileChanged`) or split-pane edits that refresh `treeVersionId` while an inline editor is open never silently overwrite newly-synced lines. Card drag-and-drop relocation (`CARD_DRAG_MIME`) uses `chooseCardPlacement` / `resolveRelocateTarget` / `canRelocateSpan` / `relocateCard` across regions and top-level cards, gating post-move range formatting on per-folder `resolveLiveSettingsForPath(props.path).formatOnSave` (ADR 0054). Palette and snippet drops call `indentForDrop` and `dropLine` (never splitting a procedure from its `docBlock`).
- For `REQ-08`, `REQ-09`, and `REQ-10`, `BlocksView` delegates `Ctrl+Z`/`Ctrl+Shift+Z`/`Ctrl+Y` (`Cmd+Z` on macOS) to Monaco's undo stack (blocked on read-only paths), opens the hidden workbench filter on `Ctrl+F`/`Cmd+F` (ADR 0050), formats shortcut tooltips dynamically for the active platform (`blocksShortcutLabels`), guards all keyboard handlers against IME composition (`isComposing` / `keyCode === 229`), resolves `selectedKey()` to the nearest visible enclosing card when the cursor lies inside a closed procedure frame, collapsed region, or procedure `docBlock`, navigates `visible()` nodes with `ArrowUp`/`ArrowDown`/`Home`/`End`, chooses several procedures with `Shift+Up/Down`, `Shift` or `Ctrl` and a click, and `Ctrl+A` (`Escape` ends it), which stay the same ones after a step, a format and an undo, toggles procedure code frames on `Enter`/`Space`/`F2`, opens inline editing on nested statements/`raw`/header conditions via `beginEdit`, deletes with `Delete`, drops kept stale edits with `Escape` from anywhere in the view, and clears open inline editing on tab switch or workspace full reset. Every write path (`beginEdit`, `commitEdit`, `commitCondition`, `formatLines`, `move`, `wrap`, `remove`, `addNewRegion`, card/snippet drop, Palette insert) enforces `isPathReadOnly(props.path)` fail-closed (ADR 0056), and every async dialog/command/QuickPick flow guards `workspaceResetEpoch()` and disposal. `leaveBlocksForNav` saves `scrollTopByPath` and pushes Back/Forward anchors when jumping to Source, local procedures, or cross-file call targets (displaying cross-folder paths with `relativeInWorkspace`).
- For `REQ-11` through `REQ-14`, `App.tsx` keeps `GraphView` persistently mounted once opened (`display: none` when editors are active, tab strip visible per ADR 0027; bottom panel defaults hidden in Graph mode), resetting `graphMounted` on `workspaceKey()` change and full resets. `loadGraph` uses `ssl/callGraph` (L2/L4: `DoProc`, `ExecFunction`, `RunDS`, `Include`, `CreateUdObject`, `Method`, `Inherit`, plus unresolved targets merged into one `(unresolved)` box) and `backend.sizes()`, filtering `.ssl-studio/` scratch files. In multi-root workspaces (ADR 0056), Call Graph labels and groups scripts via `relativeInWorkspace(path)` (`<folder>/<rel>`), matches tickets/governing docs across custom secondary folder display names, prioritizes exact canonical matches in `openGraphFocusedOn`, keys saved folds on `workspaceKey()`, and automatically refreshes and re-runs `openingFolds` when workspace folders are added/removed or on same-Primary `workspaceResetEpoch()` full resets. When workspace SSL/DS scripts (`.ssl`, `.srvscr`, `.ds`, `.ssl.txt`, `.srvscr.txt`, `.ds.txt`, excluding `.ssl-studio/`) change locally on save or via WebSocket peer `fileChanged`, Call Graph preserves layout stability (manual Refresh) and shows a quiet 27-theme WCAG AA `"Scripts changed — Refresh"` toolbar pill (`"Refresh"` on narrow viewports) that clears upon a clean `refresh()` completion, full workspace reset, or workspace close (`C3-BG-Q1` Option A). Pre-layout transforms (ADR 0011) apply scope filtering, ticket subgraph narrowing, `withoutUnresolved`, script/folder folding, folder-edge gathering (`GATHER_FROM = 3`), block-layout edges (`BLOCK_FROM = 6`), non-overlapping parallel edge count badge staggering (`placeEdgeBadge`), and dual-direction ELK (`RIGHT` vs `DOWN` up to `BOTH_WAYS_UP_TO = 250`, picking `fitShare > 1.1x`). Every ELK layout passes through `layoutGate` (`ASK_ABOVE = 250`, deferring prompts via `heldUnseen` when hidden and reverting via `goBack` on Cancel).
- For `REQ-15` through `REQ-19`, the Excalidraw/Miro-style canvas (ADR 0032) supports cursor-anchored `wheelZoom` (ignoring sideways scroll), drag-pan, `Minimap` (`outOfSight`, `clearOf`), `FAR_UNDER = 0.6` semantic labels (`clearLabels`, click zooms in via `comeIn`), `nodeClicks` (`PAN_PX = 3`, `secondClick` survives single-click relayout), hover/keyboard call-lighting (`lit`, `beside`, live `said` bar), ADR 0050 `Finder` (`Ctrl+F`/`Cmd+F`, combobox/listbox, top 8 matches, IME-guarded), `Legend`/`Keys` (`?`, with close button & dynamic Finder shortcut row) popovers with Escape/close focus restoration (including List-mode empty Finder), `Shift+F10`/right-click node context menu, accessible `Graph | List` toggle (`callList`/`aroundFocus`), ticket highlight/+1-hop subgraph, Impact / Blast-Radius drawer (`computeImpactAnalysis`, `hops` `1..6`, async schema scan up to `24` files when `hasSchemaTables`, folder-aware test script discovery & open, newline/backtick-sanitized ADR 0008 `formatImpactMarkdown` Copy & RO-safe Append to ticket, plus a top-center searchable `quickPick()` over tickets, scripts, and procedures whenever Impact is invoked with no active ticket or focused node), and `Save picture…` SVG export (`pictureOf`, `savePicture`, which refuses immediately with the read-only folder notice before prompting when Primary is read-only and guards `workspaceResetEpoch()` across all async prompts/writes). All prototype-sensitive dictionaries (`parseParamDefaults`, `IMPACT_KIND_LABEL`, `DOC_GROUP_LABEL`, `KIND_WORDS`, `onKey` actions) use null-prototype / `Object.hasOwn` lookups.
- For `REQ-20` through `REQ-22`, `Palette.tsx` dynamically renders SSL `TEMPLATES` + `knowledge/snippets` (routing clicks/Enter via `blocksBridge` to the active `BlocksView` or visible Monaco editor, with resizable preview `palette.preview.h`) or Call Graph controls + ticket overlay + `Focus a script` list (via `graphBridge`) whenever `centerView === "graph"`.

---

## 3. Contracts, Settings & Knobs

Feature-owned knobs (`KNOB-*`) and contracts (`CTR-*`). Global Settings UI, theme generation, shell chrome, and multi-root workspace management live in sibling specs linked below.

| ID | Knob / Contract | Values / Default | Rules & bounds |
| --- | --- | --- | --- |
| `KNOB-01` | Center & tab mode | `editors`/`text` | `centerView` (`editors`/`graph`); per-tab SSL view `text`/`blocks` (tabs stay visible). |
| `KNOB-02` | `graph.view` | `"graph"` (def) | `"graph"` or `"list"` (localStorage); toggles canvas vs accessible List hierarchy. |
| `KNOB-03` | Graph filter | `all`, `depth:1` | `mode` (`all`/`cross`/`around`), `depth` UI `1..6` (clamped `0..20`), `dir` `both`/in/out. |
| `KNOB-04` | `graph.folds:<ws>` | Opening auto-fold | Per-`workspaceKey()` `{scripts, folders}` JSON saved only after ELK succeeds. |
| `KNOB-05` | `graph.unresolved` | `true` (def) | Boolean (localStorage); shows or hides `(unresolved)` targets and edges pre-layout. |
| `KNOB-06` | `graph.gather` | `true` (def) | Boolean (localStorage); merges `>=GATHER_FROM` (`3`) calls to open folder into 1 edge. |
| `KNOB-07` | Ticket overlay | `null`, `false` | Active `ticketHighlightKey` & `ticketSubgraphOnly` (+1-hop filter). |
| `KNOB-08` | Impact hops | `4` (def), `1..6` | Blast-radius BFS depth (`1..6`); async schema scan capped at `24` files. |
| `KNOB-09` | Blocks filter/fold | `""`, auto-fold | ADR 0050 hidden filter; `Collapse all` makes cards one line; `Expand code` opens all. |
| `KNOB-10` | `palette.preview.h` | `190px` (def) | Resizable Palette preview dock height clamped `80..440px` in localStorage. |
| `KNOB-11` | Blocks thresholds | Module constants | `OUTLINE_OVER_LINES=300`, `EDIT_BOX_SHARE=0.6`, `READ_WITHIN_MS=2000`. |
| `KNOB-12` | Graph thresholds | Module constants | `FOLD_ABOVE=40`, `FOLD_DIRS=24`, `ASK_ABOVE=250`, `BLOCK=6`, `FAR=0.6`, `MAX_PROCS=3000`. |
| `CTR-01` | Zero SSL parsing | ADR 0003 | `src/view/blocks/*` & `src/view/graph/*` never parse, tokenize, or format SSL locally. |
| `CTR-02` | Cover & 1 undo | ADR 0002, 0010 | `coveredLines` covers `1..N` w/o gaps/overlap; edit + range format = 1 Monaco undo step. |
| `CTR-03` | Raw & format guard | ADR 0002 | `cutOut` skips `raw` spans; `formatStaysWithin` drops out-of-run edits; `raw` stays exact. |
| `CTR-04` | DocBlock binding | Card integrity | `cardOf`, `stepCards`, `dropLine`, `wrap`, `remove` keep a procedure and its comments together. |
| `CTR-05` | Drag & bridge safe | Source contracts | Cross-file `CARD_DRAG_MIME` ignored; bridges unregister; Blocks never imports `commands`. |
| `CTR-06` | Read-only guard | ADR 0056 | Every Blocks/Palette/Impact write & `savePicture` checks RO fail-closed before mutation. |
| `CTR-07` | Multi-root paths | ADR 0056 | Graph paths use `relativeInWorkspace`; folds/mount/Blocks caches key by `workspaceKey`. |
| `CTR-08` | Scratch & L4 edges | `loadGraph` | Filters `.ssl-studio/` scratch scripts; preserves L4 class edges distinct from calls. |
| `CTR-09` | SVG export hygiene | `pictureOf` | Strips `.g-far`/`.g-edge-hit` interactive layers & XML-escapes embedded CSS/bg values. |
| `CTR-10` | Impact MD tables | ADR 0008 | `formatImpactMarkdown` emits valid Markdown w/ `<=4`-col ADR 0008 tables. |
| `CTR-11` | 27-theme AA & UI | ADR 0007, 0032 | `>=4.5:1` text / `>=3:1` edge contrast across 27 themes (incl. Split Warm), Codicons. |
| `CTR-12` | Public repo guard | `AGENTS.md` | Zero work STARLIMS code, deployment hosts, staff names, transcripts, or secrets in repo. |

**Cross-cutting contracts (linked, not duplicated):**
- LSP process lifecycle, `ssl/syntaxTree` / `ssl/callGraph` capability flags, and Monaco model ownership: [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md)
- Multi-root workspace roots, `workspaceKey()`, `relativeInWorkspace()`, per-folder `effectiveSettingsForPath()`, and fail-closed read-only folders: [Multi-Root Workspaces](multi-root-workspaces.md)
- 27-theme OKLCH generation, Split Warm editor re-scoping, and panel/layout settings: [Settings, Themes & Customizations](settings-themes-and-customizations.md)
- `CenterTabStrip`, panel docking (`panels/registry.ts`), dialog/QuickPick FIFO queue, and shell shortcut routing: [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md)
- Custom LSP request schemas (`L1`–`L5`, `L10`): [docs/LSP-REQUESTS.md](../LSP-REQUESTS.md)

---

## 4. States & Failure Modes

Lifecycle states (`STATE-*`) and error/recovery modes (`ERR-*`).

| ID | State / Trigger | Expected | Recovery |
| --- | --- | --- | --- |
| `STATE-01` | LSP offline/silent | Blocks notice | Shows non-editable status while LSP stopped/starting/silent; reloads on `running`/reply. |
| `STATE-02` | Stale tree drift | Edit guarded | Version mismatch (`!isTreeFresh`) blocks edits & keeps open inline box until fresh/`Esc`. |
| `STATE-03` | Blocks session mem | Per-`workspaceKey` | Clears folds/code-open/scroll caches on workspace switch; restores scroll on tab return. |
| `STATE-04` | Graph hidden mount | `display:none` | Preserves pan/zoom/folds/focus/impact across tab jumps; defers gate prompt (`heldUnseen`). |
| `STATE-05` | WS/folder change | Abort & refresh | Aborts `loadGraph`, resets on `workspaceKey` change, refreshes & re-gates on folder edit. |
| `STATE-06` | `layoutGate` flow | Gate `>250` nodes | Confirm raises `agreedNodes` & runs ELK; Cancel `goBack` keeps prior picture w/o re-ELK. |
| `STATE-07` | Indexing | Tally note | Says the graph is incomplete while `indexing: true`; Refresh loads it again. |
| `STATE-08` | Empty & cycles | Safe render/BFS | Renders empty state on 0 scripts/calls/matches; visited sets prevent cycle infinite loops. |
| `STATE-09` | Async & edit races | Seq / single-edit | Blocks second inline editor while one stays open; async format/read/ELK/save drop stale. |
| `ERR-01` | `syntaxTree` error | Banner + Retry | Shows Blocks error banner w/ Retry; `RegionBoundary` isolates render errors to one pane. |
| `ERR-02` | `callGraph` error | Banner + Retry | Shows Graph load error w/ Retry; ignores aborted fetches from workspace switch or LSP stop. |
| `ERR-03` | ELK layout error | Status notice | Displays `Layout failed: ...` progress message and clears it on the next successful layout. |
| `ERR-04` | Bad region name | Re-prompt safely | `regionNameRefusal` rejects blank/whitespace-only, `;` & `\r`/`\n` names before mutating. |
| `ERR-05` | Empty condition | Refuse & notify | `commitCondition` refuses empty trimmed condition with text-edit hint; file stays untouched. |
| `ERR-06` | Drift during modal | Abort wrap/delete | Re-checks `beforeVer`, `within(card)` & RO after `ask`/`choose`; notifies if drifted. |
| `ERR-07` | Bad/binary snippet | Safe skip/notify | `dropSnippetFile` catches read errors w/ notice and skips binary files without mutating. |
| `ERR-08` | SVG write/exists | Clear error | `savePicture` guards WS switch & surfaces collision/IO error without overwriting blindly. |
| `ERR-09` | Read-only write | Refuse & notify | Blocks edits/inserts/ticket-append & RO Primary `savePicture` w/ named unlock notice. |

---

## 5. Design Deltas

Append-only log of changes from the initial design.

| Date | Change | Replaced | Why |
| --- | --- | --- | --- |
| `2026-12-05` | Initial brownfield | — | Drafted from ADRs `0002`–`0056`, `LSP-REQUESTS.md`, `UI-DESIGN.md`, code & tests. |
| `2026-12-05` | Confirmed Q1-Q6 | Draft & B1-B7 | Locked per-folder drag fmt, MR Graph, region fold, proc keys, Impact QuickPick, RO SVG. |
| `2026-12-05` | QA Pass 1 ratchet | 6 QA defects | Split Warm SVG bg, Class/Entry key trap, stale focus Impact, RO/WS async guards, defaults. |
| `2026-12-05` | QA Pass 2 ratchet | 2 QA + P3 | Omit region/proc closers & filtered entries, keep CodeNode :IF expanded, wrap Impact hdr. |
| `2026-12-04` | QA Pass 3 ratchet | R1 & R2 | Impact header 130px wrap floor at 720px narrow drawer & synced Collapse all spec prose. |
| `2026-12-06` | Cycle 2 ratchet | D1-D13,P2,P3 | Reset, portaled Finder+scroll/RO, pill AA, Edit->Find, reactive caps, SVG/RO/races, Solid2. |
| `2026-12-14` | Cycle 3 ratchet | C3-BG-01..12,Q1 | Epoch guards, reset, edit conflict, proto, MR names, IME, Mac keys, MD, focus, stale pill. |
| `2026-12-16` | ADR 0060 | Fallback views | Blocks and Call Graph are built only from the pinned server's own tree and graph. |
| `2026-12-23` | Back to the graph | Another procedure | Back shows the procedure the graph was left from. |
| `2026-12-25` | Long scripts | Walked by each row | A block's place is worked out once: 6,000 lines held the window for minutes. |
| `2026-12-25` | Graph at the start | Calls missing | It waits until the server has read the project, and says so. |
| `2026-12-25` | Keyboard in graph | Nowhere at first | The script it opens on has the keyboard, and has it again on coming back. |
| `2026-12-25` | Tables of a script | Name of document | The table itself is named, where one document describes many. |
| `2026-12-26` | Nobody calls it | Not to be asked | “Scripts nobody calls” shows them in the picture and as a list (ADR 0099). |
| `2026-12-26` | Tests of a project | The set folder | Without settings, a folder called `Tests` holds tests too, also within the code. |
| `2026-12-27` | Count in the graph | Cut when narrow | It leaves free what the overview takes, and no more. |
| `2026-12-27` | Only the card moves | The one it passed | A move by key or by drag formats the card that was moved, where changed lines are formatted on save. |
| `2026-12-27` | Undo keeps the card | Its neighbour | Undo and redo choose the card the step was made on, by the text's own number for that state. |
| `2026-12-27` | Keyboard comes back | On nothing | A card's button goes with the redraw: the cards take the keyboard, and `Ctrl+Z` works at once. |
| `2026-12-27` | Next card is chosen | The region's heading | After a delete the card that comes up is chosen, or the one before it at the end. |
| `2026-12-27` | A box is asked | A save without it | A save, a close and the agent take the text still typed in a line's or a condition's box. |
| `2026-12-27` | One step to undo | Two after a click | A click on another card no longer parts an edit from its format. |
| `2026-12-27` | `Down` in the filter | Nothing happened | `Down` or `Enter` goes to the first card that fits. A box has a name for a screen reader. |

---
| `2026-12-27` | Hidden call graph | Worked at each save | Out of sight it goes through no script; what changed is looked at when it is shown again. |
| `2026-12-27` | Line being typed in | Lost with the file | The file changes on disk or by the agent: the line goes in first, as an unsaved change. |
| `2026-12-27` | Words with no place | Gone with the box | A notice says so, with the words and “Copy it”. |
| `2026-12-27` | Undo in Blocks | To an earlier card | Undoing an edit chooses the card it was made on, not one that was moved before. |
| `2026-12-27` | Open box | Shut by a change | A file that changes on the disk is read once the box somebody types in is left (`REQ-05`). |
| `2026-12-28` | New procedure | In another's middle | It stands behind the whole procedure or main code, an empty line apart (`REQ-07`). |
| `2026-12-28` | Folded region | Any place opened it | It opens when a new procedure goes into it, and stays folded otherwise (`REQ-07`). |
| `2026-12-28` | End of a file | Line end was lost | What is added, moved or deleted there leaves the end as it was (`REQ-07`). |
| `2026-12-28` | Keys after an undo | Went by old lines | They wait until the blocks are read again, and then go in their order (`REQ-08`). |
| `2026-12-28` | Deletion question | Line numbers only | It has the first words of what is deleted (`REQ-06`). |
| `2026-12-28` | Impact report | File names alone | Each file has its path in the project; the heading is `Impact of <procedure>` (`CTR-10`). |
| `2026-12-28` | Impact, long path | Its end only | A path too long for the table keeps its first folder and as much of its end as fits (`CTR-10`). |
| `2026-12-28` | Steps into regions | Went past them | `Alt+Up/Down` goes over a region's edge as one step; past a folded one (ADR 0125, `REQ-06`). |
| `2026-12-28` | Move to region… | By the mouse only | In the card's menu and the palette: a region of the script, none, or a new one (`REQ-06`). |
| `2026-12-28` | Several cards | One at a time | `Shift`, `Ctrl`, `Ctrl+A` choose procedures; a move, a wrap and Delete take them all (`REQ-08`). |
| `2026-12-28` | Collapse all | Cards stayed high | Each card is one line; `Right` opens it and then its code, `Left` goes back (`REQ-04`). |
| `2026-12-28` | Comments on a card | The upper one stayed | All that stand on a procedure go with it, but not the header of the file (`REQ-06`). |
| `2026-12-28` | Two of one name | Choice went astray | The same procedures stay chosen after a step, a format, an undo and a move (`REQ-08`). |
| `2026-12-28` | First line of a file | Took a comment | A card keeps its comments there too, and stays under the header of the file (`REQ-06`). |
| `2026-12-28` | Head of a class | Was stepped past | No procedure and no region goes above `:CLASS`, by key or by mouse (`REQ-06`). |
| `2026-12-28` | Arrow of a card | Took the keyboard | After a click on it the keys go on in the cards, as after one on the card (`REQ-08`). |
| `2026-12-28` | New or moved card | Keyboard on a button | The cards have the keyboard, and `Ctrl+Z` takes back what was done (`REQ-08`). |
| `2026-12-28` | Shapes put away | Keyboard on a shape | The button that brings the shapes back has the keyboard (`REQ-20`). |

## 6. Verification & Traceability

Default-FAIL traceability matrix. All 64 IDs verified `PASS` on `2026-12-14` by deterministic suites (including real Solid 2.0.3 mounted view diagnostics and Cycle 3 hardening ratchets) and fresh read-only Pass 3 `qa-evaluator` including Wide/Narrow × 3-theme live Chromium checks.

| ID | Status | Layer | Proof / note |
| --- | --- | --- | --- |
| `REQ-01` | `PASS` | `unit, contract` | `test/blocksGraphAssurance.test.ts`, `test/blocks.test.ts` |
| `REQ-02` | `PASS` | `unit, property` | `test/blocksGraphAssurance.test.ts`, `test/blocks.test.ts`, `test/r3aBlocksAndGraph.test.ts` |
| `REQ-03` | `PASS` | `unit, live-ui` | `test/blocksGraphAssurance.test.ts`, `test/blocksBuilder.test.ts` |
| `REQ-04` | `PASS` | `unit, state-machine` | `test/blocksGraphAssurance.test.ts`, `test/blocksGraphViewAssurance.test.ts` |
| `REQ-05` | `PASS` | `unit, live-ui` | `test/blocksGraphAssurance.test.ts`, `test/pass3LowsBlocksGraphCore.test.ts` |
| `REQ-06` | `PASS` | `unit, state-machine` | `test/blocksGraphAssurance.test.ts`, `test/pass3MediumsBlocksGraphSearch.test.ts` |
| `REQ-07` | `PASS` | `unit, property` | `test/blocksGraphAssurance.test.ts`, `test/blocksGraphViewAssurance.test.ts` |
| `REQ-08` | `PASS` | `unit, live-ui` | `test/blocksGraphAssurance.test.ts`, `test/blocksGraphViewAssurance.test.ts` |
| `REQ-09` | `PASS` | `unit, state-machine` | `test/blocksGraphAssurance.test.ts`, `test/blocksBuilder.test.ts` |
| `REQ-10` | `PASS` | `unit, contract` | `test/blocksGraphAssurance.test.ts`, `test/blocksGraphViewAssurance.test.ts` |
| `REQ-11` | `PASS` | `unit, contract` | `test/blocksGraphAssurance.test.ts`, `test/blocksGraphViewAssurance.test.ts` |
| `REQ-12` | `PASS` | `unit, pairwise` | `test/blocksGraphAssurance.test.ts`, `test/graph.test.ts`, `test/r3aBlocksAndGraph.test.ts` |
| `REQ-13` | `PASS` | `unit, pairwise` | `test/blocksGraphAssurance.test.ts`, `test/blocksGraphViewAssurance.test.ts` |
| `REQ-14` | `PASS` | `state-machine` | `test/blocksGraphAssurance.test.ts`, `test/pass4LowsGraphBlocks.test.ts` |
| `REQ-15` | `PASS` | `unit, live-ui` | `test/blocksGraphAssurance.test.ts`, `test/canvas.test.ts`, `test/pass3LowsBlocksGraphCore.test.ts` |
| `REQ-16` | `PASS` | `unit, live-ui` | `test/blocksGraphAssurance.test.ts`, `test/pass4LowsGraphBlocks.test.ts` |
| `REQ-17` | `PASS` | `unit, live-ui` | `test/blocksGraphAssurance.test.ts`, `test/callList.test.ts` |
| `REQ-18` | `PASS` | `unit, contract` | `test/blocksGraphAssurance.test.ts`, `test/blocksGraphViewAssurance.test.ts` |
| `REQ-19` | `PASS` | `unit, contract` | `test/blocksGraphViewAssurance.test.ts`, `test/r3aBlocksAndGraph.test.ts` |
| `REQ-20` | `PASS` | `unit` | `test/blocksGraphViewAssurance.test.ts`, `test/r8bPanelsAndMenus.test.ts` |
| `REQ-21` | `PASS` | `unit, live-ui` | `test/blocksGraphViewAssurance.test.ts`, `test/r8bPanelsAndMenus.test.ts` |
| `REQ-22` | `PASS` | `unit, live-ui` | `test/blocksGraphViewAssurance.test.ts` |
| `KNOB-01` | `PASS` | `pairwise, live-ui` | `test/blocksGraphViewAssurance.test.ts`, `test/r8bPanelsAndMenus.test.ts` |
| `KNOB-02` | `PASS` | `pairwise, live-ui` | `test/blocksGraphAssurance.test.ts`, `test/callList.test.ts` |
| `KNOB-03` | `PASS` | `pairwise` | `test/blocksGraphAssurance.test.ts`, `test/graph.test.ts` |
| `KNOB-04` | `PASS` | `state-machine` | `test/blocksGraphViewAssurance.test.ts`, `test/pass3MediumsBlocksGraphSearch.test.ts` |
| `KNOB-05` | `PASS` | `pairwise` | `test/blocksGraphAssurance.test.ts`, `test/graph.test.ts` |
| `KNOB-06` | `PASS` | `pairwise` | `test/blocksGraphAssurance.test.ts`, `test/graph.test.ts` |
| `KNOB-07` | `PASS` | `pairwise` | `test/blocksGraphAssurance.test.ts`, `test/planAndGraphBridges.test.ts` |
| `KNOB-08` | `PASS` | `pairwise` | `test/blocksGraphAssurance.test.ts`, `test/planAndGraphBridges.test.ts` |
| `KNOB-09` | `PASS` | `pairwise, live-ui` | `test/blocksGraphAssurance.test.ts`, `test/blocksGraphViewAssurance.test.ts` |
| `KNOB-10` | `PASS` | `unit` | `test/blocksGraphViewAssurance.test.ts`, `test/r8bPanelsAndMenus.test.ts` |
| `KNOB-11` | `PASS` | `unit` | `test/blocksGraphAssurance.test.ts`, `test/pass4MainLowsBlocks.test.ts` |
| `KNOB-12` | `PASS` | `unit` | `test/blocksGraphAssurance.test.ts`, `test/pass3MediumsBlocksGraphSearch.test.ts` |
| `CTR-01` | `PASS` | `contract` | `test/blocksGraphAssurance.test.ts`, `test/blocksGraphViewAssurance.test.ts` |
| `CTR-02` | `PASS` | `contract, property` | `test/blocksGraphAssurance.test.ts`, `test/blocks.test.ts` |
| `CTR-03` | `PASS` | `contract, property` | `test/blocksGraphAssurance.test.ts`, `test/pass4Regressions.test.ts` |
| `CTR-04` | `PASS` | `contract` | `test/blocksGraphAssurance.test.ts`, `test/pass3MediumsBlocksGraphSearch.test.ts` |
| `CTR-05` | `PASS` | `contract` | `test/blocksGraphViewAssurance.test.ts`, `test/editorBlocksReference.test.ts` |
| `CTR-06` | `PASS` | `contract` | `test/blocksGraphViewAssurance.test.ts`, `test/multiRootUi.test.ts` |
| `CTR-07` | `PASS` | `contract` | `test/blocksGraphAssurance.test.ts`, `test/blocksGraphViewAssurance.test.ts` |
| `CTR-08` | `PASS` | `contract` | `test/blocksGraphAssurance.test.ts`, `test/graph.test.ts` |
| `CTR-09` | `PASS` | `contract` | `test/blocksGraphViewAssurance.test.ts`, `test/r3aBlocksAndGraph.test.ts` |
| `CTR-10` | `PASS` | `contract` | `test/blocksGraphAssurance.test.ts`, `test/planAndGraphBridges.test.ts` |
| `CTR-11` | `PASS` | `contract, live-ui` | `test/blocksGraphViewAssurance.test.ts`, `test/r9cCssLayoutA11y.test.ts` |
| `CTR-12` | `PASS` | `contract` | `test/blocksGraphViewAssurance.test.ts` |
| `STATE-01` | `PASS` | `state-machine` | `test/blocksGraphAssurance.test.ts`, `test/pass3MediumsBlocksGraphSearch.test.ts` |
| `STATE-02` | `PASS` | `state-machine` | `test/blocksGraphAssurance.test.ts`, `test/pass3MediumsBlocksGraphSearch.test.ts` |
| `STATE-03` | `PASS` | `state-machine` | `test/blocksGraphAssurance.test.ts`, `test/blocksGraphViewAssurance.test.ts` |
| `STATE-04` | `PASS` | `state-machine` | `test/blocksGraphViewAssurance.test.ts`, `test/pass4LowsGraphBlocks.test.ts` |
| `STATE-05` | `PASS` | `state-machine` | `test/blocksGraphViewAssurance.test.ts`, `test/r3aBlocksAndGraph.test.ts` |
| `STATE-06` | `PASS` | `state-machine` | `test/blocksGraphAssurance.test.ts`, `test/pass4LowsGraphBlocks.test.ts` |
| `STATE-07` | `PASS` | `state-machine` | `test/blocksGraphAssurance.test.ts`, `test/graph.test.ts` |
| `STATE-08` | `PASS` | `unit, property` | `test/blocksGraphAssurance.test.ts`, `test/planAndGraphBridges.test.ts` |
| `STATE-09` | `PASS` | `state-machine` | `test/blocksGraphAssurance.test.ts`, `test/blocksGraphViewAssurance.test.ts` |
| `ERR-01` | `PASS` | `unit` | `test/blocksGraphAssurance.test.ts`, `test/blocksGraphViewAssurance.test.ts` |
| `ERR-02` | `PASS` | `unit` | `test/blocksGraphAssurance.test.ts`, `test/blocksGraphViewAssurance.test.ts` |
| `ERR-03` | `PASS` | `unit` | `test/blocksGraphViewAssurance.test.ts`, `test/pass3LowsBlocksGraphCore.test.ts` |
| `ERR-04` | `PASS` | `unit` | `test/blocksGraphAssurance.test.ts`, `test/blocksGraphViewAssurance.test.ts` |
| `ERR-05` | `PASS` | `unit` | `test/blocksGraphAssurance.test.ts`, `test/blocksGraphViewAssurance.test.ts` |
| `ERR-06` | `PASS` | `unit, state-machine` | `test/blocksGraphViewAssurance.test.ts` |
| `ERR-07` | `PASS` | `unit` | `test/blocksGraphViewAssurance.test.ts` |
| `ERR-08` | `PASS` | `unit` | `test/blocksGraphViewAssurance.test.ts` |
| `ERR-09` | `PASS` | `unit` | `test/blocksGraphViewAssurance.test.ts` |

---

## 7. Open Questions & Ambiguities

- None. All Cycle 1 (`Q1`–`Q6`, `I1`–`I6`, `B1`–`B7`) and Cycle 3 (`C3-BG-Q1` Option A: quiet `"Scripts changed — Refresh"` Call Graph stale pill on workspace SSL/DS saves and peer `fileChanged` while keeping Refresh manual) decisions were confirmed by the user and incorporated into Sections 1–4 above.
