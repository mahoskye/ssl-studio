# Feature: Reference Panel & Read Assist

- **Status:** `Active`
- **Area:** `src/shared/{referenceCatalog,safeUrl,readAssist,codeTokens,lexicalTokens}.ts`, `src/view/panels/{Reference,server,SectionSplitter}.*`, `src/view/lsp/{facts,session,client}.ts`, `src/view/agent/markdown.ts`, `src/view/editor/{markdownCode,cmCodeHighlight,MarkdownLiveEditor}.*`, `src/shared/editorDocHelpers.ts`, `src/view/{App,commands,state,style.css}.*`
- **Last Verified:** `2026-12-14`
- **Related Docs:** [ARCHITECTURE.md](../ARCHITECTURE.md), [UI-DESIGN.md](../UI-DESIGN.md), [LSP-REQUESTS.md](../LSP-REQUESTS.md), [ADR 0003](../adr/0003-the-language-server-owns-ssl.md), [ADR 0007](../adr/0007-design-is-held-to-a-standard-that-serves-starlims-work.md), [ADR 0008](../adr/0008-a-table-in-documentation-has-at-most-four-columns.md), [ADR 0009](../adr/0009-nothing-is-lost-or-destroyed-without-a-say.md), [ADR 0010](../adr/0010-everything-works-from-the-keyboard.md), [ADR 0027](../adr/0027-folio-bento-shell-and-oklch-themes.md), [ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md), [ADR 0038](../adr/0038-an-sql-data-source-is-shown-and-formatted-as-sql.md), [ADR 0050](../adr/0050-a-filter-is-out-of-sight-until-it-is-asked-for.md), [ADR 0056](../adr/0056-multi-root-workspaces.md), [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md), [Markdown Live Preview & Inspector](markdown-live-preview-and-inspector.md), [Settings, Themes & Customizations](settings-themes-and-customizations.md), [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md), [Health, Problems & Output](health-problems-and-output.md), [Multi-Root Workspaces](multi-root-workspaces.md)

---

## 1. Purpose & Scope

**Problem solved:** STARLIMS developers need a fast, categorized, live language reference for SSL built-ins without duplicating an SSL parser or drifting from `starlims-lsp` (ADR 0003), calm cursor-and-pointer reading focus inside long Markdown specifications and knowledge docs, accurate Monaco/TextMate syntax highlighting inside Markdown fenced code blocks, LSP-backed SSL lexical/semantic comment and identifier facts for IDE tooling, and one consistent set of LSP offline/silence messages across panels. **Reference Panel & Read Assist** covers these five tightly coupled language-assistance and reading subsystems.

**In scope:**
- Categorized SSL Reference catalog (`src/shared/referenceCatalog.ts`): 9 language sections, 460 published STARLIMS SSL Reference elements, 11 runtime-verified v12 predefined globals, 10 conceptual guides, live `starlims-lsp` completion merging, domain/keyword filtering, canonical tree grouping, precedence ordering, related-guide mapping, and GitHub Pages URL construction.
- SSL Reference sidebar panel (`src/view/panels/Reference.tsx`) and workspace knowledge matcher (`matchingProjectDocsForReference` in `src/shared/editorDocHelpers.ts`): live LSP completion/hover loading (`describe` / `describeElement`), resizable detail card, safe editor insertion, `Find in Docs` / `Find usages`, external docs links, ADR 0050 section filter funnel, and keyboard tree navigation (ADR 0010).
- Markdown Read Assist (`src/shared/readAssist.ts` and the Read Assist controller in `src/view/editor/MarkdownLiveEditor.tsx` / `cmLive.css`): cursor-floor + pointer-ahead active-unit calculation, Live/Read mode reconciliation, lightbox clearing, and `markdownReadingHighlight` integration.
- Fenced code parsing and Monaco token extraction (`src/shared/codeTokens.ts`, `src/view/editor/markdownCode.ts`, and `src/view/editor/cmCodeHighlight.ts` fence/token plumbing): ReDoS-safe quote prefix scanning, CommonMark fence open/close matching, language alias normalization, Monaco colorized HTML span decoding, and theme-revision LRU token caching.
- LSP lexical and semantic facts (`src/shared/lexicalTokens.ts`, `src/view/lsp/facts.ts`): UTF-16 line/offset mapping, length-preserving comment blanking across SSL, `.ds`/`.ds.txt` SQL data sources, and SQL, binary token lookup, semantic token decoding, `isSslOwnWord`, and per-model version/epoch caching.
- Shared LSP panel status copy (`src/view/panels/server.ts`): `serverDown()`, `serverSilent()`, and `sslOutlineEmpty()` used by Reference, Objects/Outline, Problems, and Health.

