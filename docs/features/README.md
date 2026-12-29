# SSL Studio Feature Map

Every part of SSL Studio, the spec that says how it should behave, and how
much of that a test is known to hold. How the app is checked is in
[docs/qa/README.md](../qa/README.md) ([ADR 0061](../adr/0061-checking-starts-from-everyday-tasks.md)).

## Reading the numbers

**Held** counts the IDs of a spec for which `test/breaks.ts` breaks the
feature and a test notices. The rest are not known to be broken, and not
known to be held either. `PASS` in a spec's own table says only that a test
names the ID.

One break does not prove all of an ID. An ID that names several features
needs a break for each.

## Keeping a spec

- A change of behaviour changes the spec in the same commit, with a line in
  its `Design Deltas`.
- Intent comes from decisions, documents and the user. What was only read
  out of the code is marked `[inferred]` until the user has confirmed it.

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

## The 18 features

| Wave | Feature | Held | Scope & ADRs |
| --- | --- | --- | --- |
| `W1` | [Multi-Root](multi-root-workspaces.md) | 8 of 61 | Multi-root workspaces, RO locks, multi-window (0056) |
| `W1` | [Debugger & SQL](debugger-and-datasource-runner.md) | 12 of 77 | Pluggable DAP, breakpoints, local SQL runner (0038, 0055) |
| `W1` | [Settings & Themes](settings-themes-and-customizations.md) | 15 of 68 | Layered settings, Style Profile, themes, starter pack (0053, 0058) |
| `W1` | [Shell & Menus](shell-chrome-menus-and-navigation.md) | 18 of 61 | Layout docking, cascading menus, QuickPick, keys (0032, 0044) |
| `W2` | [Editor & LSP](code-editor-lsp-and-formatting.md) | 18 of 77 | Monaco, LSP silence recovery, opt-in formatting, tabs (0054) |
| `W2` | [Explorer & Files](explorer-and-workspace-files.md) | 18 of 68 | File tree, watcher, atomic file ops, lossless moves (0009, 0021) |
| `W2` | [Git & Review](source-control-and-review.md) | 32 of 74 | Multi-repo Git backend/panel, gutter marks, diff review (0022) |
| `W2` | [Search & Replace](search-and-replace.md) | 11 of 62 | Workspace regex/glob search, safe replace & RO skips (0050) |
| `W2` | [Local History](local-history-and-snapshots.md) | 4 of 54 | SQLite snapshots, size limits, timeline diff & restore (0052) |
| `W3` | [Markdown Live](markdown-live-preview-and-inspector.md) | 19 of 64 | CM6 live preview, inspector, wiki links, templater (0028, 0041) |
| `W3` | [Working Docs](working-documents-tickets-and-exports.md) | 20 of 68 | `project.toml`, tickets/specs/catalogs, imports, DOCX (0012–0031) |
| `W3` | [CSV & Tables](csv-registries-and-table-editor.md) | 20 of 61 | Lossless text-backed CSV/TSV/TAB grid, registry checks (0019) |
| `W3` | [Blocks & Graph](blocks-view-and-call-graph.md) | 13 of 64 | SSL Blocks projection & ELK workspace call graph (0002, 0011) |
| `W3` | [Planning Mode](planning-mode-and-flowcharts.md) | 25 of 69 | Flowchart plans, ELK chart, drift check, plan build (0005, 0033) |
| `W4` | [Agent & Tidy](agent-integration-and-tidy.md) | 20 of 67 | OpenCode adapter, SQLite threads, SSL tidy checks (0004, 0013) |
| `W4` | [Health & Diag](health-problems-and-output.md) | 10 of 65 | Health, Problems, Output channels, Document Outline (0018, 0047) |
| `W4` | [Reference](reference-panel-and-read-assist.md) | 8 of 58 | Built-in SSL reference catalog & Read Assist (0003, 0032) |
| `W4` | [Terminal & Self](integrated-terminal-and-selftest.md) | 7 of 59 | Integrated PTY terminal, system info & IDE self-test (0001) |

---

## Subsystem Ownership Inventory

Every file under `src/bun/`, `src/shared/`, and `src/view/` maps to one spec
below:

### Wave 1 — Newest, High-Knob & Core Shell
1. **`multi-root-workspaces`** (`docs/features/multi-root-workspaces.md`):
   `src/bun/{workspaceCollection,multiWindow}.ts`, `src/shared/workspaceFile.ts`,
   multi-root hooks in `backend.ts`, `settings.ts`, `Explorer.tsx`, `Git.tsx`,
   `Settings.tsx`. ADRs: `0056`.
2. **`debugger-and-datasource-runner`** (`docs/features/debugger-and-datasource-runner.md`):
   `src/bun/{debug,debugStore,localSqlRunner,localSqlWorker}.ts`,
   `src/shared/{debugProtocol,sqlDataSource}.ts`, `src/view/debug/store.ts`,
   `src/view/panels/{Debug,DebugConsole}.tsx`, `src/view/editor/debugMarks.ts`,
   `src/view/settings/DebugSettingsSection.tsx`. ADRs: `0038`, `0055`.
3. **`settings-themes-and-customizations`** (`docs/features/settings-themes-and-customizations.md`):
   `src/bun/{settings,customizations}.ts`,
   `src/shared/{settingsSchema,styleProfile,houseStyle,oklchTheme,contrast,fonts,agentCustomizations,sslStarterPack}.ts`,
   `src/view/{Settings,StyleProfile}.tsx`, `src/view/settings/*`,
   `src/view/themes/*`, `src/view/uiScale.ts`. ADRs: `0006`, `0027`, `0039`, `0041`, `0053`, `0054`, `0058`.
4. **`shell-chrome-menus-and-navigation`** (`docs/features/shell-chrome-menus-and-navigation.md`):
   `src/bun/{index,web,window,backend}.ts` (shell chrome/recent),
   `src/shared/{menuBar,contextMenu,statusBar,quickPrefix,navHistory,tabOrder,middleClickGuard,viewModes}.ts`,
   `src/view/{App,MenuBar,Menu,QuickPick,StatusBar,Start,Welcome,modal,dialogs,dialogQueue,contextMenu,keys,layout,navigation,quickRank,recentTabs,commands,state,main,icons,Icon,RegionBoundary,SectionSplitter,style.css}.*`,
   `src/view/panels/{registry,outlineState}.ts`. ADRs: `0007`, `0010`, `0020`, `0023`, `0027`, `0032`, `0034`, `0039`, `0044`, `0049`, `0050`.

### Wave 2 — Core Editing, Files & Version Control
5. **`code-editor-lsp-and-formatting`** (`docs/features/code-editor-lsp-and-formatting.md`):
   `src/bun/{lsp,format,encoding,unsaved}.ts`,
   `src/shared/{format,formatterIndent,fencedFormat,jsonFormat,commentToggle,editorKeymap,editorDocHelpers,languages,jsonc}.ts`,
   `src/view/lsp/*`, `src/view/draft.ts`,
   `src/view/editor/{EditorGroup,CenterTabStrip,FileView,monaco,textmate,languages,languagePicker,semantic,editorKeys,sslComments,sslIndent,regions,hoverPreview,hoverSeverity,schemaHover,tabs,sessionTabs,opener}.*`.
   ADRs: `0002`, `0003`, `0015`, `0029`, `0034–0038`, `0040–0043`, `0045–0048`, `0054`.
6. **`explorer-and-workspace-files`** (`docs/features/explorer-and-workspace-files.md`):
   `src/bun/{workspace,atomic,paths,serial,fileClipboard}.ts`,
   `src/shared/{paths,fileGlob,fileKind}.ts`,
   `src/view/panels/{Explorer,explorerMenu,explorerMoves}.*`,
   `src/view/{FileMark,fileIcon,FilterBox}.*`. ADRs: `0009`, `0021`, `0050`.
7. **`source-control-and-review`** (`docs/features/source-control-and-review.md`):
   `src/bun/git.ts`, `src/shared/{gitStatus,gitRemote,lineDiff}.ts`,
   `src/view/git.ts`, `src/view/panels/{Git,gitTree}.*`,
   `src/view/editor/{Review,reviewFlow,gitMarks}.*`. ADRs: `0022`, `0032`.
8. **`search-and-replace`** (`docs/features/search-and-replace.md`):
   `src/shared/searchPattern.ts`, `src/view/panels/{Search,searchLines}.*`,
   `src/view/asyncQuery.ts`. ADRs: `0009`, `0021`, `0032`, `0050`.
