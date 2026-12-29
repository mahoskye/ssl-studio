# Feature: Planning Mode & Flowcharts

- **Status:** `Active`
- **Area:** `src/shared/{planSummary,viewModes}.ts`, `src/view/plan/*`, `src/view/panels/Palette.tsx`, `src/view/editor/EditorGroup.tsx`, `src/view/{state,commands,style}.*`
- **Last Verified:** `2026-12-14`
- **Related Docs:** [PLANNING-MODE.md](../PLANNING-MODE.md), [AGENT-INTEGRATION.md](../AGENT-INTEGRATION.md), [WORKING-DOCUMENTS.md](../WORKING-DOCUMENTS.md), [UI-DESIGN.md](../UI-DESIGN.md), [LSP-REQUESTS.md](../LSP-REQUESTS.md), [ADR 0002](../adr/0002-text-is-the-source-of-truth.md), [ADR 0003](../adr/0003-the-language-server-owns-ssl.md), [ADR 0004](../adr/0004-opencode-through-its-service-api.md), [ADR 0005](../adr/0005-a-plan-is-a-document-of-its-own.md), [ADR 0006](../adr/0006-a-project-has-settings-a-readme-and-an-agents-file.md), [ADR 0007](../adr/0007-design-is-held-to-a-standard-that-serves-starlims-work.md), [ADR 0008](../adr/0008-a-table-in-documentation-has-at-most-four-columns.md), [ADR 0009](../adr/0009-nothing-is-lost-or-destroyed-without-a-say.md), [ADR 0010](../adr/0010-everything-works-from-the-keyboard.md), [ADR 0011](../adr/0011-a-picture-is-of-what-can-be-followed.md), [ADR 0013](../adr/0013-the-agent-is-told-the-work-a-question-is-for.md), [ADR 0027](../adr/0027-folio-bento-shell-and-oklch-themes.md), [ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md), [ADR 0033](../adr/0033-single-spec-definition-and-plan-docs.md), [ADR 0034](../adr/0034-in-a-text-editor-sublime-texts-editing-keys-come-first.md), [ADR 0050](../adr/0050-a-filter-is-out-of-sight-until-it-is-asked-for.md), [ADR 0052](../adr/0052-workspace-sqlite-storage-and-local-history.md), [ADR 0056](../adr/0056-multi-root-workspaces.md), [ADR 0057](../adr/0057-opencode-blended-customizations-and-hybrid-agent-runtime.md), [ADR 0058](../adr/0058-ssl-starter-pack-profile-aware-prompts-and-lsp-feedback-loop.md), [Blocks View & Call Graph](blocks-view-and-call-graph.md), [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md), [Markdown Live Preview & Inspector](markdown-live-preview-and-inspector.md), [Multi-Root Workspaces](multi-root-workspaces.md), [Settings, Themes & Customizations](settings-themes-and-customizations.md), [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md), [Source Control & Review](source-control-and-review.md), [Working Documents, Tickets & Exports](working-documents-tickets-and-exports.md)

---

## 1. Purpose & Scope

**Problem solved:** Analysts and STARLIMS developers need a visual, plain-language planning surface where a workflow is drawn as a flowchart (`.plan.json`), read as a structured outline, validated against workspace code and docs, tested via plain-English journeys, refined with an AI agent into a companion plan doc (`<Name>.plan.md`, ADR 0033), and built unit-by-unit into reviewed SSL scripts and STARLIMS unit test scripts — while keeping JSON text as the single source of truth (ADRs 0002, 0005), delegating all SSL knowledge to `starlims-lsp` (ADR 0003), and keeping generated code as the source of truth once built (reporting drift rather than auto-repairing). **Planning Mode & Flowcharts** follows the Excalidraw/Miro visual-diagram precedent (ADR 0032) and adapts the right-hand **Palette** (`Design | Assistant`) to process shapes, contextual Plan/Step inspectors, business test journeys, inline code drilldown, and the five-card Assistant workflow.

**In scope:**
- `.plan.json` schema (`version: 1`), `parsePlan`/`printPlan`, structural JSON line scanner, `summarizePlanForPrompt`, and `New plan…` / `Import Mermaid Flowchart as Plan…` commands.
- `PlanView.tsx` interactive ELK flowchart canvas (`DOWN`/`RIGHT`), direct manipulation (ports, rubber-band wiring, node/stage/wire-route dragging, marquee multi-select, align/distribute, copy/paste, inline editing, Finder, Minimap, SVG picture export, Mermaid copy/sync).
- `PlanTextView.tsx` structured outline, Focus view, and click-branch interactive Test Builder (`textModel.ts`).
- Plain-English business test cases (`plan.tests`), bounded path enumeration (`planPaths`), journey walkthroughs (`PlanTests.tsx`), and STARLIMS test script generation (`testScript.ts`).
- Live static + workspace-ref + doc-link validation (`check.ts`), live code-vs-chart drift & stage-region drift (`drift.ts`), five-state code indicator, and inline code preview (`PlanCodeDrilldown.tsx`).
- Five-card `PlanAssistant.tsx` and Stages 2–5 automation (`run.ts`, `buildRun.ts`, `build.ts`, `built.ts`, `assist.ts`): Refine, Plan doc (`.plan.md`), unattended Build loop with budgets and persisted runs, incremental rebuilds, second opinion, file-by-file Review, and grounded Plan→Agent composer handoffs.
- `Palette.tsx` Planning Mode `Design | Assistant` tabs, `planBridge.ts` (`pendingField`/`holdsPendingEdit`, `builderRequests`), and `EditorGroup.tsx` `Source | Text | Chart` switching (`viewModes.ts`).

**Non-goals (explicitly out of scope):**
- Parsing, tokenizing, linting, formatting, or executing SSL inside SSL Studio; `starlims-lsp` owns every SSL syntax/symbol/call/diagnostic fact (ADR 0003), and SSL tests execute in STARLIMS.
- Owning Blocks View, Call Graph, or SSL/Graph/Markdown Palette controls (cross-linked to [Blocks View & Call Graph](blocks-view-and-call-graph.md) and [Markdown Live Preview & Inspector](markdown-live-preview-and-inspector.md)).
- Owning interactive Agent chat threads, MCP tool servers, or opencode process startup internals (ADR 0004, ADR 0052).
- Owning Review diff viewer internals (`Review.tsx`), Git staging/commits, or local-history storage (cross-linked to [Source Control & Review](source-control-and-review.md)).
- Owning ticket/spec/knowledge catalog indexing, RTM/packet exports, or workspace multi-root folder management (cross-linked to [Working Documents, Tickets & Exports](working-documents-tickets-and-exports.md) and [Multi-Root Workspaces](multi-root-workspaces.md)).

---

## 2. Current Behavior

Observable, testable requirements backed by ADRs `0002`–`0011`, `0013`, `0027`, `0032`–`0034`, `0050`, `0056`, [PLANNING-MODE.md](../PLANNING-MODE.md), [AGENT-INTEGRATION.md](../AGENT-INTEGRATION.md), [WORKING-DOCUMENTS.md](../WORKING-DOCUMENTS.md), [UI-DESIGN.md](../UI-DESIGN.md), existing test suites, and confirmed product decisions (`Q1`–`Q6`, `I1`–`I6`).