**Non-goals (explicitly out of scope):**
- Implementing an SSL parser, tokenizer, linter, or formatter inside SSL Studio; `starlims-lsp` remains the sole authority for SSL syntax, built-ins, hover docs, `ssl/lexicalTokens`, and semantic tokens (ADR 0003; [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md)).
- Owning Monaco hover/completion/semantic-token providers, `LspSession` transport/silence timers, or TextMate grammar loading (cross-linked to [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md)).
- Owning full Markdown Live Preview widgets, CM6 editor editing/table/callout lifecycle, or `MarkdownInspector.tsx` (cross-linked to [Markdown Live Preview & Inspector](markdown-live-preview-and-inspector.md)).
- Owning Settings UI/storage or the 27-theme OKLCH palette generator (cross-linked to [Settings, Themes & Customizations](settings-themes-and-customizations.md); this spec covers how Reference, Read Assist, and code-token caches react to them).
- Owning Activity Bar docking, `Menu.tsx`, `Rows.tsx`, `SectionSplitter.tsx`, or StatusBar chrome (cross-linked to [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md)).

---

## 2. Current Behavior

Observable, testable requirements derived from ADRs `0003`, `0007`, `0008`, `0009`, `0010`, `0027`, `0032`, `0038`, `0050`, `0056`, [ARCHITECTURE.md](../ARCHITECTURE.md), [UI-DESIGN.md](../UI-DESIGN.md), [LSP-REQUESTS.md](../LSP-REQUESTS.md), existing tests, and confirmed product decisions (`Q1`–`Q6`, `I1`–`I5`).

| ID | Behavior | Trigger | Expected outcome |
| --- | --- | --- | --- |
| `REQ-01` | Categorized catalog | LSP completions | Maps live LSP built-ins onto 9 sections (460 elements + 11 globals) w/ `Other` fallback & URLs. |
| `REQ-02` | Globals curation | Kind-6/21 items | Withholds 13 unverified globals & non-literal status keys; injects `Request`/`Response` + note. |
| `REQ-03` | Search & grouping | Filter / render | Multi-word search across metadata/guides; groups Section->Category->Subcat w/ canonical sort. |
| `REQ-04` | Header & filters | Click / type | Always-visible lookup box (ADR 0050), Guides menu, `Collapse all`, & section funnel + chip. |
| `REQ-05` | Detail & hover | Select entry | Opens resizable detail card w/ live LSP hover Markdown, fallback summary, & sanitized links. |
| `REQ-06` | Safe insertion | Click `Insert` | Inserts into active CM6 Live or visible Monaco; blocks Graph, Review, binary, hidden, & RO. |
| `REQ-07` | Cross-links | Action / link | Runs `Find in Docs` & `Find usages`, opens HTTPS docs/guides, & links kept snippets/notes. |
| `REQ-08` | Agent lookup | `describeElement` | Queries live `starlims-lsp` hover via unique scratch URI for Plan/Agent built-in context. |
| `REQ-09` | Tree keyboard a11y | Keys in panel | WAI-ARIA roving tree nav, filter `ArrowDown` into tree, `Escape` clear/close, & full focus. |
| `REQ-10` | Read Assist index | Cursor / pointer | Dims units strictly below `max(cursor, pointer)` in Live & pointer in Read when setting on. |
| `REQ-11` | Read Assist bounds | Scroll / overlay | Keeps cursor floor, top `6px` header grace, clears on lightboxes, & honors reduced motion. |
| `REQ-12` | Fence scanning | Parse MD fence | Linear quote scan, CommonMark backtick info check, exact numeric `quoteDepth` & indent close. |
| `REQ-13` | Fence lang alias | Normalize lang | Maps aliases to Monaco IDs via prototype-safe lookup + `languageFor` extension fallback. |
| `REQ-14` | Token HTML decode | Colorized HTML | Extracts UTF-16 `.mtk*` spans w/ entity & astral decoding, line-0 `bomPrefix`, & run merging. |
| `REQ-15` | Code highlight cache | Live / Read view | Theme-revision LRU cache (`200`), `syncCodeTokenStyles()`, CM6 highlight, & `colourCode()`. |
| `REQ-16` | Lexical blanking | SSL / DS / SQL | Blank comments w/ exact byte/UTF-16 length & EOLs via LSP -> grammar -> DS SQL fallback. |
| `REQ-17` | Own-word & facts | Hover / graph | Decodes semantic tokens & `isSslOwnWord`; caches per model `(version, epoch)` in `facts.ts`. |
| `REQ-18` | LSP status copy | Down / silent | Unified `serverDown()`, `serverSilent()`, & `sslOutlineEmpty()` phrasing across all panels. |

