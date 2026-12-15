# SSL Studio Feature Assurance Map

Living inventory and prioritized rollout plan covering every SSL Studio
subsystem under the global `feature-assurance` workflow (`feature-spec`,
`test-backing`, `tire-kicker`, `assurance-driver`, and `qa-evaluator`).

## Operating Cadence

Each feature moves sequentially through four gates (keeping one brownfield
confirmation round per feature so intent questions stay crisp and edits never
collide):

1. **Phase 1 — Brownfield Spec (`feature-spec`):** Derive intent from ADRs,
   docs, and existing tests first; inventory knobs, contracts, states, and
   failure modes into `docs/features/<slug>.md`; tag code-only inferences
   `[inferred]`; pause for user confirmation on ambiguities.
2. **Phase 2 — Fixes & Deterministic Backing (`test-backing`):** Promote spec to
   `Active`, fix confirmed defects red→green, cover every spec ID (`REQ-*`,
   `KNOB-*`, `CTR-*`, `STATE-*`, `ERR-*`), add `pairwise.py` matrices (3+ knobs)
   and seeded state-machine tests (stateful/async flows), and run
   `tsc` + `bun test` + `vite build` + `audit_spec_traceability.py`.
3. **Phase 3 — Independent QA (`qa-evaluator`):** Spawn a fresh, read-only
   `qa-evaluator` to audit spec diffs, test honesty, and run the 4-point visual
   matrix (`ssl-studio-visual-verify`) in an isolated `/tmp` sandbox.
4. **Ratchet & Sign-Off:** Ratchet every defect into permanent tests (max 3
   passes) until `qa-evaluator` returns `PASS` and `--fail-on-unverified` exits
   `0`, then update this map.

---

## Cross-Cutting Contracts (Link — Never Duplicate)

Feature specs own their local knobs and contracts, and link here for app-wide
invariants:

| Area | Anchor doc | ADRs | Shared scope |
| --- | --- | --- | --- |
| Architecture & RPC | [ARCHITECTURE.md](../ARCHITECTURE.md) | 0001–0003, 0023 | Electrobun shell, Bun IPC, text truth, LSP owns SSL |
| UI & 27 Themes | [UI-DESIGN.md](../UI-DESIGN.md) | 0007, 0027, 0032 | Design precedents, OKLCH tokens, WCAG AA contrast |
| SQLite & Storage | `ssl-studio-storage` | 0009, 0042, 0052 | Atomic writes, gzip SQLite, pruning, data boundaries |
| LSP Protocol | [LSP-REQUESTS.md](../LSP-REQUESTS.md) | 0003 | Custom `starlims-lsp` syntax tree & call graph APIs |
| Debug Protocol | [DEBUGGER-PROTOCOL.md](../DEBUGGER-PROTOCOL.md) | 0055 | DAP adapter contract & STARLIMS debug bridge |

---

## Master Rollout Plan (18 Subsystems across 4 Waves)

Ordered by defect ROI: newest/highest-knob surfaces first, then core editing and
version control, then authoring projections, then diagnostics and auxiliary
panels.

