# Feature Specification: Markdown Live Preview & Inspector

**Status:** Active | **Area:** Markdown Authoring, Live Preview, Inspector & Templater | **Last Verified:** 2026-12-13

**Related Docs:** [ADR 0002](../adr/0002-text-is-the-source-of-truth.md), [ADR 0007](../adr/0007-design-is-held-to-a-standard-that-serves-starlims-work.md), [ADR 0008](../adr/0008-a-table-in-documentation-has-at-most-four-columns.md), [ADR 0009](../adr/0009-nothing-is-lost-or-destroyed-without-a-say.md), [ADR 0010](../adr/0010-everything-works-from-the-keyboard.md), [ADR 0017](../adr/0017-documents-link-to-each-other-and-the-links-are-kept-true.md), [ADR 0025](../adr/0025-documents-link-by-name-as-well-as-by-path.md), [ADR 0027](../adr/0027-folio-bento-shell-and-oklch-themes.md), [ADR 0028](../adr/0028-codemirror-live-preview-for-markdown.md), [ADR 0030](../adr/0030-ticket-bundle-folders-and-selective-docs-visibility.md), [ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md), [ADR 0034](../adr/0034-in-a-text-editor-sublime-texts-editing-keys-come-first.md), [ADR 0041](../adr/0041-the-live-editors-keys-and-markdowns-follow-settings.md), [ADR 0056](../adr/0056-multi-root-workspaces.md), [WORKING-DOCUMENTS.md](../WORKING-DOCUMENTS.md), [UI-DESIGN.md](../UI-DESIGN.md), [multi-root-workspaces.md](multi-root-workspaces.md), [settings-themes-and-customizations.md](settings-themes-and-customizations.md), [shell-chrome-menus-and-navigation.md](shell-chrome-menus-and-navigation.md), [code-editor-lsp-and-formatting.md](code-editor-lsp-and-formatting.md), [explorer-and-workspace-files.md](explorer-and-workspace-files.md), [source-control-and-review.md](source-control-and-review.md), [search-and-replace.md](search-and-replace.md), [local-history-and-snapshots.md](local-history-and-snapshots.md).

---

## 1. Purpose & Scope

Markdown Live Preview & Inspector turns `.md` and `.markdown` files into an Obsidian-grade, content-first authoring and reading workspace inside SSL Studio (ADR 0017, ADR 0028, ADR 0032). Authors write directly on a single CodeMirror 6 live surface (or drop into Monaco `Source` mode or distraction-free `Read` mode) backed 1:1 by Monaco's `ITextModel` (ADR 0002), while document metadata, frontmatter YAML, ticket work, readiness checks, schema usages, links, and section outlines live in the shared right-hand Document panel (`Info` | `Outline`).

**In scope:**
- Unified CM6 `Live` and `Read` views (`MarkdownLiveEditor.tsx`, `cmLivePlugin.ts`, `cmLiveShared.ts`, `cmLiveTable.ts`, `cmLiveCallout.ts`, `cmMermaid.ts`, `cmCodeHighlight.ts`, `cmCompletion.ts`, `cmKeymap.ts`, `cmTheme.ts`, `liveBridge.ts`, `mdOutline.ts`) and view-mode switching (`Source` | `Live` | `Read`) in `EditorGroup.tsx` / `src/shared/viewModes.ts`.
- Shared Markdown editing, table, fence, list, HTML-comment, HTML/TSV import, link, wikilink, tag, task, section-tree, citation, diff, and Templater logic (`src/shared/{markdownEdit,markdownTables,markdownFences,markdownText,markdownDiff,markdownLive,htmlComments,htmlToMarkdown,listIndent,docLinks,namedLinks,tags,tasks,docSections,docSelection,codeCitations,templater}.ts`), what a key does to bold and its like (`src/shared/markdownMarks.ts`), and where cursors are after somebody else's changes (`src/shared/textChanges.ts`).
- Source-mode Markdown link/completion/formatting parity (`markdownLinks.ts`, `markdownKeys.ts`, `markdownHtml.ts`, `markdownCode.ts`, `hoverPreview.ts`, `imageResolve.ts`).
- Right-hand Document panel (`MarkdownInspector.tsx`, `markdownBridge.ts`, Markdown `Info` | `Outline` tabs and section refactoring in `Objects.tsx`), Markdown `Palette.tsx` sections (Templater templates, callouts, blocks, kept snippets), and `src/view/templater.ts`.