**Behavioral details:**
- For `REQ-01` through `REQ-04` (`Q1`, `Q5`, `I1`, `I2`, `B3`, `B5`, `C3-4`, `C3-5`, `C3-6`), `buildReferenceEntries()` in `src/shared/referenceCatalog.ts` merges live `starlims-lsp` completions (`LISTED_LSP_COMPLETION_KINDS = {2, 3, 6, 7, 14, 21, 24}`) onto the 9-section public STARLIMS SSL Reference taxonomy (`functions` 330, `classes` 29, `returns` 12, `keywords` 38, `operators` 32, `types` 8, `literals` 3, `special-forms` 8, `globals` 11, plus 10 `REFERENCE_GUIDES`), validating non-array/null/whitespace/non-string LSP fields and clamping 1-char `hoverProbe` offsets (`C3-4`), with frozen null-prototype `REFERENCE_SECTION_MAP`, `REFERENCE_GUIDE_MAP`, `SECTION_CATEGORY_ORDER`, and `SECTION_ICON` maps (`C3-5`). Under strict ADR 0003 gating (`Q1`), when `starlims-lsp` is down only `serverDown()` and online Guides show, and when LSP returns zero recognized built-ins `buildReferenceEntries()` returns `[]` so the `"The language server sent no reference entries."` retry banner surfaces (`B5`). Unknown future built-ins from newer `starlims-lsp` releases fall into an `"Other"` category with section-index URLs so nothing new is dropped. Operators, literals, special forms, obtained objects, and globals keep canonical precedence/catalog order (`a.order - b.order`), while functions, classes, and keywords sort alphabetically within categories/subcategories. Per ADR 0050, Reference keeps its top `<input class="filter" autocomplete="off" spellcheck="false">` always visible as a lookup box guarded against IME composition (`isImeComposing`, `C3-6`) while placing categorical section filters in the header funnel menu (accented `filter-filled` icon + removable `.docs-tag-active` chip when active). Manual section/category collapse clicks and `Collapse all` (`data-ref-collapse-all="true"`) work even while a text or section filter is active (`B3`), clearing manual collapse overrides when the query or section filter changes. `filter()` and `sectionFilter()` persist across workspace switches while `open(null)` resets (`Q5`). At rest, `functions` starts expanded while other sections start collapsed, and `types` and `literals` flatten without a redundant single-category wrapper (`I1`).
- For `REQ-05` through `REQ-09` (`Q2`, `Q3`, `Q4`, `I1`, `I3`, `B1`, `B2`, `B4`, `B6`, `B7`, `C2-1`, `C2-3`, `C2-5`, `C2-6`, `C2-8`, `C3-1`, `C3-2`, `C3-4`, `C3-6`, `C3-7`, `C3-8`), selecting a Reference entry opens `.reference-detail` above a persisted `SectionSplitter` (`reference.detail.h`, clamped `[100, 520]px`, default `220px`, `I1`, IME/modifier guarded `C3-6`), fetches full hover Markdown from `starlims-lsp` via `describe()` using a unique scratch URI (`nextReferenceScratchUri(root)`), skips LSP round-trips when `entry.hoverProbe` is omitted (`B4`), when `describeElement()` receives a blank name (`C2-8`), or while LSP is still starting (`epoch <= 0`, `C3-8`), ignores non-string hover `contents.value` (`C3-4`), falls back immediately to `entry.detail`/`entry.doc` with a quiet summary notice while `serverSilent()` is true (`B4`, `Q2`, upgrading cleanly if a late answer arrives or LSP restarts), redacts any secret tokens in load/RPC failure strings via `redactSecrets()` (`C3-2`), aborts stale load/hover results across full workspace resets (`onWorkspaceFullReset` + `workspaceResetEpoch()`, `C2-1`), uses SSL `;`-terminated comment syntax in endpoint probes (`B6`), and renders sanitized HTML through `renderReply()` (`REPLY_PURIFY_CONFIG` forbidding `target`/active tags and requiring `https?://[^/\\]`, `math: false`, `followReplyLink` / `followReplyKeyDown`, `C3-1`, `C3-7`) using narrowed `<Show>` callback accessors (`B7`). `insertReferenceText()` writes `entry.insertText` into the active CM6 Live editor or visible Monaco editor, refusing Call Graph, `ReviewView`, binary tabs, disposed/mismatched models, stale `live.path`, hidden Monaco instances, and Read-Only / nested-RO workspace folders (`isPathReadOnly(doc.path)`, ADR 0056, `B1`, `Q3`, `C2-6`), while disabling `.ref-insert-btn` reactively (tracking `state.kindVersion`) with an explanatory tooltip on Read-Only files. `Find in Docs` searches `docsFolderGlob()`, `Find usages` searches workspace-wide with `wholeWord: true`, `Full docs` / Guides / reply links open validated HTTP(S) URLs via `parseSafeHttpUrl()` + `openReferenceUrl()` with `"noopener,noreferrer"` (blocking control chars, credentials, backslashes, malformed/non-HTTP(S) schemes, and oversized inputs, `C3-1`), and `matchingProjectDocsForReference()` surfaces up to 6 `snippets` and 6 `decisions`/`reference` notes matching whole-word terms of length `>= 2` (`I3`). `.ref-tree` implements full WAI-ARIA roving-tabindex keyboard tree navigation guarded against IME composition (`isImeComposing`, `C3-6`, `ArrowUp`/`ArrowDown`/`ArrowLeft`/`ArrowRight`/`Home`/`End`/`Enter`/`Space`, including sibling `.ref-sec-web` buttons whose hover/focus cleanly hides `.ref-count` to prevent digit overlap, `C2-3`), closes detail on `Escape` with disposal-safe focus restoration (`C2-5`), and wires filter-box `ArrowDown` via `[data-rows]`/`[data-row]` (`B2`, `Q4`, ADR 0010).
- For `REQ-10` and `REQ-11` (`Q6`, `I5`, `B11`, `C2-5`), `resolveReadAssistActiveIndex()` returns `null` when disabled (`markdownReadingHighlight === false`), when `unitCount` is non-finite or `<= 0`, or when neither `cursorIndex` nor `pointerIndex` is finite, clamping truncated integers to `[0, unitCount - 1]`. In Markdown Live mode, an active cursor establishes a minimum lit floor so reading ahead with the mouse extends brightness (`max(cursorIndex, pointerIndex)`) while moving the mouse above the cursor keeps text bright down to the cursor; in Read mode, only the pointer index applies. Hovering above `contentRect.top - 6` keeps the document bright (`I5`). Dimmed units receive `.cm-md-read-below` (`opacity: 0.68`, `120ms ease`, disabled under `prefers-reduced-motion: reduce`, `Q6`, `I5`), both image `lightbox()` and Mermaid `mermaidBox()` reactively clear dimming while open (`B11`), and `createReadAssistLifecycle()` guards deferred `onFocusOut` microtasks and untracked rAF callbacks against post-unmount scheduling (`C2-5`).
- For `REQ-12` through `REQ-15` (`I4`, `B8`, `B9`, `B10`, `C2-7`, `C3-8`), `src/shared/codeTokens.ts` provides linear-time `scanQuotePrefix()`, CommonMark-accurate `parseFenceOpen()` (rejecting backticks in backtick info strings), `isFenceClose()` (exact numeric `quoteDepth`, `containerIndent`, and `0..3` leading spaces), `stripQuotePrefix()`, `fenceContainerIndent()`, prototype-safe `normalizeFenceLang()` (`B8`), and `parseMonacoColorizedHtml()` (decoding named/decimal/hex HTML entities including astral surrogate pairs, applying `bomPrefix` on line 0 only, whitelisting `^mtk(?:\d+|[bius])$`, and coalescing adjacent identical runs). `markdownCode.ts` caches tokenized blocks per theme revision (`MAX_TOKEN_CACHE = 200`, `I4`) without letting stale `themeVer` calls thrash the active cache (`B10`), calls `syncCodeTokenStyles()`, and exposes `colourCode()` (aborting mid-loop if `currentThemeVersion()` changes (`C3-8`) and clearing `data-coloured` if disconnected mid-await so reconnected blocks re-colour cleanly, `C2-7`); `cmCodeHighlight.ts` and `cmLivePlugin.ts` pass exact numeric `quoteDepth` and `containerIndent` (`B9`), increment `requestSeq` when `missing` clears (`C2-7`), and enforce `MAX_BLOCK_LINES = 2000`, `MAX_BLOCK_CHARS = 100_000`, and `TYPING_DEBOUNCE_MS = 35ms` (`I4`).
- For `REQ-16` through `REQ-18` (`B12`, `C2-2`, `C2-4`, `C3-2`, `C3-3`), `src/shared/lexicalTokens.ts` places `starlims-lsp` `ssl/lexicalTokens` ranges and semantic tokens onto document text without parsing SSL locally (ADR 0003): `lineStarts()` and `offsetAt()` support `\r\n`, `\n`, and lone `\r` while clamping/truncating `NaN`, `Infinity`, and fractional positions to exact integer offsets (`C3-3`); `sanitizeLexTokens()`, `withoutTokens()` (handling unsorted, null, or non-finite tokens cleanly while keeping exact length, `B12`, `C3-3`), `withoutSpans()`, and `withoutComments()` replace comments with spaces while preserving exact character length and line endings — using LSP tokens first for SSL (returning `null` on malformed non-array LSP payloads in `session.ts`, `C3-3`), falling back to TextMate `sslCommentSpans`, and stripping SQL comments (`--`, `/* */`) outside LSP-read SSL spans for `.ds`/`.ds.txt` data sources (`isDataSourceName`, with case-insensitive compound extension preservation in `session.scratchLexical()` / `formatText()`, `C2-4`) and pure SQL files (`sql`, `pgsql`, `mysql`). `decodeNameTokens()`, `namesByLine()`, `tokenAt()` (handling unsorted/malformed token arrays safely, `C3-3`), and `isSslOwnWord()` identify keywords, `:member` properties/methods, and declared names (`facts.ts` short-circuits offline `epoch === 0`, caches per-model answers by `(version, lspReadyEpoch, docOpen)`, retries reactively via `lspDocOpenEpoch` after `didOpen` instead of poisoning `NO_FACTS`, and re-checks language/epoch/disposal on resolution, `C2-2`). `src/view/panels/server.ts` provides unified `serverDown()`, `serverSilent()`, and `sslOutlineEmpty()` messages anchored to StatusBar's `"LSP"` / `"LSP not answering"` labels and redacts secrets in LSP/outline failure messages via `redactSecrets()` (`C3-2`).