| Wave | Feature | Status | Scope & ADRs |
| --- | --- | --- | --- |
| `W1` | [Multi-Root](multi-root-workspaces.md) | `PASS (59/59)` | Multi-root workspaces, RO locks, multi-window (0056) |
| `W1` | [Debugger & SQL](debugger-and-datasource-runner.md) | `PASS (77/77)` | Pluggable DAP, breakpoints, local SQL runner (0038, 0055) |
| `W1` | [Settings & Themes](settings-themes-and-customizations.md) | `PASS (68/68)` | Layered settings, Style Profile, themes, starter pack (0053, 0058) |
| `W1` | [Shell & Menus](shell-chrome-menus-and-navigation.md) | `PASS (61/61)` | Layout docking, cascading menus, QuickPick, keys (0032, 0044) |
| `W2` | [Editor & LSP](code-editor-lsp-and-formatting.md) | `PASS (76/76)` | Monaco, LSP silence recovery, opt-in formatting, tabs (0054) |
| `W2` | [Explorer & Files](explorer-and-workspace-files.md) | `PASS (68/68)` | File tree, watcher, atomic file ops, lossless moves (0009, 0021) |
| `W2` | [Git & Review](source-control-and-review.md) | `PASS (59/59)` | Multi-repo Git backend/panel, gutter marks, diff review (0022) |
| `W2` | [Search & Replace](search-and-replace.md) | `PASS (62/62)` | Workspace regex/glob search, safe replace & RO skips (0050) |
| `W2` | [Local History](local-history-and-snapshots.md) | `PASS (55/55)` | SQLite snapshots, size limits, timeline diff & restore (0052) |
| `W3` | [Markdown Live](markdown-live-preview-and-inspector.md) | `PASS (64/64)` | CM6 live preview, inspector, wiki links, templater (0028, 0041) |
| `W3` | [Working Docs](working-documents-tickets-and-exports.md) | `PASS (68/68)` | `project.toml`, tickets/specs/catalogs, imports, DOCX (0012–0031) |
| `W3` | [CSV & Tables](csv-registries-and-table-editor.md) | `PASS (61/61)` | Lossless text-backed CSV/TSV/TAB grid, registry checks (0019) |
| `W3` | [Blocks & Graph](blocks-view-and-call-graph.md) | `PASS (64/64)` | SSL Blocks projection & ELK workspace call graph (0002, 0011) |
| `W3` | [Planning Mode](planning-mode-and-flowcharts.md) | `PASS (69/69)` | Flowchart plans, ELK chart, drift check, plan build (0005, 0033) |
| `W4` | [Agent & Tidy](agent-integration-and-tidy.md) | `PASS (66/66)` | OpenCode adapter, SQLite threads, SSL tidy checks (0004, 0013) |
| `W4` | [Health & Diag](health-problems-and-output.md) | `PASS (65/65)` | Health, Problems, Output channels, Document Outline (0018, 0047) |
| `W4` | [Reference](reference-panel-and-read-assist.md) | `PASS (58/58)` | Built-in SSL reference catalog & Read Assist (0003, 0032) |
| `W4` | [Terminal & Self](integrated-terminal-and-selftest.md) | `PASS (59/59)` | Integrated PTY terminal, system info & IDE self-test (0001) |

---

## Subsystem Ownership Inventory

Every file under `src/bun/`, `src/shared/`, and `src/view/` maps to one spec
below:

### Wave 1 — Newest, High-Knob & Core Shell
1. **`multi-root-workspaces`** (`docs/features/multi-root-workspaces.md` — **PASS 59/59**):
   `src/bun/{workspaceCollection,multiWindow}.ts`, `src/shared/workspaceFile.ts`,
   multi-root hooks in `backend.ts`, `settings.ts`, `Explorer.tsx`, `Git.tsx`,
   `Settings.tsx`. ADRs: `0056`.
2. **`debugger-and-datasource-runner`** (`docs/features/debugger-and-datasource-runner.md` — **PASS 77/77**):
   `src/bun/{debug,debugStore,localSqlRunner,localSqlWorker}.ts`,
   `src/shared/{debugProtocol,sqlDataSource}.ts`, `src/view/debug/store.ts`,
   `src/view/panels/{Debug,DebugConsole}.tsx`, `src/view/editor/debugMarks.ts`,
   `src/view/settings/DebugSettingsSection.tsx`. ADRs: `0038`, `0055`.
3. **`settings-themes-and-customizations`** (`docs/features/settings-themes-and-customizations.md` — **PASS 68/68**):
   `src/bun/{settings,customizations}.ts`,
   `src/shared/{settingsSchema,styleProfile,houseStyle,oklchTheme,contrast,fonts,agentCustomizations,sslStarterPack}.ts`,
   `src/view/{Settings,StyleProfile}.tsx`, `src/view/settings/*`,
   `src/view/themes/*`, `src/view/uiScale.ts`. ADRs: `0006`, `0027`, `0039`, `0041`, `0053`, `0054`, `0058`.
