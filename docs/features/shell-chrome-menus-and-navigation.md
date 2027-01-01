# Shell Chrome, Menus & Navigation

**Status:** `Active`
**Area:** `src/shared/{menuBar,contextMenu,statusBar,quickPrefix,navHistory,tabOrder,middleClickGuard,viewModes,paths}.ts`, `src/view/{App,Splitter,shellEffects,MenuBar,Menu,QuickPick,StatusBar,Start,Welcome,modal,dialogs,dialogQueue,contextMenu,keys,layout,navigation,quickRank,recentTabs,commands,state,main,icons,Icon,RegionBoundary,FilterBox,style.css}.*`, `src/view/panels/{registry,outlineState,SectionSplitter,RowMenu}.*`, `src/view/editor/{CenterTabStrip,EditorGroup}.tsx`, `src/bun/{window,index,web,backend,settings}.ts`
**Last Verified:** `2026-12-08`
**Related Docs:**
[ADR 0007](../adr/0007-design-is-held-to-a-standard-that-serves-starlims-work.md),
[ADR 0008](../adr/0008-a-table-in-documentation-has-at-most-four-columns.md),
[ADR 0009](../adr/0009-nothing-is-lost-or-destroyed-without-a-say.md),
[ADR 0010](../adr/0010-everything-works-from-the-keyboard.md),
[ADR 0020](../adr/0020-the-shell-does-what-vs-code-does-and-stays-its-own.md),
[ADR 0023](../adr/0023-the-windows-graphics-and-menus-are-its-own.md),
[ADR 0027](../adr/0027-folio-bento-shell-and-oklch-themes.md),
[ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md),
[ADR 0034](../adr/0034-in-a-text-editor-sublime-texts-editing-keys-come-first.md),
[ADR 0039](../adr/0039-the-code-editors-keys-can-be-changed-in-settings.md),
[ADR 0042](../adr/0042-closing-keeps-unsaved-work-and-asks-nothing.md),
[ADR 0044](../adr/0044-one-command-palette.md),
[ADR 0047](../adr/0047-symbol-search-matches-initials-where-the-list-is-whole.md),
[ADR 0048](../adr/0048-indentation-and-line-ends-are-set-as-in-vs-code.md),
[ADR 0049](../adr/0049-the-status-bar-starts-with-the-services.md),
[ADR 0050](../adr/0050-a-filter-is-out-of-sight-until-it-is-asked-for.md),
[UI-DESIGN.md](../UI-DESIGN.md),
[ARCHITECTURE.md](../ARCHITECTURE.md),
[Multi-Root Workspaces](multi-root-workspaces.md),
[Debugger & Data Source Runner](debugger-and-datasource-runner.md),
[Settings, Themes & Customizations](settings-themes-and-customizations.md)

---

## 1. Purpose & Scope

### Problem Solved
Provides the Folio Bento IDE shell framing SSL Studio across the Electrobun
desktop window and the loopback browser host: top bar, activity rail,
resizable/dockable side and bottom panels, tab strip, cascading in-window
menus, floating context menus, unified QuickPick / Command Palette, FIFO
modal and picker dialogs, view-aware status bar, Back/Forward and MRU
navigation, global shortcut routing, start/welcome surfaces, toast notices,
and crash recovery.

### Out of Scope / Non-Goals
- **No SSL parsing or formatting:** All SSL syntax, symbol, diagnostic, and
  formatting facts come from `starlims-lsp` ([ADR 0003](../adr/0003-the-language-server-owns-ssl.md)).
- **Settings, Themes, Fonts & Keymap editor UI:** Owned by
  [Settings, Themes & Customizations](settings-themes-and-customizations.md);
  this spec covers only how the shell consumes those settings (`menuBar`,
  `uiScale`, `keys`, theme tokens).
- **Multi-root folder membership, read-only rules & `.ssl-workspace`:**
  Owned by [Multi-Root Workspaces](multi-root-workspaces.md); this spec covers
  how shell chrome reflects them (recent items, badges, layout fallback).
- **Debugger / Data Source Runner execution:** Owned by
  [Debugger & Data Source Runner](debugger-and-datasource-runner.md); this spec
  covers only the `Run` menu slot, StatusBar debug pill placement, and active
  debug shortcut routing.
- **Monaco / CodeMirror internal editing & LSP features:** Owned by the Code
  Editor / Markdown subsystems; this spec covers only tab-strip hosting,
  merged palette actions, and the Sublime-over-shell shortcut boundary.

---

## 2. Current Behavior

| ID | Capability | Source | Behavior summary |
| --- | --- | --- | --- |
| `REQ-01` | Bento shell & title | ADR 0027, 0032 | Renders top bar, rail, side/bottom panes, center card, status bar, view-aware title. |
| `REQ-02` | SplitView sashes | ADR 0020, 0032 | Pointer & keyboard drag resize panes; 50% snap hides; double-click resets sizes. |
| `REQ-03` | Panel docking | ADR 0020, 0032 | 11 panels dock left/right; icons stay put, dimmed without content; code opens alone (0064, 0067). |
| `REQ-04` | Narrow hosting | ADR 0032 | When `!canFitBothPanels`, right panels host in left slot; `reset`/move match `MenuBar`. |
| `REQ-05` | Unified Top Bar | ADR 0020, 0032 | Home toggle, 7 menus, Back/Forward arrows, Command Center + ticket, layout controls. |
| `REQ-06` | In-window MenuBar | ADR 0020, 0023 | 7 menus, `Alt`/`F10` nav, `Open Recent`, text-box edits; `menuBar:false` hides bar. |
| `REQ-07` | Floating RowMenu | ADR 0023, 0032 | Anchored `Menu` & `RowMenu` clamp/flip in viewport, support submenus & kept-focus box. |
| `REQ-08` | Unified QuickPick | ADR 0044, 0047 | Single palette routes prefixes, switches mode in place, `Home`/`End`, RO lock; a typed name first. |
| `REQ-09` | Modals & Queue | ADR 0009, 0092 | One queue for `ask`, `choose`, the quick picks, the file browser and `browsePath`. |
| `REQ-10` | Lean StatusBar | ADR 0048, 0049 | Services on left; quiet right side on `settings`/`customizations`/`graph`/`welcome`. |
| `REQ-11` | Nav trail & mouse | ADR 0020, 0032 | 50-stop Back/Forward (`FAR=10`) across editors & center views (`Alt+Left/Right`, M4/5). |
| `REQ-12` | Tabs & MRU walk | ADR 0020, 0032 | `CenterTabStrip` tabs, pins, preview reuse, `Ctrl+Tab` MRU, reopen; `Ctrl+W` closes what is in front. |
| `REQ-13` | Shortcut routing | ADR 0010, 0034 | Routes IME/modal/chord/Markdown/Debug/Terminal/Editor/Shell keys; hints name only keys that work. |
| `REQ-14` | Start & Welcome | ADR 0032, 0102 | `Start` hides RO Primary writes; `Welcome` guards multi-root `Open now`; no strip over the editors. |
| `REQ-15` | Quiet filter bar | ADR 0050 | `FilterBox` stays hidden behind funnel until invoked; `Down` jumps to rows below. |
| `REQ-16` | Toasts & recovery | Confirmed | Toasts as VS Code has them, kept behind a bell; `RegionBoundary` isolates panes. |
| `REQ-17` | Desktop hot-exit | ADR 0042 | The window opens as it was left, else `fitWindow`; `mayClose` flushes unsaved work silently. |
| `REQ-18` | Browser web host | Confirmed | Loopback HTTP/WS server injects meta token/CSP, confines static files, muxes LSP. |

