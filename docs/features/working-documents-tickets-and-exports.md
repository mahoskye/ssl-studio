# Feature Specification: Working Documents, Tickets & Exports

**Status:** Active | **Area:** Working Documents, Tickets, Catalogs, Registries & Exports | **Last Verified:** 2026-12-14

**Related Docs:** [ADR 0002](../adr/0002-text-is-the-source-of-truth.md), [ADR 0006](../adr/0006-a-project-has-settings-a-readme-and-an-agents-file.md), [ADR 0007](../adr/0007-design-is-held-to-a-standard-that-serves-starlims-work.md), [ADR 0008](../adr/0008-a-table-in-documentation-has-at-most-four-columns.md), [ADR 0009](../adr/0009-nothing-is-lost-or-destroyed-without-a-say.md), [ADR 0010](../adr/0010-everything-works-from-the-keyboard.md), [ADR 0012](../adr/0012-a-projects-work-is-written-down.md), [ADR 0013](../adr/0013-the-agent-is-told-the-work-a-question-is-for.md), [ADR 0014](../adr/0014-tickets-come-in-from-an-export.md), [ADR 0015](../adr/0015-what-is-not-ssl-is-read-here.md), [ADR 0016](../adr/0016-an-export-is-read-where-it-lies-and-comes-across-as-markdown.md), [ADR 0017](../adr/0017-documents-link-to-each-other-and-the-links-are-kept-true.md), [ADR 0018](../adr/0018-a-check-is-not-built-on-a-reader-that-is-wrong.md), [ADR 0019](../adr/0019-a-file-is-written-back-in-what-it-was-written-in.md), [ADR 0025](../adr/0025-documents-link-by-name-as-well-as-by-path.md), [ADR 0026](../adr/0026-schema-is-kept-by-kind-and-prompts-are-kept.md), [ADR 0027](../adr/0027-folio-bento-shell-and-oklch-themes.md), [ADR 0030](../adr/0030-ticket-bundle-folders-and-selective-docs-visibility.md), [ADR 0031](../adr/0031-manual-catalog-reconciliation.md), [ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md), [ADR 0033](../adr/0033-single-spec-definition-and-plan-docs.md), [ADR 0050](../adr/0050-a-filter-is-out-of-sight-until-it-is-asked-for.md), [ADR 0051](../adr/0051-the-docs-panel-marks-a-document-by-its-kind.md), [ADR 0056](../adr/0056-multi-root-workspaces.md), [WORKING-DOCUMENTS.md](../WORKING-DOCUMENTS.md), [multi-root-workspaces.md](multi-root-workspaces.md), [settings-themes-and-customizations.md](settings-themes-and-customizations.md), [shell-chrome-menus-and-navigation.md](shell-chrome-menus-and-navigation.md), [code-editor-lsp-and-formatting.md](code-editor-lsp-and-formatting.md), [explorer-and-workspace-files.md](explorer-and-workspace-files.md), [source-control-and-review.md](source-control-and-review.md), [search-and-replace.md](search-and-replace.md), [local-history-and-snapshots.md](local-history-and-snapshots.md), [markdown-live-preview-and-inspector.md](markdown-live-preview-and-inspector.md).

---

## 1. Purpose & Scope

Working Documents, Tickets & Exports turns a STARLIMS project folder into a structured, plain-text documentation, ticket-tracking, governance, and stakeholder delivery hub (ADR 0006, ADR 0012, ADR 0026, ADR 0030, ADR 0031, ADR 0033). Every artifact is plain Markdown, CSV/TSV, TOML, SQL, or JSON stored in the Primary workspace folder so Git, grep, humans, and agents share one source of truth (ADR 0002).

**In scope:**
- Backend project discovery, setup/undo, indexing, truncation checks, workspace document audit, file manifest hashing, TOML error localization, ticket export reading, and zero-dependency OpenXML `.docx` reading/writing (`src/bun/{project,docx}.ts` and corresponding `project*`/`docs*`/`docAudit`/`manifest`/`catalogFiles`/`tomlProblem`/`linksTo`/`namesIn`/`pickExport`/`readExport`/`exportDocx`/`importDoc*` handlers in `src/bun/backend.ts` and `src/shared/protocol.ts`).
- Shared working-document models and pure logic (`src/shared/{projectDocs,frontMatter,catalog,manifest,workList,workContext,docChecks,docExport,docTables,adf,ticketImport,ticketBundle,ticketRefs,wikiMarkup,dates,docSections,docSelection,schemaList,contextMenu,registryTickets}.ts` plus SQL DDL extraction/sync helpers used by schema docs & manifests).
- View stores, workflows, sidebar UI, context menus, and keyboard navigation (`src/view/{project,projectDocs,docAudit,docCheck,FileMark,fileIcon}.*`, `src/view/panels/{Docs,Rows,RowMenu,rowMoves}.*`, Docs/Tickets/Exports commands in `src/view/commands.ts`, and Docs/RowMenu styling in `src/view/style.css`).