| ID | Behavior | Trigger | Expected outcome |
| --- | --- | --- | --- |
| `REQ-01` | Plan schema & I/O | Open / `New plan…` | Parses `version: 1` `.plan.json`, keeps unknown keys, creates under `design/`, summarizes. |
| `REQ-02` | 3-mode view switch | `Source`/`Text`/`Chart` | Switches per-group view (`PLAN_MODE_KEY`, def `chart`); `toggleVisual` flips Chart/Text. |
| `REQ-03` | ELK chart layout | Open / edit chart | Runs multi-pass ELK (`DOWN`/`RIGHT`), diamond tip ports, `compactRoutes`, `fitRegionBounds`. |
| `REQ-04` | Direct editing | Ports / drag / drop | Adds step/decision/branch/call, inserts on wire, drags wires, drops shapes & procedures. |
| `REQ-05` | Manual layout | Drag / nudge / align | Moves nodes/stages (`12px`+guides) & wire segments (`4px`); aligns/distributes & resets. |
| `REQ-06` | Select & clipboard | Shift-drag / `Ctrl+C` | Marquee & multi-select, `Ctrl+A`, `Ctrl+C`/`X`/`V` steps, `Shift+2` zoom & float bar. |
| `REQ-07` | Canvas nav & keys | Wheel / keys / `?` | Zooms/pans, Fit/Whole (`0`), Minimap, `FAR_UNDER` labels, `Finder`, `Keys`, no `Tab` bind. |
| `REQ-08` | Stages & doc links | Stage / doc badge | Adds/renames stages (`regionColor`), links/creates step docs, jumps to code & Call Graph. |
| `REQ-09` | Text & Focus view | Switch to `Text` | Shows structured outline, Focus view, click-branch Test Builder, doc chips & `Ctrl+Z/Y`. |
| `REQ-10` | Business tests | Add / walk / mark | Edits `plan.tests` + `lastRun` STARLIMS notes w/ stale detection; walks `planPaths` (`<=24`). |
| `REQ-11` | Mermaid & SVG | Export / import cmd | Copies/syncs Mermaid (`TD`/`LR`, markers), imports via QuickPick & saves clean SVG picture. |
| `REQ-12` | Static & LSP check | Edit / index settle | Checks flow/labels/refs/docs via LSP into Problems (`OWNER="plan"`, retry `<=6x`). |
| `REQ-13` | Drift & code view | Check / expand Impl | Computes built/manual/region drift via LSP; previews procedure code & target scripts. |
| `REQ-14` | 5-state code dot | Render node / step | Shows Grey/Blue/Green/Yellow/Red dot + badge + aria/tooltip + legend (never color alone). |
| `REQ-15` | Palette plan mode | Active plan tab | Swaps Palette to `Design`/`Assistant` via `planBridge`, auto-rail, `pendingField` commit. |
| `REQ-16` | 5-card Assistant | Open `Assistant` | Renders Workflow, Refine, Build, Code & Tests cards, Q&A drafts, stuck answers & promote. |
| `REQ-17` | 8 build triggers | Any Build trigger | Runs whole/scoped `startBuild` when `.plan.md` matches hash & units; else opens Agent draft. |
| `REQ-18` | Stage 2 Refine | Click `Refine` | Surveys workspace (`surveySaid`), runs `<=4` context rounds, adds questions & ghost edits. |
| `REQ-19` | Stage 3 Plan doc | `Write plan doc` | Blocks on open Qs; drafts `.plan.md` (`SPEC`/`UNITS`/`MAP`, limits, hash) via Review. |
| `REQ-20` | Stage 4 Build loop | `startBuild` | Builds units (`<=3` tries, LSP hints, starter fallback, budgets), resumes cleanly. |
| `REQ-21` | Incremental build | Rebuild changes | Keeps untouched procs (`kept`), rebuilds changed nodes, preserves unlisted built procs. |
| `REQ-22` | Stage 5 Review | `reviewBuild` | Runs second opinion, opens per-script Review w/ stale/`takenBack` guards & reject reason. |
| `REQ-23` | Test script gen | `writeTests`/upd | Generates or updates `<Name>Tests.ssl` (native or starter fallback, Fix w/ Agent) via Review. |
| `REQ-24` | RO & multi-root | RO / secondary root | Blocks RO mutations & LLM runs fail-closed; resolves secondary-root refs w/o corruption. |