### Behavioral Details

- **Bento shell, SplitView, title & panel docking (`REQ-01`..`REQ-04`):** `App.tsx`
  hosts 11 side panels (`explorer`, `docs`, `objects`, `palette`, `reference`,
  `search`, `git`, `debug`, `history`, `agent`, `health`) plus bottom views
  (`problems`, `output`, `terminal`, `debug`). `formatWindowTitle` updates
  `document.title` to `<ViewName> — <workspace> — SSL Studio` on `Call Graph`,
  `Projects`, `Settings`, and `Agent Customizations` (and `<ViewName> — SSL Studio`
  when opened without a workspace). `layout.ts` enforces VS Code SplitView
  minimums (`ACTIVITY = 44`, `CENTER_MIN = 220`, `LEFT_MIN = 170`,
  `RIGHT_MIN = 170`, `BOTTOM_MIN = 80`, `EDITOR_MIN_HEIGHT = 80`,
  `SNAP_RATIO = 0.5`), superseding `UI-DESIGN.md`'s earlier constants.
  `SectionSplitter` handles inner vertical splits (`16px` / `64px` Shift).
  Whenever `!canFitBothPanels(width, chrome)` (`<612px` at `uiScale=1` with
  narrow `splitter=4`, `<604px` with default chrome), `narrowPanels` activates:
  right-docked panels host in the left sidebar (`narrowHosted` +
  `narrow-dock-bar`, restoring via `narrowOpenedLeft` on widen), `resetLayout()`
  clears `narrowHosted`, and `moveActiveSidePanel` matches `MenuBar.tsx`
  narrow-hosted and `crowdedOut` guards. Inside `.bottom`, `.bottom-bar` pairs a
  scrollable `.bottom-tabs` (`flex: 1 1 0; min-width: 72px; overflow-x: auto`)
  with a non-sticky `.bottom-tab-acts`, wrapping onto two compact rows at
  `<=520px` for `Output`, `<=360px` for `Terminal`, and `<=300px` for all tabs,
  shortening `Debug Console` to `Debug` at `<=300px` (keeping
  `aria-label="Debug Console"`), and wrapping `.bottom-tabs` at `<=260px` so
  neither tabs nor maximize/close buttons ever collapse or clip. Per-mode
  `bottomByMode` (`useBottomByMode`) tracks
  `workspaceKey() || state.workspace?.root` uniformly across single-root and
  multi-root `.ssl-workspace` sessions, resets on `onWorkspaceFullReset` (along
  with `outlineMemory`, `planPaletteMemory`, `EditorGroup` tab drag globals, and
  mid-drag `Splitter` cancellation via `onDragCancel` clearing transient
  `snapHide`/`snapMaximize` previews without invoking `onDragEnd`), and defaults
  bottom hidden on `welcome`, `graph`, `settings`, `customizations`, `doc`,
  `plan`, `table`, and `review`. With the terminal in the panel a file that is
  opened (code, `doc`, `plan`, `table`) leaves it as the user had it (ADR 0137).
- **Top Bar, MenuBar & Floating Menus (`REQ-05`..`REQ-07`):** `MenuBar.tsx`
  renders the Home/Projects toggle, 7 canonical menus (`File`, `Edit`,
  `Selection`, `View`, `Go`, `Run`, `Help`), Back/Forward arrows, Command
  Center search pill + active ticket pin, and right-side LayoutControls +
  right-panel switcher. Top-anchored root MenuBar dropdowns scroll vertically
  via CSS `max-height: calc(100vh - var(--menubar-height) - var(--status-height))`
  and clamp horizontally via `clampMenuBarLeftOffset`. Async `Open Recent`
  refreshes update only the reactive depth-1 submenu signal (`recentSubEntries`)
  without tearing down depth-0 trigger elements, and both open `MenuBar`
  dropdowns and floating `<Menu>` popups close immediately on
  `onWorkspaceFullReset` while discarding stale async loads (`C3-5`). On
  read-only files or nested read-only subfolders (`I-01`, `C3-7`), all mutating
  `Edit` / `Selection` editor actions (`MUTATING_EDITOR_ACTIONS`), file-level
  mutators including `rename-file` / `trash-file` (`MUTATING_MENU_COMMANDS`),
  working-docs commands targeting read-only `docs/` / `design/` / `.ssl-studio`,
  and `EditorGroup` `governingMenu` creation items render disabled with a
  read-only reason while read-only-safe actions stay enabled; all-read-only
  workspaces also disable `WORKSPACE_MUTATING_MENU_COMMANDS` (`new-file`,
  `new-folder`, `rename-file`, `trash-file`). When `menuBar` is `false`
  (`scope: "any"`), `<MenuBar />` unmounts completely, `toggleMenuBar()`
  flushes unmount before restoring focus off `.menubar`/`document.body`, `F10`
  / `Focus the menu bar` notifies `MENU_HIDDEN`, `Alt+<letter>` is inactive,
  and `View: Toggle Menu Bar` restores the bar. Hover intent timers (`95ms` open /
  `55ms` or `45ms` switch / `160ms` close) and `createPointerTracker` prevent
  synthetic hover jumps. Global capture-phase keydown yields `Alt+C/W/R/P` to
  Search, Monaco `.find-widget`, and Terminal `.term-find-bar` (`C3-8`), and
  stands down while any `RowMenu`, `MenuBar` dropdown, or `<Menu>` popup is
  open (`C3-9`). `App.tsx` suppresses native webview context menus globally,
  routing editable text boxes to a kept-focus `RowMenu` that closes cleanly
  across workspace switches (including same-Primary multi-root).