**Non-goals (covered by sibling or later specs):**
- Working Documents sidebar tree, project indexing, audit/Health panel, and `.docx`/PDF/Jira export internals (Wave 3 #2).
- CSV/TSV spreadsheet grid (`TableView.tsx`, Wave 3 #3), Flowchart Plans (`PlanView.tsx`, Wave 3 #4), and Call Graph (`GraphView.tsx`, Wave 3 #5).
- Code editor LSP/Monaco lifecycle and SSL/SQL/Prettier formatter engine ([code-editor-lsp-and-formatting.md](code-editor-lsp-and-formatting.md)), shell chrome ([shell-chrome-menus-and-navigation.md](shell-chrome-menus-and-navigation.md)), Settings UI/persistence ([settings-themes-and-customizations.md](settings-themes-and-customizations.md)), and multi-root workspace management ([multi-root-workspaces.md](multi-root-workspaces.md)).

---

## 2. Current Behavior

| ID | Area | Requirement |
| --- | --- | --- |
| `REQ-01` | View modes | Markdown tabs switch cleanly across `Source`, `Live`, and `Read` on one model (ADR 0002, 0028). |
| `REQ-02` | Live reveal | Live view styles headings, marks, quotes, lists, tasks, HRs, escapes, and hides syntax off-cursor. |
| `REQ-03` | Live tables | GFM tables render as interactive grids with cell edit, nav, row/col ops, sort, TSV/CSV, and Raw. |
| `REQ-04` | Callouts | Obsidian callouts render as editable cards with type picker, title/body edit, fold, tasks, and Raw. |
| `REQ-05` | Code & Mermaid | Fences highlight via Monaco `.mtk*`, offer header actions, and render lazy Mermaid SVG + lightbox. |
| `REQ-06` | Media & Math | Images resolve, resize, paste/drop-save, and lightbox; `<details>` and lazy KaTeX math render live. |
| `REQ-07` | Links & Embeds | Links, `[[wikilinks]]`, `![[embeds]]`, `#tags`, tickets, and footnotes follow, hover, and jump. |
| `REQ-08` | Smart editing | Live view provides Sublime line ops, smart lists/paste, Explorer drop, bubble, and completion. |
| `REQ-09` | Commands | 7 rebindable `markdownKeys`, ToC upsert, fold/unfold all, heading link copy, and fence format work. |
| `REQ-10` | Content-first | Editor canvas shows prose first with a quiet strip; metadata lives in Document `Info` / `Outline`. |
| `REQ-11` | Properties | Inspector edits Document/Governance YAML via chips, pickers, dates, validation pills, and raw box. |
| `REQ-12` | Context cards | Inspector shows Ticket Work, Release Readiness, Linked Tickets, SQL Source, and Schema Usages. |
| `REQ-13` | Links panel | Links tab lists Backlinks, Outgoing (with broken Fix), and Unlinked Mentions (with one-click Link). |
| `REQ-14` | Outline panel | Markdown Outline shows heading tree, task progress, cursor/scroll sync, and section refactoring. |
| `REQ-15` | Templater | Templater runs workspace + built-in `<% tp.* %>` templates and populates Markdown Palette sections. |
| `REQ-16` | Focus & Stats | Heading/list folding, Status Bar word/task stats, and Reading Highlight (`markdownReadingHighlight`). |
| `REQ-17` | Export menu | Inspector toolbar exposes HTML/Jira copy, print/PDF, `.docx`, approval, and ticket packet exports. |
| `REQ-18` | Scroll sync | Cursor/top-line anchors persist across mode switches; split Live + Read groups stay scroll-synced. |

### Behavioral details

- **Unified CM6 Live & Read surface (`REQ-01`, `REQ-02`, `REQ-18`):** `EditorGroup.tsx` mounts one `MarkdownLiveEditor` for both `live` and `read` modes and reconfigures CM6 via `modeCompartment` without tearing down the editor. Every edit in CM6 writes line/column range edits to Monaco's `ITextModel` preserving CRLF/LF; external edits (Undo/Redo, Inspector, Search & Replace, Revert) flow back into CM6 via `externalSyncAnnotation` using surrogate-safe minimal diffs. `Ctrl+E` toggles `Live` (or `Source` when `livePreview === false`) and `Read` in the active group. When `settings.livePreview === false` and no explicit per-group override is set in this session, a persisted `"live"` default downgrades to `"source"` on open (manual `Live` pill clicks remain supported). Splitting a Markdown file to the side in Read mode (`split-markdown-read`) keeps scroll positions synchronized via `liveBridge.ts`. Source-mode Ctrl+Click links are tokenized by `marksFor()` (`src/shared/markdownLive.ts` + `markdownLive.worker.ts`), while unused legacy ADR 0024 overlay exports (`attachMarkdownLive`) remain unmounted.
- **Token-level reveal & hidden blocks (`REQ-02`):** In `Live` mode, ATX headings (`#`..`######`), `**bold**`, `*italic*`, `~~strike~~`, `` `code` ``, `==highlight==`, `[label](url)`, `[[target|alias]]`, blockquote `>`, backslash escapes (`1\.`, `\*`), standalone HTML comments (`<!-- ... -->`), horizontal rules, and code fence markers hide syntax when untouched and reveal dimmed syntax (`.cm-md-syntax`) when any cursor touches the span. YAML frontmatter is collapsed out of the body canvas unless `Ctrl+F` matches inside it. In `Read` mode, raw syntax never reveals on click/selection, checkboxes remain interactive on writable files, and footnotes render as superscript `[1]` / `1.` jump badges.
- **Interactive Table & Callout widgets (`REQ-03`, `REQ-04`):** Tables (`TableWidget` in `cmLiveTable.ts`) edit cells in place using minimal single-cell text edits (`tableCellTextEdit`), preserving extra cells beyond header columns with a `.cm-tbl-extra` (`+N`) badge. Structural actions (add/move/delete row/col, align, sort, Format, TSV multi-cell paste) rewrite the table cleanly via `formatTable`; `Tab` on the final cell appends a new row, `Shift+Tab` on `(0, 0)` stays on `(0, 0)` (`Esc` / `ArrowUp` exit cleanly), and `Shift+Click` selects rectangular ranges for `Ctrl+C` TSV copy, `Ctrl+X`, `Delete`, `Ctrl+V` or CSV export. Callouts (`CalloutWidget` in `cmLiveCallout.ts`) edit type, title, fold (`+`/`-`/none), and unprefixed body prose in place with smart list continuation, inline task checkboxes, and image paste/drop; `calloutCommitText` avoids dirtying untouched callouts. Both widgets drop cleanly into raw Markdown via `Raw` or when `Ctrl+F` matches inside them.
- **Code fences, Mermaid, Images, `<details>`, and KaTeX (`REQ-05`, `REQ-06`):** Fenced blocks mirror Monaco's active theme `.mtk*` classes (`cmCodeHighlight.ts`, `markdownCode.ts`) and show a header bar (`Format`, `Designer` for SSL, `Save snippet` for SSL/SQL confined inside Primary, `Scratch`, `Copy`). Mermaid fences lazy-load `mermaid` with `securityLevel: "strict"`, `MERMAID_SECURE_KEYS` (`"themeCSS"`, `"dompurifyConfig"`, `"fontFamily"`, `"altFontFamily"`, `*FontFamily`, `"ticketBaseUrl"`) locked in `secure`, run pre-render `sanitizeMermaidSource()` (Unicode whitespace normalization, fixed-point directive/comment mirroring, exact Mermaid `shapeData` lexer stripping `@{ img }` & YAML anchor/alias/explicit-key indirection, strict 2-key `class`/`@icon` allowlist for sequence `properties`, full `details` stripping including keyword-chained forms, and all-diagram `style`/`classDef`/`linkStyle` CSS stripping), wrap `mermaid.render()` in `withMermaidRenderSandbox()` (blocking external `Image` loads, confining `document.getElementById`, and guarding SVG attributes during measurement), and sanitize rendered SVGs via inert `DOMParser` + string pass (`sanitizeMermaidSvg` / `sanitizeSvgStylesheet` / `svgAttrHasExternalFetch`) while keeping local `#fragment` references; error cards stack vertically via `.cm-md-mermaid-stage.is-error`, and valid diagrams render click-to-zoom pan/zoom lightbox (`+`/`-`/`0`/arrows/wheel/drag) with SVG/PNG export and a live preview card below the source while editing. Block/inline images resolve remote URLs, relative/root paths (rejecting UNC `\\`/`//`), and Obsidian bare attachment names within the active document's owning workspace folder via `pictureFolders`, sanitize local, pasted, and inline `data:image/svg+xml` SVGs (including callout/table `hydrateImagesInElement` and `sanitizeRendered` hooks) with dedicated `DOMPurify` plus strict external-fetch/presentation-attr/script stripping (`sanitizeSvgMarkup`, rejecting script-only empty `<svg></svg>` shells as not found), enforce `_closed`, `.git` metadata refusal, and strict base64 validation in backend `image()`/`writeImage()`, support preset (`320`/`520`/`Full`) and drag-edge resizing (`|width`), open in an image lightbox, and save pasted/dropped images into the owning folder's attachments directory with `linkWritten()` parenthesis/space escaping (preserving sanitized dropped filenames up to 60 chars, timestamping generic `image.png` clipboard names, deduplicating `-2`/`-3`, and sanitizing `.svg`). `<details>` blocks persist open/closed state via `settleFolds`, and `$...$`/`$$...$$` math lazy-loads KaTeX while skipping currency literals like `$100 and $200`.
- **Links, Transclusions, Hover Previews, and Smart Editing (`REQ-07`, `REQ-08`, `REQ-09`):** Clicking links, `[[wikilinks]]`, ticket keys, `#tags`, or footnotes navigates or searches within the file's owning folder root (`Alt+Click` edits syntax in place; clicking an unresolved wikilink prompts to create a note when writable; `namesIn()` scans Primary and all Secondary folders with removed-folder and dedup guards; `linksTo()` handles volume case-folding and Unicode length-changing case folds). Hovering links or footnotes shows a viewport-clamped `md-hover-card` for Markdown, `.plan.json`, CSV/TSV registries, or code files. Standalone `![[note]]` / `![[note#Heading]]` / `![[#Heading]]` / code-file embeds render inline `TransclusionWidget` cards with body links routed through `linkLeads`, recursive expansion capped at `MAX_TRANSCLUSION_DEPTH = 2`, cycle protection, and self-document recursion blocked (while allowing self-heading `![[#Heading]]`). Smart paste wraps URLs over selection, converts multi-row TSV to GFM tables, converts rich HTML via `htmlToMarkdown`, and saves pasted images (`Ctrl+Shift+V` forces plain paste; in code the same key is "Paste and Indent"); dropping Explorer rows/tabs inserts properly escaped wikilinks/links/images. A debounced (`140ms`) floating selection bubble (`cm-md-sel-bubble`) offers quick inline formatting and heading cycling in Live mode and suppresses during pointer drag. Both CM6 Live and Monaco Source offer autocompletion for ```` ```lang ````, `> [!callout`, `![[embed`, `[[doc#heading`, `[[doc`, `](path`, and `#tag` (plus Live `/` slash-commands and `[^` footnotes). Auto-numbered footnotes (`Insert footnote`) ignore YAML frontmatter and fenced code blocks when computing `max + 1`. All Markdown/widget/Inspector/completer keyboard handlers ignore IME composition events (`isComposing || keyCode === 229`), shortcut labels format dynamically for macOS (`Cmd+`) via `displayKeyForPlatform` / `shellKeysLabel`, and Read-mode find (`Ctrl+F`/`Cmd+F`) never hijacks `Ctrl+Shift+F`.
- **Document Inspector, Outline, Stats & Templater (`REQ-10`..`REQ-17`):** Following ADR 0032, the editor top canvas shows only `.cm-md-compact-bar` (`ticket`, `status`, `Info`, `Links (N)` + broken count), while `Objects.tsx` hosts `Info` (`MarkdownInspector.tsx`) and `Outline` (`MarkdownOutline`). `Info` provides Document/Governance property chips, inline/QuickPick/date editing, validation pills (`unknown-ticket`, `missing-file`, `invalid-date`), raw YAML editing, Ticket Work rollups, Release Readiness, Linked Tickets (confined inside workspace via `resolveTicketFilePath`), SQL DDL source drift/sync, Schema Usages (with filter), and Links (`Backlinks` | `Outgoing` | `Unlinked` mentions). Frontmatter parsing stores keys on a null-prototype map (`Object.create(null)`) and parser/mutations/Inspector/Templater reject reserved prototype keys (`__proto__`, `constructor`, `prototype`). Direct frontmatter `Property`/`YAML` edits are disabled in Read mode and read-only folders; workflow mutations (`Status`, `Promote`, `Link…`/`Folder`/`Unlink`, `SQL Source` actions) are gated on read-only folders (`!isPathReadOnly(path)` and `!isPrimaryReadOnly()` for new Primary workspace docs). All async Markdown/image/heading/Inspector/Templater/Palette/ER-diagram flows check `workspaceResetEpoch()` so same-Primary reloads cancel stale writes and never poison caches. `Outline` tracks cursor/scroll position, shows per-section task counts, and supports `Alt+Up/Down`, `Alt+Shift+Left/Right`, drag-and-drop reordering, and workspace-wide heading rename. `markdownStats` excludes fenced code blocks from word counts, counts Unicode words (`/\p{L}|\p{N}/u`), and delegates task counts to `src/shared/tasks.ts` (including ordered and quoted/callout tasks). `templater.ts` discovers Primary workspace templates recursively (depth 4) from `templatesFolder` (default `<docs>/templates`), merges them with `DEFAULT_TEMPLATES`, resolves `tp.file.path`/`folder` against the target file's owning folder root, executes `<% tp.* %>` tags, inserts bodies before merging missing YAML keys, and backs the Markdown `Palette.tsx` panel. Reading Highlight dims lines below the cursor (Live) or hovered line (Read) unless selecting or searching.

---

## 3. Contracts, Settings & Knobs

### Settings & User-Facing Knobs

| ID | Knob | Default | Behavior |
| --- | --- | --- | --- |
| `KNOB-01` | `livePreview` | `true` | Enables Live Preview; `false` downgrades persisted `"live"` default to `"source"` unless chosen. |
| `KNOB-02` | Reading highlight | `true` | `markdownReadingHighlight` dims lines below cursor (Live) or pointer (Read); paused on select/find. |
| `KNOB-03` | `attachmentsFolder` | `""` | Relative folder in owning root for pasted/dropped images; empty uses ticket or folder attachments. |
| `KNOB-04` | `templatesFolder` | `""` | Primary workspace-relative folder for custom Templater `.md` files; empty uses `<docs>/templates`. |
| `KNOB-05` | `markdownKeys` | 7 defaults | Rebindable `md-bold/italic/strike/code/highlight/link/checkbox` run across Live and Source. |
| `KNOB-06` | `editorKeys` (Live) | Monaco base | Single-press `LIVE_EDITOR_COMMANDS` mirror Monaco bindings in Live text (ADR 0041). |
| `KNOB-07` | `view.markdown.mode` | `"live"` | Persisted default (`source`\|`live`\|`read`) plus per-group `mdMode` for split Live+Read. |
| `KNOB-08` | `md.panel.tab` | Auto | `info`\|`outline`; defaults to `info` for frontmatter/tickets else `outline` until user picks one. |
| `KNOB-09` | `outline.sort/follow` | `position`/`on` | Persisted Outline sort (`position`\|`name`\|`kind`) and follow-cursor/scroll toggle. |
| `KNOB-10` | `palette.preview.h` | `190` | Clamped (`80..440`px) Markdown Palette preview dock height plus 4 section fold keys. |

### Contracts & Source-Invariant Guards

Cross-cutting workspace, settings, shell, and code-editor contracts live in [multi-root-workspaces.md](multi-root-workspaces.md), [settings-themes-and-customizations.md](settings-themes-and-customizations.md), [shell-chrome-menus-and-navigation.md](shell-chrome-menus-and-navigation.md), and [code-editor-lsp-and-formatting.md](code-editor-lsp-and-formatting.md). Feature-specific contracts:

| ID | Surface | Invariant |
| --- | --- | --- |
| `CTR-01` | Text truth | Minimal undoable Monaco edits; zero `getFullModelRange()`, surrogate-safe diff, CRLF kept. |
| `CTR-02` | Sanitization | Dedicated `DOMPurify(window)` + `RENDERED_PURIFY_CONFIG`; checkbox-only `<input>`, no CSS `url()`. |
| `CTR-03` | Link & Modal | `guardRenderedLinks` on rendered surfaces; `pressBecomes` pan; `<Modal>` lightboxes; DOM callouts. |
| `CTR-04` | YAML guard | Hidden frontmatter filter; `yamlBoxStep` + `holdsPendingEdit` + `role="alert"`; template header guard. |
| `CTR-05` | Block edits | `tableCellTextEdit` preserves `.cm-tbl-extra` overflow cells; `calloutCommitText` skips no-op blur. |
| `CTR-06` | Widgets | `ImageWidget` WeakMap resize cleanup + `rehydrateImages`; `settleFolds`; O(N) folds; KaTeX retry. |
| `CTR-07` | Keybindings | `LIVE_COMMANDS` 1:1 with `LIVE_EDITOR_COMMANDS`; zero duplicate keys; `FROM_THE_LIST`/`Ctrl+M` cut. |
| `CTR-08` | Inspector | `freshResourceValue` on 4 queries; `unlinked` waits for `linked`; `InlinePropInput` + `untrack()`. |
| `CTR-09` | Templater | `createWithText` orphan cleanup; body before YAML merge; `activeDocIfCurrent`; `alt === null` cancel. |
| `CTR-10` | Media & LRU | `pictureFolders` canonical order; traversal blocked; bounded caches (40 imgs, 200 tokens/folds). |
| `CTR-11` | UI & Themes | Z-index tiers (`56 < 57 < 58 < 80`); Split Warm `var(--bg)`/`var(--fg)` callout isolation; WCAG AA. |
| `CTR-12` | Read-only | Read-only folders block all mutations across editor, inspector, table export, image, and templater. |
| `CTR-13` | Multi-root | Links, embeds, images, and attachments resolve against the file's owning folder root (ADR 0056). |
| `CTR-14` | Code fences | CommonMark §4.5: backtick info strings containing `` ` `` never open fences in any view/shared scan. |
| `CTR-15` | A11y (0010) | Every widget button/checkbox activates via keyboard `click`; `Tab` never traps focus in Read mode. |
| `CTR-16` | Public data | Zero private STARLIMS code/hosts/names or legacy demo tokens; safe HTML/diff/citation parsing. |

---

## 4. States & Failure Modes

### States & Transitions

| ID | Subsystem | Transitions |
| --- | --- | --- |
| `STATE-01` | View mode | `source` <-> `live` <-> `read` per group; `Ctrl+E` toggles Read vs edit; `livePreview` swaps edit. |
| `STATE-02` | Model sync | Idle <-> `syncingFromCm` (450ms undo coalesce) <-> `syncingFromModel` (`externalSyncAnnotation`). |
| `STATE-03` | Block edit | Rendered widget <-> In-place cell/callout editor <-> Raw Markdown (`rawEditBlockField` / search). |
| `STATE-04` | YAML box | Closed -> Open synced -> Pending draft (`holdsPendingEdit`) -> Held refusal (`role="alert"`) -> Flush. |
| `STATE-05` | Async info | Loading (`freshResourceValue` returns `undefined`) -> Fresh keyed -> Stale discarded on path switch. |
| `STATE-06` | Hover card | Hidden -> 320ms pending (`hoverSeq`) -> Visible clamped -> Pinned (`cardHovered`) -> 180ms hide. |
| `STATE-07` | Media load | Pending -> Loaded cached / Missing (`missingAt: treeVersion`) -> Auto-retry via `pictureDrawnAgain`. |
| `STATE-08` | Panel tab | Auto-default (`info` if FM/ticket else `outline`) -> User pinned (`md.panel.tab`) / Request focus. |

### Error & Failure Modes

| ID | Condition | Recovery |
| --- | --- | --- |
| `ERR-01` | Unclosed YAML | `hasUnclosedFrontMatter` refuses property/YAML auto-insert and directs user to fix in Source mode. |
| `ERR-02` | Fence in YAML | `yamlBoxStep` holds write on `---`/`...` line, marks `aria-invalid`, and shows inline `role="alert"`. |
| `ERR-03` | Multiline prop | `sayNotEditedHere` refuses single-line overwrite of block/multiline YAML and directs to raw YAML. |
| `ERR-04` | Template hdr | `hidesTemplateHeader` refuses inserting frontmatter above `<!-- template: ... -->` header comment. |
| `ERR-05` | Broken links | Marks `.cm-md-link-broken`/`.cm-md-link-missing`; Inspector offers one-click Fix or Create note. |
| `ERR-06` | Bad image/SVG | Rejects traversal; shows "Image not found" and auto-retries on file change; rejects empty SVG. |
| `ERR-07` | Embed cycle | Caps recursive `![[embed]]` at depth 2; replaces cycles/self-doc embeds with a quiet callout note. |
| `ERR-08` | Render error | Invalid Mermaid shows error card + `Line N` jump; failed KaTeX import resets loader for retry. |
| `ERR-09` | Scan timeout | Timed-out `searchScan` shows `unfinishedSearchNote` warning + `+` badge instead of false "none". |
| `ERR-10` | Bad URI `%` | `safeDecodeUriComponent` falls back to raw hash text without throwing on malformed escapes. |
| `ERR-11` | Async switch | Switching tab/root during async picker/prompt aborts mutation (`origPath` / `activeDocIfCurrent`). |
| `ERR-12` | Write failure | Read-only folder blocks write with banner/toast; `createWithText` trashes 0-byte orphan on error. |

---

## 5. Design Deltas

| Date | Change | Scope | Reason |
| --- | --- | --- | --- |
| `2026-12-04` | Initial brownfield | Draft | Baseline Wave 3 #1 drafted from ADRs, docs, tests, and code before confirmation. |
| `2026-12-04` | Confirmed Q1-Q6 | Q1-Q6 & I1-I7 | Locked stats/tasks, `livePreview: false`, RO vs Read gating, multi-root scope, `marksFor`, fn scan. |
| `2026-12-04` | Hardened B1-B11 | Phase 2 | Ratcheted drop escaping, multi-root, RO guards, YAML helper, a11y, fences, surrogates, B11 contrast. |
| `2026-12-04` | QA Pass 1 fixes | QA-1..QA-7 | Multi-root `](`/widget links, 3 CM6 RO guards, Export RO, Objects diff, 2 fences, pairwise & proofs. |
| `2026-12-04` | QA Pass 2 fix | QA-8 | Thread `docsLinkSignature(docs())` into Table, Callout, Details & Transclusion widget `eq()`. |
| `2026-12-04` | QA Pass 3 PASS | All 64 IDs | Independent QA PASS across 3 passes (B1-B11, QA-1..8) + live Chromium; promoted Active. |
| `2026-12-06` | Cycle 2 QA fixes | C2-MD-01..20 | Solid 2 mounts, multi-root links/summary, RO, reset, Callout Esc/narrow, 19 AA fixes & keys. |
| `2026-12-13` | Cycle 3 QA fixes | MD-C3-D1..D9 | Mermaid/SVG CSS sanitize, YAML proto guard, multi-root namesIn, epoch races, IME & macOS keys. |
| `2026-12-13` | Cycle 3 Pass 2 | MD-C3-P2-1..4 | Quote-comment CSS fix, Mermaid dompurify/DOMParser, empty SVG shell & pres attrs, 3 epoch races. |
| `2026-12-13` | Cycle 3 Pass 4 | MD-C3-P3-1 | Pre-render sanitizeMermaidSource blocks @{ img }, seq properties/details & style url() fetches. |
| `2026-12-13` | Cycle 3 Pass 5 | MD-C3-P4-1..3 | Fail-closed YAML anchor/alias in @{ }, start-of-line %% only, quote/brace-immune ; split. |
| `2026-12-13` | Cycle 3 Pass 6 | MD-C3-P5-1..3 | Zero-diff Mermaid preprocess, plain-apos @{ } fail-closed fix, vertical Mermaid .is-error card. |
| `2026-12-13` | Cycle 3 Pass 7 | MD-C3-P6-1..5 | Exact shapeData lexer, 2-key props allowlist, Unicode ws, kw-chain, render sandbox. |
| `2026-12-13` | Cycle 3 Pass 8 | MD-C3-P7-1..3 | `<style>`/CSSStyleDeclaration/Sheet sandbox, themeVariables lock, cleanupText & accDescr/; fix. |
| `2026-12-13` | Cycle 3 Pass 9 | MD-C3-P8-1..4 | Forbid HTML background/overlay attrs & tags, seal innerHTML/replaceSync, fix `;;` & accDescr. |
| `2026-12-13` | Cycle 3 Pass 10 | MD-C3-P9-1..4 | Allow Mermaid KaTeX MathML (strip href/maction), HTML5 tag tokenizer, fix accDescr/block-beta. |
| `2026-12-13` | Cycle 3 Pass 11 | MD-C3-P10-1..4 | Drop inAccDescr skip & style reset, single-pass HTML5 stream sanitizer, MathML clickedLink tests. |
| `2026-12-13` | Cycle 3 Pass 12 | MD-C3-P11-1..4 | Block `<` in CSS/inert L2 doc parser, HTML5 comments/`&#X`/`<style/>`, brace prefix & form parity. |
| `2026-12-13` | Cycle 3 Pass 13 | MD-C3-P12-1..4 | Block SVG SMIL/feImage/rawtext tags, accDescr split hint, block:id/style, L2 pre-clean. |
| `2026-12-13` | Cycle 3 Pass 14 | MD-C3-P13-1..4 | Handle multiline accDescr/L2 getById, block-beta shapes, data:/blob:/file: links, SVG use. |
| `2026-12-13` | Cycle 3 Pass 15 | MD-C3-P14-1..2 | Scope accDescr quotes per stmt, tighten PROPERTIES_OPEN_RE, add -/. block-beta quote openers. |
| `2026-12-13` | Cycle 3 Pass 16 | MD-C3-P15-1..3 | Guard accDescr/brace inside style & seq actors, gate PROPERTIES_OPEN_RE, strip < in style=. |
| `2026-12-22` | Blocks are measured | `REQ-02` | Space around a block is in its box: a click lands on its line (ADR 0064). |
| `2026-12-23` | Diagram drawing | `REQ-05` | A diagram drawn at start emptied the app's own templates; only Mermaid's are cleaned. |
| `2026-12-23` | Task count | `REQ-12` | It follows the page and not the last save. |
| `2026-12-23` | Callout edges | `REQ-04` | The arrow keys go on into the text above and below. |
| `2026-12-23` | Colors of samples | `REQ-05` | Samples in Read take the new colors when the theme changes. |
| `2026-12-23` | Inline code | `REQ-09` | It has no key by default: ``Ctrl+` `` opens the terminal here too (ADR 0071). |
| `2026-12-24` | Names two have | First kept its name | A link the app writes to one of two namesakes is always its path (ADR 0025). |
| `2026-12-25` | Selected text | Lavender, unreadable | The selection has the theme's own colour also while the keyboard is in the document. |
| `2026-12-25` | Find bar | CodeMirror's own | It counts, finds while typing, `Tab` goes on to Replace (ADR 0084). |
| `2026-12-25` | Wrapped bullets | `REQ-02` | A line that goes on with an item stands under its text, as in Obsidian. |
| `2026-12-25` | Changed lines | `REQ-02` | The bar stands in the margin: the text of a changed line does not move. |
| `2026-12-25` | Table's buttons | `REQ-03` | They lie over the blank line above it; no empty strip is kept for them. |
| `2026-12-25` | `Ctrl+End` in cell | `REQ-03` | `Ctrl+Home` and `Ctrl+End` go to the ends of the document (ADR 0084). |
| `2026-12-25` | Status in Info | Typed as a text | It opens the same list as in the Docs panel. |
| `2026-12-25` | Several tasks | Each one toggled | `Alt+C` over several lines ticks all or unticks all, and leaves other lines alone. |
| `2026-12-25` | `Ctrl+Home` | Title half hidden | The page goes to its top, with what stands above the text. |
| `2026-12-25` | Marker as written | Text moved by it | A list's number or bullet keeps its room: the text stays when the cursor comes. |
| `2026-12-25` | Changed elsewhere | Kept its number | The cursor stays with its text when something else changes the document. |
| `2026-12-25` | One table bar | Tables | It stands over the table with the rest under "…", and the text below stays where it is. |
| `2026-12-25` | Find in a table | Tables | After Escape the cell with the match is open and the match chosen. |
| `2026-12-25` | Toggle checkbox | Selection | The lines stay selected, the first one too, so that the same again takes it back. |
| `2026-12-26` | Table edit | Lines as written | A row that did not change keeps its spaces; a new one lines up with the others (ADR 0093). |
| `2026-12-26` | Drawings | Boxes, zoom | A long word is not cut off. The large view opens at the size of the window; Fit, + and -. |
| `2026-12-26` | Save SVG | Drawing's menu | A drawing is saved as a picture in a place that is browsed for (ADR 0092). |
| `2026-12-26` | Find box | Keys, focus | Ctrl+H begins in Find. Tab stays in the box. Ctrl+Alt+Enter replaces all, as in a script. |
| `2026-12-26` | Undo | Another editor | A hidden editor of the same text ends no step of undo any more (ADR 0090). |
| `2026-12-26` | Short row in Raw | Next cell missed | `Tab` and `Enter` into a cell the row was written without make a place for it. |
| `2026-12-26` | One blank too many | All rows changed | A table is lined up when most of its lines are. |
| `2026-12-26` | Find from a cell | Typed into it | `Ctrl+F`, `Ctrl+H` and `F3` work in a table's cell and in a callout, with the words chosen. |
| `2026-12-26` | `F3` into a table | Match not shown | The match is chosen in its cell or callout, and the next `F3` goes on from there. |
| `2026-12-26` | Paste into find | Lines joined | Two lines are looked for as two lines, and the box grows to show up to four. |
| `2026-12-26` | Tasks of a page | Also `ticket:` | Properties, code, tables, formulas, comments and a callout's first line stay as they are. |
| `2026-12-26` | Code after “1.” | Lost its number | The item keeps its number, and the code its language and its “Format”. |
| `2026-12-26` | Outline after it | Headings gone | What comes after code in a list item is in the outline, with its tasks. |
| `2026-12-26` | Undo in a cell | Letter by letter | `Ctrl+Z` in a cell or a callout takes back a stretch of typing, as in the text. |
| `2026-12-26` | Find that is left | Lost a new line | A find that ends nowhere leaves the cell or the callout as it was, also marked cells. |
| `2026-12-26` | Word searched for | Cut off in a cell | A table or a callout that is being written in stays drawn, whatever the find bar looks for. |
| `2026-12-26` | Find as typed | Stuck on the way | A word that is nowhere leaves the search where it was begun, not at its first letters. |
| `2026-12-26` | All of a table | All the window | `Ctrl+A` beside a table's cells marks all of them, and once more the whole document. |
| `2026-12-26` | Bold in a cell | Key did nothing | `Ctrl+B` and the others work in a cell and a callout. `Ctrl+Alt+Enter` in a cell adds a row. |
| `2026-12-26` | Long paragraphs | One line, cut off | The Source view always wraps a document, whatever is set for code. |
| `2026-12-26` | Written in a table | Turned to text | It stays drawn until the search does something, wherever the keyboard goes meanwhile. |
| `2026-12-26` | Menu from a cell | Lost the cell | A menu, the palette or a dialog gives the keyboard back to the cell; undo there works. |
| `2026-12-26` | Whole word + Enter | Taken from list | Enter after a word typed in full starts the next line; one typed in part is completed. |
| `2026-12-26` | Code in an item | Began item 2 | Enter after `1. ` and the mark of a block of code opens and closes the block under the item. |
| `2026-12-26` | End of code marks | Got a language | Languages are offered where code begins, also in an item or a quote, never where it ends. |
| `2026-12-26` | Prose in Source | Words swapped | No list of words opens while a document is written in the Source view, as in VS Code. |
| `2026-12-26` | `DEMO-1` + Enter | Became `DEMO-10` | A key or tag typed in full is the first in the list, so it stays; alone it is no list. |
| `2026-12-26` | Code's commands | Changed hidden text | From a cell or a callout they are not offered in the menu, and the palette says why. |
| `2026-12-26` | Row from outside | Letters in another | The cell that is written in is found again after a change, and so are the marked ones. |
| `2026-12-26` | Enter in Source | Differed from Live | One rule for both views: quotes go on, code in a quoted item too, an open fence is closed. |
| `2026-12-26` | Sorted by its head | Letters elsewhere | The cell that is written in goes with its row, and so it does when rows are moved from outside. |
| `2026-12-26` | New table above | Took the letters | Each drawn table and callout is found again after a change; the open box stays with its own. |
| `2026-12-26` | Scrolled while open | Keyboard was lost | The open cell or callout stays with the keyboard out of sight, and a letter brings the page back. |
| `2026-12-26` | Table deleted | Keyboard on nothing | What is typed next stands in the text where the table or the callout stood. |
| `2026-12-26` | Click on a word | Cursor at the end | A cell or a callout opens with the cursor in the word that was clicked, as in Obsidian. |
| `2026-12-26` | Marks by hand | Opened a new block | Typed at the end of a block, they take the place of those that Enter had put below them. |
| `2026-12-26` | Tag typed in part | Enter left it | What is being written is no tag of the document yet, so Enter takes the one that is offered. |
| `2026-12-26` | Tags in Source | No list | The lists of tags, links and languages open while they are typed, and prose has none. |
| `2026-12-26` | Insert from a cell | Went out of sight | What writes at the text's cursor is greyed out there, and the palette says why. |
| `2026-12-26` | Marked cells | Copy was refused | Under a menu they stay marked, and Copy is for them. Turned round, they are marked no more. |
| `2026-12-26` | Saved callout | Unsaved again | A callout that was saved as it stands is not tidied as it is left. |
| `2026-12-26` | Cell opened | Columns jumped | The box is as wide as its text, so that no column moves as a cell is opened or left. |
| `2026-12-26` | Long callout | Ate what follows | A box writes only over the text it was opened for, and says so when it cannot (ADR 0100). |
| `2026-12-26` | Source from a cell | Opened elsewhere | The text's cursor goes along with the cell or the callout that is written in (ADR 0100). |
| `2026-12-26` | Back to the text | Typed out of sight | With the cursor in a table or a callout, its box opens as the text gets the keyboard. |
| `2026-12-26` | Undo in a box | Caret at its end | The caret stays at its word, also when the agent writes in the same cell or callout. |
| `2026-12-26` | Row deleted | Typed into the next | The cell is closed, and what is typed next stands above the table. |
| `2026-12-26` | Double-click | Another word | It chooses the word under the pointer, three clicks the line, and dragging as much as it covers. |
| `2026-12-26` | Click after code | A word off | What is not drawn is not counted: a language, `&amp;`, tags, comments, the marks of a list. |
| `2026-12-26` | Fold all | Letters elsewhere | The cursor is at the end of the folded heading, and an arrow leaves the keyboard where it is. |
| `2026-12-26` | `js` + Enter | Became `json` | No language is marked until an arrow goes into the list. `Tab` takes the first one. |
| `2026-12-26` | Undo in a long one | Page at its end | In a table or a callout taller than the window the caret stays in sight. |
| `2026-12-26` | Text after a table | Became a row of it | A sentence in the line right under a table or a callout is a paragraph of its own. |
| `2026-12-26` | Out of a callout | Past the next block | `Escape` and the arrow down go to the line right under it, as out of a table. |
| `2026-12-26` | Marked cells, keys | Could only be read | `Delete` empties them, `Ctrl+X` cuts, `Ctrl+V` pastes from the first one, `Enter` opens it. |
| `2026-12-26` | Shift from a cell | Took half the table | What is chosen in the text takes a drawn table or callout whole, or not at all. |
| `2026-12-26` | Table in selection | Only its buttons | The whole table or callout has the colour of what is chosen. |
| `2026-12-26` | Bold over much | One pair of stars | Each paragraph, item, heading and cell gets its own marks; the same key takes them off. |
| `2026-12-26` | Marked cells, arrows | Nothing | `Shift`+arrow marks more or fewer; an arrow, `Tab` or a letter goes into a cell. |
| `2026-12-26` | Paste from a menu | Grid in one cell | Does what `Ctrl+V` does there: fills the cells, makes a link of an address. |
| `2026-12-26` | Cursors by a table | One in its rows | Added cursors and moved lines go past a drawn table or callout in one step. |
| `2026-12-26` | Undo, many cursors | One was left | All of them are back, and a word they typed is one step. |
| `2026-12-26` | Many words, a table | Chosen unseen | A block with one of several cursors in it is text until the cursor leaves it. |
| `2026-12-26` | Ctrl+D in a cell | Did nothing | It chooses the word there, then the next ones; Alt+F3 chooses them all. |
| `2026-12-26` | Enter, many cursors | Plain line ends | Each list and quote goes on, and marks go around each word, in both views. |
| `2026-12-26` | Text after a table | Joined what follows | What is written, pasted, dropped or composed there has an empty line on both sides. |
| `2026-12-26` | Block ends the file | Keyboard on nothing | `Escape`, the arrow down and a click under it go behind it; the first letter makes a paragraph. |
| `2026-12-26` | Beside a table | Took its last letter | `Backspace`, `Tab` and the arrows go into it, and `Enter` begins a line of the text. |
| `2026-12-26` | Undo in a table | Keyboard left it | It goes to the cell or the line that was undone, from another cell and from the text too. |
| `2026-12-26` | Tab in a callout | Went to a splitter | The items of a list go in or out, or the lines that are chosen; the keyboard stays. |
| `2026-12-26` | Long callout, find | Out of sight | What was found, or written in Source, is shown also in a block higher than the page. |
| `2026-12-26` | `/callout` by text | Took it in | A block from the list has an empty line above and below where words stand. |
| `2026-12-26` | Cell rewritten | Caret at its end | The caret stays at its word where that is there once, also with new text on both sides. |
| `2026-12-26` | A step put between | 1, 2, 2 | Enter in a numbered list numbers the items below again, in both views and in a callout. |
| `2026-12-26` | Click, long callout | Page at its end | The line that was clicked stays under the pointer as the callout becomes text. |
| `2026-12-26` | Click by a table | Letters went nowhere | In the empty part beside a table's cells it opens the nearest one, at its end. |
| `2026-12-26` | Redo after a cell | Went elsewhere | It goes to what it does again, wherever the keyboard was meanwhile. |
| `2026-12-26` | Undo of a command | Cursor at line end | A line moved, or made a task, leaves the cursor in its words when it is undone. |
| `2026-12-26` | Undo of a tick | Cursor in the box | The cursor comes behind the marks, so that the next letter leaves the task one. |
| `2026-12-26` | Undo in a cell | Word not chosen | What was chosen before is chosen again, in a callout and from the text too. |
| `2026-12-26` | Others write | One undo for both | What another program writes is a step of its own, not one with your letters. |
| `2026-12-26` | Lines put in above | Cursor left behind | A cursor at a line's beginning, or behind its mark, stays with that line. |
| `2026-12-26` | Bold beside italic | More stars each time | The parser says which marks are which. A second press gives the text as it was. |
| `2026-12-26` | Bold off **Note:** | Stars in the text | Marks are never left alone with a colon or a bracket, where they are none. |
| `2026-12-26` | Composing given up | Empty lines stayed | Escape while a word is composed beside a table leaves the file as it was. |
| `2026-12-26` | Double-click on bold | Chose the stars | It chooses the word that was pressed, also as the hidden marks come in. |
| `2026-12-26` | Replace all | Dead keyboard | With nothing left to replace the keyboard is in the text, for Ctrl+Z. |
| `2026-12-27` | Bold with cursors | Stars left over | One key press does all places at once, and the next one takes all of it back. |
| `2026-12-27` | Bold beside a sign | Could not go off | A comma or a bracket that is chosen along does not count beside words. |
| `2026-12-27` | Code beside code | One piece of two | Each piece keeps its own marks. |
| `2026-12-27` | Short highlights | Drawn as one | Two in a line are two. With a blank within its signs, as in x == 1, it is none. |
| `2026-12-27` | Lines sorted | Others were chosen | Chosen lines that others move stay chosen, or none are. None is replaced unseen. |
| `2026-12-27` | A line deleted | Cursor in the box | It goes to the words of the next line, behind its marks. |
| `2026-12-27` | Source view | Cursor moved | What another program writes above leaves each cursor in its words, in scripts too. |
| `2026-12-27` | Double-click, drag | One word only | It goes on word by word, and leaves out the signs of _slanted_ words. |
| `2026-12-27` | Composing given up | A step of undo | Ctrl+Z takes back what was written before it. A dead key and Escape leave nothing. |
| `2026-12-27` | Replace all | Left the cell | The keyboard is where the last match was, in a cell too, also after two presses. |
| `2026-12-27` | Ctrl+E in a split | Turned both halves | It turns the half that it is pressed in. |
| `2026-12-27` | Bold in a path | More stars each time | On a name behind a backslash it goes on and off. As code it takes the backslash along. |
| `2026-12-27` | Code with backticks | Broken by another | It keeps its two marks. Words with a backtick in them get two as well. |
| `2026-12-27` | Bold in a footnote | Stars, not bold | A footnote of one word is words like any other, and an address in it a link. |
| `2026-12-27` | Half an address | Pieces stayed code | Code goes around all of an address or a footnote's sign, and off all of it. |
| `2026-12-27` | Find bar, no match | Left the cell | A press on nothing in the bar leaves the keyboard in the cell or the callout. |
| `2026-12-27` | Undo from `Replace` | Did nothing | On a button of the find bar Ctrl+Z and Ctrl+Y are the text's, as in a table's bar. |
| `2026-12-27` | Ctrl+Y | Brought empty lines | Of a word given up while composing nothing is left for undo or for redo. |
| `2026-12-27` | Put into an `:IF` | Cursor was lost | A line that others indent further is that line, for the cursor and what is chosen. |
| `2026-12-27` | Chosen line deleted | Part of the next one | Nothing is chosen then, and no cursor is in the middle of the next word. |
| `2026-12-27` | Lists sorted | Cursor left behind | A line somebody else moves, or gives another number, takes its cursor along. |
| `2026-12-27` | Paste, marked cells | First one only | One value fills them all, and a block is repeated as often as it goes into them. |
| `2026-12-27` | Table moved | Dead keyboard | One that somebody else puts below another block keeps the keyboard in its cell. |
| `2026-12-26` | Some words bold | Marks within marks | Ctrl+B over them gives one pair around all, and takes it away the next time. |
| `2026-12-26` | A command by a table | Wrote into it | Beside a table or a callout only words are put in, as a paragraph of their own. |
| `2026-12-26` | Undo from a cell | Keyboard stayed | The keyboard goes to what was undone, also out of a cell or a callout elsewhere. |
| `2026-12-26` | Composing by a table | First letter left | A word composed right behind a table or before it is written whole. |
| `2026-12-26` | One table, no more | Letters lost | In a document that is one table, letters go before or behind it. |
| `2026-12-26` | Escape with marks | Dead keyboard | Escape with cells marked leaves the keyboard in the first of them. |
| `2026-12-26` | Others write | Cursors lost | Each cursor stays with its word, and what is chosen stays chosen. |
| `2026-12-26` | Item 9, then 10 | Items fell out | What stands under an item goes in as far as its new number needs. |
| `2026-12-26` | Enter, then undo | A line too far | Undo puts the cursor where it was before the change, also right above a callout. |
| `2026-12-26` | Escape in a quote | Broke the quote | The cursor comes behind the marks of the next line, of a list and a task too. |
| `2026-12-27` | Drag over cells | Chose letters | Marks from the first cell to that one, as in a spreadsheet. |
| `2026-12-27` | Marks in addresses | Were put in | In the address of a link the keys do nothing: signs in it make it lead nowhere. |
| `2026-12-27` | Bar over a table | Two lines, narrow | One line: `CSV`, `Export` and `Align` are in the table's menu alone there. |
| `2026-12-27` | Typing when locked | Nothing, no word | It says that the folder is marked read-only, as a table does. |
| `2026-12-27` | Opened to read | No keyboard | It has the keyboard like any editor. The lock answers only keys pressed in it. |
| `2026-12-27` | Jumps in Read | `REQ-18` | They land where the line is, also far away, and the paragraph lights up for a moment. |
| `2026-12-27` | A look at a hit | `REQ-11` | It writes no front matter, and what is asked for one document is not done to the next. |
| `2026-12-27` | Row of a long table | `REQ-03` | A jump in Read goes to the row itself, and the row lights up. |
| `2026-12-27` | From Read to Live | `REQ-18` | The cursor is where the last jump went, so the next one goes on from there. |
| `2026-12-27` | A property is asked | `REQ-11` | A save, a close or a change of tab takes a property still being typed, to its own document. |
| `2026-12-27` | End and Home | Stopped in the link | They go past marks that are not drawn, and so does a click beside a line (`REQ-01`). |
| `2026-12-27` | Rows and columns | Mouse only | 15 commands “Table: …” insert, move, delete, align and sort, in the text too (`REQ-03`). |
| `2026-12-27` | Marked rows | One was meant | Commands and the menu of a table are for all that is marked; moved, it stays so (`REQ-03`). |
| `2026-12-27` | Uneven table | Not found as one | Lines set in by up to three blanks more or less are of one table (`REQ-03`). |
| `2026-12-27` | Shown for reading | Nothing, no word | A command that would change a document in Read, or a CSV file, says why not (`REQ-03`). |
| `2026-12-28` | Typing in Read | No letter, no word | It says that nothing was written, and `Write in it` turns the document (`REQ-01`). |
| `2026-12-28` | Back from Source | An empty page | Text stands all over the page wherever it was, however long the document is (`REQ-18`). |
| `2026-12-28` | Marks in a link | Shown as signs | The words of a link have no signs of marks until the cursor is in the link (`REQ-02`). |
| `2026-12-28` | Picture as a link | Raw text | It is drawn in Live and Read, and a press goes where the link leads (`REQ-07`). |
| `2026-12-28` | Callout's title | Raw marks in Read | Links, marks and formulas in it are drawn in Read, and its links are followed (`REQ-04`). |
| `2026-12-28` | Formulas | Read as Markdown | What stands in one is no Markdown: one with `\,` is drawn in Live and Read (`REQ-06`). |
| `2026-12-28` | Heading gone to | Another was marked | It stays marked after another tab or view, until somebody scrolls or moves on (`REQ-14`). |
| `2026-12-28` | Property's remark | Dropped | A new value leaves it; a # without a blank before it is part of the value (`REQ-11`). |
| `2026-12-28` | Fix, Link, callouts | No keyboard | It goes to the next link of the list, and to the callout whose kind was changed (`REQ-13`). |
| `2026-12-28` | Head at the right | Left of its numbers | The words over a column that is aligned to the right stand over its numbers (`REQ-03`). |
| `2026-12-28` | Uses, filter's cross | Keyboard on nothing | The box of the filter keeps it (`REQ-12`). |
| `2026-12-28` | Line of brackets | Late at each letter | Pairs are found in one pass, so a long line of open ones holds nothing up (`REQ-02`). |
| `2026-12-28` | Source and back | Half a page off | The line at the top stays there, however often, and the cursor stays in sight (`REQ-18`). |
| `2026-12-28` | Formula in a card | Matrix in one row | The card over a link or a footnote draws formulas as the page does (`REQ-07`). |
| `2026-12-28` | Highlighted link | Signs stayed | A highlight goes round a link, an address, bold words and code, in each view (`REQ-02`). |
| `2026-12-28` | Broken links | List at Backlinks | It goes to Outgoing, until a part is chosen or the keyboard is in a row (`REQ-13`). |
| `2026-12-28` | Wrapped paragraphs | Torn at each line | In Read their lines flow together, and a line ended on purpose stays ended (`REQ-01`, ADR 0124). |
| `2026-12-28` | Live to Read | Lost the place | The line at the top stays there, though the page is shorter in Read (`REQ-18`). |
| `2026-12-28` | Find in Read | Stopped at line ends | A blank that is typed is also found where the file wraps a paragraph (`REQ-08`, ADR 0124). |

---

## 6. Verification & Traceability

Verified by independent `qa-evaluator` across Cycle 1, Cycle 2, and Cycle 3 (Pass 1–16) adversarial passes (`64/64`) with Solid 2.0.3 dev mounts, multi-root & symlinked-ancestor backend, 3-layer Mermaid/SVG security containment, pairwise, seeded FSM, 27-theme AA, and 6-point Chromium checks.

| ID | Status | Backing | Proof |
| --- | --- | --- | --- |
| `REQ-01` | `PASS` | Unit + Pairwise | `test/markdownLiveAssurance.test.ts`, `test/markdownLiveViewAssurance.test.ts` |
| `REQ-02` | `PASS` | Unit + Contract | `test/markdownLiveAssurance.test.ts`, `test/r4aMarkdownCm6.test.ts` |
| `REQ-03` | `PASS` | Unit + FSM | `test/markdownLiveAssurance.test.ts`, `test/r4cMarkdownShared.test.ts` |
| `REQ-04` | `PASS` | Unit + Contract | `test/markdownLiveAssurance.test.ts`, `test/r4aMarkdownCm6.test.ts` |
| `REQ-05` | `PASS` | Unit + Contract | `test/markdownLiveAssurance.test.ts`, `test/markdownLiveViewAssurance.test.ts` |
| `REQ-06` | `PASS` | Unit + Contract | `test/markdownLiveAssurance.test.ts`, `test/markdownLiveViewAssurance.test.ts` |
| `REQ-07` | `PASS` | Unit + Contract | `test/markdownLiveAssurance.test.ts`, `test/markdownLiveViewAssurance.test.ts` |
| `REQ-08` | `PASS` | Unit + Contract | `test/markdownLiveAssurance.test.ts`, `test/markdownLiveViewAssurance.test.ts` |
| `REQ-09` | `PASS` | Unit + Contract | `test/markdownLiveAssurance.test.ts`, `test/markdownLiveViewAssurance.test.ts` |
| `REQ-10` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts`, `test/r6MarkdownInspector.test.ts` |
| `REQ-11` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts`, `test/r6MarkdownInspector.test.ts` |
| `REQ-12` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts`, `test/r6MarkdownInspector.test.ts` |
| `REQ-13` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts`, `test/r4bMarkdownHtmlAndInspector.test.ts` |
| `REQ-14` | `PASS` | Unit + Contract | `test/markdownLiveAssurance.test.ts`, `test/markdownLiveViewAssurance.test.ts` |
| `REQ-15` | `PASS` | Unit + Contract | `test/markdownLiveAssurance.test.ts`, `test/markdownLiveViewAssurance.test.ts` |
| `REQ-16` | `PASS` | Unit + Contract | `test/markdownLiveAssurance.test.ts`, `test/markdownLiveViewAssurance.test.ts` |
| `REQ-17` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts`, `test/r6MarkdownInspector.test.ts` |
| `REQ-18` | `PASS` | Unit + Contract | `test/markdownLiveAssurance.test.ts`, `test/markdownLiveViewAssurance.test.ts` |
| `KNOB-01` | `PASS` | Pairwise + Unit | `test/markdownLiveAssurance.test.ts` (Matrix 1, Q2) |
| `KNOB-02` | `PASS` | Pairwise + Unit | `test/markdownLiveViewAssurance.test.ts` (Matrix 2) |
| `KNOB-03` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts` (B2/Q4 secondary folder scope) |
| `KNOB-04` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts` (templatesFolder Primary scope) |
| `KNOB-05` | `PASS` | Contract | `test/markdownLiveViewAssurance.test.ts`, `test/pass4MainLowsEditors.test.ts` |
| `KNOB-06` | `PASS` | Contract | `test/markdownLiveViewAssurance.test.ts`, `test/pass4MainLowsEditors.test.ts` |
| `KNOB-07` | `PASS` | Pairwise + Unit | `test/markdownLiveAssurance.test.ts` (Matrix 1) |
| `KNOB-08` | `PASS` | Pairwise + Unit | `test/markdownLiveViewAssurance.test.ts` (Matrix 2) |
| `KNOB-09` | `PASS` | Pairwise + Unit | `test/markdownLiveViewAssurance.test.ts` (Matrix 2) |
| `KNOB-10` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts` (Palette clamp & snippet format) |
| `CTR-01` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts` (B8 surrogate-safe sync) |
| `CTR-02` | `PASS` | Security | `test/markdownLiveViewAssurance.test.ts`, `test/pass3MediumsMarkdown.test.ts` |
| `CTR-03` | `PASS` | Security | `test/markdownLiveViewAssurance.test.ts` (B9 Inspector hover guard) |
| `CTR-04` | `PASS` | Unit + FSM | `test/markdownLiveViewAssurance.test.ts` (B4, YAML box FSM) |
| `CTR-05` | `PASS` | Unit + FSM | `test/markdownLiveAssurance.test.ts`, `test/markdownLiveViewAssurance.test.ts` |
| `CTR-06` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts`, `test/pass3LowsEditorsPanels.test.ts` |
| `CTR-07` | `PASS` | Contract | `test/markdownLiveViewAssurance.test.ts` (LIVE_COMMANDS parity) |
| `CTR-08` | `PASS` | Contract | `test/markdownLiveViewAssurance.test.ts`, `test/r6MarkdownInspector.test.ts` |
| `CTR-09` | `PASS` | Unit + Contract | `test/markdownLiveAssurance.test.ts`, `test/markdownLiveViewAssurance.test.ts` |
| `CTR-10` | `PASS` | Unit + Contract | `test/markdownLiveAssurance.test.ts`, `test/markdownLiveViewAssurance.test.ts` |
| `CTR-11` | `PASS` | Contrast + CSS | `test/markdownLiveViewAssurance.test.ts` (B11 27-theme + Split Warm), `test/r9cCssLayoutA11y.test.ts` |
| `CTR-12` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts` (B3, Q3, B10 RO guards) |
| `CTR-13` | `PASS` | Unit + Contract | `test/markdownLiveAssurance.test.ts`, `test/markdownLiveViewAssurance.test.ts` (B2/Q4) |
| `CTR-14` | `PASS` | Unit + Contract | `test/markdownLiveAssurance.test.ts`, `test/markdownLiveViewAssurance.test.ts` (B7) |
| `CTR-15` | `PASS` | A11y + Unit | `test/markdownLiveViewAssurance.test.ts` (B5 click a11y, B6 readOnly guards) |
| `CTR-16` | `PASS` | Unit + Contract | `test/markdownLiveAssurance.test.ts`, `test/markdownLiveViewAssurance.test.ts` (Q5) |
| `STATE-01` | `PASS` | Pairwise + Unit | `test/markdownLiveAssurance.test.ts`, `test/markdownLiveViewAssurance.test.ts` |
| `STATE-02` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts` (B8 surrogate diff) |
| `STATE-03` | `PASS` | Seeded FSM | `test/markdownLiveAssurance.test.ts` (60-step GFM table FSM) |
| `STATE-04` | `PASS` | Seeded FSM | `test/markdownLiveViewAssurance.test.ts` (YAML box FSM) |
| `STATE-05` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts` (freshResourceValue, links tabs) |
| `STATE-06` | `PASS` | Security | `test/markdownLiveViewAssurance.test.ts` (B9 portaled hover guard) |
| `STATE-07` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts` (settleFolds, widgetRangeNow) |
| `STATE-08` | `PASS` | Pairwise + Unit | `test/markdownLiveViewAssurance.test.ts` (Matrix 2 panel tab state) |
| `ERR-01` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts` (B4, hasUnclosedFrontMatter) |
| `ERR-02` | `PASS` | Seeded FSM | `test/markdownLiveViewAssurance.test.ts` (YAML box fence hold & lost-draft) |
| `ERR-03` | `PASS` | Unit + Contract | `test/markdownLiveAssurance.test.ts`, `test/markdownLiveViewAssurance.test.ts` (multiline YAML) |
| `ERR-04` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts` (B4 template header guard) |
| `ERR-05` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts` (broken links, property & SQL validation) |
| `ERR-06` | `PASS` | Security + Unit | `test/markdownLiveViewAssurance.test.ts` (image traversal, SVG & pictureDrawnAgain) |
| `ERR-07` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts` (transclusion cycle cap) |
| `ERR-08` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts` (Mermaid error line & KaTeX fallback) |
| `ERR-09` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts` (unfinishedSearchNote timeout warning) |
| `ERR-10` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts` (safeDecodeUriComponent fallback) |
| `ERR-11` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts` (activeDocIfCurrent switch abort) |
| `ERR-12` | `PASS` | Unit + Contract | `test/markdownLiveViewAssurance.test.ts` (B3/B10 RO errors, orphan cleanup) |

---

## 7. Open Questions & Ambiguities

- None. All Phase 1 product-intent questions (`Q1`–`Q6`), inferred behaviors (`I1`–`I7`), and queued defects (`B1`–`B10`) were confirmed by the user on `2026-12-04` and incorporated into Sections 1–4 above.