9. **`local-history-and-snapshots`** (`docs/features/local-history-and-snapshots.md`):
   `src/bun/history.ts`, `src/view/panels/{History,historyTimeline}.*`.
   ADRs: `0009`, `0052`.

### Wave 3 — Working Documents, Markdown, Tables & Visual Projections
10. **`markdown-live-preview-and-inspector`** (`docs/features/markdown-live-preview-and-inspector.md`):
    `src/shared/{markdownLive,markdownEdit,markdownMarks,textChanges,markdownTables,markdownFences,markdownText,markdownDiff,htmlComments,htmlToMarkdown,listIndent,docLinks,namedLinks,tags,tasks,docSections,docSelection,codeCitations,templater}.ts`,
    `src/view/editor/{MarkdownLiveEditor,markdownLive,markdownLive.worker,liveBridge,cm*,markdownCode,markdownHtml,markdownKeys,markdownLinks,mdOutline,imageResolve}.*`,
    `src/view/panels/{MarkdownInspector,markdownBridge,Palette}.*`,
    `src/view/templater.ts`. ADRs: `0017`, `0024`, `0025`, `0028`, `0032`, `0041`.
11. **`working-documents-tickets-and-exports`** (`docs/features/working-documents-tickets-and-exports.md`):
    `src/bun/{project,docx}.ts`,
    `src/shared/{projectDocs,frontMatter,catalog,manifest,workList,workContext,docChecks,docExport,docTables,adf,ticketImport,ticketBundle,ticketRefs,wikiMarkup,dates}.ts`,
    `src/view/{project,projectDocs,docAudit,docCheck,releaseChecks}.ts`,
    `src/view/panels/{Docs,Rows,RowMenu,rowMoves}.*`.
    ADRs: `0006`, `0008`, `0012–0019`, `0026`, `0030`, `0031`, `0033`, `0051`.
12. **`csv-registries-and-table-editor`** (`docs/features/csv-registries-and-table-editor.md`):
    `src/shared/{csv,csvFormat,tablePower,registryCheck,registryTickets,schemaIndex,schemaList,sqlSchema}.ts`,
    `src/view/editor/{TableView,tableRows,CsvFormatDialog,CsvCodeCheckDialog}.*`.
    ADRs: `0002`, `0019`, `0032`.
13. **`blocks-view-and-call-graph`** (`docs/features/blocks-view-and-call-graph.md`):
    `src/view/blocks/*`, `src/view/graph/*`, `Palette.tsx` (graph controls).
    ADRs: `0002`, `0003`, `0011`, `0032`.
14. **`planning-mode-and-flowcharts`** (`docs/features/planning-mode-and-flowcharts.md`):
    `src/shared/planSummary.ts`, `src/view/plan/*`, `Palette.tsx` (plan shapes).
    ADRs: `0005`, `0011`, `0032`, `0033`, `0058`.

### Wave 4 — Agent, Diagnostics, Reference & Terminal
15. **`agent-integration-and-tidy`** (`docs/features/agent-integration-and-tidy.md`):
    `src/bun/{agent,agentRuntime,agentThreads,tools,frames}.ts`,
    `src/shared/{agentModels,sslStarterPack}.ts`, `src/view/agent/*`.
    ADRs: `0004`, `0013`, `0052`, `0053`, `0056`, `0057`, `0058`.
16. **`health-problems-and-output`** (`docs/features/health-problems-and-output.md`):
    `src/shared/{outline,outputChannels,jsonCheck,xmlCheck}.ts`,
    `src/view/panels/{Health,healthModel,Problems,problemsModel,Output,Objects}.*`.
    ADRs: `0003`, `0015`, `0018`, `0032`, `0047`.
17. **`reference-panel-and-read-assist`** (`docs/features/reference-panel-and-read-assist.md`):
    `src/shared/{referenceCatalog,readAssist,codeTokens,lexicalTokens}.ts`,
    `src/view/panels/{Reference,server}.*`. ADRs: `0003`, `0032`.
18. **`integrated-terminal-and-selftest`** (`docs/features/integrated-terminal-and-selftest.md`):
    `src/bun/{terminal,system}.ts`, `src/shared/terminal.ts`,
    `src/view/panels/Terminal.tsx`, `src/view/selftest*.ts`.
    ADRs: `0001`, `0032`, `0056`.