- **Unified QuickPick (`REQ-08`):** `QuickPick.tsx` and `quickPrefix.ts` route
  bare file queries (capped at `200` displayed / `20_000` walked) with facets
  (`tag:`, `status:`, `type:`), `file#heading`, and `file:line:col`; `>`
  commands (merging Monaco/CM6 actions per ADR 0044); `@` file outline; `#`
  workspace symbols (`120ms` debounce, ADR 0047 loose initials fallback); `:`
  line:col; and `?` help. Pressing any palette shortcut (`Ctrl+P`,
  `Ctrl+Shift+P`, `F1`, `Ctrl+G`, `Ctrl+Shift+O`, `Ctrl+T`, `Ctrl+Shift+R`)
  while `QuickPick` is topmost switches mode in place without closing the modal.
  Unmodified `Home`/`End` (`isPlainListJumpKey`) jump to first/last item when
  the query is empty while `Shift+Home`/`Shift+End` select input text (including
  the leading prefix), and all file-backed items (`files`, `file#heading`,
  `#tag`, workspace headings, docs, code symbols, ticket files) show the
  `readOnly` lock badge when applicable. Workspace open, close, remote resets,
  and in-place folder removals clear `state.quickPick` / invalidate `#` symbol
  results by signature & `workspaceResetEpoch()` (filtering by
  `isInsideWorkspace`), guard `files()` rejections against stale epochs, and
  abort `pick()` `setTimeout` and unindexed `file#heading` follow-ups across
  resets (`C3-3`). `pendingEnter` picks on async settle and `setTimeout(..., 0)`
  prevents CM6 stray newlines.
- **Modals, Dialogs & StatusBar (`REQ-09`, `REQ-10`):** `DialogQueue`
  serializes `ask`, `choose`, `quickPick`, `quickPickMany`, and
  `browseWorkspaceFile` FIFO, cancelling both active and queued
  `FileBrowserModal` overlays (`cancelOverlaysByKind("file", null)`) on
  `onWorkspaceFullReset`, tracking both `req.root` (including subfolders) and
  the active root pill via `isInside`, and keying search `allFiles` by
  workspace/tree/folders/epoch (`C3-4`). `shouldUseQuickPick` routes `>3`
  buttons, `>=2` with details, or any button `>34` chars to top-center
  `ChooseQuickPick`, keeping `<=3`-button `danger` prompts as compact centered
  modals. When a modal or menu closes with no connected prior target on a
  non-editor virtual view or empty `Start` screen (`I-02`), `focusCenterSurface`
  focuses the active view's primary control or falls back to the active center
  tab (`[role="tab"][tabindex="0"]`), never dropping focus to `document.body`.
  `StatusBar.tsx` renders services left-to-right (LSP, Agent, Git, Problems,
  Debug pill), guards read-only folder unlock `.then()` callbacks (alongside
  `EditorGroup.tsx`) with `workspaceResetEpoch()`, and suppresses file cursor,
  encoding, indent, EOL, language picker, size alerts, and `Read-only` pill on
  quiet non-editor surfaces (`welcome`, `graph`, `settings`, `customizations`,
  `none`).