---

## 3. Contracts, Settings & Knobs

Feature-owned knobs (`KNOB-*`) and contracts (`CTR-*`). Cross-cutting LSP session transport, Settings storage, Markdown Live editor lifecycle, and Shell panel docking live in linked sibling specs.

| ID | Knob / Contract | Values / Default | Rules & bounds |
| --- | --- | --- | --- |
| `KNOB-01` | Reference `filter` | `""` (default) | Always-visible lookup input (ADR 0050); `Escape` clears text; `ArrowDown` enters tree. |
| `KNOB-02` | `sectionFilter` | `"all"` (def) | `"all"` or 1 of 9 `ReferenceSectionId`s via funnel menu; removable chip while active. |
| `KNOB-03` | Tree fold state | `functions` open | Rest keeps `functions` open; manual collapse overrides work under filter & reset on chg (`I1`). |
| `KNOB-04` | `reference.detail.h` | `220` (`100-520`) | Persisted via `recall`/`remember`; `clampReferenceHeight` falls back on bad values (`I1`). |
| `KNOB-05` | `markdownReading…` | `true` (default) | `state.settings.markdownReadingHighlight !== false`; toggles Read Assist in Live/Read. |
| `KNOB-06` | Read Assist style | `0.68`, `6px` | `.cm-md-read-below` opacity `0.68`, `120ms ease` (off w/ reduced motion), `6px` top grace (`I5`). |
| `KNOB-07` | Highlight caps | Module consts | `MAX_TOKEN_CACHE=200`, `MAX_BLOCK_LINES=2000`, `MAX_BLOCK_CHARS=100k`, `35ms` debounce (`I4`). |
| `KNOB-08` | Knowledge cap | `6` / `len>=2` | `relatedDocs` slices `snippets` & `notes` to `6`; matcher ignores `term.length < 2` (`I3`). |
| `KNOB-09` | Globals filter | 13 withheld | `PENDING_QUALIFICATION_GLOBALS` withheld; `GENERIC_LSP_GLOBAL_DOC` uses curated v12 doc (`I2`). |
| `KNOB-10` | Flat sections | `types`/`lits` | `types` & `literals` skip nested category accordion when single flat group (`I1`). |
| `CTR-01` | Sole SSL owner | ADR 0003 | Zero local SSL parser/tokenizer; completions, hovers, lexical & semantic facts from LSP. |
| `CTR-02` | `referenceCatalog` | Pure catalog API | 460 elements, 11 globals, 10 guides, 9 sections; merge, filter, group, guide & URL fns. |
| `CTR-03` | Scratch URIs | `.ssl-studio/` | `nextReferenceScratchUri` monotonic; epoch-guarded `didClose`; excluded from Graph/Diag. |
| `CTR-04` | URL & MD safety | HTTPS + Purify | `parseSafeHttpUrl` + `noopener,noreferrer` (no creds/C0/`\`); `renderReply` sanitized. |
| `CTR-05` | Read-Only lock | ADR 0056 | `insertReferenceText` blocks `isPathReadOnly(doc.path)` fail-closed & disables RO button. |
| `CTR-06` | `readAssist.ts` | Pure index fn | `resolveReadAssistActiveIndex`: total on invalid/NaN/empty; clamps finite `max(cur, ptr)`. |
| `CTR-07` | `codeTokens.ts` | Pure fence/HTML | Prototype-safe `normalizeFenceLang`, linear `scanQuotePrefix`, CommonMark & UTF-16 `.mtk*`. |
| `CTR-08` | `lexicalTokens.ts` | Pure range API | Length/EOL-preserving `withoutTokens`/`withoutSpans`/`withoutComments`, `tokenAt`, own-word. |
| `CTR-09` | `facts.ts` cache | Model `WeakMap` | Caches `(version, lspReadyEpoch)`; discards edited/disposed answers; grammar fallback. |
| `CTR-10` | `server.ts` copy | Shared banners | Exact `serverDown()`, `serverSilent()`, `sslOutlineEmpty()` phrasing synced to StatusBar. |
| `CTR-11` | Source invariants | Test contracts | Preserves `referencePanel`, `r8b`, `editorBlocksReference`, `lexicalTokens`, `lspNotAnswering`. |
| `CTR-12` | 27-theme AA & UI | `>=4.5:1`/narrow | WCAG AA across 27 themes (incl. Split Warm), Codicons only, clean `720px` sidebar layout. |
| `CTR-13` | Public hygiene | `AGENTS.md` | Zero work STARLIMS code, staff names, deployment hosts, credentials, or legacy `BAL` text. |

**Cross-cutting links:**
- `LspSession` transport, `lspReadyEpoch`, `lspAnswering` silence timer, `ssl/lexicalTokens`, semantic tokens, and scratch URI filtering: [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md)
- Markdown Live/Read CM6 editor host, `liveBridge`, `MarkdownInspector`, and `colourCode` hover cards: [Markdown Live Preview & Inspector](markdown-live-preview-and-inspector.md)
- `markdownReadingHighlight` setting schema/UI, 27-theme OKLCH tokens, and `syncCodeTokenStyles()`: [Settings, Themes & Customizations](settings-themes-and-customizations.md)
- Activity Bar registration (`reference`), `Menu.tsx`, `Rows.tsx`, `SectionSplitter.tsx`, and StatusBar `"LSP"` / `"LSP not answering"` items: [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md)
- `serverDown()` / `serverSilent()` / `sslOutlineEmpty()` usage in Health, Problems, and Outline: [Health, Problems & Output](health-problems-and-output.md)
- Multi-root workspace folder scoping and fail-closed `isPathReadOnly()` locks (ADR 0056): [Multi-Root Workspaces](multi-root-workspaces.md)

---

## 4. States & Failure Modes

Lifecycle states (`STATE-*`) and validation, race, and recovery failure modes (`ERR-*`).

| ID | State / Trigger | Expected | Recovery |
| --- | --- | --- | --- |
| `STATE-01` | Ref load / ready | Loading -> tree | Shows `"Loading the reference…"` while starting; reloads cleanly on `lspReadyEpoch` bump. |
| `STATE-02` | Ref filtering | Expand & fold | Auto-expands matching sections/cats; honors manual collapses until query/section changes. |
| `STATE-03` | Ref detail pane | Open / resize | Shows hover docs, actions, related guides & project links; persists height; `Escape` closes. |
| `STATE-04` | Ref WS switch | Clean reset | Clears `open` & tree key on root or `onWorkspaceFullReset`; keeps `Q5` filters. |
| `STATE-05` | Read Assist mode | Live vs Read | Live uses cursor floor + pointer ahead; Read uses pointer only; reconciles on focus/scroll. |
| `STATE-06` | Lightbox / toggle | Instant clear | Cancels rAF & strips `.cm-md-read-below` when setting off or `lightbox`/`mermaidBox` opens. |
| `STATE-07` | Token LRU cache | Theme / edit | Theme rev change clears cache cleanly; active typing preserves mapped CM6 decorations. |
| `STATE-08` | Facts upgrade | Async refresh | `sslFactsNow` triggers reactive re-run when `arrived` or `lspReadyEpoch` upgrades from null. |
| `ERR-01` | LSP down / failed | `serverDown()` | Shows restart hint across Reference, Outline, Problems & Health; keeps online Guides usable. |
| `ERR-02` | LSP silent | `serverSilent()` | Empty Reference shows silence hint; open detail falls back to summary + notice (no hang). |
| `ERR-03` | Empty/bad load | Error + retry | Load error or 0 LSP built-ins shows clear message with working `Try again` refetch control. |
| `ERR-04` | Blocked/RO insert | Fail closed | Graph, Review, binary, hidden Monaco, or RO folder refuses insert w/ toast & zero edits. |
| `ERR-05` | Missing hover | Safe fallback | Skips LSP when `hoverProbe` omitted; empty/failed hover falls back to `detail`/`doc` or URL. |
| `ERR-06` | Bad Assist index | No `NaN` leak | Non-finite, negative, or float `unitCount`/indices return `null` or clamped int safely. |
| `ERR-07` | Hostile fence | Linear & safe | 2000+ `>` quotes, `constructor`/`__proto__` langs, & bad HTML never hang or leak prototypes. |
| `ERR-08` | Bad/stale tokens | Exact length | Unsorted/OOB `LexToken`s, edited/disposed models, or older LSP degrade w/ exact text length. |
| `ERR-09` | Non-HTTPS URL | Blocked safely | `openReferenceUrl` ignores non-`http(s):` URLs; `renderReply` strips forbidden tags/attrs. |

---

## 5. Design Deltas

Append-only chronological log of changes from the initial brownfield specification.

| Date | Change | Replaced | Why |
| --- | --- | --- | --- |
| `2026-12-05` | Initial brownfield | — | Drafted from ADRs `0003`–`0056`, docs, existing tests, & Phase 1 audit (`B1`–`B12`, `Q1`–`Q6`). |
| `2026-12-05` | Confirmed Q1-Q6 | Draft & B1-B12 | Locked strict ADR 0003 gate, silence fallback, RO lock, ARIA tree, WS filter, `0.68`, I1-I5. |
| `2026-12-05` | QA Pass 1 fix | `D1`–`D4`, `W1`–`W3` | Fresh test shims, Escape focus fallback, 0..3 fence indent cap, trimmed empty, facts/silence. |
| `2026-12-05` | QA Pass 2 fix | `P2-1, P2-2, W4` | Connected treeEl focus guard, panel-level Escape close, non-vacuous scratch epoch didClose. |
| `2026-12-05` | Promoted Active | `Draft` | Independent QA Pass 3 `PASS` across all 58 IDs, 5226 repo tests, & live 5-config Chromium. |
| `2026-12-06` | Cycle 2 QA ratchet | `C2-1`–`C2-8` | WS full-reset, facts didOpen retry, sec-web fix, DS.TXT, unmount, RO/model & cache guards. |
| `2026-12-14` | Cycle 3 QA ratchet | `C3-1`–`C3-8` | Safe HTTP(S) URLs, redaction, lex NaN/unsorted, LSP guards, null-proto, IME, color/hover. |
| `2026-12-14` | Cycle 3 P2 ratchet | `P2-1`–`P2-4` | LspClient send redact, nested/mutated `tokenAt`, `NameToken` guards, DOM `href` filter. |
| `2026-12-14` | Cycle 3 P3 ratchet | `P3-1`–`P3-2` | Block mixed `/\` & `\/` protocol-relative `href`s; safe null-proto error coercion in LSP. |
| `2026-12-27` | Names stand first | By section alone | What goes by the name that is typed, as `.AND.`, stood below 147 others (`REQ-03`). |
| `2026-12-28` | Clear filter | Keyboard on nothing | The lookup box has the keyboard, with its text selected (`REQ-04`). |

---

## 6. Verification & Traceability

Default-FAIL traceability matrix. All 58 IDs passed deterministic assurance suites and fresh independent `qa-evaluator` Pass 3 verification (including live 5-config Chromium inspection).

| ID | Status | Layer | Proof / note |
| --- | --- | --- | --- |
| `REQ-01` | `PASS` | `unit, contract` | `test/referenceReadAssistAssurance.test.ts`, `test/referencePanel.test.ts`; QA P3 |
| `REQ-02` | `PASS` | `unit` | `test/referenceReadAssistAssurance.test.ts`, `test/referencePanel.test.ts`; QA P3 |
| `REQ-03` | `PASS` | `unit, pairwise` | `test/referenceReadAssistAssurance.test.ts`, `test/referencePanel.test.ts`; QA P3 |
| `REQ-04` | `PASS` | `unit, live-ui` | `test/referenceReadAssistViewAssurance.test.ts`; live QA P3 |
| `REQ-05` | `PASS` | `unit, live-ui` | `test/referenceReadAssistViewAssurance.test.ts`; live QA P3 |
| `REQ-06` | `PASS` | `unit, live-ui` | `test/referenceReadAssistViewAssurance.test.ts`, `test/r8bPanelsAndMenus.test.ts`; live QA P3 |
| `REQ-07` | `PASS` | `unit, live-ui` | `test/referenceReadAssistAssurance.test.ts`, `test/editorBlocksReference.test.ts`; live QA P3 |
| `REQ-08` | `PASS` | `unit` | `test/referenceReadAssistViewAssurance.test.ts`; QA P3 |
| `REQ-09` | `PASS` | `unit, live-ui` | `test/referenceReadAssistAssurance.test.ts`, `test/referenceReadAssistViewAssurance.test.ts` |
| `REQ-10` | `PASS` | `unit, live-ui` | `test/referenceReadAssistAssurance.test.ts`, `test/uxPolish.test.ts`; live QA P3 |
| `REQ-11` | `PASS` | `unit, live-ui` | `test/referenceReadAssistAssurance.test.ts`, `test/referenceReadAssistViewAssurance.test.ts` |
| `REQ-12` | `PASS` | `unit` | `test/referenceReadAssistAssurance.test.ts`, `test/codeTokens.test.ts`; QA P3 |
| `REQ-13` | `PASS` | `unit` | `test/referenceReadAssistAssurance.test.ts`, `test/referenceReadAssistViewAssurance.test.ts` |
| `REQ-14` | `PASS` | `unit` | `test/referenceReadAssistAssurance.test.ts`, `test/codeTokens.test.ts`; QA P3 |
| `REQ-15` | `PASS` | `unit, live-ui` | `test/referenceReadAssistViewAssurance.test.ts`; live QA P3 |
| `REQ-16` | `PASS` | `unit, contract` | `test/referenceReadAssistAssurance.test.ts`, `test/lexicalTokens.test.ts`; QA P3 |
| `REQ-17` | `PASS` | `unit, contract` | `test/referenceReadAssistAssurance.test.ts`, `test/referenceReadAssistViewAssurance.test.ts` |
| `REQ-18` | `PASS` | `unit` | `test/referenceReadAssistViewAssurance.test.ts`, `test/lspNotAnswering.test.ts`; QA P3 |
| `KNOB-01` | `PASS` | `pairwise, live-ui` | `test/referenceReadAssistAssurance.test.ts`; live QA P3 |
| `KNOB-02` | `PASS` | `pairwise, live-ui` | `test/referenceReadAssistAssurance.test.ts`; live QA P3 |
| `KNOB-03` | `PASS` | `pairwise, live-ui` | `test/referenceReadAssistAssurance.test.ts`; live QA P3 |
| `KNOB-04` | `PASS` | `unit, live-ui` | `test/referenceReadAssistViewAssurance.test.ts`, `test/r8bPanelsAndMenus.test.ts`; live QA P3 |
| `KNOB-05` | `PASS` | `pairwise, live-ui` | `test/referenceReadAssistAssurance.test.ts`, `test/markdownLiveViewAssurance.test.ts` |
| `KNOB-06` | `PASS` | `unit, live-ui` | `test/referenceReadAssistAssurance.test.ts`, `test/referenceReadAssistViewAssurance.test.ts` |
| `KNOB-07` | `PASS` | `unit` | `test/referenceReadAssistViewAssurance.test.ts`; QA P3 |
| `KNOB-08` | `PASS` | `unit` | `test/referenceReadAssistAssurance.test.ts`, `test/editorBlocksReference.test.ts`; QA P3 |
| `KNOB-09` | `PASS` | `unit` | `test/referenceReadAssistAssurance.test.ts`, `test/referencePanel.test.ts`; QA P3 |
| `KNOB-10` | `PASS` | `unit, live-ui` | `test/referenceReadAssistAssurance.test.ts`; live QA P3 |
| `CTR-01` | `PASS` | `contract` | `test/referenceReadAssistAssurance.test.ts`, `test/referenceReadAssistViewAssurance.test.ts` |
| `CTR-02` | `PASS` | `contract` | `test/referenceReadAssistAssurance.test.ts`, `test/referencePanel.test.ts`; QA P3 |
| `CTR-03` | `PASS` | `contract` | `test/referenceReadAssistViewAssurance.test.ts`, `test/r8bPanelsAndMenus.test.ts`; QA P3 |
| `CTR-04` | `PASS` | `contract` | `test/referenceReadAssistAssurance.test.ts`, `test/referenceReadAssistViewAssurance.test.ts` |
| `CTR-05` | `PASS` | `contract, live-ui` | `test/referenceReadAssistViewAssurance.test.ts`; live RO QA P3 |
| `CTR-06` | `PASS` | `contract` | `test/referenceReadAssistAssurance.test.ts`, `test/uxPolish.test.ts`; QA P3 |
| `CTR-07` | `PASS` | `contract` | `test/referenceReadAssistAssurance.test.ts`, `test/codeTokens.test.ts`; QA P3 |
| `CTR-08` | `PASS` | `contract` | `test/referenceReadAssistAssurance.test.ts`, `test/lexicalTokens.test.ts`; QA P3 |
| `CTR-09` | `PASS` | `contract` | `test/referenceReadAssistViewAssurance.test.ts`; QA P3 |
| `CTR-10` | `PASS` | `contract` | `test/referenceReadAssistViewAssurance.test.ts`, `test/lspNotAnswering.test.ts`; QA P3 |
| `CTR-11` | `PASS` | `contract` | `test/referenceReadAssistViewAssurance.test.ts`, `test/referencePanel.test.ts`; QA P3 |
| `CTR-12` | `PASS` | `contract, live-ui` | `test/referenceReadAssistAssurance.test.ts`, `test/referenceReadAssistViewAssurance.test.ts` |
| `CTR-13` | `PASS` | `contract` | `test/referenceReadAssistAssurance.test.ts`; QA P3 |
| `STATE-01` | `PASS` | `state-machine` | `test/referenceReadAssistViewAssurance.test.ts`; live QA P3 |
| `STATE-02` | `PASS` | `state-machine` | `test/referenceReadAssistAssurance.test.ts`; live QA P3 |
| `STATE-03` | `PASS` | `state-machine` | `test/referenceReadAssistViewAssurance.test.ts`; live QA P3 |
| `STATE-04` | `PASS` | `state-machine` | `test/referenceReadAssistViewAssurance.test.ts`, `test/r8bPanelsAndMenus.test.ts`; QA P3 |
| `STATE-05` | `PASS` | `state-machine` | `test/referenceReadAssistAssurance.test.ts`; live QA P3 |
| `STATE-06` | `PASS` | `state-machine` | `test/referenceReadAssistAssurance.test.ts`, `test/referenceReadAssistViewAssurance.test.ts` |
| `STATE-07` | `PASS` | `state-machine` | `test/referenceReadAssistViewAssurance.test.ts`; QA P3 |
| `STATE-08` | `PASS` | `state-machine` | `test/referenceReadAssistViewAssurance.test.ts`; QA P3 |
| `ERR-01` | `PASS` | `unit, live-ui` | `test/referenceReadAssistViewAssurance.test.ts`, `test/lspNotAnswering.test.ts`; QA P3 |
| `ERR-02` | `PASS` | `unit, live-ui` | `test/referenceReadAssistViewAssurance.test.ts`; live QA P3 |
| `ERR-03` | `PASS` | `unit, live-ui` | `test/referenceReadAssistAssurance.test.ts`; live QA P3 |
| `ERR-04` | `PASS` | `unit, live-ui` | `test/referenceReadAssistViewAssurance.test.ts`, `test/r8bPanelsAndMenus.test.ts`; live QA P3 |
| `ERR-05` | `PASS` | `unit` | `test/referenceReadAssistAssurance.test.ts`, `test/referenceReadAssistViewAssurance.test.ts` |
| `ERR-06` | `PASS` | `unit` | `test/referenceReadAssistAssurance.test.ts`; QA P3 |
| `ERR-07` | `PASS` | `unit` | `test/referenceReadAssistAssurance.test.ts`, `test/r2bFormatAndParsers.test.ts`; QA P3 |
| `ERR-08` | `PASS` | `unit` | `test/referenceReadAssistAssurance.test.ts`, `test/referenceReadAssistViewAssurance.test.ts` |
| `ERR-09` | `PASS` | `unit` | `test/referenceReadAssistAssurance.test.ts`, `test/referenceReadAssistViewAssurance.test.ts` |

---

## 7. Open Questions & Ambiguities

- None. All `Q1`–`Q6` (Option A) and `I1`–`I5` decisions confirmed (`2026-12-05`); Cycle 1 (`B1`–`B12`, `D1`–`D4`, `P2-1`–`P2-2`, `W1`–`W4`), Cycle 2 (`C2-1`–`C2-8`), and Cycle 3 (`C3-1`–`C3-8`, `P2-1`–`P2-4`, `P3-1`–`P3-2`) defects ratcheted into permanent deterministic tests.