4. **`shell-chrome-menus-and-navigation`** (`docs/features/shell-chrome-menus-and-navigation.md` — **PASS 61/61**):
   `src/bun/{index,web,window,backend}.ts` (shell chrome/recent),
   `src/shared/{menuBar,contextMenu,statusBar,quickPrefix,navHistory,tabOrder,middleClickGuard,viewModes}.ts`,
   `src/view/{App,MenuBar,Menu,QuickPick,StatusBar,Start,Welcome,modal,dialogs,dialogQueue,contextMenu,keys,layout,navigation,quickRank,recentTabs,commands,state,main,icons,Icon,RegionBoundary,SectionSplitter,style.css}.*`,
   `src/view/panels/{registry,outlineState}.ts`. ADRs: `0007`, `0010`, `0020`, `0023`, `0027`, `0032`, `0034`, `0039`, `0044`, `0049`, `0050`.

### Wave 2 — Core Editing, Files & Version Control
5. **`code-editor-lsp-and-formatting`** (`docs/features/code-editor-lsp-and-formatting.md` — **PASS 76/76**):
   `src/bun/{lsp,format,encoding,unsaved}.ts`,
   `src/shared/{format,formatterIndent,fencedFormat,jsonFormat,commentToggle,editorKeymap,editorDocHelpers,languages,jsonc}.ts`,
   `src/view/lsp/*`, `src/view/draft.ts`,
   `src/view/editor/{EditorGroup,CenterTabStrip,FileView,monaco,textmate,languages,languagePicker,semantic,editorKeys,sslComments,sslIndent,regions,hoverPreview,hoverSeverity,schemaHover,tabs,sessionTabs,opener}.*`.
   ADRs: `0002`, `0003`, `0015`, `0029`, `0034–0038`, `0040–0043`, `0045–0048`, `0054`.
6. **`explorer-and-workspace-files`** (`docs/features/explorer-and-workspace-files.md` — **PASS 68/68**):
   `src/bun/{workspace,atomic,paths,serial}.ts`,
   `src/shared/{paths,fileGlob,fileKind}.ts`,
   `src/view/panels/{Explorer,explorerMenu,explorerMoves}.*`,
   `src/view/{FileMark,fileIcon,FilterBox}.*`. ADRs: `0009`, `0021`, `0050`.
7. **`source-control-and-review`** (`docs/features/source-control-and-review.md` — **PASS 59/59**):
   `src/bun/git.ts`, `src/shared/{gitStatus,lineDiff}.ts`,
   `src/view/git.ts`, `src/view/panels/{Git,gitTree}.*`,
   `src/view/editor/{Review,reviewFlow,gitMarks}.*`. ADRs: `0022`, `0032`.
8. **`search-and-replace`** (`docs/features/search-and-replace.md` — **PASS 62/62**):
   `src/shared/searchPattern.ts`, `src/view/panels/{Search,searchLines}.*`,
   `src/view/asyncQuery.ts`. ADRs: `0009`, `0021`, `0032`, `0050`.
9. **`local-history-and-snapshots`** (`docs/features/local-history-and-snapshots.md` — **PASS 55/55**):
   `src/bun/history.ts`, `src/view/panels/{History,historyTimeline}.*`.
   ADRs: `0009`, `0052`.