- **Navigation, Tabs, Start/Welcome & Chrome Services (`REQ-11`..`REQ-18`):**
  `navHistory.ts` retains `50` stops (`TRAIL_LENGTH = 50`) with a `10`-line
  same-file distance threshold (`FAR = 10`, coalescing deltas `<= 9`);
  `navigation.ts` restores `editors`, `graph`, `welcome`, `settings`, and
  `customizations` without stamping hidden files, keeps an open right panel
  open when stepping to a stop with empty `rightId`, tracks `workspaceKey()`
  plus `onWorkspaceFullReset()` (pruning stops on removed multi-root folders),
  and guards `goAlong()` with `workspaceResetEpoch()` + `trailEpoch` so stale
  async steps never resurrect old trails across same-Primary resets (`C3-2`).
  Async `closeTab`, `closeOtherTabs`, `closeTabsToRight`, `closeAllTabs`,
  `reopenClosedTab`, `tryCloseTabs`, `openRecentCommand`
  (formatting multi-root recent file hints relative to their folder), and
  workspace commands guard `workspaceResetEpoch()` (`C3-11`). `sameRecentPath`
  normalizes Windows drive, mixed-separator, trailing-slash, and UNC paths
  cross-OS (`C3-6`), and `dirName` / `isInside` / `CenterTabStrip`
  `reviewedTargetPathFor` preserve UNC and leading-backslash paths (`C3-12`).
  Per confirmed `C3-Q1` (Option A) and `C3-13`, `displayKeyForPlatform` renders
  cross-platform `"ctrl+..."` shell and Markdown shortcuts as `Cmd+...` on macOS
  (keeping `MAC_PHYSICAL_CTRL_KEYS` such as `Ctrl+-`, `Ctrl+Tab`, `Ctrl+PageUp`,
  ``Ctrl+` ``, `Ctrl+G` and `Ctrl+Shift+G` (ADR 0133) as `Ctrl+...` and leaving pure `displayKey` unchanged), and every
  chrome shortcut hint (`App`, `StatusBar`, `CenterTabStrip`, `EditorGroup`,
  `FilterBox`, `contextMenu`) reflects live user keymap overrides and platform.
  `CenterTabStrip` and `EditorGroup` provide roving tabindex (`0` on focused
  tab, `-1` on others) with `ArrowLeft`/`ArrowRight`/`Home`/`End`/`Enter`/
  `Space` and scroll `.tab.active` into view on strip resize. `Start.tsx` hides
  Primary-write and nested-RO subfolder creation buttons (`setup-project`,
  `new-ticket`, `new-plan`, `new-doc`) when Primary is read-only. Nothing stands
  over the editors ([ADR 0102](../adr/0102-what-a-folder-lacks-is-offered-where-it-is-looked-for.md)).
  `Welcome.tsx` checks `(folders?.length ?? 1) <= 1` so
  untitled multi-root workspaces never mislabel Primary as `"Open now"`.
  `recallLocalLayout` sanitizes field types when reading local layout fallback
  from `localStorage`.
  Desktop `index.ts` cascades windows `(windowCount % 6) * 26px` from
  `fitWindow()` (`1400x900`).
- **`REQ-16` Notifications** ([ADR 0075](../adr/0075-notifications-are-vs-codes.md)):
  `Notices.tsx` draws toasts at the lower right corner above the status bar, the
  newest on top and three at most. A toast leaves after `10000ms`, not while the
  pointer is on the toasts or the window is not in front; an error with an
  action and a notice of something still so stay. `Esc` hides them, the X clears one.
  One that says the same as an older one with other numbers takes its place (`sayingOf`),
  unless it is an error, has an action or is still so. What was done and shows by
  itself has no toast: `mention()` keeps it in Output and has it read aloud
  ([ADR 0103](../adr/0103-what-the-window-shows-by-itself-is-not-said.md)). The bell
  at the end of the status bar (and `Show notifications`) opens all that were not
  cleared, 50 at most, and has a dot for one that left the screen unseen. A root
  crash offers `Save all`.

---

## 3. Contracts, Settings & Knobs

### 3.1 Settings, Shortcuts & Knobs

| ID | Knob | Default | Effect & scope |
| --- | --- | --- | --- |
| `KNOB-01` | `layout.{l,r,b}` | `t, f, t` | Shows/hides left, right, bottom panes; kept on this computer for each project (ADR 0083). |
| `KNOB-02` | `layout.*Width/H` | `260,360,200` | Preferred pane sizes (px); clamped to `170 / 170 / 80` SplitView minimums. |
| `KNOB-03` | `layout.dock` | `{}` | Per-panel `"left" \| "right"` dock override; falls back to `PANELS[i].home`. |
| `KNOB-04` | `bottomMax/ByMode` | `false` / map | Session bottom maximize & per-mode memory (hidden on `settings`/`customizations`). |
| `KNOB-05` | `menuBar` | `true` | `true` shows top bar; `false` unmounts bar & `F10` warns `MENU_HIDDEN` (scope `any`). |
| `KNOB-06` | `outline/palette` | `"on"` | `outline.active:<root>` (code: only if asked) & `plan.palette.active:<root>` (`"on"\|"off"`). |
| `KNOB-07` | `view.*.mode` | mode defaults | LocalStorage `view.markdown.mode`, `view.plan.mode`, `view.table.text` (`viewModes`). |
| `KNOB-08` | QuickPick prefix | none (files) | Leading `>`, `@`, `#`, `:`, `?`, facets, `#heading`, plus in-place shortcut switch. |
| `KNOB-09` | `keys` / platform | `DEFAULT_KEYS` | User-only keymap; macOS `Cmd` labels (`C3-Q1` Opt A), physical `Ctrl` chords, `Cmd+-` guard. |
| `KNOB-10` | Recent caps | `15` / `25` | `recent.json` holds 15 deduped workspaces (`sameRecentPath`); 25 files; 6+6 in menu. |
| `KNOB-11` | `uiScale` | `1` | Chrome scale (`0.8..1.6`); user setting owned by Settings spec (cross-linked). |
| `KNOB-12` | `FilterBox` open | `false` | Funnel-gated panel filter starts closed and clears/hides on `Escape` (ADR 0050). |

### 3.2 Contracts & Boundaries

| ID | Contract | Owner | Invariant |
| --- | --- | --- | --- |
| `CTR-01` | MenuBar catalog | `menuBar.ts` | 7 menus (`F,E,S,V,G,R,H`), `<=17` rows, no menu-only cmds, narrow parity, disabled+why. |
| `CTR-02` | Menu clamp & flip | `contextMenu` | `placeMenu`, `placeSubmenu`, `placeAnchoredMenu`, `clampMenuBarLeftOffset` fit viewport. |
| `CTR-03` | Z-index tiers | `style.css` | Monotonic stack: `1..8` chrome, `60..70` menus, `80` sheets, `82` toasts, `83..85` asks. |
| `CTR-04` | Modal inert/focus | `modal.tsx` | Marks siblings `inert` except `.toasts`/`.row-menu-host`; yields arrows to `RowMenu`. |
| `CTR-05` | DialogQueue/danger | `dialogQueue` | FIFO dialog serialization; `shouldUseQuickPick` thresholds; danger never default. |
| `CTR-06` | Shortcut priority | `keys.ts` | Sublime `EDITING_KEYS_OVER_SHELL` & 5s chord wait beat shell; workspace `keys` stripped. |
| `CTR-07` | Codicon graphics | `icons.ts` | All chrome icons use `ICON` (checked vs `codiconsLibrary.js`); zero raw `\ue...` PUA. |
| `CTR-08` | Keyboard & ARIA | `App/MenuBar` | Roving tabindex (`CenterTabStrip`, menus, rows) & ARIA states; reduced motion honored. |
| `CTR-09` | Theme AA contrast | `style.css` | Chrome tokens meet 27-theme WCAG AA (`>=4.5:1` text, `>=3:1` UI) & Split Warm isolation. |
| `CTR-10` | Tab & paste guard | `tabOrder.ts` | `MiddleClickGuard` (`250ms`) stops X11 paste; pinned tabs always stay left of unpinned. |
| `CTR-11` | Hot-exit close | `index.ts` | `mayClose` holds `will-close` once to flush; 2s hung-view fallback; ADR 0009 on IO fail. |
| `CTR-12` | Web host security | `web.ts` | Loopback `127.0.0.1`, Host/Origin/token/CSP, symlink-safe static, `256 MiB` outbox cap. |

### 3.3 Cross-Cutting Contract Links

| Topic | Owner doc | Link | Boundary note |
| --- | --- | --- | --- |
| Settings & themes | Settings spec | [settings-themes](settings-themes-and-customizations.md) | Owns `menuBar`, `uiScale`, 27 themes, `keys` UI, `USER_ONLY_SETTINGS`. |
| Multi-root & RO | Multi-root spec | [multi-root](multi-root-workspaces.md) | Owns `.ssl-workspace`, folder badges, Primary RO enforcement. |
| Debug & Run menu | Debugger spec | [debugger](debugger-and-datasource-runner.md) | Owns `Run` command implementations, active debug keys, runner pill. |
| Visual standards | UI Design | [UI-DESIGN.md](../UI-DESIGN.md) | Owns Bento visual hierarchy, spacing, density, C1–C13 visual criteria. |
| RPC protocol | Architecture | [ARCHITECTURE.md](../ARCHITECTURE.md) | Owns `Backend` / `Event` channel contracts (`src/shared/protocol.ts`). |

---

## 4. States & Failure Modes

### 4.1 Lifecycle & Operating States

| ID | State | Trigger | Behavior |
| --- | --- | --- | --- |
| `STATE-01` | No-workspace | `workspace=null` | Shows `Welcome`; disables workspace-scoped menus, activity buttons, status actions. |
| `STATE-02` | Workspace Start | 0 tabs in group | Shows `Start` with setup/new/open/recent actions; hides RO Primary write actions. |
| `STATE-03` | Wide 3-pane | `canFitBothPanels` | Renders enabled left & right panes side-by-side (`>=612px` at `uiScale=1`). |
| `STATE-04` | Narrow hosted | `!canFitBothPanels` | Opens right-docked panels in left slot (`<612px` at `uiScale=1`); restores on widen. |
| `STATE-05` | Crowded viewport | `width < needed` | `fitPanels` hides right then left (`{0,0}`); top bar collapses at `1040/900/780/580px`. |
| `STATE-06` | Auto-panel switch | Active doc change | `outlineState` opens/closes `objects` & `palette` without stomping user-selected pane. |
| `STATE-07` | MRU Tab walk | Hold `Ctrl+Tab` | `walkHolds` steps MRU order while modifier held; releasing modifier commits front tab. |
| `STATE-08` | Modal/RowMenu/IME | Overlay or IME | Modal yields nav & submenu arrows to `RowMenu`; IME (`isComposing`/229) & AltGr bypass. |
| `STATE-09` | Async QuickPick | Typing in `#`/`@` | `120ms` debounce; `pendingEnter` picks on settle; stale seq or workspace switch aborts. |

### 4.2 Failure & Recovery Modes

| ID | Failure mode | Trigger | Recovery |
| --- | --- | --- | --- |
| `ERR-01` | Disabled command | Missing prereq | Item stays focusable with `aria-disabled="true"` and `WHY` reason; invoke is safe no-op. |
| `ERR-02` | Clipboard denied | Host/perm error | `FIELD_COMMANDS` & `backend.clipboard` catch rejection and surface notice cleanly. |
| `ERR-03` | Async menu/pick | Loader/LSP reject | `Menu` & `QuickPick` clear loading state, render fallback text, never lock modal/focus. |
| `ERR-04` | Missing nav file | File deleted | `goAlong` skips/prunes dead stops; `reopenClosedTab` notices missing file cleanly. |
| `ERR-05` | Layout not kept | Storage is full | The window works on; the next start has the layout that was kept last. |
| `ERR-06` | Corrupt storage | Bad JSON shape | `recent.json`, `viewModes`, `outlineState`, local layout ignore bad values & use default. |
| `ERR-07` | UI render crash | Uncaught throw | `RegionBoundary` offers `Try again`; root `<Errored>` offers `Save all` & safe reload. |
| `ERR-08` | Non-finite bounds | `NaN`/`Infinity` | `fitWindow` uses `1400x900` default; `fitPanels` clamps invalid dimensions safely to `0`. |
| `ERR-09` | Hot-exit failure | IO fail or hang | IO fail reverts to ADR 0009 prompt; hung view closes after 2s using typed snapshot. |
| `ERR-10` | Host/WS violation | Bad origin/frame | `web.ts` returns `403/401/404`, drops bad WS frames, closes socket over `256 MiB` outbox. |

---

## 5. Design Deltas

| Date | Change | Impact | Rationale |
| --- | --- | --- | --- |
| `2026-12-01` | Initial draft | `REQ-01`..`ERR-10` | Brownfield draft from ADRs 0007–0050, UI-DESIGN, code & tests. |
| `2026-12-02` | Q1–Q7 & B1–B9 | `REQ-01`..`ERR-10` | Confirmed Q1–Q7 intent, fixed B1–B9 defects, added 61-ID assurance suites. |
| `2026-12-02` | Pass 1 ratchets | `REQ-01`..`ERR-06` | Fixed Pass 1 defects #1–#10 (narrow reset, crowding, Shift+Home, RO bar, bottom clip). |
| `2026-12-02` | Pass 2 ratchet | `REQ-01`, `STATE-04` | Wrapped narrow `.bottom-bar` (`<=360px` Output/Terminal, `<=240px` all) to stop 0px tabs. |
| `2026-12-02` | Pass 3 ratchet | `REQ-01`, `STATE-05` | Raised Output `.bottom-bar` wrap to `<=520px` (`P3-1`), eliminating mid-width tab clip. |
| `2026-12-06` | Cycle 2 ratchets | `REQ-01`..`ERR-07` | Ratcheted D-01..D-08, I-01/I-02, P2-1..P2-4 & P3-1 (shellEffects, BODY modal, <=260px tabs). |
| `2026-12-08` | Cycle 3 ratchets | `REQ-01`..`ERR-07` | Ratcheted C3-1..C3-14, C3-P2-1..2 & C3-Q1 Opt A (macOS Cmd, resets, sash cancel, RO, paths). |
| `2026-12-22` | Code opens alone | `REQ-03`, `KNOB-06` | The outline was shown twice and took a third of the window (ADR 0067). |
| `2026-12-22` | Keys and hints | `REQ-12`, `REQ-13` | `Ctrl+Shift+H` replaces in files; no hint for a key the editor owns (ADR 0064). |
| `2026-12-23` | Keyboard to editor | `REQ-12` | After a tab click or a close; `Ctrl+W` leaves a review as `Esc` does (ADR 0064). |
| `2026-12-23` | Error card | `ERR-07` | Built without templates, since a fault in those kept it from showing. |
| `2026-12-23` | Notices stay true | `REQ-09` | One goes when what it says is no longer so, and counts down (ADR 0070). |
| `2026-12-23` | Room for a document | `REQ-03`, `KNOB-06` | No panel opens by itself where a document would keep under 340 px (ADR 0070). |
| `2026-12-23` | The frame is still | `REQ-01` | A long document made the window scroll as a whole when its Links were shown. |
| `2026-12-23` | Reset the layout | `REQ-04` | It was taken for closing the document panel by hand, which then stayed shut. |
| `2026-12-23` | Back to the graph | `REQ-11` | A procedure that was renamed since is passed over; Back used to stay there. |
| `2026-12-23` | Color Theme | `REQ-08` | A command with a list to choose from, as in VS Code (ADR 0070). |
| `2026-12-23` | Keys on Windows | `REQ-06`, `REQ-13` | Alt alone, Alt+Tab and the browser's own keys; Alt+Shift+F, Ctrl+F4 (0071). |
| `2026-12-23` | Keys on Linux | `REQ-13` | The page has the keyboard from the start; it took none until it was clicked (0071). |
| `2026-12-23` | Window as left | `REQ-17`, `REQ-01` | Place, size and full screen kept; title and icon of the window; frame drawn at once (0071). |
| `2026-12-23` | Two keys | `REQ-13` | ``Ctrl+` `` is the terminal in Markdown too; `Ctrl+Alt+I` asks the agent (0071, 0064). |
| `2026-12-24` | Title on a Mac | `REQ-01` | Set without waiting: until macOS was done, no file was read or saved, at times for a minute. |
| `2026-12-25` | Where panels stand | Project's settings | It is one person's and is kept on this computer; the repository no longer has it (ADR 0083). |
| `2026-12-25` | List with a choice | Opened on the top | A QuickPick opens on what is chosen now: `Enter` by mistake changes nothing. |
| `2026-12-25` | Letters in a menu | First letter only | Letters typed soon after one another are one word, in a menu as in a list. |
| `2026-12-25` | Long question | Choose an option | A dialog has its question for a heading, and what is said about it below. |
| `2026-12-25` | Activity bar | `REQ-03` | A right click opens a menu; it moved the panel to the other side at once. |
| `2026-12-25` | Ctrl+A | `REQ-05` | With the keyboard on a button it marks nothing of the window. |
| `2026-12-25` | Same notice again | `REQ-16` | "Cleared 3 cells" takes the place of "Cleared 1 cell"; the bell keeps both. |
| `2026-12-25` | Tab in front | `REQ-12` | It stays in sight when a tab opens beside it or its name grows; it was cut off at the right. |
| `2026-12-26` | Paths by typing | `REQ-09` | A place on the disk is browsed for, in one dialog; a path may still be typed (ADR 0092). |
| `2026-12-26` | Copy Path menu | `REQ-05` | Its entries are in File > File Actions: "Save as…" has its place in the menu. |
| `2026-12-26` | Browse dialog | `REQ-09` | Saving and exporting browse for a place. A path is typed only by choice (ADR 0092). |
| `2026-12-26` | Palette order | `REQ-08` | Words that begin like the typed ones go before letters that lie scattered in a name. |
| `2026-12-26` | Button that goes | Keyboard on nothing | The next key goes to what is beside it (ADR 0098). |
| `2026-12-26` | Paste from a menu | Windows asked first | The app's process reads the clipboard, for the code editor and the terminal too (ADR 0101). |
| `2026-12-26` | A path is typed | Seen after Enter | It is followed folder by folder. Enter takes what is typed, never one like it. |
| `2026-12-26` | “git push” typed | Push Tag first | A command that is typed out with its group comes first. |
| `2026-12-26` | Editor's commands | Key of another | A key that the app has for something else is not shown beside them (ADR 0098). |
| `2026-12-26` | Palette over a list | Typed into it | The keys for all commands and for a file take the place of a list that is open. |
| `2026-12-26` | Dialog from the bar | Keyboard to the bar | It goes back to what the menu bar had it from: a cell, the editor, a panel. |
| `2026-12-26` | Click beside a cell | Letter to a button | A box that such a click closes was left, not lost: the next key goes nowhere. |
| `2026-12-27` | Accent, then Tab | Next cell was lost | On Windows an accent key waits for the next key. What the app handled writes nothing. |
| `2026-12-27` | Accent, then Enter | Lost, and two lines | The accent is written, then Enter is told to the app once. |
| `2026-12-27` | Ctrl+` | An accent key | With Ctrl it is the key in its place: it opens the terminal. |
| `2026-12-27` | Strip over editors | Came back each time | What a folder lacks is offered where it is looked for (ADR 0102). |
| `2026-12-27` | Notices | One for every step | What the window shows by itself is in Output, and is read aloud (ADR 0103). |
| `2026-12-27` | Place in a tab | Began at the top | Cursor, page, Undo and keyboard go along with a rename and a first save (ADR 0104). |
| `2026-12-27` | Lists over text | Put it at its top | Closed with `Escape`, they give the keyboard back and move nothing under them (ADR 0104). |
| `2026-12-27` | Narrow parts | By pixels | Their rules go by the text (`em`), so that a larger one has them sooner. |
| `2026-12-27` | Locked folder | Notice, tab gone | The locks show it, and the open file's tab stays in sight. |
| `2026-12-27` | Text out of sight | Nothing, no word | A command for the open text says that its file is not in front, by key and by name. |
| `2026-12-27` | Narrow bottom tabs | As one phrase | The names stand apart; the other files’ count gives the room for it. |
| `2026-12-27` | First save as `.md` | At the top | The line and column go along to another kind of view. |
| `2026-12-27` | Split, reload | At the top | A script is where it was. |
| `2026-12-27` | Undo after Save as | The other’s text | The first file is as it was saved, with nothing to undo. |
| `2026-12-27` | New file, restart | Cursor at its top | It is where it was in a file that was never saved. |
| `2026-12-27` | Split over a restart | Both at one place | Each half is where it was, and a new file is in both. |
| `2026-12-27` | Notifications list | Stayed open | Closes with Escape from anywhere, and when something in it is pressed. |
| `2026-12-27` | Narrow, on the right | It took the keyboard | A panel that is only shown leaves it where it is. |
| `2026-12-27` | Command list | Our names only | VS Code's names find the commands too, and a name typed out comes first (`REQ-08`). |
| `2026-12-27` | Chart beside commits | Palette in its place | Source control stays in the side panel when a chart comes to the front (`REQ-03`). |
| `2026-12-27` | Changed on disk | Card until closed | The notice goes in time, as others do; the tab and the line over the text say it (`REQ-16`). |
| `2026-12-27` | Place of a notice | Over the Stop button | Notices stand beside the panel at the right, and never lie over it (`REQ-16`). |
| `2026-12-27` | Save, nothing typed | Asked which to keep | Changed on the disk only, the file is read anew and nothing is asked (`REQ-16`). |
| `2026-12-28` | Names of tabs | Silent in Settings | They say "unsaved changes" as long as the dot is there, whatever is in front (`REQ-12`). |
| `2026-12-28` | Two sides, restart | Keyboard elsewhere | The side in use has the keyboard, and what is typed there is what a save writes (`REQ-12`). |
| `2026-12-28` | After a notice | Next letters lost | The keyboard goes back to where it was before the notice or the bell had it (`REQ-16`). |
| `2026-12-28` | Panel below closed | First letter lost | By its cross or by `Ctrl+J`, a keyboard that was in it goes to the editor (`REQ-03`). |
| `2026-12-28` | Button greyed out | Keyboard on nothing | A press too many waits for it; only a real pair, as Older and Newer, hands over (`CTR-08`). |
| `2026-12-28` | Enter held down | Went on elsewhere | It goes on only for the button it was pressed on (`CTR-08`). |
| `2026-12-28` | Clear filter | Keyboard on nothing | The box of the filter has it, or the list where no box is in sight (`REQ-15`). |
| `2026-12-28` | Empty filter box | Took the first click | It goes away after the click that left it, so what was pressed is hit (`REQ-15`). |
| `2026-12-28` | Tab in front | Pushed out of sight | It stays in sight when a lock, a mark or a pin makes one beside it wider (`REQ-12`). |
| `2026-12-28` | Ctrl+Cmd+G on a Mac | Opened Go to line | It selects all occurrences: the window takes no key with both held (`REQ-13`). |
| `2026-12-28` | Table in two halves | Both at one cell | Each half has its own cell after a restart (`REQ-12`). |
| `2026-12-28` | Lines that lead on | Gone when typed | They stay under what fits and take the words along to the next list or box (`REQ-09`, ADR 0126). |
| `2026-12-28` | Ctrl+Cmd on a Mac | Refused, untrue | The code editor's shortcuts take both; for the window's it says why not (`REQ-13`). |
| `2026-12-28` | Editor's Ctrl+Cmd | Not in Settings | These keys are listed, and one is taken from its command only after a question (`REQ-13`). |
| `2026-12-28` | What had it is gone | Keyboard on nothing | One rule brings the keyboard back at once, to where one was (`CTR-08`, ADR 0121). |
| `2026-12-28` | Enter a second time | Pressed another one | For a second it does nothing on what one was led to, but for a row or cell to open (`CTR-08`). |
| `2026-12-28` | Side put away | Always to the editor | It goes to where it was before that side or the panel below had it (`REQ-03`). |
| `2026-12-28` | Question cancelled | Keyboard elsewhere | The row that it was asked from has the keyboard again (`REQ-08`). |
| `2026-12-28` | Call graph closed | Keyboard in a list | The file that is in front again has it, and not where one was before that (`REQ-13`). |
| `2026-12-28` | Path in the browser | Added a whole folder | A second Enter on a folder of the path only stays in the box (`REQ-13`). |
| `2026-12-28` | Empty list, filtered | Keyboard on nothing | After “Clear filter” in the list, too, the box that filters has it (`REQ-15`). |
| `2026-12-28` | One notice cleared | Left the open list | The next one in the list of notifications has the keyboard (`REQ-16`). |
| `2026-12-29` | Keys that come early | Written elsewhere | They wait for the box, the list or the file that they are meant for (ADR 0130). |
| `2027-01-01` | Terminal and files | A document hid it | It stays, and put away it stays away (`REQ-01`, ADR 0137). |

---

## 6. Verification & Traceability

All 61 IDs independently verified `PASS` by fresh-context `qa-evaluator`
across Cycle 1, Cycle 2, and Cycle 3 (deterministic suites, Solid 2.0.3 live
mounts, 27-theme WCAG AA sweep, 3-OS alphabetical CI, and live 4-point + Split
Warm Chromium verification).

| ID | Status | Layer | Proof / note |
| --- | --- | --- | --- |
| `REQ-01` | `PASS` | `live-ui` | `test/shellChromeAssurance.test.ts`, `test/shell.test.ts` |
| `REQ-02` | `PASS` | `unit` | `test/shellChromeAssurance.test.ts`, `test/shell.test.ts` |
| `REQ-03` | `PASS` | `unit` | `test/shellChromeAssurance.test.ts`, `test/shellChromeViewAssurance.test.ts` |
| `REQ-04` | `PASS` | `state-machine` | `test/shellChromeAssurance.test.ts`, `test/shellChromeViewAssurance.test.ts` |
| `REQ-05` | `PASS` | `live-ui` | `test/shellChromeAssurance.test.ts`, `test/menuBar.test.ts` |
| `REQ-06` | `PASS` | `contract` | `test/shellChromeAssurance.test.ts`, `test/menuBar.test.ts` |
| `REQ-07` | `PASS` | `unit` | `test/shellChromeAssurance.test.ts`, `test/shellChromeViewAssurance.test.ts` |
| `REQ-08` | `PASS` | `pairwise` | `test/shellChromeAssurance.test.ts`, `test/shellChromeViewAssurance.test.ts` |
| `REQ-09` | `PASS` | `state-machine` | `test/shellChromeAssurance.test.ts`, `test/dialogQueue.test.ts` |
| `REQ-10` | `PASS` | `pairwise` | `test/shellChromeAssurance.test.ts`, `test/statusBar.test.ts` |
| `REQ-11` | `PASS` | `state-machine` | `test/shellChromeAssurance.test.ts`, `test/shellChromeViewAssurance.test.ts` |
| `REQ-12` | `PASS` | `state-machine` | `test/shellChromeAssurance.test.ts`, `test/shellChromeViewAssurance.test.ts` |
| `REQ-13` | `PASS` | `pairwise` | `test/shellChromeAssurance.test.ts`, `test/shellChromeViewAssurance.test.ts` |
| `REQ-14` | `PASS` | `live-ui` | `test/shellChromeViewAssurance.test.ts`, `test/r9aChromeMenusDialogs.test.ts` |
| `REQ-15` | `PASS` | `unit` | `test/shellChromeViewAssurance.test.ts`, `test/uxPolish.test.ts` |
| `REQ-16` | `PASS` | `unit` | `test/shellChromeViewAssurance.test.ts`, `test/r8cStateKeysQuickPick.test.ts` |
| `REQ-17` | `PASS` | `contract` | `test/shellChromeAssurance.test.ts`, `test/r1bSettingsHistoryHost.test.ts` |
| `REQ-18` | `PASS` | `contract` | `test/shellChromeAssurance.test.ts`, `test/r1aBackendSecurity.test.ts` |
| `KNOB-01` | `PASS` | `pairwise` | `test/shellChromeAssurance.test.ts`, `test/shellChromeViewAssurance.test.ts` |
| `KNOB-02` | `PASS` | `unit` | `test/shellChromeAssurance.test.ts`, `test/shell.test.ts` |
| `KNOB-03` | `PASS` | `unit` | `test/shellChromeAssurance.test.ts`, `test/panels.test.ts` |
| `KNOB-04` | `PASS` | `state-machine` | `test/shellChromeViewAssurance.test.ts`, `test/r8bPanelsAndMenus.test.ts` |
| `KNOB-05` | `PASS` | `live-ui` | `test/shellChromeAssurance.test.ts`, `test/menuBar.test.ts` |
| `KNOB-06` | `PASS` | `state-machine` | `test/shellChromeAssurance.test.ts`, `test/panels.test.ts` |
| `KNOB-07` | `PASS` | `unit` | `test/shellChromeAssurance.test.ts`, `test/uxPolish.test.ts` |
| `KNOB-08` | `PASS` | `pairwise` | `test/shellChromeAssurance.test.ts`, `test/shellChromeViewAssurance.test.ts` |
| `KNOB-09` | `PASS` | `contract` | `test/shellChromeAssurance.test.ts`, `test/shellChromeViewAssurance.test.ts` |
| `KNOB-10` | `PASS` | `unit` | `test/shellChromeAssurance.test.ts`, `test/r1bSettingsHistoryHost.test.ts` |
| `KNOB-11` | `PASS` | `live-ui` | `test/shellChromeAssurance.test.ts`, `test/r9bThemesContrastFonts.test.ts` |
| `KNOB-12` | `PASS` | `unit` | `test/shellChromeViewAssurance.test.ts`, `test/uxPolish.test.ts` |
| `CTR-01` | `PASS` | `contract` | `test/shellChromeAssurance.test.ts`, `test/shellChromeViewAssurance.test.ts` |
| `CTR-02` | `PASS` | `unit` | `test/shellChromeAssurance.test.ts`, `test/contextMenu.test.ts` |
| `CTR-03` | `PASS` | `contract` | `test/shellChromeAssurance.test.ts`, `test/r9cCssLayoutA11y.test.ts` |
| `CTR-04` | `PASS` | `unit` | `test/shellChromeViewAssurance.test.ts`, `test/r9aChromeMenusDialogs.test.ts` |
| `CTR-05` | `PASS` | `state-machine` | `test/shellChromeAssurance.test.ts`, `test/dialogQueue.test.ts` |
| `CTR-06` | `PASS` | `contract` | `test/shellChromeAssurance.test.ts`, `test/keys.test.ts` |
| `CTR-07` | `PASS` | `contract` | `test/shellChromeAssurance.test.ts`, `test/icons.test.ts` |
| `CTR-08` | `PASS` | `contract` | `test/shellChromeAssurance.test.ts`, `test/shellChromeViewAssurance.test.ts` |
| `CTR-09` | `PASS` | `contract` | `test/shellChromeAssurance.test.ts`, `test/r9bThemesContrastFonts.test.ts` |
| `CTR-10` | `PASS` | `unit` | `test/shellChromeAssurance.test.ts`, `test/middleClickGuard.test.ts` |
| `CTR-11` | `PASS` | `contract` | `test/shellChromeAssurance.test.ts`, `test/r1aBackendSecurity.test.ts` |
| `CTR-12` | `PASS` | `contract` | `test/shellChromeAssurance.test.ts`, `test/r1aBackendSecurity.test.ts` |
| `STATE-01` | `PASS` | `live-ui` | `test/shellChromeViewAssurance.test.ts`, `test/menuBar.test.ts` |
| `STATE-02` | `PASS` | `live-ui` | `test/shellChromeViewAssurance.test.ts`, `test/r9aChromeMenusDialogs.test.ts` |
| `STATE-03` | `PASS` | `unit` | `test/shellChromeAssurance.test.ts`, `test/shell.test.ts` |
| `STATE-04` | `PASS` | `state-machine` | `test/shellChromeAssurance.test.ts`, `test/shellChromeViewAssurance.test.ts` |
| `STATE-05` | `PASS` | `unit` | `test/shellChromeAssurance.test.ts`, `test/shell.test.ts` |
| `STATE-06` | `PASS` | `state-machine` | `test/shellChromeAssurance.test.ts`, `test/panels.test.ts` |
| `STATE-07` | `PASS` | `state-machine` | `test/shellChromeAssurance.test.ts`, `test/shellChromeViewAssurance.test.ts` |
| `STATE-08` | `PASS` | `state-machine` | `test/shellChromeViewAssurance.test.ts`, `test/keys.test.ts` |
| `STATE-09` | `PASS` | `state-machine` | `test/shellChromeViewAssurance.test.ts`, `test/r8cStateKeysQuickPick.test.ts` |
| `ERR-01` | `PASS` | `contract` | `test/shellChromeAssurance.test.ts`, `test/menuBar.test.ts` |
| `ERR-02` | `PASS` | `unit` | `test/shellChromeViewAssurance.test.ts`, `test/r9aChromeMenusDialogs.test.ts` |
| `ERR-03` | `PASS` | `unit` | `test/shellChromeViewAssurance.test.ts`, `test/r9aChromeMenusDialogs.test.ts` |
| `ERR-04` | `PASS` | `state-machine` | `test/shellChromeAssurance.test.ts`, `test/shellChromeViewAssurance.test.ts` |
| `ERR-05` | `PASS` | `unit` | `test/shellChromeViewAssurance.test.ts`, `test/r8cStateKeysQuickPick.test.ts` |
| `ERR-06` | `PASS` | `unit` | `test/shellChromeAssurance.test.ts`, `test/shellChromeViewAssurance.test.ts` |
| `ERR-07` | `PASS` | `unit` | `test/shellChromeViewAssurance.test.ts`, `test/solid2AuditCore.test.ts` |
| `ERR-08` | `PASS` | `unit` | `test/shellChromeAssurance.test.ts`, `test/r1bSettingsHistoryHost.test.ts` |
| `ERR-09` | `PASS` | `contract` | `test/shellChromeAssurance.test.ts`, `test/r1aBackendSecurity.test.ts` |
| `ERR-10` | `PASS` | `contract` | `test/shellChromeAssurance.test.ts`, `test/r1aBackendSecurity.test.ts` |

---

## 7. Open Questions & Ambiguities

None — Cycle 1 Q1–Q7, Cycle 2 I-01/I-02, and Cycle 3 C3-Q1 (Option A: macOS
`Cmd+...` display for cross-platform shell/Markdown shortcuts while keeping
physical-`Ctrl` chords as `Ctrl+...`) were confirmed by the user and ratcheted
into code and regression tests.