**Behavioral details:**
- For `REQ-01` and `REQ-02`, `.plan.json` files (`isPlanPath`) store `{ version: 1, title, goal?, ticket?, targets?, nodes, edges, groups, built?, decisions?, tests? }` formatted via `printPlan`, which leaves the text of all that a change does not touch as it is spaced (`keepJson`, ADR 0116), while preserving unknown fields on root, nodes, groups, edges, and tests, and using null-prototype / `Object.hasOwn` lookups across `built`, `drift`, clipboard `groupNames`, and `TestBranchChoices` so prototype-key IDs (`__proto__`, `constructor`, `prototype`, `toString`, `valueOf`, `hasOwnProperty`) never collide or throw. Layout orientation (`DOWN`/`RIGHT`, `KNOB-02`) is stored as a `localStorage` viewer preference (`plan.direction`) so switching layout direction works on Read-Only plans without mutating `.plan.json`, while manual node/group offsets store per-direction `offset.dir` in `.plan.json`. `New plan…` creates `<stem>.plan.json` in Primary's configured `plans` folder (`design/` default), sanitizing stems via `sanitizePlanStem` (rejecting `.git`/dot-only/control-char names and neutralizing Win32 reserved device names), auto-linking `ticketAtHand()` when started from a ticket or linked doc, and checking Primary and nested read-only `design/` folders plus `workspaceKey()` / `workspaceResetEpoch()` before writing. `summarizePlanForPrompt` (`src/shared/planSummary.ts`) produces canonical prompt summaries (title, goal, ticket, targets, stages, flow steps, decisions, open questions, business tests, built units) for `workContext`. `EditorGroup.tsx` provides a `Source | Text | Chart` segmented toggle (`resolvePlanMode`, persisted in `view.plan.mode`, defaulting to `"chart"`), mounts `PlanView` inside a keyed `<Show>` + `<RegionBoundary>`, and `toggleVisual` flips between `"chart"` and `"text"`.
- For `REQ-03` through `REQ-07`, `PlanView.tsx` lays out the flowchart asynchronously with ELK (`chartGraph`), choosing the cleanest loop-side / return-side routing (`crossings`, `routeLength`), pinning decision edges to diamond tip ports (`NORTH`/`SOUTH`/`EAST`/`WEST`), compacting wire bends (`compactRoutes`), enclosing stage members/wires/labels with `REGION_PADDING` (`fitRegionBounds`), and overlaying saved/live offsets at 60fps without remounting SVG nodes. Direct editing supports hover `+` quick-add/branch ports, rubber-band wire dragging, insert-on-wire `+` ports, `Palette` `SHAPE_DRAG` drops, `Objects` `PROCEDURE_DRAG` drops, `12px`-snapped node/stage dragging with magnetic center alignment guides (`Alt` for 1px free move), `4px`-snapped orthogonal wire-segment handles (`edgeHandles`), `Shift+Arrows` nudging, `Shift+Drag` marquee selection (`marqueeMoved`), `alignPlanNodes` (Left/Center/Top/Distribute H/V), `Ctrl+C`/`Ctrl+V` step copy/paste (`copySteps`/`pasteSteps`), `Shift+2` zoom to selection, floating contextual toolbar (compact tight sizing for zero inner horizontal overflow at `720px`), `wheelZoom`, `Minimap`, `FAR_UNDER = 0.6` stage/terminal overview labels (`clearLabels`, click zooms in via `comeIn`), ADR 0050 `Finder` (`Ctrl+F`/`Cmd+F`), `Keys`/`Legend` (`?`, dynamically formatted via `planKeysForPlatform` / `displayKeyForPlatform` so macOS renders `Cmd+` hints per `C3-Q1`), full IME composition guards (`isComposing || keyCode === 229`) across every plan/Palette keyboard handler, and full keyboard authoring (`Enter` next step, `B` branch, `F2` inline edit, `D` toggle decision, `C` connect, `E`/`Shift+E` cycle outgoing edges, `R` reset offset/route, `G` inspect code, `Delete`/`Backspace` remove, undo/redo forwarded to Monaco; `Tab` is never bound inside the chart per ADR 0010).
- For `REQ-08` through `REQ-11`, stages (`groups[]`) render colored frames (`regionColor`, swatch click cycles color, double-click renames/ungroups) and step-linked docs (`node.docs[]`) render clickable canvas badges, Palette chips/picker, and right-click doc-creation shortcuts (`New question/decision/spec for this step…`). Clearing a node label to empty/whitespace in inline edit or Palette silently reverts to the previous label (`Q5`); unused `setNodeRef` is omitted from `ActivePlanBridge`. `PlanTextView.tsx` renders the structured outline (`planTextOutline`) and single-step Focus view (`planFocusAround`), uses responsive `minmax(min(240px, 100%), 1fr)` grids so the Test Builder never overflows narrow `720px` layouts, lets users click decision branches to filter journeys and populate the interactive Test Builder (`matchPathsForChoices`, `choicesFromPath`, `syncChoiceInGiven`, `resolveBuilderSaveMode`), and forwards `Ctrl+Z`/`Ctrl+Y` to Monaco (`planTextUndoAction`). `PlanTests.tsx` manages `plan.tests` (`addPlanTest`/`updatePlanTest`/`removePlanTest`), aligns empty-state copy with the rendered add button (`testEmptyCopy`: `Quick add` vs `Add test`), enumerates up to `MAX_PATHS = 24` (`MAX_PATH_STEPS = 5000`) start-to-end journeys (`planPaths`), and drives the canvas journey highlight bar. Mermaid export (`planToMermaid`) escapes `%` (`#37;`) and `'` (`#39;`) to block `%%{init:...}%%` directive injection while round-tripping losslessly in `mermaidToPlan`, copies fenced `flowchart TD/LR` blocks or syncs idempotently into Primary-indexed Markdown docs via `<!-- plan-mermaid:start/end -->` (`syncPlanMermaidInMarkdown`, sanitizing `planName` and stray markers, `Q6`); `Plan: Import Mermaid Flowchart as Plan…` (`commands.ts`) discovers selection, Markdown fenced blocks (cursor-first), `.mmd` files across all workspace folders (`isInsideWorkspace`, `Q6`), clipboard (`answeredSoon`), or multi-root workspace file browser (`flowchartSourceRows`), parses via `mermaidToPlan`, writes sanitized stems under Primary's `plans` folder, and asks with `danger` before overwriting an existing plan; `Save picture…` exports clean SVG via `savePicture`, rejecting control chars and `.git` metadata before creating files.
- For `REQ-12` through `REQ-16`, `check.ts` tracks open `.plan.json` models, guards async runs with `workspaceResetEpoch()`, debounces `200ms` (`300ms` docs, `400ms` `.plan.md`, `1500ms` SSL), runs `checkPlan`, `checkPlanRefs` (via LSP workspace symbols & `backend.files()`), `checkPlanDocs`, and `readDrift`, maps diagnostics to JSON lines (`nodeLines`/`findingLine`), and retries up to `MAX_INDEX_RETRIES = 6` while LSP indexes. `drift.ts` checks built procedures (`driftOf`: `gone`, `moved`, `call`, `changed`), manually authored target scripts (`manualPlanDrift`), and `/* region <Stage>;` stage alignment (`stageRegionDrift`), confining `resolvePlanScriptPath` and `resolveLinkedDocPath` strictly to open workspace roots (Primary + Secondary) while rejecting traversal, outside absolutes/UNC/leading-`\`, control chars, `.ssl-studio`, and `.git` metadata (`B6`, `C3-1`), while `PlanCodeDrilldown.tsx` refreshes live LSP-bounded procedure previews (`readProcedurePreview`) on `scriptsChanged` / open SSL edits / reactive `workspaceResetTick()`, truncates narrow code-header labels with ellipsis so `Open` never clips, and edits `plan.targets` via `targetsField`. Every actionable node shows a five-state code dot (`codeIndicator`: `grey`/`blue`/`green`/`yellow`/`red`) paired with status marks (`statusMark`), tooltips, legend, ARIA description (`describeNode`), and Palette badge. `Palette.tsx` renders `Design | Assistant` tabs when a plan is active in Chart/Text mode (`activePlanBridge` gated on `props.group`), auto-collapses the shape grid to an icon rail when a step is selected, commits inspector drafts via `pendingField` + `holdsPendingEdit` while preserving active uncommitted typing in `pendingField` and `DraftAnswerInput` (with `resetKey` isolation across plan switches/reloads and `onBlur` commit/resync) across external `fileChanged` reloads (`C3-6`), and mounts `PlanAssistant.tsx` hidden across tab flips so builds and journey walks persist.
- For `REQ-17` through `REQ-24`, eight build triggers (Assistant primary button, Node/Stage/Canvas context menus, Health pill, `•••` menu, Selected Step, Plan inspector) run `startBuild` only when `specState === "current"` (exact `planHashMatches` on `.plan.md`, `Q4`, kept live across disk/peer/open-tab `.plan.md` changes via `planDocVersion()` and `createPlanDocTicker`), or open a grounded non-sending Agent composer draft (`planAgentHandoffOptions`, supporting both Primary and Secondary workspace folders, deduplicating plans already embedded in ticket context up to 6 plans and capping script attachments at 2 with ticket / 3 without). Node right-click `"Write tests"` scopes the Agent draft to the clicked step (`runWriteTests(n.id)`, `Q1`), matching `"Build this step with Agent"` and Palette `NodeTests`. Stage 2 (`refine`, ≤4 turns) surveys workspace symbols/text/calls/targets across Primary and Secondary folders (excluding `.plan.md` self-hits per ADR 0033, `B1`, and `.git`/`.ssl-studio`; `surveySaid` flags timed-out scans), runs up to 4 `CONTEXT` rounds (`isAllowedContextPath`, `<SecondaryFolder>/<rel>` supported safely), writes `<<<QUESTIONS` into `plan.decisions`, and shows `<<<CHART` proposals as dashed ghost previews (`SUGGESTED_ONLY` blocks wiring/dropping onto unaccepted ghosts; failed `savePlan` preserves suggestions and notifies error, `B4`). Stage 3 (`writeSpec`, ≤2 turns) refuses while open questions exist, drafts `design/<Name>.plan.md` (`SPEC`, `UNITS`, `MAP`, `planHash`), blocks approval in `Review` if any non-settled node is unaccounted (`unaccounted`) or any target script exceeds `limits.codeLines` (`overLimit`), checks concurrent edits to `.plan.md` on accept via EOL-normalized `sameText` (`Q6`), and re-checks read-only state after `historyKeep` before closed-file writes. Multi-turn `refine`, `writeSpec`, and `writeTests` enforce `createPaidTurnGuard` upfront and before every automated turn so local/unset-to-paid or paid-model switches mid-run always require explicit `choose()` confirmation (`Q3`, `C3-2`), while Stage 4 (`startBuild`) prompts for an explicit `$` cost cap (`modelIsLocal` / `askUser`). Stage 4 verifies `unwritableUnit` and nested read-only run/target script paths upfront (including `retryUnit`, `answerUnit`, and `discardRun` against nested RO `.ssl-studio/plans`), persists runs in `.ssl-studio/plans/<hash>.json` via serialized `publish`, classifies kept vs changed units (`classifyUnits`), builds each pending unit up to `MAX_ATTEMPTS = 3` injecting `SSL_ESSENTIALS_GUARDRAIL` plus either the native `ssl-new-procedure` skill or built-in `fallbackSkillPrompt("ssl-new-procedure")` when absent (ADR 0058) through `judgeUnit` (LSP findings enriched with `diagnosticFixHint()`, `placeholderIn`, signature match, size limits, `requiredCalls`, unresolved calls), halts on `overBudget` or mid-run paid-model switch (`unbudgeted`), and resumes cleanly (`mendRun`, `requeueRunning`, `raiseBudget`). Stage 5 (`reviewBuild`) optionally asks `secondOpinion` (deduplicated via `passedPrint`), assembles scripts via LSP `procedureSpans` (preserving unlisted built procedures), opens per-script `Review` with `path` supplied (`B3`), stale/file-changed/binary/disposed guards (`reviewStale`/`sameText`), and `historyChanged.fire` on closed-file creates, detects undone/closed-without-save scripts (`recheckAccepted`/`takenBack`), guards RO upfront on reject-with-reason, and records links via `recordBuilt`/`settleBuilt`. `writeTests` requires built units, injects `SSL_ESSENTIALS_GUARDRAIL` plus either the native `ssl-unit-test` skill or built-in `fallbackSkillPrompt("ssl-unit-test")` when absent, validates every built unit script via `scriptProblem` before reading (`codeUnderTest`), generates `<Name>Tests.ssl` (`RunTests` + `pathsMissing` + hinted LSP `problemsIn()` checks), reviews via `openReview` with `path` supplied (`B3`), non-sending `onFixWithAgent` handoff, and `historyChanged.fire` on closed-file creates, and records via `recordTests`. On read-only or nested read-only workspace folders (`REQ-24`, `Q2`, `B2`–`B5`, `B7`, `D4`–`D5`, `C3-7`), write/build/export/promote/automation entry controls fail-closed immediately and disable in UI (`Save picture…`, `Sync Mermaid…`, `New question/decision/spec`, `Promote`, `Build` / `Carry on` / `Try again` / `StuckUnitAnswerInput` / `Discard` when `.ssl-studio/plans` or target scripts are nested RO, whole-plan `Write tests` when built) while non-sending Agent composer drafts remain enabled; toggling RO or bumping `workspaceResetEpoch()` mid-interaction cancels active inline edit, linking, drag, or async operations cleanly.

---

## 3. Contracts, Settings & Knobs

Feature-owned knobs (`KNOB-*`) and contracts (`CTR-*`). Cross-cutting contracts are linked below rather than duplicated.

| ID | Knob / Contract | Values / Default | Rules & bounds |
| --- | --- | --- | --- |
| `KNOB-01` | `view.plan.mode` | `"chart"` (def) | `"source"`, `"text"`, or `"chart"`; per-group override + localStorage default. |
| `KNOB-02` | `plan.direction` | `"DOWN"` (def) | `"DOWN"`/`"RIGHT"` in `localStorage` (works on RO); node/stage offsets scoped per dir. |
| `KNOB-03` | Canvas thresholds | Module constants | `FIT_FLOOR=0.5`, zoom `0.12..2.5`, `FAR=0.6`, `NODE_MAX_W=240`, `12px`/`4px` snap. |
| `KNOB-04` | Plan metadata | `targets`, `ticket` | `targets[]` scripts, normalized `ticket` key (`ticketKey`), per-node `docs[]`. |
| `KNOB-05` | `project.plans` | `"design"` (def) | `.ssl-studio/project.toml` folder for `New plan…` & Mermaid import output. |
| `KNOB-06` | Build token limit | `400_000` tokens | `DEFAULT_TOKEN_BUDGET=400_000`, `MAX_ATTEMPTS=3`, `TOOL_LIMIT=2`, `raiseBudget`. |
| `KNOB-07` | Build cost budget | Prompted `$` cap | Paid models prompt for `>0` budget; `readCostBudget`/`nextCostBudget`/`unbudgeted`. |
| `KNOB-08` | Path walk caps | `24` / `5000` | `MAX_PATHS=24`, `MAX_PATH_STEPS=5000` in `planPaths`; `truncated` surfaces warning. |
| `KNOB-09` | Survey & handoff | Bounded caps | `30` syms, `20` hits (`3`/noun), `4` refine rounds, `scriptCap` 2 (ticket) / 3. |
| `KNOB-10` | Palette plan UI | `"design"` (def) | `design`/`assistant` tabs; shapes auto-collapse to rail when a step is selected. |
| `KNOB-11` | Text & Builder | `"outline"` (def) | `PlanTextView` outline vs Focus mode; `resolveBuilderSaveMode` (`add`/`edit`). |
| `KNOB-12` | Check cadence | `200ms`, `6` tries | `trackPlan` debounces `200ms` (`1500ms` SSL, `OWNER="plan"`); retries `<=6` on index. |
| `CTR-01` | Text truth & undo | ADR 0002, 0005 | `.plan.json` is truth; every visual/Palette/test edit is 1 undoable `minimalReplace`. |
| `CTR-02` | Zero SSL parsing | ADR 0003 | `src/view/plan/*` never parses/formats SSL; LSP owns symbols, spans, calls & lint. |
| `CTR-03` | Clean `.plan.md` | ADR 0033 | Companion doc is `<Name>.plan.md` only; no `.spec.md` fallback or self-hit (`B1`,`B8`). |
| `CTR-04` | Models cost money | `AGENTS.md`, 0004 | Automated turns use `automation`; tests fake opencode; paid multi-turn confirms (`Q3`). |
| `CTR-05` | Keyboard & safety | ADR 0009, 0010 | `Tab` unbound in chart (`B` branches); danger modals on discard/overwrite; no drop. |
| `CTR-06` | RO & Review guard | ADR 0056 | Fail-closed RO on edits/sync/automation; `openReview` passes `path`; keep fails (`B2`-`B7`). |
| `CTR-07` | Safe & MR paths | ADR 0056 | `isAllowedContextPath`/`scriptProblem` block bad paths; MR refs never double-join (`B6`). |
| `CTR-08` | JSON & line map | `model.ts` | `printPlan` keeps unknown keys; structural scanner maps `nodeLines`/`nodeAtLine`. |
| `CTR-09` | Hash stability | `assist.ts` | `planHash`/`testsHash` ignore layout/built/questions; only the current hash is read. |
| `CTR-10` | Solid 2 & ELK | Source contracts | `++layoutRun`, non-keyed Palette `<Show>`, keyed edit `<Show>`, `nodeFor`, `props.group`. |
| `CTR-11` | Drag/copy/bridge | Source contracts | `applyText` count, `lineToKeep`, `marqueeMoved`, `SUGGESTED_ONLY`, `holdsPendingEdit`. |
| `CTR-12` | 27-theme AA & UI | ADR 0007, 0027 | `var(--accent-fg)`, `.plan-impl-code` AA, z-index order, reduced motion, 5-state cues. |
| `CTR-13` | Serialized runs | `buildRun.ts` | `publish` queues writes per run file; `save`/`write` abort on epoch/workspace switch. |
| `CTR-14` | Public repo/table | `AGENTS.md`, 0008 | Zero work STARLIMS code, hosts, staff names, transcripts or secrets; tables `<=4` cols. |

**Cross-cutting contracts (linked, not duplicated):**
- Monaco text models, LSP lifecycle & custom `ssl/callGraph` / `ssl/syntaxTree` / `ssl/scratch*` capabilities: [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md), [LSP-REQUESTS.md](../LSP-REQUESTS.md)
- Multi-root roots, Primary ownership of plans/docs, `isPathReadOnly`, `isPrimaryReadOnly`, and `workspaceKey`: [Multi-Root Workspaces](multi-root-workspaces.md)
- Review diff viewer (`Review.tsx` `targetIsReadOnly`, `keepTab`, `openReview` queue) & local history snapshots: [Source Control & Review](source-control-and-review.md)
- Tickets, behavior specs, `workPrompt` / `workFor`, `docs()`, `promoteToKnowledge`, RTM & test protocols: [Working Documents, Tickets & Exports](working-documents-tickets-and-exports.md)
- Shared `Palette.tsx` Blocks/Graph controls, `Finder`, `Minimap`, `savePicture`, `regionColor`, and `openGraphFocusedOn`: [Blocks View & Call Graph](blocks-view-and-call-graph.md)
- 27-theme OKLCH tokens, Split Warm re-scoping, and panel/layout chrome: [Settings, Themes & Customizations](settings-themes-and-customizations.md), [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md)

---

## 4. States & Failure Modes

Lifecycle states (`STATE-*`) and error/recovery modes (`ERR-*`).

| ID | State / Trigger | Expected | Recovery |
| --- | --- | --- | --- |
| `STATE-01` | Plan JSON state | Chart/Text or err | Valid `version: 1` renders views; bad JSON shows error + `Fix it in the source` button. |
| `STATE-02` | 5-stage lifecycle | `none`/`cur`/`stale` | Tracks Draw→Refine→Plan doc→Build→Review; `specState` gates `startBuild` vs Agent draft. |
| `STATE-03` | 5-state code dot | Grey..Red states | Reflects unbuilt, running/pending, clean built, changed/drift/warn, or stuck/gone/error. |
| `STATE-04` | Build unit flow | `pending`..`kept` | Transitions `pending`→`running`→`passed`/`stuck`/`skipped`; answer/retry un-skips deps. |
| `STATE-05` | Review & undo | Accepted/`takenBack` | `recheckAccepted` detects Undo/unsaved close & re-offers; reject-with-reason re-queues. |
| `STATE-06` | Ghost proposals | Previewed edits | Refine renders dashed ghosts (`SUGGESTED_ONLY` blocks wiring/drop) until accepted/declined. |
| `STATE-07` | Active drag/draft | Single drag/edit | `cancelActiveDrag` cleans up on blur/`Esc`/unmount; `pendingField` commits on leave/save. |
| `STATE-08` | Multi-sel & walk | Synced selection | `selectedIds` prunes/syncs on undo; `activePathIndex` lights journey; `peeked` keeps sel. |
| `STATE-09` | Split & tab flips | Per-group bridge | Only active group registers `planBridge`; Text→Chart runs `fit()`; Assistant stays mounted. |
| `STATE-10` | WS switch & stop | Epoch & abort | `resetAssists`/`resetBuildRuns` bump `assistEpoch` & abort; Stop interrupts without edits. |
| `ERR-01` | Corrupt plan JSON | Fallback card | Displays `parsePlan` reason + Source switch without losing text; `RegionBoundary` isolates. |
| `ERR-02` | ELK layout error | Toast & keep text | Drops stale `layoutRun`, notifies error, keeps Source and Text views usable. |
| `ERR-03` | Corrupt saved run | Notify once | `notARun` warns once on bad `.ssl-studio/plans/` file & starts fresh; `null` is silent. |
| `ERR-04` | Gate violations | Refuse pre-LLM | Blocks `writeSpec` on open Qs; blocks `startBuild` on missing/stale doc or `unwritableUnit`. |
| `ERR-05` | Budget / model | Pause & prompt | `overBudget` stops w/ `cutShort`; `unbudgeted` halts mid-run paid-model switch safely. |
| `ERR-06` | Review drift | Keep review open | `onAccept` aborts if `.plan.md`, script, or run changed (`reviewStale`/`sameText`); re-offers. |
| `ERR-07` | Agent/skill/scan | Warn, zero writes | Handles offline opencode, starter skill fallback, `looksCut`, bad blocks & `surveySaid`. |
| `ERR-08` | Mermaid/clip/ref | Notify & prompt | Handles bad Mermaid, refused/waiting clipboard, missing doc/ref; overwrite asks w/ `danger`. |
| `ERR-09` | RO & MR paths | Fail closed | Blocks RO mutations/LLM/sync/SVG w/o data loss; resolves secondary-root refs (`B2`-`B7`). |

---

## 5. Design Deltas

Append-only chronological log of changes from the initial brownfield spec.

| Date | Change | Replaced | Why |
| --- | --- | --- | --- |
| `2026-12-05` | Initial brownfield | — | Drafted from ADRs `0002`-`0056`, `PLANNING-MODE.md`, `AGENT-INTEGRATION.md`, code & tests. |
| `2026-12-05` | Confirmed Q1-Q6 | Draft & B1-B8 | Locked step tests, upfront RO lock, paid confirm, strict gate, clean bridge & MR import. |
| `2026-12-05` | Pass 1 QA fixes | P1-1..2, P2-1..2 | Gated JourneyDetailBox/menus RO, compact RO topbar & float-bar clamp, AA hover & P3s. |
| `2026-12-05` | Pass 2 QA fixes | P2-A..B, P3-A..C | Added reactive canvasSize clamp, compact multi-select bar, tight<390, wrap & RO copy. |
| `2026-12-06` | Cycle 2 QA fixes | D1-D14 | Hardened RO/MR/WS/Solid2/Escape/keys/ultratight/AA/SplitWarm; `plan.direction` localStorage. |
| `2026-12-06` | Cycle 2 P2 fixes | P1-1..3, P2-1..P3-1 | Fixed buildRun ended/resume RO, Palette/PlanTests RO gates, Assistant unmount & CI invariants. |
| `2026-12-14` | Cycle 3 ratchet | C3-1..C3-12 | Confinement/.git, paid guard, proto, epoch/MR, Mermaid, peer sync, RO, 720px CSS, IME, Mac keys. |
| `2026-12-14` | Cycle 3 P2 fixes | P2-1..P2-6 | Reactive resetTick, .ssl-studio/readScript, DraftAnswer key/blur, test-head wrap & markers. |
| `2026-12-14` | ADR 0057 plan AI | Scoped & run notes | Added single-step/stage `startScopedBuild`, `updateAffectedTests`, and `lastRun` stale notes. |
| `2026-12-14` | ADR 0058 prompts | Skill fallback | Added starter skill fallback, SSL guardrail, LSP retry hints & Review Fix button. |
| `2026-12-16` | ADR 0060 | Older plan hash | A doc, build or test script counts as current only by the hash written today. |
| `2026-12-26` | Survey of a plan | Read half | It takes in all scripts that the plan names, and says so when there are too many. |
| `2026-12-26` | Click on an arrow | Beside it only | A click on the line itself chooses the arrow too. |
| `2026-12-26` | Plus of an arrow | On its middle | It stands beside the line, and one that is not seen takes no click. |
| `2026-12-26` | Bar of an arrow | Over the question | It hides no step and no name. A short arrow with a name has no grip: `Shift` and an arrow key. |
| `2026-12-27` | Place in a chart | Fitted each time | Coming back to the tab shows the part that was looked at (ADR 0104, `REQ-07`). |
| `2026-12-27` | Click on a step | Moved the chart | The chart stays under the pointer. A step opened for writing is brought into sight. |
| `2026-12-27` | A box is asked | A save without it | A save, a close and the agent take the words of a step that are still being typed. |
| `2026-12-27` | One plus, one step | Two, unasked | The plus takes no press in the step's words, and a double click on it adds one step. |
| `2026-12-27` | Undo keeps choice | The neighbour | Undo and redo choose the steps or the arrow they were made on, as in Blocks. |
| `2026-12-27` | `Ctrl+A`, `Ctrl+X` | Nothing happened | All nodes are chosen; the chosen ones are cut, to be pasted here or into another plan. |
| `2026-12-27` | An empty chart | A dead end | What is added to a chart with no nodes comes after a new start. |
| `2026-12-27` | A stage for several | One of them | All chosen steps go into the stage, and the panel says "one of 3" over the fields of one. |

---
| `2026-12-27` | Palette of a chart | Came with each look | Comes when a chart is opened to stay; one click in a list leaves the list where it is. |
| `2026-12-27` | Hit in a plan | Chart at its start | The chart shows the step or the arrow the search result is in, and selects it. |
| `2026-12-27` | More than one end | Source view only | A shape, `Shift+Enter`, the menu, and `Convert to End` for a step nothing comes after. |
| `2026-12-27` | New plan | A name alone | The browse dialog, from the plans folder on (0092). |
| `2026-12-27` | Convert to End | Old end stayed | The end behind the step goes, where nothing else leads there. |
| `2026-12-27` | New plan | Any folder offered | Only the first folder of a workspace: plans are kept there. |
| `2026-12-27` | A second way out | The first had no Yes | The way that was there gets its label when a step begins to branch (`REQ-04`). |
| `2026-12-27` | Enter on a way | A third way out | It puts a step on that way (`REQ-04`). |
| `2026-12-27` | A chosen step | Under the buttons | It is brought clear of the zoom buttons as well (`REQ-07`). |
| `2026-12-27` | Ends of a chart | Far off, in a slope | They stand beside their questions, in one column (ADR 0112, `REQ-05`). |
| `2026-12-27` | Overview of a chart | Boxes without words | Names in the boxes, and under 36 % beside them (ADR 0112, `REQ-07`). |
| `2026-12-27` | No paper yet | Asked at each change | It is looked for once, and again when it is written (`REQ-24`). |
| `2026-12-27` | `Ctrl+X` on an arrow | Deleted the arrow | Says that an arrow cannot be cut, and takes nothing away. |
| `2026-12-27` | Cut and pasted step | Another number | It keeps its number, code, tests and stage, and stands where it stood. |
| `2026-12-27` | End moved by hand | Moved once more | It stands where it was put. Only ends that nobody moved are drawn in to their question. |
| `2026-12-27` | Step being named | Closed by the agent | The box stays open while the chart changes elsewhere. If the step is gone, the words are given back. |
| `2026-12-27` | Redo on the chart | Chose the old arrow | What was chosen after the edit is chosen again. |
| `2026-12-27` | Cut and paste again | Test link was lost | A step that is put back has its tests and its stage's place again (`REQ-06`). |
| `2026-12-27` | Step taken outside | Neighbour was chosen | Nothing is chosen when somebody else takes the chosen step out (`REQ-06`). |
| `2026-12-27` | Number of a new step | Took a built end's | No step gets the number of a start or an end that was built (`REQ-04`). |
| `2026-12-27` | Caret in a field | Keys went to title | The plan is read anew once the field with the caret is left, typed in or not (`REQ-24`). |
| `2026-12-27` | Other lines | All written anew | A change to a step changes its own line; the rest stays as it is spaced (`REQ-01`, ADR 0116). |
| `2026-12-27` | Legend, Escape | Stayed open | It closes with `Escape`, also right after its button opened it (`REQ-07`). |
| `2026-12-27` | A chosen arrow | Looked like others | It alone is drawn strong, and its bar stands beside it and on no other arrow (`REQ-07`). |
| `2026-12-27` | Paper not there | Asked for each time | The paper beside a chart is looked for once, and again when files change (`REQ-13`). |
| `2026-12-28` | Code for a step | Typed by heart | `Link to code…` picks a procedure, a script or a data source; the step keeps its words (`REQ-08`). |
| `2026-12-28` | Dragged code | Its own name only | A procedure from Objects, or a file from the Explorer, is a step with its full name (`REQ-08`). |
| `2026-12-28` | Category with a dot | Said to be missing | `Rain.Days.DaySum.Of` is found: a category is all before the script (`REQ-13`). |
| `2026-12-28` | Older ticket | Warned of | A plan's ticket from before the first that is kept here is no warning. |
| `2026-12-28` | Nothing fits | No code yet, it said | It says that nothing fits, and that a name like Category.Script.Procedure can be typed (`REQ-08`). |
| `2026-12-28` | Name to be written | Last in the list | First in the list, but last while it is on the way to a name that is there (`REQ-08`). |
| `2026-12-28` | Start and end | Asked for a link | The Palette offers a link only for a step that can have code, in a chart not locked (`REQ-08`). |
| `2026-12-28` | Linked step | Compared if a call | Whatever its kind, its code is looked for, read aloud and told to the agent (`REQ-13`, `REQ-18`). |
| `2026-12-28` | Same name elsewhere | Counted as the code | A script's call to its own `Of` is no call to the `Of` that a step is linked to (`REQ-13`). |
| `2026-12-28` | Files with .txt | Link not recognised | A link to a `.ssl.txt`, `.srvscr.txt` or `.ds.txt` file is known and compared (`REQ-13`). |
| `2026-12-28` | Code of other steps | Built again for it | A procedure that calls code another step is linked to is kept (`REQ-21`). |
| `2026-12-28` | Whose method it is | By its last name | The server says where a call goes: a `Read` of another class is not the linked one (`REQ-13`). |
| `2026-12-28` | Same name, new call | Not told | A new call to another script's `Mean` is told, also beside the linked `Mean` (`REQ-13`). |
| `2026-12-28` | Script's own name | Any call counted | In `GaugeLoad`, a call to `DropOld` is no call to its procedure `GaugeLoad` (`REQ-13`). |
| `2026-12-28` | Helper of that name | Procedure was kept | A procedure that is to call other code is built again, also with such a helper (`REQ-21`). |
| `2026-12-28` | Code in the survey | Cut at 1,800 | The code of linked steps is cut only where the whole survey would be too long (`REQ-18`). |
| `2026-12-28` | Search by letters | Typed name taken | Small letters look for a name; only one with its capitals is first as a new one (`REQ-08`). |
| `2026-12-28` | Ends like another | The longer was taken | `Rivers.Gauge` is new beside `OldRivers.Gauge`, and is the first in the list (`REQ-08`). |
| `2026-12-28` | Chart closed | Accepting refused | A build is accepted also when the tab of its chart was closed during the review (`REQ-13`). |
| `2026-12-28` | Flowchart read in | Cut at a semicolon | Semicolons in a shape or on an arrow are words; lines not understood are named (`REQ-11`). |
| `2026-12-28` | Open shape read in | Took the next step | A shape whose bracket is missing takes nothing in, and its line is named (`REQ-11`). |
| `2026-12-28` | Unreadable chart | No place, no keys | `Fix it in the source` goes to the place that the message names (`STATE-01`). |
| `2026-12-28` | Problem of a chart | Always line 1 | A chart that cannot be read is marked in the line that its message names (`REQ-12`). |
| `2026-12-28` | Bar of a selection | Over a stage's name | It keeps clear of the chosen steps and of the name of their stage (`REQ-06`). |
| `2026-12-28` | Query on a chart | Refused, no reason | A `.sql` file is refused with the reason: only a `.ds` file is a data source (`REQ-08`). |
| `2026-12-28` | Day a test passed | The day in UTC | It has the day of this computer (`REQ-10`). |
| `2026-12-28` | Mermaid read in | Refused | Steps may stand on the first line, and front matter above the chart (`REQ-11`). |
| `2026-12-28` | Arrow at a subgraph | One more step | It is at the only step the subgraph begins or ends with; else its line is named (`REQ-11`). |
| `2026-12-28` | Key in a new chart | Lost | Arrow keys pressed while a chart is still being laid out are taken once it is (`REQ-07`). |
| `2026-12-28` | Way without a word | Letters were keys | One click opens its box, and any letter begins its word, `E` too (ADR 0123, `REQ-04`, `REQ-07`). |
| `2026-12-28` | On from such a way | `E` alone | The arrow keys go on to the question's next way out, for `E` is a letter there (`REQ-07`). |
| `2026-12-28` | Word after `Branch` | Not asked for | Each new way out of a question opens its box, with the word that it was given chosen (`REQ-04`). |
| `2026-12-28` | A new branch | Led to the first end | It ends open. Where all other paths go through one step, that one is offered (ADR 0123, `REQ-04`). |
| `2026-12-28` | Where paths meet | Not offered | It stands in the bar and the menu of the open step, and `C` with `Enter` takes it (`REQ-04`). |
| `2026-12-28` | Bar of a new step | Over its question | It stands under the step or beside it, where it hides no other one (`REQ-04`). |
| `2026-12-28` | Chart with open end | Called clean | What the chart itself shows is counted before the check of the project comes round (`REQ-12`). |
| `2026-12-28` | Hint of connecting | Over the steps | It stands in the bar above the chart, and names the step that `Enter` leads to (`REQ-07`). |
| `2026-12-28` | Ticket of a plan | Typed, or a notice | It is chosen from the project's tickets in the text, the menus and the Palette (`KNOB-04`). |
| `2026-12-28` | Stages in a loop | The later one on top | They are drawn in the order of `groups` (ADR 0123, `REQ-03`). |
| `2026-12-28` | Charts moved by hand | As they were | They stay so, and only `Auto-layout` brings that order into them (ADR 0123, `REQ-05`). |
| `2026-12-28` | Horizontal chart | Some not drawn | One that the layout engine fails on is laid out again, a little wider (`REQ-03`). |
| `2026-12-28` | Plan on one line | Only the first step | The arrow keys choose a step by its place in the text, not by its line (`REQ-07`). |
| `2026-12-28` | Undo, then an arrow | Went to the start | Keys wait until the chart is drawn anew, and go on from the chosen step (`REQ-07`). |
| `2026-12-28` | Words of a new step | First letters lost | Its box has the keyboard at once, before the chart is drawn anew (`REQ-04`). |
| `2026-12-28` | Selected start | Name was not seen | Its name and the cross stand beside the chart as for any other step (`REQ-15`). |
| `2026-12-28` | Words of a shape | Kept the keyboard | Enter leads to the chart, where one `Ctrl+Z` takes the words back (`REQ-15`). |

## 6. Verification & Traceability

Default-FAIL traceability matrix verified across Cycle 1 (3 passes), Cycle 2, and Cycle 3 adversarial QA (`PASS 69/69`, real Solid 2.0.3 `createRoot` mounts with zero dev diagnostics, 27-theme WCAG AA contrast sweep, and live headless Chromium Wide/Narrow × 3-theme verification).

| ID | Status | Layer | Proof / note |
| --- | --- | --- | --- |
| `REQ-01` | `PASS` | `unit, contract` | `test/planningModeAssurance.test.ts` |
| `REQ-02` | `PASS` | `unit, live-ui` | `test/planningModeAssurance.test.ts`; live Chromium QA |
| `REQ-03` | `PASS` | `unit, property` | `test/planningModeAssurance.test.ts` |
| `REQ-04` | `PASS` | `unit, live-ui` | `test/planningModeAssurance.test.ts`; live Chromium QA |
| `REQ-05` | `PASS` | `unit, pairwise` | `test/planningModeAssurance.test.ts` |
| `REQ-06` | `PASS` | `unit, live-ui` | `test/planningModeAssurance.test.ts`; live Chromium QA |
| `REQ-07` | `PASS` | `unit, live-ui` | `test/planningModeAssurance.test.ts`; live Chromium QA |
| `REQ-08` | `PASS` | `unit, live-ui` | `test/planningModeAssurance.test.ts`, `test/planningModeViewAssurance.test.ts`; live Chromium QA |
| `REQ-09` | `PASS` | `unit, live-ui` | `test/planningModeAssurance.test.ts`, `test/planningModeViewAssurance.test.ts`; live Chromium QA |
| `REQ-10` | `PASS` | `unit, property` | `test/planningModeAssurance.test.ts` |
| `REQ-11` | `PASS` | `unit, contract` | `test/planningModeAssurance.test.ts`, `test/planningModeViewAssurance.test.ts` |
| `REQ-12` | `PASS` | `unit, contract` | `test/planningModeAssurance.test.ts` |
| `REQ-13` | `PASS` | `unit, contract` | `test/planningModeAssurance.test.ts`, `test/planningModeViewAssurance.test.ts` |
| `REQ-14` | `PASS` | `unit, live-ui` | `test/planningModeAssurance.test.ts`; live Chromium QA |
| `REQ-15` | `PASS` | `unit, live-ui` | `test/planningModeViewAssurance.test.ts`; live Chromium QA |
| `REQ-16` | `PASS` | `unit, live-ui` | `test/planningModeViewAssurance.test.ts`; live Chromium QA |
| `REQ-17` | `PASS` | `unit, contract` | `test/planningModeAssurance.test.ts`, `test/planningModeViewAssurance.test.ts` |
| `REQ-18` | `PASS` | `unit, state-machine` | `test/planningModeAssurance.test.ts`, `test/planningModeViewAssurance.test.ts` |
| `REQ-19` | `PASS` | `unit, state-machine` | `test/planningModeAssurance.test.ts`, `test/planningModeViewAssurance.test.ts` |
| `REQ-20` | `PASS` | `state-machine` | `test/planningModeViewAssurance.test.ts`, `test/sslStarterPackAndPromptsAssurance.test.ts` |
| `REQ-21` | `PASS` | `unit, state-machine` | `test/planningModeAssurance.test.ts` |
| `REQ-22` | `PASS` | `state-machine` | `test/planningModeAssurance.test.ts`, `test/planningModeViewAssurance.test.ts` |
| `REQ-23` | `PASS` | `unit, state-machine` | `test/planningModeViewAssurance.test.ts`, `test/sslStarterPackAndPromptsAssurance.test.ts` |
| `REQ-24` | `PASS` | `contract` | `test/planningModeViewAssurance.test.ts` |
| `KNOB-01` | `PASS` | `pairwise, live-ui` | `test/planningModeAssurance.test.ts`; live Chromium QA |
| `KNOB-02` | `PASS` | `pairwise, live-ui` | `test/planningModeAssurance.test.ts`; live Chromium QA |
| `KNOB-03` | `PASS` | `unit, pairwise` | `test/planningModeAssurance.test.ts` |
| `KNOB-04` | `PASS` | `unit, pairwise` | `test/planningModeAssurance.test.ts` |
| `KNOB-05` | `PASS` | `unit` | `test/planningModeViewAssurance.test.ts` |
| `KNOB-06` | `PASS` | `unit, pairwise` | `test/planningModeAssurance.test.ts` |
| `KNOB-07` | `PASS` | `unit, pairwise` | `test/planningModeAssurance.test.ts` |
| `KNOB-08` | `PASS` | `unit, property` | `test/planningModeAssurance.test.ts` |
| `KNOB-09` | `PASS` | `unit` | `test/planningModeAssurance.test.ts`, `test/planningModeViewAssurance.test.ts` |
| `KNOB-10` | `PASS` | `pairwise, live-ui` | `test/planningModeViewAssurance.test.ts`; live Chromium QA |
| `KNOB-11` | `PASS` | `pairwise, live-ui` | `test/planningModeAssurance.test.ts`, `test/planningModeViewAssurance.test.ts`; live Chromium QA |
| `KNOB-12` | `PASS` | `unit` | `test/planningModeViewAssurance.test.ts` |
| `CTR-01` | `PASS` | `contract, property` | `test/planningModeAssurance.test.ts` |
| `CTR-02` | `PASS` | `contract` | `test/planningModeViewAssurance.test.ts` |
| `CTR-03` | `PASS` | `contract` | `test/planningModeViewAssurance.test.ts` |
| `CTR-04` | `PASS` | `contract` | `test/planningModeAssurance.test.ts`, `test/planningModeViewAssurance.test.ts` |
| `CTR-05` | `PASS` | `contract, live-ui` | `test/planningModeAssurance.test.ts`; live Chromium QA |
| `CTR-06` | `PASS` | `contract` | `test/planningModeViewAssurance.test.ts` |
| `CTR-07` | `PASS` | `contract` | `test/planningModeAssurance.test.ts`, `test/planningModeViewAssurance.test.ts` |
| `CTR-08` | `PASS` | `contract, property` | `test/planningModeAssurance.test.ts` |
| `CTR-09` | `PASS` | `contract, property` | `test/planningModeAssurance.test.ts` |
| `CTR-10` | `PASS` | `contract` | `test/planningModeViewAssurance.test.ts` |
| `CTR-11` | `PASS` | `contract` | `test/planningModeViewAssurance.test.ts` |
| `CTR-12` | `PASS` | `contract, live-ui` | `test/planningModeViewAssurance.test.ts`; live Chromium QA |
| `CTR-13` | `PASS` | `contract` | `test/planningModeViewAssurance.test.ts` |
| `CTR-14` | `PASS` | `contract` | `test/planningModeViewAssurance.test.ts` |
| `STATE-01` | `PASS` | `state-machine` | `test/planningModeAssurance.test.ts` |
| `STATE-02` | `PASS` | `state-machine` | `test/planningModeAssurance.test.ts` |
| `STATE-03` | `PASS` | `state-machine` | `test/planningModeAssurance.test.ts` |
| `STATE-04` | `PASS` | `state-machine` | `test/planningModeAssurance.test.ts` |
| `STATE-05` | `PASS` | `state-machine` | `test/planningModeAssurance.test.ts` |
| `STATE-06` | `PASS` | `state-machine` | `test/planningModeAssurance.test.ts`, `test/planningModeViewAssurance.test.ts` |
| `STATE-07` | `PASS` | `state-machine` | `test/planningModeAssurance.test.ts`, `test/planningModeViewAssurance.test.ts` |
| `STATE-08` | `PASS` | `state-machine` | `test/planningModeAssurance.test.ts` |
| `STATE-09` | `PASS` | `state-machine` | `test/planningModeViewAssurance.test.ts` |
| `STATE-10` | `PASS` | `state-machine` | `test/planningModeViewAssurance.test.ts` |
| `ERR-01` | `PASS` | `unit` | `test/planningModeAssurance.test.ts` |
| `ERR-02` | `PASS` | `unit` | `test/planningModeViewAssurance.test.ts` |
| `ERR-03` | `PASS` | `unit` | `test/planningModeAssurance.test.ts` |
| `ERR-04` | `PASS` | `unit` | `test/planningModeAssurance.test.ts`, `test/planningModeViewAssurance.test.ts` |
| `ERR-05` | `PASS` | `unit, state-machine` | `test/planningModeAssurance.test.ts`, `test/planningModeViewAssurance.test.ts` |
| `ERR-06` | `PASS` | `unit, state-machine` | `test/planningModeAssurance.test.ts`, `test/planningModeViewAssurance.test.ts` |
| `ERR-07` | `PASS` | `unit` | `test/planningModeViewAssurance.test.ts`, `test/sslStarterPackAndPromptsAssurance.test.ts` |
| `ERR-08` | `PASS` | `unit` | `test/planningModeAssurance.test.ts`, `test/planningModeViewAssurance.test.ts` |
| `ERR-09` | `PASS` | `unit, contract` | `test/planningModeViewAssurance.test.ts` |

---

## 7. Open Questions & Ambiguities

- None. All Cycle 1 product-intent questions (`Q1`–`Q6`), inferred behavior groups (`I1`–`I6`), and unambiguous defects (`B1`–`B8`) were confirmed on `2026-12-05`; Cycle 2 confirmations (`D14` `KNOB-02` `plan.direction` in `localStorage`, and `D5` Option A RO menu gating) were confirmed on `2026-12-06` and incorporated into Sections 1–4 above.