### Wave 3 — Working Documents, Markdown, Tables & Visual Projections
10. **`markdown-live-preview-and-inspector`** (`docs/features/markdown-live-preview-and-inspector.md` — **PASS 64/64**):
    `src/shared/{markdownLive,markdownEdit,markdownTables,markdownFences,markdownText,markdownDiff,htmlComments,htmlToMarkdown,listIndent,docLinks,namedLinks,tags,tasks,docSections,docSelection,codeCitations,templater}.ts`,
    `src/view/editor/{MarkdownLiveEditor,markdownLive,markdownLive.worker,liveBridge,cm*,markdownCode,markdownHtml,markdownKeys,markdownLinks,mdOutline,imageResolve}.*`,
    `src/view/panels/{MarkdownInspector,markdownBridge,Palette}.*`,
    `src/view/templater.ts`. ADRs: `0017`, `0024`, `0025`, `0028`, `0032`, `0041`.
11. **`working-documents-tickets-and-exports`** (`docs/features/working-documents-tickets-and-exports.md` — **PASS 68/68**):
    `src/bun/{project,docx}.ts`,
    `src/shared/{projectDocs,frontMatter,catalog,manifest,workList,workContext,docChecks,docExport,docTables,adf,ticketImport,ticketBundle,ticketRefs,wikiMarkup,dates}.ts`,
    `src/view/{project,projectDocs,docAudit,docCheck}.ts`,
    `src/view/panels/{Docs,Rows,RowMenu,rowMoves}.*`.
    ADRs: `0006`, `0008`, `0012–0019`, `0026`, `0030`, `0031`, `0033`, `0051`.
12. **`csv-registries-and-table-editor`** (`docs/features/csv-registries-and-table-editor.md` — **PASS 61/61**):
    `src/shared/{csv,csvFormat,tablePower,registryCheck,registryTickets,schemaIndex,schemaList,sqlSchema}.ts`,
    `src/view/editor/{TableView,tableRows,CsvFormatDialog,CsvCodeCheckDialog}.*`.
    ADRs: `0002`, `0019`, `0032`.
13. **`blocks-view-and-call-graph`** (`docs/features/blocks-view-and-call-graph.md` — **PASS 64/64**):
    `src/view/blocks/*`, `src/view/graph/*`, `Palette.tsx` (graph controls).
    ADRs: `0002`, `0003`, `0011`, `0032`.
14. **`planning-mode-and-flowcharts`** (`docs/features/planning-mode-and-flowcharts.md` — **PASS 69/69**):
    `src/shared/planSummary.ts`, `src/view/plan/*`, `Palette.tsx` (plan shapes).
    ADRs: `0005`, `0011`, `0032`, `0033`, `0058`.

### Wave 4 — Agent, Diagnostics, Reference & Terminal
15. **`agent-integration-and-tidy`** (`docs/features/agent-integration-and-tidy.md` — **PASS 66/66**):
    `src/bun/{agent,agentRuntime,agentThreads,tools,frames}.ts`,
    `src/shared/{agentModels,sslStarterPack}.ts`, `src/view/agent/*`.
    ADRs: `0004`, `0013`, `0052`, `0053`, `0056`, `0057`, `0058`.
16. **`health-problems-and-output`** (`docs/features/health-problems-and-output.md` — **PASS 65/65**):
    `src/shared/{outline,outputChannels,jsonCheck,xmlCheck}.ts`,
    `src/view/panels/{Health,healthModel,Problems,problemsModel,Output,Objects}.*`.
    ADRs: `0003`, `0015`, `0018`, `0032`, `0047`.
17. **`reference-panel-and-read-assist`** (`docs/features/reference-panel-and-read-assist.md` — **PASS 58/58**):
    `src/shared/{referenceCatalog,readAssist,codeTokens,lexicalTokens}.ts`,
    `src/view/panels/{Reference,server}.*`. ADRs: `0003`, `0032`.
18. **`integrated-terminal-and-selftest`** (`docs/features/integrated-terminal-and-selftest.md` — **PASS 59/59**):
    `src/bun/{terminal,system}.ts`, `src/shared/terminal.ts`,
    `src/view/panels/Terminal.tsx`, `src/view/selftest*.ts`.
    ADRs: `0001`, `0032`, `0056`.