**Non-goals (covered by sibling or later specs):**
- Markdown Live/Read/Source editor, `MarkdownInspector.tsx`, Markdown `Outline`, and Templater execution ([markdown-live-preview-and-inspector.md](markdown-live-preview-and-inspector.md)).
- CSV/TSV spreadsheet grid editing (`TableView.tsx`, Wave 3 #3), Flowchart Plans (`PlanView.tsx`, Wave 3 #4), and Call Graph (`GraphView.tsx`, Wave 3 #5).
- Multi-root folder orchestration ([multi-root-workspaces.md](multi-root-workspaces.md)), Explorer tree ([explorer-and-workspace-files.md](explorer-and-workspace-files.md)), Local History SQLite storage ([local-history-and-snapshots.md](local-history-and-snapshots.md)), Git integration ([source-control-and-review.md](source-control-and-review.md)), Search panel ([search-and-replace.md](search-and-replace.md)), and Settings/Shell chrome ([settings-themes-and-customizations.md](settings-themes-and-customizations.md), [shell-chrome-menus-and-navigation.md](shell-chrome-menus-and-navigation.md)).

---

## 2. Current Behavior

| ID | Area | Requirement |
| --- | --- | --- |
| `REQ-01` | Project setup | Manage `project.toml`, `README.md`, `AGENTS.md`, `STATE.md`, preview, setup, and undo (ADR 0006, 0102). |
| `REQ-02` | Curated Docs UI | `Docs` lists Project, Work, Knowledge, Registries, Docs, Schema, Plans, and Tags (ADR 0012). |
| `REQ-03` | Project labels | Curated `Docs -> Project` rows use friendly labels with quiet filename metadata (ADR 0032). |
| `REQ-04` | Doc marks | `docKindOf` and `docIcon` give 16 doc kinds unique marks in file-type color (ADR 0051). |
| `REQ-05` | Ticket bundles | Flat, bundle folder, sibling folder, and grouped tickets hide companion files (ADR 0030). |
| `REQ-06` | Ticket work | Work nests specs, plans, plan docs, and sub-tickets; folds done and archived tickets (ADR 0033). |
| `REQ-07` | Ticket actions | Create, sub-ticket, clone, split, link, rename, archive, unarchive, trash, and closeout flows. |
| `REQ-08` | Active ticket | `activeTicket` (kept on this computer) and `ticketAtHand()` steer Docs, Agent, Git, Search, and Graph. |
| `REQ-09` | Ticket import | Import Jira CSV/JSON & 5 others; what differs in a ticket here is shown, taken or kept (ADR 0066). |
| `REQ-10` | Manual catalogs | `INDEX.md` never auto-rewrites; stale flags offer manual Update or Agent diff prompt (ADR 0031). |
| `REQ-11` | Folder catalogs | Optional `docs`/`code`/`tests` catalogs start explicitly, skip `.`/aliases, cap 1000 (ADR 0026). |
| `REQ-12` | Knowledge base | Manage numbered decisions (supersede flow), questions, snippets, prompts, and reference notes. |
| `REQ-13` | Schema & SQL | `schema/` splits by kind (`database`, `interfaces`, `files`, custom) with SQL/MD sync (ADR 0026). |
| `REQ-14` | Registries | Starter and custom CSV/TSV registries, ticket progress tallies, and `files.csv` SHA-256 manifest. |
| `REQ-15` | Quiet filters | Text filter hides until `Ctrl+F`/funnel; Active work scopes to active/work items; sort (ADR 0050). |
| `REQ-16` | Multi-select | `Ctrl`/`Shift` click and Select all visible run bulk status, tag, release, governance, archive. |
| `REQ-17` | Rename follow | Renames prompt to update MD links, wikilinks, plans, CSV paths, code comments, ADRs (ADR 0017). |
| `REQ-18` | Doc checks/audit | Live `docChecks`, cached `docAudit` (dirty buffers), ADR 0008 tables, and TOML/JSON/XML checks. |
| `REQ-19` | Governance & IQ | Approval wizard (`Revision History`), IQ/OQ/PQ runs, Readiness Gate with an after-turnover list. |
| `REQ-20` | Doc exports | MD to rich HTML, Jira markup, standalone HTML, Print/PDF and `.docx`, saved anywhere (ADR 0092). |
| `REQ-21` | Release exports | Packets, Manifests/Runbooks, Bundles/Notes & RTMs, from commits naming the ticket & links (0065). |
| `REQ-22` | Legacy import | Import `.docx`/`.html`/`.md` with conflict prompt, image extraction, Track Changes & comments. |

### Behavioral details

- **Project configuration, setup preview, and non-destructive undo (`REQ-01`):** A folder that is not set up is offered it in one line of the Docs panel, on the start page and as a command, and not where the Primary folder is read-only (ADR 0102). `readProject()` loads `.ssl-studio/project.toml` from the Primary folder, defaulting to `docs = "docs"`, `schema = "schema"`, `tests = "tests"`, `code = "src"`, `plans = "design"` (always `design`, ADR 0005). `setupProject(root, dryRun)` plans missing `project.toml`, `README.md`, `AGENTS.md`, and folder catalogs (`docs/INDEX.md`, `schema/INDEX.md` with kind list, `src/INDEX.md` when no scripts exist yet, `tests/INDEX.md` unless aliased to `code`), validates every target inside `root` AND writable (rejecting atomically before writing any file if a target falls inside a nested read-only folder), never overwrites existing files, and records exact written content per root so `undoSetup()` deletes only writable files still byte-identical to what setup created (cleaning newly emptied directories while keeping user-edited files, read-only files, symlinks, and mounted workspace folder roots). `onboardBrownfieldWorkspace()` previews setup, scans `.ssl`/`.sql`/`.ds`/`.md`, non-destructively seeds `database.csv` and `files.csv`, and lists legacy Markdown files outside `docs/`.
- **Curated Docs sidebar, labels, marks, and keyboard tree (`REQ-02`, `REQ-03`, `REQ-04`):** `Docs.tsx` renders `Project`, `Work` (when configured or any ticket/spec/knowledge/registry exists), `Knowledge base`, `Registries`, `Docs`, `Schema`, `Plans`, and `Tags` inside `Rows` (`Rows.tsx` / `rowMoves.ts`) with roving `tabindex`, type-ahead (`700ms`), persisted group/ticket folds (`ssl-studio.folded`), and `RowMenu` context menus (`F2`, `Delete`, `ContextMenu`, `Shift+F10`; auto-closing on workspace switch, full reset, or folder `readOnly`/`primary` mutation). `projectDocLabel()` formats `Docs -> Project` consistently: `Project Overview` (`README.md`), `Agent Instructions` (`AGENTS.md`), `Project Settings` (`project.toml`), `Project State` (`STATE.md`), `Deployment` (`src/INDEX.md`), and `Tests` (`tests/INDEX.md`). `docKindOf()` + `docIcon()` assign 16 distinct Codicons in file-type color without colliding with activity-bar icons (ADR 0051). Narrow sidebars (`@container docs (max-width: 380px)`) collapse status pills to 8px dots (ringed for `tone-active`, ADR 0010), hide `.meta.aside`, shorten registry progress, and swap warning words for a Codicon. All Docs sidebar text badges, status labels, release pills (opaque surface over `--side-bg` across normal, selected, and active-ticket rows), archived badges, and filename metadata maintain >= 4.5:1 WCAG AA contrast across all 27 built-in themes. `useProject()` and `Docs.tsx` `docsTruncated` react immediately to `settings.templatesFolder` changes, and `Docs` resets filter/mode/tag/release/selection/truncation on `onWorkspaceFullReset` (even with the same Primary root) while preserving filter state on live multi-root mutations and auto-clearing deleted `activeTag` filters.
- **Ticket bundles, work tree, lifecycle, and active ticket focus (`REQ-05`..`REQ-08`):** `classifyTicketEntries()` (ADR 0030) recognizes flat files (`tickets/KEY.md`), Layout 1 bundle folders (`tickets/KEY/KEY.md`, `README.md`, `ticket.md`, or lone `.md` with `ticket:`), Layout 2 flat + sibling folders (`tickets/KEY.md` + `tickets/KEY/`), and depth-2 grouping folders (`archive/`, `2026/`, `sprint-12/`). Companion files are capped at `TICKET_FILES_MAX = 25` inline while keeping exact `ticketFileCount` and are excluded from `Docs -> Work`, `tickets/INDEX.md`, and `files.csv`. `workList()` nests specs (exclusively under `docs/specs/`, ADR 0033), plans (`design/*.plan.json`), paired plan docs (`design/*.plan.md`), and sub-tickets (`parent:`) under each ticket, folds done/off tickets past `FINISHED_SHOWN = 3` when sorted by `status`, and collapses `tickets/archive/` into an `Archive (N)` subgroup. Ticket lifecycle actions include `newTicket` (QuickPick type & parent + folder-vs-flat `choose()` with Ticket folder as Enter default), `createTicketFolder`, `newTicketFile`, `cloneTicket` (mirroring source ticket layout), `splitTicketSubticket` (`quickPickMany` preserving sub-indented checklist blocks), `linkDocumentToTicket` / `unlinkDocumentFromTicket` / `linkNonTicketToTicket`, `renameTicket` (atomic Layout 1/2 rename + activeTicket sync + `followRename` + cross-file YAML/plan/CSV ticket-key refactor), `archiveTicket` / `unarchiveTicket` / `archiveAllDoneTickets` (rename before status update, atomic Layout 2 rollback), `trashTicket` (incoming link warning + bundle choice), and `closeoutTicket` (readiness summary, mark `done` — aborting cleanly if `setStatus` fails — append `STATE.md` / `README.md`, clear `activeTicket`, offer manual catalog update). `ticketAtHand()` resolves `activeTicket` -> governing ticket for open file -> open file frontmatter/plan ticket -> sole active ticket; `setActiveTicket()` checks `isWorkspaceSettingsReadOnly()` and verifies `saveSetting()` succeeded before notifying.
- **Ticket export import (`REQ-09`):** `importTickets()` reads an open export, desktop `pickExport()`, or `readExport(path)` (20 MiB cap, encoding-detected via `decode()`, restricted to workspace in browser host). `ticketsFromTable()` and `ticketsFromJson()` parse Jira CSV/JSON (including ADF v1 via `adfToMarkdown()` and Jira wiki markup via `wikiToMarkdown()`), GitHub (skipping PRs), GitLab, Azure DevOps, Linear, and Trello exports, deduplicating keys (last row wins), prompting folder-vs-flat per import (Ticket folder default) only when a ticket is new, to create it with its acceptance criteria. A ticket already here is compared by `mergedTicket()` (`ticketMerge.ts`): system-owned frontmatter (`status`, `title`, `type`, `release`, `priority`, `parent`, `source`, `tags`, `related`, `blocks`, `blocked-by`), a synced `# KEY: Old Title` H1, the description under its heading, the acceptance criteria against the list under "What done looks like" (`withCriteria()`, ADR 0080), and comments, each compared whole, with its time, against the comments section only; everything written here is left alone. What an earlier export said is remembered (`signsAfter()`), so that only what the export itself changed is listed and what changed only here is one quiet line (ADR 0124). `settleDifferences()` names the tickets that differ in a QuickPick and opens each in the review (Take / Keep mine); nothing is written before Take (ADR 0066). Comments come without their author, each once, under `## Comments in the ticket system` (ADR 0009, 0014, 0016, 0066).
- **Manual catalog reconciliation & optional folder catalogs (`REQ-10`, `REQ-11`):** Under ADR 0031, creating, editing, renaming, moving, trashing, or importing documents NEVER silently rewrites `INDEX.md`; `listDocs()` sets `catalog.stale = true` and `Docs.tsx` surfaces a compact `out of sync` / `Missing folder index` banner with manual `Update` (`updateCatalogs()`) and `Agent` (`staleCatalogSummaryAsync()` with exact `+`/`-` bullet diffs). Required catalogs (`tickets`, `specs`, `knowledge`, `registries`, `schema` unless `schema = "."`) are created/updated by `updateCatalogs()`. Optional folder catalogs (`docs`, `code`, `tests`) are created only by `setupProject()` or explicit `startFolderCatalogs()`, skip `.` and aliased folders (`code` takes precedence over `tests`), ignore user-authored `INDEX.md` files without `<!-- catalog -->`, and skip folders exceeding `CATALOG_FILES_MAX = 1000`.
- **Knowledge base, Schema/SQL sync, and Registries (`REQ-12`..`REQ-14`):** `newKnowledge()` creates numbered decisions (`0001-slug.md`), dated questions, SSL/SQL snippets (replacing template placeholder when code is selected via `newSnippetText`/`snippetHolding`), prompts, and reference notes, citing selected/cursor code lines when invoked from code. Setting a decision to `superseded` offers linking an existing ADR or creating a new numbered superseding ADR and cross-linking `supersedes:` / `superseded-by:`; answered questions stamp `answered: YYYY-MM-DD` and offer `promoteQuestionToDecision()`. `schema/` organizes `database/`, `interfaces/<System>/`, `files/`, and user folders (`schemaList()`), with `generateSchemaDocFromSql()` (tables + views/procs/packages, non-destructive column merge with dropped-column prompt), `generateSqlFromSchemaDoc()` (1:1 DDL generation with danger confirm), `linkSchemaDocToSql()` / `unlinkSchemaDocSql()`, and `addDatabaseRegistryRow()`. `newRegistry()` offers 6 starter registries (`settings.csv`, `database.csv` pre-seeded from schema SQL, `roles.csv`, `jobs.csv`, `reports.csv`, `interfaces.csv`), `files.csv` (`updateManifest()` via `fileManifest()` + `mergeManifest()` keeping user `status`/`note` and prompting on checksum drift for `verified`/`migrated` rows), or custom CSVs; `addRegistryRowForTicket()` appends rows surgically without reprinting the CSV (ADR 0002).
- **Quiet filters, multi-select bulk actions, and workspace rename refactoring (`REQ-15`..`REQ-17`):** `Docs.tsx` hides `<FilterBox>` until `Ctrl+F` or the funnel menu opens it (ADR 0050), combining text (`docMatches`), state mode (`all`/`active`/`ticket`/`problems`), release filter, `#tag` filter, and persisted Work ticket sort (`docs.workSort`). **Active work** (`isActiveWorkDoc`) restricts strictly to non-catalog, non-archived documents carrying an explicit active/waiting `status:` OR statusless work items (`tickets`, `specs`, `plans`, and `knowledge/questions`), excluding statusless `project` files (`README.md`, `AGENTS.md`, `project.toml`, `STATE.md`), `registries`, `schema`, `docs`, and non-question `knowledge` (`decisions`, `snippets`, `prompts`, `reference`). `Ctrl/Cmd+Click`, `Shift+Click`, and `Select all visible` (backed by `drawnSelectable` + DOM `MutationObserver`, excluding `project` group and catalogs) open a bulk action bar and menu for status, tag, release, governance (`change-control`, `gxp-impact`), Release Bundle/RTM, and archive. `followRename()` confirms and rewrites (1) Markdown path links & co-moved own links, (2) `[[wikilinks]]` & bare image/file names (skipping catalog blocks via `withoutCatalogLists`), (3) `.plan.json` refs via `parsePlan`/`printPlan`, (4) CSV registry path cells preserving status/notes, (5) paths in the comments of SSL scripts and data sources, which are where `ssl/lexicalTokens` says (the grammar's where no server answers; `linksTo` in `src/view/linksTo.ts`, ADR 0003), and on comment-only lines of SQL files, and (6) decision `supersedes:`/`superseded-by:`. `renameHeadingAcrossWorkspace()` and `renameTagAcrossWorkspace()` rewrite `#anchor`/`[[Doc#Heading]]` and `#tag` references safely across workspace Markdown.
- **Document checks, cached audit, and non-SSL validation (`REQ-18`):** `docChecks()` inspects missing project files, stale/missing catalogs, broken links/wikilinks, missing ticket specs/plans/sources, unlinked tickets, open questions on done tickets, reciprocal ADR links, and governance/approval gaps. `docAudit()` caches per-file parses (incorporating live unsaved `dirtyBuffers` from `useDocAudit`) and checks unused images across `attachmentsFolder` + ticket bundle `attachments/`, open tasks on active docs, broken `#heading`/`[[Doc#Heading]]` anchors, ADR 0008 tables (skipping `schema/`), YAML frontmatter syntax, duplicate headings, `#L` code citation drift, SQL-vs-schema-doc drift, undocumented SQL/DS table references, orphan docs (kept out of Docs `With issues` filter), and stale/review-due docs (`staleDocChecks`). `docs/exports/` and `docs/templates/` (plus configured `templatesFolder`) remain excluded from Docs sidebar/catalogs and `docAudit` YAML/table/duplicate-heading hygiene while still scanned for image references so exports and templates do not trigger false unused-attachment warnings. `docCheck.ts` publishes live Problems markers for ADR 0008 tables (`trackDoc`), JSON (`trackJson`), TOML via backend `tomlProblem()` (`trackToml`), and well-formed XML (`trackXml`) (ADR 0015, 0018).
- **Governance approvals, IQ/OQ/PQ test runs, exports, and legacy imports (`REQ-19`..`REQ-22`):** `recordDocApproval()` stamps `status: approved`, `approved-by`, `approved-date`, `effective-date`, optional bumped `version`, `change-control`, and `review-due`, and appends an ADR 0008-compliant `## Revision History` row (cols 1-3 <= 20, Summary <= 100 rendered chars). `generateTestExecutionProtocol()` builds ADR 0008-compliant IQ/OQ/PQ run docs pre-populated from `plan.tests`, ticket checklists, `testScripts`, and HEAD Git SHA, using `frontMatter.ts:quoteYamlText` for YAML 1.1/1.2 safety, checking `start()` success, and guarding `startRoot` across prompts/async calls; `parseTestRunDocument()` + `isTestRunStale()` feed `evaluateTicketReadiness()`, `openReleaseReadiness()`, packets, and RTMs. `exportDocAs()` expands transclusions (`depth <= 2`, cycle-guarded), transforms GFM footnotes, and exports rich inline-styled HTML clipboard, Jira wiki markup, standalone HTML (with base64 images & Mermaid SVGs), hidden-iframe Print/PDF, and zero-dependency OpenXML `.docx` (`markdownToDocx()` with Mermaid PNG & SVG/WebP rasterization, TOC, headers/footers, core properties). What a release or manifest holds comes from `releaseContents()` (`releaseContents.ts`, ADR 0065): the files of the commits whose message has the whole ticket key (a merge against its first parent), and code the documents link to; `gitMovesSince` finds the name a file has now; uncommitted files, files that are gone, tickets with documents only and tickets with nothing known are named. Release exports show a registry's rows as lines, unclipped (ADR 0134), in Stakeholder Ticket Release Packets (`HTML`/`MD`/`DOCX`), Deployment Manifests (`MD`/`CSV`/`HTML`/`DOCX` with FK-topological `assembleDeploymentRunbook()` and `detectChecksumDrift()`), Multi-Ticket Release Bundles & Release Notes (with optional Git tag range), and ADR 0008-compliant Requirements Traceability Matrices (`CSV`/`MD`/`HTML`/`DOCX`, clipping via `cellText`/`shownLength`). Under Read-Only Primary (ADR 0056), read-only **Release Readiness…**, **Copy HTML/Jira**, **Print/PDF**, and browser Blob downloads remain accessible, while desktop (`inApp`) workspace-writing exports and `.docx` exports to read-only destinations are disabled and guarded early before overwrite prompts or rasterization. `importLegacyDoc()` and `importDocxDrop()` convert `.docx` (via pure-TS `parseDocxToMarkdown()` extracting images, `<mc:AlternateContent>`, ordered lists, Track Changes `==ins==`/`~~del~~`, and QA comments `[^comment-id]`), `.html`, and `.md` into workspace Markdown with ADR 0009 conflict prompts, into a folder that holds the project's pages, with the pictures where the pages beside keep theirs (`src/shared/importedDocs.ts`) and formulas as `$…$` or `$$…$$` (`src/shared/wordFormula.ts`, ADR 0124), `startRoot` guards, and pre-overwrite `"import"` history snapshots.

---

## 3. Contracts, Settings & Knobs

### Settings & User-Facing Knobs

| ID | Knob | Default | Behavior |
| --- | --- | --- | --- |
| `KNOB-01` | `project.toml` | defaults | `[project]` name/desc, `[folders]` `docs`/`schema`/`tests`/`code`, `[agent]`, `[style]` (ADR 0006). |
| `KNOB-02` | `activeTicket` | `""` | Workspace active ticket coordinating Docs `This ticket` mode, Agent, Git, Search, and Graph. |
| `KNOB-03` | `templatesFolder` | `""` | Relative folder excluded from `Docs` plain listing & `docAudit` hygiene (still scanned for images). |
| `KNOB-04` | `attachmentsFolder` | `""` | Relative folder scanned by `docAudit` for unused images and used by `.docx` export/import. |
| `KNOB-05` | `docs.workSort` | `"status"` | Persisted Work ticket sort (`status`\|`key`\|`title`); `key`/`title` disable done folding. |
| `KNOB-06` | Docs mode filter | `"all"` | Funnel menu toggles `all`\|`active`\|`ticket`\|`problems`, release, `#tag`, and text (ADR 0050). |
| `KNOB-07` | `ssl-studio.folded` | `[]` | `localStorage` persisted fold state for Docs sections, kinds, tickets; ignored in selftest. |
| `KNOB-08` | `docs.lastApprover` | `""` | Persisted default approver / executor in `recordDocApproval` and IQ/OQ/PQ protocols. |
| `KNOB-09` | `exportDocx` opts | `hf:true` | Optional `toc`, `headerFooter` (default `true`), `meta`, `mermaidPngs`, `rasterizedImages`. |
| `KNOB-10` | `onConflict` | `"copy"` | `importDocFile`/`importDocxBytes` mode (`prompt`\|`overwrite`\|`copy`); UI passes `"prompt"`. |
| `KNOB-11` | `DOC_LIMIT` caps | `500`/`2000` | Sorted caps (`DOC_LIMIT=500`, `SCHEMA=2000`, `TICKET_FILES=25`, `CATALOG=1000`). |
| `KNOB-12` | `markChanged` | Prompt | `mergeManifest` `markChangedAfterDone` prompted when verified/migrated SHA-256 drifts. |

### Contracts & Source-Invariant Guards

Cross-cutting workspace, settings, shell, local-history, search, and Markdown editor contracts live in [multi-root-workspaces.md](multi-root-workspaces.md), [settings-themes-and-customizations.md](settings-themes-and-customizations.md), [shell-chrome-menus-and-navigation.md](shell-chrome-menus-and-navigation.md), [local-history-and-snapshots.md](local-history-and-snapshots.md), [search-and-replace.md](search-and-replace.md), and [markdown-live-preview-and-inspector.md](markdown-live-preview-and-inspector.md). Feature-specific contracts and existing source-invariant guards:

| ID | Surface | Invariant |
| --- | --- | --- |
| `CTR-01` | ADR 0008 tables | <=4 cols/width on docs, RTM, IQ runs, approvals and releases; packets and manifests clip nothing. |
| `CTR-02` | ADR 0031 catalogs | Zero silent `INDEX.md` writes; `followNames`/`followPaths` skip `<!-- catalog -->` blocks. |
| `CTR-03` | ADR 0033 specs | Specs live only in `docs/specs/`; `design/*.plan.md` pairs with `.plan.json`; no `.spec.md`. |
| `CTR-04` | Text-first edits | `put()`/`editDocFrontMatter` edit live open models via `applyText` + `save(k, {format:false})`. |
| `CTR-05` | YAML fidelity | `withFrontMatter`/`addToFrontMatterList` refuse multi-line/unclosed YAML via `frontMatterRefusal`. |
| `CTR-06` | Path/RO security | Primary owns Docs; backend enforces `assertWritable`, `isInsideWorkspace`, browser restrictions. |
| `CTR-07` | Async root guard | `useProject`, `useDocAudit`, `Docs`, `projectDocs` guard `startRoot`, `workspaceKey`, and `epoch`. |
| `CTR-08` | Safe refactors | Rename/archive move files before status update, clear `activeTicket` first, re-read buffers. |
| `CTR-09` | Bulk invariants | `isBulkSelectable` excludes `project`/catalogs; `drawnSelectable` uses observer; tracks `failed++`. |
| `CTR-10` | Quiet UI & marks | `Docs.tsx` uses `<FilterBox>`, funnel, `.docs-filter-chips`, `<DocMark>`, `RowMenu` guards. |
| `CTR-11` | DOCX hardening | Pure-TS ZIP caps (`32M`/`64M`/`2048`), O(n) `indexTags`, `MAX_INLINE_DEPTH=100`, safe links/media. |
| `CTR-12` | Import/Export | `20 MiB` cap on imports/exports; pre-overwrite `"import"` snapshot; `changingOnDisk`/`revert`. |
| `CTR-13` | Public hygiene | Zero private STARLIMS code, hosts, staff names, credentials, or legacy demo IDs (`AGENTS.md`). |

---

## 4. State Model, Key Flows & Failure Modes

### Key Flows & State Transitions

| ID | Flow | Transitions |
| --- | --- | --- |
| `STATE-01` | Project setup | Unconfigured -> `setupPreview` -> `setupProject` -> Configured -> `undoSetup` (untouched only). |
| `STATE-02` | Doc list & audit | `root`/`treeVersion`/edits -> `docs()` (`150ms` quiet, `1s` at most) & `docAudit()` (`700ms`). |
| `STATE-03` | Ticket lifecycle | Active (`open`/`in progress`/`waiting`) -> `done`/Closeout -> `archive/` -> Unarchive or Trash. |
| `STATE-04` | Catalog sync | File/status change -> `catalog.stale = true` -> manual `Update` or Agent diff -> synced. |
| `STATE-05` | Multi-select | `Ctrl`/`Shift` click -> `selectedPaths` pruned by `shown()`, reset on root switch -> `Esc` clears. |
| `STATE-06` | Rename follow | Save dirty -> `rename` -> `fileRenamed` -> update `activeTicket` -> confirm & rewrite 5 ref kinds. |
| `STATE-07` | Doc import flow | Validate/parse -> if exists & `prompt`, choose `copy`/`overwrite` -> snapshot -> write & `revert()`. |
| `STATE-08` | Ticket import | Read CSV/JSON -> dedupe keys -> choose folder/flat -> create new or patch YAML/stub -> summary. |
| `STATE-09` | RowMenu & Rows | Roving `tabindex`, type-ahead (`700ms`), `RowMenu` clamp/flip, `menu.keep` focus & `resize` close. |

### Failure Modes & Error Handling

| ID | Failure | Behavior |
| --- | --- | --- |
| `ERR-01` | Broken TOML | Malformed `project.toml` falls back to defaults, shows warning banner, locates via `tomlProblem`. |
| `ERR-02` | Read-only Primary | Shows lock banner, keeps Readiness & read-only exports live, blocks desktop/workspace mutations. |
| `ERR-03` | YAML refusal | Unclosed `---` or multi-line YAML scalars refuse silent mutation and report `frontMatterRefusal`. |
| `ERR-04` | Broken catalog | Missing `<!-- /catalog -->` keeps trailing lines and warns; open code fence warns with line. |
| `ERR-05` | Symlink escape | Symlinks escaping workspace are never read/written in `listDocs`, `setupProject`, `undoSetup`, `docx`. |
| `ERR-06` | Damaged DOCX | Missing `word/document.xml` or >100 nesting throws before touching disk; truncated ZIP warns. |
| `ERR-07` | Oversize/bad ext | `readExport`/`importDocFile`/`importDocxBytes` reject >20 MiB or unsupported extensions cleanly. |
| `ERR-08` | Browser host lock | Browser host (`restricted()`) refuses out-of-workspace `readExport` and `importDocFile` paths. |
| `ERR-09` | Archive collision | Archive/unarchive/rename check collisions & dirty saves first; Layout 2 move rolls back on fail. |
| `ERR-10` | Manifest race | `updateManifest` aborts if `files.csv` changed while the checksum-drift dialog stood open. |
| `ERR-11` | Folder cap hit | Exceeding `DOC_LIMIT`/`SCHEMA_DOC_LIMIT` truncates deterministically and shows truncation banner. |
| `ERR-12` | Export/HTML XSS | `sanitizeRendered`, CSP meta, sandboxed print, CSV formula guard, no raw `.svg` import writes. |

---

## 5. Design Deltas

| Date | Area | Change | Reason |
| --- | --- | --- | --- |
| 2026-12-04 | Living spec | Initial draft | Brownfield Phase 1 draft for Wave 3 #2; awaiting Q1-Q5 confirmation before Phase 2. |
| 2026-12-04 | Q1-Q5 & B1-B10 | Spec promoted | User confirmed Q1-Q5 & 25 inferred rules; queued B1-B10 & WCAG AA Docs contrast ratchets. |
| 2026-12-04 | Pass 1 QA D1-D6 | Ratchet 6 defects | Fixed narrow badge crush, folder contrast, RO export gates, pipe/HTML clip, root guards & D6. |
| 2026-12-04 | Pass 2 QA D7-D8 | Ratchet 2 defects | Hide empty desktop RO Inspector More menu and guard exportDocAs/command pickers on root switch. |
| 2026-12-04 | Pass 3 QA D9-D10 | Ratchet 2 defects | Guard exportReleaseBundle both-artifact write and bulkBundleOrRtm picker against root switch. |
| 2026-12-04 | Pass 4 CTR-07 | Holistic guards | Ratchet D11-D12 and all remaining projectDocs/Docs async writers & bulk loops for root switch. |
| 2026-12-04 | Pass 5 QA D13-15 | Menu/active guard | Guard pickActiveTicket, trashTicket, Docs menus, RowMenu auto-close, and 7 doc command pickers. |
| 2026-12-04 | Pass 6 QA PASS | Promoted Active | Fresh Pass 6 qa-evaluator PASS (68/68); 4,953 Bun 1.4.4 tests, 30/30 mutations, 4-pt visual. |
| 2026-12-06 | Cycle 2 C2-D1..12 | Hardening ratchet | Fixed nested-RO setup/undo/import/Docs/MenuBar, linksTo, templatesFolder, reset, RowMenu & AA. |
| 2026-12-06 | Cycle 2 QA Pass 2 | Ratchet C2-P2-1..5 | Fix badge CSS cascade, MenuBar/Docs RO parity, nested import anchor & Docs workspaceKey guards. |
| 2026-12-14 | Cycle 3 C3-D1..12 | Hardening ratchet | Hardened export HTML/CSP/CSV, SVG/docx/.git/proto guards, epoch/peer/RO/IME & 3-OS CI hygiene. |
| 2026-12-14 | Cycle 3 Pass 2 | Ratchet C3-P2-1..4 | Quote-aware inlineExportStyles, null-proto imageType/docx, ADS/UNC/.git, epoch & RO commands. |
| 2026-12-14 | Cycle 3 Pass 4 | Ratchet C3-P3-1..3 | Guard two-step ticket renames/unarchive/bulk archive, RO ticketFolder, HTML5 tag-name scan. |
| 2026-12-14 | Cycle 3 Pass 5 | Ratchet C3-P4-1..3 | Guard bulkArchive, createTicketFolder, archiveSpecOrDecision, followPlanPaths & all catches. |
| 2026-12-14 | Cycle 3 Pass 6 | Ratchet C3-P5-1..3 | Guard follow/SQL modals, editDocFrontMatter/ER/newPlan/templater resets & docs/STATE.md RO. |
| 2026-12-14 | Cycle 3 Pass 7 | Ratchet C3-P6-1..4 | Guard import-mermaid-plan, pickTemplate, createWithText/project create & docAudit microtasks. |
| `2026-12-22` | Release contents | Commits and links | From code that documents mention; a changed script was missing (ADR 0065). |
| `2026-12-22` | Readiness | After-turnover list | `verified` / `migrated` come after a turnover and do not hold it up. |
| `2026-12-22` | Ticket import | Difference shown | State was changed unseen, a new description unsaid; comments added (ADR 0066). |
| `2026-12-23` | Release exports | Merges and renames | They were left out unsaid; a ticket nothing is known of is not called ready (ADR 0065). |
| `2026-12-23` | Ticket import | Whole comments | A comment was dropped when its words stood anywhere in the ticket (ADR 0066). |
| `2026-12-23` | Release exports | More read and said | SQL behind a guard, other folders, files without a list, links to removed scripts (ADR 0065). |
| `2026-12-23` | Ticket import | Open fence is closed | A `Take` of the next export removed what was written below it (ADR 0066). |
| `2026-12-23` | New code file | Ending checked | `.ssl` for a data source is refused, and the right command is named. |
| `2026-12-23` | Ticket import | Checklist | Acceptance criteria become `What done looks like` at the first import (ADR 0070). |
| `2026-12-23` | Ticket import | Numbered lists | Every item was numbered 1; sub-items now stand under their item. |
| `2026-12-23` | Readiness | Blocked is waiting | A blocked ticket was struck through, and what it blocked was called ready (ADR 0070). |
| `2026-12-23` | Questions | Promoted | A question whose answer became a decision is `answered`, with the date (ADR 0070). |
| `2026-12-23` | Release exports | Git asked at once | Six tickets at a time, not one after another. |
| `2026-12-23` | Release exports | Calls are named | What a release calls and does not hold is a warning; nothing is added (ADR 0065). |
| `2026-12-23` | Ticket import | Names by setting | `importCommentNames`, off, writes who made a comment beside its time (ADR 0066). |
| `2026-12-24` | List of documents | Waited for quiet | While files kept changing, a document that was there did not show in Docs. |
| 2026-12-25 | Words for a status | Ours only | The project's own words are offered, and what the app sets is written in them. |
| 2026-12-25 | SQL comments | Dropped | What a DBA wrote of a table or a column stands in the document made from it. |
| 2026-12-25 | Related tickets | "related: (both)" | A relation is said in words: blocks, waits for, related. |
| 2026-12-25 | `#word` in imports | Became a tag | It is escaped: a word behind `#` in another system's text is no tag here. |
| 2026-12-25 | Marked done | Jumped away | A ticket keeps its place while the pointer is on the list (ADR 0084). |
| 2026-12-25 | Missing index | Told in Docs | Only an index that is out of date is; that a folder has none is in Health (ADR 0031). |
| 2026-12-25 | New script | Name of a file | `Category.Name` makes the script in its category's folder. |
| 2026-12-25 | Closing a ticket | Always all passed | What it says of readiness is so: what stands in the way, or what is worth knowing. |
| 2026-12-25 | New document | Cursor on its title | The cursor stands under the heading. |
| 2026-12-25 | Source of tables | Said at each table | It is said once, above the first. |
| 2026-12-25 | SQL in front | Folder to look in | The file in front is offered first, wherever it lies. |
| 2026-12-25 | Release notes | All SQL applied | They name the files that change the database, and none that only add rows (ADR 0065). |
| 2026-12-25 | Before it goes out | How many things | The notice says which things to look at. |
| 2026-12-25 | In review | Beside in progress | A project's own `in review` no longer takes `in progress` off the list of statuses. |
| 2026-12-25 | Imported code | Stays as it was | Code in a quote, a list or by its indent, and addresses, gain no backslash and no fence. |
| 2026-12-25 | REQ-09 import | File list | An export is picked from the files here, and leads to what it brought in. |
| 2026-12-25 | REQ-09 again | Three-way | What an export said last is remembered as signs, so work done here is not undone. |
| 2026-12-25 | REQ-09 `Esc` | Kept as mine | Only the button settles a ticket; `Esc` goes back to the list. |
| 2026-12-25 | REQ-01 panel | + and … | "+" makes new documents; import, export and catalogs are under "…". |
| 2026-12-25 | REQ-08 ticket | Not in settings | It is one person's and kept on this computer: no change to commit (ADR 0087). |
| 2026-12-25 | REQ-14 tables | Not on tickets | A ticket is in somebody else's words; the shape of its tables is not corrected. |
| 2026-12-25 | REQ-09 comments | Dropped unsaid | A cell that does not say who and when comes in whole (ADR 0089). |
| 2026-12-25 | REQ-09 columns | Dropped unsaid | A column that holds something and is not read is named after the import (ADR 0089). |
| 2026-12-25 | REQ-09 form | Asked each time | New tickets are folders or files as those here are; only a project without any is asked. |
| 2026-12-25 | REQ-09 finished | Open unsaid | A finished ticket with an open criterion is named in the list, the review and after taking. |
| 2026-12-25 | REQ-02 rows | Counts of nothing | A title has the room: `0/5`, no files and "waiting" are in the tooltip; "1 open" shows. |
| 2026-12-25 | REQ-02 registries | One folder | Tables in the project's own `registry` or `registries` folder are listed too. |
| 2026-12-25 | REQ-01 setup | Usual names | The folders that are there are taken and named; no second tests folder is made. |
| 2026-12-25 | REQ-14 registries | Home folder | Where all lie in the project's own folder, the heading says it and a new one goes there. |
| 2026-12-25 | REQ-08 active | Not on branch | The pin stays, says that the ticket is not among those here, and can clear it. |
| 2026-12-25 | REQ-18 checks | Series | Release notes and minutes, named by version or day in a folder, are not called unreferenced. |
| 2026-12-25 | REQ-12 decisions | Home folder | One goes where the project numbers its own (`docs/adr`), in the form of the last one there. |
| 2026-12-25 | REQ-12 decisions | About code | From the palette only selected code is named; "about this code" names the cursor's line. |
| 2026-12-26 | Exports | In project only | In the app they go anywhere on the disk, by the browse dialog (ADR 0092). |
| 2026-12-26 | Docs | List by folder | Project documents stand under their folders, and decisions with numbers by their numbers. |
| 2026-12-26 | Docs | One fold button | It shuts all groups or opens them. Two took the panel's name away in a narrow window. |
| `2026-12-26` | Word file has come | Written over | One that came while the export was made is asked about, in the project as outside it. |
| `2026-12-26` | Folder takes no file | A temporary name | It says that you are not allowed to make files there, or that a program holds the file. |
| `2026-12-26` | Link to nothing yet | Written over | An export follows it, and one that leads in a circle is said. |
| `2026-12-26` | Import | Four fixed folders | The open file goes in, beside the source or elsewhere, and its links lead on (ADR 0097). |
| `2026-12-26` | Import, unsaved | Saved text only | A file with something typed in it is saved first, or not imported. |
| `2026-12-26` | Not Markdown | Not mentioned | Word files and pages are in the Docs panel, and are imported from there (ADR 0097). |
| `2026-12-26` | Links of a move | All offered | Only a link that led somewhere is offered to follow, and the question names it (ADR 0097). |
| `2026-12-26` | “Done when” | Not a list | An export's list under those words is taken for what done looks like. |
| `2026-12-26` | Tickets' commits | Read each time | They are read again after a commit; those of a ticket that has none yet, each time. |
| `2026-12-27` | Folder not set up | A strip, each time | It is one quiet line in the Docs panel, and nothing brings it up elsewhere (ADR 0102). |
| `2026-12-27` | Folder not set up | Three warnings | A project's files that are not there are named in a project only (ADR 0102). |
| `2026-12-27` | Active, closed out | A notice each time | The title bar and the ticket show it; what was not written is said (ADR 0103). |
| `2026-12-27` | Read-only folder | Offered files | What cannot be made there is not offered (`REQ-02`). |

---
| `2026-12-27` | Two releases | Read as one name | "6.3.1, 6.5.0" is two releases in Health, the filter, bundles and the overview; an import keeps both. |
| `2026-12-27` | Registry fault | Two signs on its row | One sign for one fault. |
| `2026-12-27` | No catalog | Missed in any project | Missed only where another folder of the project has one (0108). |
| `2026-12-27` | Import tickets | By name | The export that has come last is offered first. |
| `2026-12-27` | New document | Folder was typed | The browse dialog, from the docs folder on; a new file of a ticket too (0092). |
| `2026-12-27` | Release with a comma | Cut in two | A field is more than one release only where all its parts are numbered alike. |
| `2026-12-27` | Two named releases | Read as one | Names that a comma does not tell apart have a semicolon: "Spring 2026; Summer 2026". |
| `2026-12-27` | Due date | Dropped | It is the property `due`: a day where only one can be meant, else as written (`REQ-09`). |
| `2026-12-27` | Jira's tables | Rows without blanks | Rows are written as the heading is; earlier imports show no difference (`REQ-09`). |
| `2026-12-27` | Jira table, no head | Lines with bars | Its first row is the heading, as with a table from a page (`REQ-09`). |
| `2026-12-27` | List under a step | A list of its own | Word files and pages keep it under the step, and the numbers go on (`REQ-22`). |
| `2026-12-27` | Import a document | Browsed each time | The project's Word files and pages are offered first, the newest on top (`REQ-22`). |
| `2026-12-27` | A ticket's due date | Not in the export | `due` stands in the head of the Word export and is offered as a property (`REQ-20`). |
| `2026-12-27` | Steps in Word | From 1 after a text | They go on as Word counts them. A text or a table between two points belongs to its step. |
| `2026-12-27` | List Bullet 2 | Flat | Under its step, also in a pasted page. A list there begins with its own number. |
| `2026-12-27` | Break in a Jira cell | The table broke | It is one table, with `<br>` in the cell. A bar in code there is part of the cell, too. |
| `2026-12-27` | Word's `~$` files | Offered, on top | Not offered, neither for documents nor for tickets. |
| `2026-12-27` | Due “26-12-21” | 2021-12-26 | Left as it is written: it may be a day in 2026 or in 2021. |
| `2026-12-27` | Paragraphs in a list | Words ran together | Each paragraph of a point is one, and in a cell a line of its own. |
| `2026-12-27` | Ticket opened again | New criteria lost | A second list of criteria comes into the checklist, unticked; a withdrawn one does not (`REQ-09`). |
| `2026-12-28` | Older tickets | A note for each | Keys below all that are kept here are one line in Health (`REQ-09`). |
| `2026-12-28` | Finished ticket | New words unsaid | Where the export asks for something else, the import says so by name (`REQ-09`). |
| `2026-12-28` | Exported page | Two titles | The heading that a document opens with is the page's title; the file's name is not added (`REQ-20`). |
| `2026-12-28` | Turnover, a dot | Script not here | Calls into a category with a dot in its name are found (`REQ-20`). |
| `2026-12-28` | Called by name alone | Told as missing | A script of a category with a dot is found without a procedure in the call, too (`REQ-18`). |
| `2026-12-28` | Old dotted category | Not told | An `:INCLUDE`, a class or a call with a category's old name is told, with the new one (`REQ-18`). |
| `2026-12-28` | Vendor's category | Told as ours, gone | `Rain.Hours` beside an own `Rain` is not ours once a call shows it is a category (`REQ-18`). |
| `2026-12-28` | Exported title | Marks of Markdown | Words only, and a link in the page that leads to the title still does (`REQ-20`). |
| `2026-12-28` | Name still written | Told as not here | A name that ends in a dot is on its way, and is not told (`REQ-18`). |
| `2026-12-28` | Release's calls | All of that name | Only the script that is called by its whole name; one among the documents is none (`REQ-21`). |
| `2026-12-28` | Copy by a ticket | Taken for a script | Nothing among the documents is a script, so one that is gone is told (`REQ-18`). |
| `2026-12-28` | Vendor's script | Told as ours, gone | One name that ours has too says nothing, unless the server led the call to ours (`REQ-18`). |
| `2026-12-28` | Renamed category | Not told | Told with every call left behind, once the server led one of them to a script there (`REQ-18`). |
| `2026-12-28` | Included procedure | Told as not here | A call that the server resolved is right where its script is here (`REQ-18`). |
| `2026-12-28` | Category lost a dot | No hint | An `:INCLUDE` by the old name has the script that is here; a call may be a procedure (`REQ-18`). |
| `2026-12-28` | Anchors on a page | Two were the same | A heading that says what the title says has the anchor that a link leads to (`REQ-20`). |
| `2026-12-28` | Formulas exported | In pieces, one row | The page has them as MathML, a matrix and `\,` as well, and the browser draws it (`REQ-20`). |
| `2026-12-28` | Aligned columns | All on the left | A side given to a column holds in the page, in rich copies and in Word, heads too (`REQ-20`). |
| `2026-12-28` | Links copied | To this computer | A rich copy has only whole addresses as links; any other link is its words (`REQ-20`). |
| `2026-12-28` | Pictures from Word | In the first folder | They go to the attachments of the folder that the document goes to (`REQ-22`). |
| `2026-12-28` | Code back from Word | Table of one cell | It and callouts come back as such; a picture or remark put in stands behind it (`REQ-22`). |
| `2026-12-28` | Question of a move | Named the first file | It names the file that a link leads to, and says that it has moved (`REQ-17`). |
| `2026-12-28` | Word and back | Folds, sides lost | A callout's fold sign and a column's side come back, and code in c# and .net (`REQ-22`). |
| `2026-12-28` | Below code in c# | Taken for code | The block ends where it does in the document, and a chart below it is drawn (`REQ-20`). |
| `2026-12-28` | Links on paper | Led to the app | A link with no whole address is only its words; those to the page's headings stay (`REQ-20`). |
| `2026-12-28` | Formula of two lines | One line on paper | Each line stands by itself, with its colour and size (`REQ-20`). |
| `2026-12-28` | Folders offered | The app's own | Those that hold the project's pages, the last used and the fullest first (`REQ-22`, ADR 0124). |
| `2026-12-28` | Pictures from Word | In the attachments | They go where the pages beside have theirs, with plain links in a project of plain links (`REQ-22`). |
| `2026-12-28` | Formulas of Word | Left out, unsaid | They come in as `$…$` or `$$…$$`; one that cannot be drawn is plain text and is named (`REQ-22`). |
| `2026-12-28` | Pictures of HTML | Could be older ones | A page shows its own, also where a file of that name lies beside the original (`REQ-22`). |
| `2026-12-28` | A newer export | All that differs | Only what the export changed is listed; what changed only here is one quiet line (`REQ-09`). |
| `2026-12-28` | What export lacks | Was forgotten | A part without a column keeps what an earlier export said; an empty one says none (`REQ-09`). |
| `2026-12-28` | Ticket made anew | Old export known | It begins anew, and what the next export has beyond it is listed (`REQ-09`). |
| `2026-12-28` | New description | Could be passed over | Without "What is asked" in the ticket it is offered under a new one (`REQ-09`). |
| `2026-12-29` | Registry in release | Six columns wide | Each row is a line that begins with its name, uncut (`CTR-01`, ADR 0134). |
| `2026-12-29` | Signs in a registry | Read as marks | A cell with a sign of Markdown or HTML is written as code (`CTR-01`, ADR 0134). |
| `2026-12-29` | Embed as code | Other text in HTML | `![[a.png]]` in inline code is exported as it is written (`REQ-20`). |
| `2027-01-02` | Links as code | Changed in a packet | An example of a link keeps its address; code under an item loses what its fence is set in (`REQ-22`). |

## 6. Verification & Traceability

All 68 requirements, knobs, contracts, state flows, and failure modes passed independent `qa-evaluator` verification (Cycle 3, 2026-12-14) under the Default-FAIL contract.

| ID | Status | Proof Kind | Proof |
| --- | --- | --- | --- |
| `REQ-01` | `PASS` | Unit + FSM | `test/workingDocsAssurance.test.ts`, `test/project.test.ts` |
| `REQ-02` | `PASS` | View + Contrast | `test/workingDocsViewAssurance.test.ts`, `test/filtersAndMarks.test.ts` |
| `REQ-03` | `PASS` | Unit + Contrast | `test/workingDocsAssurance.test.ts`, `test/workingDocsViewAssurance.test.ts` |
| `REQ-04` | `PASS` | Unit + Contrast | `test/workingDocsAssurance.test.ts`, `test/workingDocsViewAssurance.test.ts` |
| `REQ-05` | `PASS` | Unit + Pairwise | `test/workingDocsAssurance.test.ts`, `test/ticketBundle.test.ts` |
| `REQ-06` | `PASS` | Unit + Pairwise | `test/workingDocsAssurance.test.ts`, `test/ticketShapes.test.ts` |
| `REQ-07` | `PASS` | View + Ratchet | `test/workingDocsViewAssurance.test.ts`, `test/r7cDocsHealthWorkflows.test.ts` |
| `REQ-08` | `PASS` | Unit + View | `test/workingDocsAssurance.test.ts`, `test/workingDocsViewAssurance.test.ts` |
| `REQ-09` | `PASS` | Unit + Contract | `test/workingDocsAssurance.test.ts`, `test/adf.test.ts` |
| `REQ-10` | `PASS` | Unit + FSM | `test/workingDocsAssurance.test.ts`, `test/folderCatalogs.test.ts` |
| `REQ-11` | `PASS` | Unit + Contract | `test/workingDocsAssurance.test.ts`, `test/folderCatalogs.test.ts` |
| `REQ-12` | `PASS` | Unit + View | `test/workingDocsAssurance.test.ts`, `test/workingDocsViewAssurance.test.ts` |
| `REQ-13` | `PASS` | Unit + Contract | `test/workingDocsAssurance.test.ts`, `test/projectDocs.test.ts` |
| `REQ-14` | `PASS` | Unit + View | `test/workingDocsAssurance.test.ts`, `test/workingDocsViewAssurance.test.ts` |
| `REQ-15` | `PASS` | Pairwise + FSM | `test/workingDocsAssurance.test.ts`, `test/workingDocsViewAssurance.test.ts` |
| `REQ-16` | `PASS` | View + FSM | `test/workingDocsViewAssurance.test.ts`, `test/pass4MainLowsDocs.test.ts` |
| `REQ-17` | `PASS` | View + Contract | `test/workingDocsViewAssurance.test.ts`, `test/r7cDocsHealthWorkflows.test.ts` |
| `REQ-18` | `PASS` | Unit + View | `test/workingDocsAssurance.test.ts`, `test/workingDocsViewAssurance.test.ts` |
| `REQ-19` | `PASS` | Unit + View | `test/workingDocsAssurance.test.ts`, `test/workingDocsViewAssurance.test.ts` |
| `REQ-20` | `PASS` | Unit + Pairwise | `test/workingDocsAssurance.test.ts`, `test/workingDocsViewAssurance.test.ts` |
| `REQ-21` | `PASS` | Unit + Pairwise | `test/workingDocsAssurance.test.ts`, `test/workingDocsViewAssurance.test.ts` |
| `REQ-22` | `PASS` | Unit + Pairwise | `test/workingDocsAssurance.test.ts`, `test/docxAndExport.test.ts` |
| `KNOB-01` | `PASS` | Unit + Contract | `test/workingDocsAssurance.test.ts`, `test/project.test.ts` |
| `KNOB-02` | `PASS` | Unit + View | `test/workingDocsAssurance.test.ts`, `test/workingDocsViewAssurance.test.ts` |
| `KNOB-03` | `PASS` | Unit + Audit | `test/workingDocsAssurance.test.ts`, `test/r6DocsLifecycle.test.ts` |
| `KNOB-04` | `PASS` | Unit + Audit | `test/workingDocsAssurance.test.ts`, `test/pass3LowsDocs.test.ts` |
| `KNOB-05` | `PASS` | Pairwise | `test/workingDocsAssurance.test.ts`, `test/ticketShapes.test.ts` |
| `KNOB-06` | `PASS` | Pairwise + FSM | `test/workingDocsAssurance.test.ts`, `test/workingDocsViewAssurance.test.ts` |
| `KNOB-07` | `PASS` | View + FSM | `test/workingDocsViewAssurance.test.ts` |
| `KNOB-08` | `PASS` | View + Unit | `test/workingDocsViewAssurance.test.ts` |
| `KNOB-09` | `PASS` | Pairwise | `test/workingDocsAssurance.test.ts`, `test/r7aDocxExportsEngine.test.ts` |
| `KNOB-10` | `PASS` | Pairwise | `test/workingDocsAssurance.test.ts`, `test/r6ExportsAndDocx.test.ts` |
| `KNOB-11` | `PASS` | Unit + Ratchet | `test/workingDocsAssurance.test.ts` |
| `KNOB-12` | `PASS` | Unit + View | `test/workingDocsAssurance.test.ts`, `test/workingDocsViewAssurance.test.ts` |
| `CTR-01` | `PASS` | Unit + Ratchet | `test/workingDocsAssurance.test.ts`, `test/workingDocsViewAssurance.test.ts` |
| `CTR-02` | `PASS` | Unit + FSM | `test/workingDocsAssurance.test.ts`, `test/workingDocsViewAssurance.test.ts` |
| `CTR-03` | `PASS` | Unit + Ratchet | `test/workingDocsAssurance.test.ts`, `test/projectDocs.test.ts` |
| `CTR-04` | `PASS` | View + Contract | `test/workingDocsViewAssurance.test.ts`, `test/r7cDocsHealthWorkflows.test.ts` |
| `CTR-05` | `PASS` | Unit + Ratchet | `test/workingDocsAssurance.test.ts`, `test/pass3LowsDocs.test.ts` |
| `CTR-06` | `PASS` | Unit + Pairwise | `test/workingDocsAssurance.test.ts`, `test/workingDocsViewAssurance.test.ts` |
| `CTR-07` | `PASS` | View + Ratchet | `test/workingDocsViewAssurance.test.ts`, `test/r7cDocsHealthWorkflows.test.ts` |
| `CTR-08` | `PASS` | View + Contract | `test/workingDocsViewAssurance.test.ts`, `test/r7cDocsHealthWorkflows.test.ts` |
| `CTR-09` | `PASS` | View + FSM | `test/workingDocsViewAssurance.test.ts`, `test/pass4MainLowsDocs.test.ts` |
| `CTR-10` | `PASS` | View + Ratchet | `test/workingDocsViewAssurance.test.ts`, `test/filtersAndMarks.test.ts` |
| `CTR-11` | `PASS` | Unit + Security | `test/workingDocsAssurance.test.ts`, `test/r7aDocxExportsEngine.test.ts` |
| `CTR-12` | `PASS` | Pairwise + View | `test/workingDocsAssurance.test.ts`, `test/workingDocsViewAssurance.test.ts` |
| `CTR-13` | `PASS` | Hygiene | `test/workingDocsAssurance.test.ts`, `test/featureSpecs.test.ts` |
| `STATE-01` | `PASS` | Unit + FSM | `test/workingDocsAssurance.test.ts` |
| `STATE-02` | `PASS` | View + Async | `test/workingDocsViewAssurance.test.ts`, `test/keepAsking.test.ts` |
| `STATE-03` | `PASS` | View + FSM | `test/workingDocsAssurance.test.ts`, `test/workingDocsViewAssurance.test.ts` |
| `STATE-04` | `PASS` | Unit + FSM | `test/workingDocsAssurance.test.ts` |
| `STATE-05` | `PASS` | View + FSM | `test/workingDocsViewAssurance.test.ts` |
| `STATE-06` | `PASS` | View + Contract | `test/workingDocsViewAssurance.test.ts`, `test/r7cDocsHealthWorkflows.test.ts` |
| `STATE-07` | `PASS` | Pairwise | `test/workingDocsAssurance.test.ts` |
| `STATE-08` | `PASS` | Unit + Contract | `test/workingDocsAssurance.test.ts` |
| `STATE-09` | `PASS` | View + FSM | `test/workingDocsViewAssurance.test.ts`, `test/r8bPanelsAndMenus.test.ts` |
| `ERR-01` | `PASS` | Unit + Contract | `test/workingDocsAssurance.test.ts`, `test/project.test.ts` |
| `ERR-02` | `PASS` | Pairwise + View | `test/workingDocsAssurance.test.ts`, `test/workingDocsViewAssurance.test.ts` |
| `ERR-03` | `PASS` | Unit + View | `test/workingDocsAssurance.test.ts`, `test/workingDocsViewAssurance.test.ts` |
| `ERR-04` | `PASS` | Unit + Contract | `test/workingDocsAssurance.test.ts`, `test/pass4MainLowsDocs.test.ts` |
| `ERR-05` | `PASS` | Unit + Security | `test/workingDocsAssurance.test.ts` |
| `ERR-06` | `PASS` | Unit + Security | `test/workingDocsAssurance.test.ts`, `test/docxAndExport.test.ts` |
| `ERR-07` | `PASS` | Unit + Security | `test/workingDocsAssurance.test.ts`, `test/r1aBackendSecurity.test.ts` |
| `ERR-08` | `PASS` | Unit + Security | `test/workingDocsAssurance.test.ts`, `test/r1aBackendSecurity.test.ts` |
| `ERR-09` | `PASS` | View + Contract | `test/workingDocsViewAssurance.test.ts`, `test/r7cDocsHealthWorkflows.test.ts` |
| `ERR-10` | `PASS` | View + Async | `test/workingDocsViewAssurance.test.ts`, `test/pass4MainLowsDocs.test.ts` |
| `ERR-11` | `PASS` | Unit + View | `test/workingDocsAssurance.test.ts`, `test/workingDocsViewAssurance.test.ts` |
| `ERR-12` | `PASS` | Unit + View | `test/workingDocsAssurance.test.ts`, `test/workingDocsViewAssurance.test.ts` |

---

## 7. Open Questions & Ambiguities

None. Product-intent questions `Q1`–`Q5` and all 9 previously inferred behavior groups were confirmed by the user on 2026-12-04 and folded into Sections 2–4 above. Cycle 1 defects `B1`–`B10` & `D1`–`D15`, Cycle 2 defects `C2-D1`–`C2-D12` & `C2-P2-1`–`C2-P2-5`, Cycle 3 defects `C3-D1`–`C3-D12`, `C3-P2-1`–`C3-P2-4`, `C3-P3-1`–`C3-P3-3`, `C3-P4-1`–`C3-P4-3`, `C3-P5-1`–`C3-P5-3`, & `C3-P6-1`–`C3-P6-4` (quote-aware HTML5 export styling/CSP/sandbox/CSV formula guards, null-prototype media/image/encoding allowlists, SVG import refusal, symlinked-ancestor/ADS/UNC/`.git` confinement, comprehensive `workspaceResetEpoch()` guards across all two-step renames, bulk archives, follow-rename/SQL/templater/plan-import/command modals, `create`/`write`/`editDocFrontMatter`, `docAudit` microtasks, and catch blocks, peer sync & serialized overwrite locks, nested-RO `ticketFolder`/`STATE.md`/folder/command pre-flight checks, IME guards, and 3-OS CI hygiene), real Solid 2.0.3 `createRoot` mounts, and 27-theme Docs WCAG AA contrast are ratcheted in `test/workingDocsAssurance.test.ts` and `test/workingDocsViewAssurance.test.ts`.
